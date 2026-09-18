/**
 * Where a node's glyphs sit on its outline.
 *
 * Artifact provenance (22986-23040):
 *
 *   `LI` -> `compassGlyphOffset`   `BI` -> `glyphOffset`
 *   `TI` -> `growDirectionFor`     `RI` -> `rectEdgeOffset`
 *   `YI` -> `circleEdgeOffset`     `kI` -> the sub-id separator
 *
 * A glyph is a small badge pinned to a node's edge. Its position is given either as a **compass
 * point** (`'n'`, `'se'`…) or as an **angle in degrees**, and the job here is to turn that into an
 * `{ x, y }` offset from the node's centre that lands on the node's outline — which is a circle for
 * most nodes and a rectangle for boxes and open combos.
 *
 * All three producers return the same shape:
 *
 *   `{ gdx, gdy, growDirection }`
 *
 * `growDirection` is `'left'`, `'centre'` or `'right'` and tells the caller which way a glyph should
 * expand when its content is wider than the badge — a glyph on the node's right edge grows rightward,
 * one on top grows symmetrically. Without it a wide glyph on the left edge would grow *into* the node.
 *
 * ### The angle convention
 * Degrees are **clockwise from north**, which is why every conversion goes through `90 - degrees`
 * before reaching `Math.cos`/`Math.sin`: it rotates the compass convention onto the mathematical one.
 * The `y` component is then **negated**, because screen y grows downward. Getting either wrong
 * produces a plausible-looking result that is mirrored or rotated a quarter turn.
 */

import { COMPASS_DIRECTIONS, ID_SUFFIX_SEPARATOR } from '../core/constants.js';

/** Degrees between adjacent compass points. Eight directions over a full turn. */
const DEGREES_PER_COMPASS_POINT = 45;

/**
 * A position given as degrees, or as a compass point, normalised to degrees.
 *
 * NOT CORRUPTION, despite matching signature 9. `45 * COMPASS_DIRECTIONS.indexOf(point)` is the
 * *correct* conversion here: the eight directions are 45 degrees apart in array order, so `'n'` is 0,
 * `'ne'` 45, `'e'` 90, through to `'nw'` 315.
 *
 * The catalogued signature-9 corruption wraps a surviving expression in `45 * mt.indexOf(…)` as a sink
 * and discards the result. This is the opposite: the result is the whole point, and the surrounding
 * `isFinite(p) ? p : …` makes the intent unambiguous — "a number is already degrees, otherwise convert
 * the compass point".
 *
 * `audit:indexof` previously reported all 27 matches as corrupt with the note "no legitimate use of
 * this shape exists". Unwrapping this one would leave a *string* where degrees were expected, and the
 * `Math.cos((90 - value) * PI / 180)` below would yield `NaN` — so every compass-positioned glyph would
 * be placed at NaN. The audit now discriminates; see GAPS.md.
 */
function toDegrees(position) {
  return Number.isFinite(position)
    ? position
    : DEGREES_PER_COMPASS_POINT * COMPASS_DIRECTIONS.indexOf(position);
}

/**
 * Which way a glyph grows, from its angle in degrees.
 *
 * The right half of the node (0 to 180 exclusive) grows right, the left half (above 180) grows left,
 * and the two poles grow from their centre. Note both boundaries are **exclusive**: exactly 0 (north)
 * and exactly 180 (south) are `'centre'`, which is right — a glyph at a pole has no side to favour.
 */
export function growDirectionFor(degrees) {
  let direction = 'centre';
  if (degrees > 0 && degrees < 180) direction = 'right';
  else if (degrees > 180) direction = 'left';
  return direction;
}

/**
 * The point on a circle of radius `radius` at `degrees` clockwise from north.
 *
 * The two conversions described in the module comment, in one place: `90 - degrees` rotates compass
 * degrees onto mathematical radians, and `gdy` is negated for screen coordinates. So north is
 * `{ gdx: 0, gdy: -radius }` — above the centre.
 */
export function circleEdgeOffset(degrees, radius) {
  const radians = (90 - degrees) * (Math.PI / 180);
  return {
    gdx: Math.cos(radians) * radius,
    gdy: -Math.sin(radians) * radius,
    growDirection: growDirectionFor(degrees),
  };
}

