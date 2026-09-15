/**
 * Sizing and emitting link arrowheads.
 *
 * An arrowhead is a filled triangle with its tip at the link's endpoint and two base corners swept
 * back along the link direction. Its length has two components — one proportional to the link's own
 * width, so a thick link gets a proportionally bold head, and one from a named size preset, so the
 * user's `arrows` setting dominates for ordinary link widths.
 *
 * Refactored from the minified bundle:
 *   nm -> ARROW_SIZES   om -> arrowLength   im -> ARROW_HALF_ANGLE
 *   rm -> ARROW_AXIS_RATIO   am -> emitArrowhead
 */

/** Named arrowhead sizes, as exposed by the `arrows` option. */
export const ARROW_SIZES = { small: 6, normal: 10, large: 20, xlarge: 30 };

/**
 * How much of the arrowhead's length comes from the link's width.
 *
 * Slightly under two, so the head always overhangs the line it terminates — enough to read as an
 * arrow rather than a blunt end, without dwarfing a thin link.
 */
const WIDTH_CONTRIBUTION = 1.7;

/**
 * Half the angle at the arrowhead's tip: 180/7 degrees, so the full tip angle is about 51 degrees.
 */
export const ARROW_HALF_ANGLE = Math.PI / 7;

/**
 * How far an arrowhead reaches back along the link, as a fraction of its slant length.
 *
 * `cos(halfAngle)` — the base corners sit at the slant length away from the tip at ±halfAngle, so
 * their projection onto the link axis is that length times this. Callers that need to shorten a link
 * so it does not protrude through its own arrowhead multiply by this rather than by the full length.
 */
export const ARROW_AXIS_RATIO = Math.cos(ARROW_HALF_ANGLE);

/**
 * The slant length of an arrowhead.
 *
 * @param {number} linkWidth
 * @param {number} scale overall zoom or item scale
 * @param {number} sizeFactor per-arrowhead multiplier on the named size
 * @param {string} [sizeName] one of `ARROW_SIZES`
 *
 * DEGENERATE INPUT, PRESERVED (GAPS.md §5). There is no fallback for an unrecognised size name: the
 * lookup yields `undefined` and the result is NaN, which then propagates into the emitted triangle's
 * coordinates. Note a `sizeFactor` of 0 does *not* rescue it, since `0 * undefined` is NaN rather than
 * 0. Left as found — masking it would hide a bad `arrows` option rather than surface it — and pinned by
 * test so the behaviour is explicit.
 */
export function arrowLength(linkWidth, scale, sizeFactor, sizeName = 'normal') {
  return scale * (WIDTH_CONTRIBUTION * linkWidth + sizeFactor * ARROW_SIZES[sizeName]);
}

/**
 * Emits an arrowhead triangle with its tip at (`x`, `y`).
 *
 * The two base corners are swept from the *reversed* link direction, so the head points along the
 * link and away from the node it terminates at.
 *
 * Drawn as a filled triangle with `borderWidth: -1`, which is this codebase's "no stroke" sentinel:
 * an arrowhead is a solid shape, and stroking it as well would thicken it unpredictably at small
 * sizes. The border colour is still supplied, since the primitive carries both regardless.
 *
 * @param {object} emitter primitive emitter, needs `triangle`
 * @param {number} x tip
 * @param {number} y tip
 * @param {number} linkWidth
 * @param {number} scale
 * @param {number} angle link direction, radians
 * @param {string} colour
 * @param {string} id owning item
 * @param {*} arrowhead arrowhead metadata passed through to the primitive
 * @param {number} sizeFactor
 * @param {{arrows: string}} options
 */
export function emitArrowhead(
  emitter, x, y, linkWidth, scale, angle, colour, id, arrowhead, sizeFactor, options,
) {
  const length = arrowLength(linkWidth, scale, sizeFactor, options.arrows);

  // Reversed, so the base sits behind the tip rather than beyond it.
  const back = angle + Math.PI;

  emitter.triangle(
    x + length * Math.cos(back + ARROW_HALF_ANGLE),
    y + length * Math.sin(back + ARROW_HALF_ANGLE),
    x + length * Math.cos(back - ARROW_HALF_ANGLE),
    y + length * Math.sin(back - ARROW_HALF_ANGLE),
    x,
    y,
    colour,
    // -1 means "no stroke": the head is a solid fill.
    -1,
    colour,
    true,
    id,
    // -1 means "not anchored": an arrowhead's position is fully determined by the link.
    -1,
    arrowhead,
  );
}