/**
 * The point on a rectangle's outline at `degrees` clockwise from north, pushed out by `inset`.
 *
 * Harder than the circle case because which **edge** the ray leaves through depends on the
 * rectangle's aspect ratio, not just on the angle. The four corner angles are computed first — via
 * `atan2` on the half-extents, normalised into `[0, 2π)` — and the ray's angle is then bracketed
 * against them to pick an edge. That is why a wide rectangle sends a 45-degree ray out of its *top*
 * while a tall one sends the same ray out of its *side*.
 *
 * Per edge, one coordinate is pinned to the half-extent and the other follows from `tan`. The two
 * `=== PI/2` and `=== 3PI/2` guards catch the vertical rays where `tan` is infinite; without them the
 * result would be `Infinity` rather than 0.
 *
 * The corner angles are `atan2(halfWidth, halfHeight)` — note the **width** is the first argument. That
 * is not a mistake and it follows from the clockwise-from-north convention: an angle measured from
 * north has the x extent as its "opposite" and the y extent as its "adjacent", so the ratio is
 * `dx / dy`, the reverse of the usual `atan2(y, x)`. Every edge formula below is consistent with that.
 *
 * The final step pushes the point outward along its own radial direction by `inset`, using
 * `atan2(-gdy, gdx)` to recover that direction in mathematical orientation — the same negation as
 * everywhere else in this module, applied in reverse.
 */
export function rectEdgeOffset(degrees, halfWidth, halfHeight, inset) {
  let gdx;
  let gdy;
  const radians = degrees * (Math.PI / 180);
  const cornerAngles = [
    Math.atan2(halfWidth, halfHeight),
    Math.atan2(halfWidth, -halfHeight),
    Math.atan2(-halfWidth, -halfHeight),
    Math.atan2(-halfWidth, halfHeight),
  ].map((angle) => (angle < 0 ? angle + 2 * Math.PI : angle));

  if (radians < cornerAngles[0] || radians > cornerAngles[3]) {
    // North edge: y is pinned to the top, x follows from the angle.
    gdy = -halfHeight;
    gdx = -gdy * Math.tan(radians);
  } else if (radians < cornerAngles[1]) {
    // East edge: x is pinned, y follows.
    //
    // The `=== PI / 2` guard is a **precision nicety, not protection from Infinity** — a natural
    // assumption that turns out to be wrong. `Math.PI / 2` is not exactly a quarter turn, so
    // `Math.tan(Math.PI / 2)` is a large *finite* number (about 1.63e16) and the quotient comes out
    // at roughly -2.4e-15 rather than Infinity. The guard replaces that with exactly `+0`, which
    // also fixes the sign: without it a due-east glyph sits a negative hair above centre.
    gdx = halfWidth;
    gdy = radians === Math.PI / 2 ? 0 : -gdx / Math.tan(radians);
  } else if (radians < cornerAngles[2]) {
    // South edge.
    gdy = halfHeight;
    gdx = -gdy * Math.tan(radians);
  } else {
    // West edge. Same guard, same reasoning: `Math.tan(3 * PI / 2)` is about 5.4e15, so the
    // unguarded quotient is roughly +7.3e-15 rather than Infinity.
    gdx = -halfWidth;
    gdy = radians === (Math.PI / 2) * 3 ? 0 : -gdx / Math.tan(radians);
  }

  const radialDirection = Math.atan2(-gdy, gdx);
  gdx += Math.cos(radialDirection) * inset;
  gdy -= Math.sin(radialDirection) * inset;
  return { gdx, gdy, growDirection: growDirectionFor(degrees) };
}

/**
 * A glyph's offset for a **compass** position, on a node that is not being treated as an angle.
 *
 * Distinct from `circleEdgeOffset` because a compass point is not just an angle: it names an edge or a
 * corner, and the offsets are built from the node's half-extents directly rather than from a radius.
 * That keeps a glyph on the actual corner of a box rather than on the circle through it.
 *
 * The three stages:
 *
 * 1. **Axis components.** A position containing `'n'` or `'s'` gets a vertical component of the node's
 *    half-height, negated for north (screen y grows downward) — and a two-character position, i.e. a
 *    corner, additionally picks up the caller's secondary adjustment. Same for `'e'`/`'w'`
 *    horizontally, which also fixes `growDirection`, since an east glyph grows right and a west one
 *    left.
 * 2. **The diagonal correction.** For a plain circular node — not a rectangle, not an open combo, and
 *    not the `skipDiagonalCorrection` case — a *cardinal* position is scaled by `√2`. This is the one
 *    piece of arithmetic here that is not obvious: the half-extents describe the node's bounding
 *    **box**, so for a circle inscribed in that box the cardinal points sit at the half-extent while
 *    the corners sit at `√2` times further out along the diagonal. Scaling the cardinals by `√2`
 *    places them on the circle *through the corners* instead, so all eight compass points end up
 *    equidistant from the centre. Corners are left alone because they are already there.
 * 3. **The inset**, applied exactly as in `rectEdgeOffset`.
 *
 * `growDirection` stays `'centre'` for pure north/south, which is correct: those have no side.
 */
export function compassGlyphOffset(
  position, halfWidth, halfHeight, secondaryAdjust, skipDiagonalCorrection, shape, inset,
) {
  const { isRect, isOpenCombo } = shape;
  let gdx = 0;
  let gdy = 0;
  let growDirection = 'centre';

  if (-1 !== position.indexOf('n') || -1 !== position.indexOf('s')) {
    gdy = -halfHeight;
    if (2 === position.length) gdy -= secondaryAdjust.dy;
    if (-1 !== position.indexOf('s')) gdy *= -1;
  }
  if (-1 !== position.indexOf('e') || -1 !== position.indexOf('w')) {
    gdx = halfWidth;
    growDirection = 'right';
    if (2 === position.length) gdx += secondaryAdjust.dx;
    if (-1 !== position.indexOf('w')) {
      gdx *= -1;
      growDirection = 'left';
    }
  }
  if (!skipDiagonalCorrection && !isOpenCombo && !isRect) {
    if (-1 !== ['n', 's'].indexOf(position)) gdy *= Math.SQRT2;
    else if (-1 !== ['e', 'w'].indexOf(position)) gdx *= Math.SQRT2;
  }

  const radialDirection = Math.atan2(-gdy, gdx);
  gdx += Math.cos(radialDirection) * inset;
  gdy -= Math.sin(radialDirection) * inset;
  return { gdx, gdy, growDirection };
}

/**
 * A glyph's offset, dispatching on how the position was given and what shape the node is.
 *
 * Four cases, in the order they are tested:
 *
 * 1. **an explicit radius** (`radius` is a finite number) — a circle of exactly that radius, whatever
 *    the node is. A caller-supplied radius overrides the node's own geometry entirely, which is how a
 *    glyph is pinned outside a node.
 * 2. **a rectangular node** — `rectEdgeOffset`, so the glyph lands on the box's outline.
 * 3. **an open combo, or `useMinExtent`** — a circle through the *smaller* half-extent
 *    (`min(halfWidth, halfHeight)`), keeping the glyph inside the node's bounds on both axes.
 * 4. **otherwise** — a circle of `√2 × halfWidth`, the circle through the bounding box's corners, for
 *    the same reason `compassGlyphOffset` scales its cardinals by `√2`.
 *
 * Note case 4 uses `halfWidth` only and ignores `halfHeight`, so a non-square circular node gets a
 * circle sized from its width. Transcribed as found: circular nodes are square in practice, and the
 * `useMinExtent` path exists for the cases that are not.
 *
 * The position is normalised to degrees first, so a compass point reaching *this* function is treated
 * as an angle — unlike `compassGlyphOffset`, which treats it as an edge. The caller chooses between
 * them, and that choice is what decides whether a glyph sits on a corner or on the circle through it.
 */
export function glyphOffset(
  position, halfWidth, halfHeight, radius, useMinExtent, shape, inset,
) {
  const { isOpenCombo, isRect } = shape;
  const degrees = toDegrees(position);
  if (Number.isFinite(radius)) return circleEdgeOffset(degrees, radius);
  if (isRect) return rectEdgeOffset(degrees, halfWidth, halfHeight, inset);
  const extent = useMinExtent || isOpenCombo
    ? Math.min(halfWidth, halfHeight)
    : Math.SQRT2 * halfWidth;
  return circleEdgeOffset(degrees, extent + inset);
}

/** Joins a glyph's own key onto its item's id. Re-exported for the callers that build glyph ids. */
export const GLYPH_ID_SEPARATOR = ID_SUFFIX_SEPARATOR;
