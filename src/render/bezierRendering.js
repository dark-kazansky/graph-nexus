/**
 * Bezier link rendering, including two-colour links.
 *
 * A curved link that changes colour at its midpoint has the same problem as a
 * two-colour arc: canvas gradients are straight, curves are not. The approach here
 * is different from the arc case though. Rather than chop the curve into many short
 * pieces, one gradient is laid along the *tangent at the midpoint* and its colour
 * stops are placed at the projections of the blend band's endpoints onto that
 * tangent. Since the colour change is concentrated near the midpoint, where the
 * curve is locally close to its tangent, one gradient is enough.
 *
 * The awkward cases are when the blend band spills out of the cubic containing the
 * midpoint. Then the gradient cannot reach far enough, and a second one is laid
 * along the neighbouring cubic's chord to cover the remainder. `undrawnFrac` is how
 * the first reports how much it failed to cover.
 *
 * Refactored from the minified bundle:
 *   lf -> renderBezier          cf -> projectOntoRay
 *   uf -> buildTangentGradient  df -> buildBezierGradients
 */

import { normalizeVector } from '../geometry/geometry.js';
import { combinedOpacity, toColorAndOpacity } from '../core/color.js';
import { detailForScale } from '../chart/canvasSizing.js';
import { resolveStrokePattern } from './dashPatterns.js';
import {
  FINE_QUADRATURE,
  bezierLength,
  evaluateAcrossSplit,
  evaluateCubic,
  evaluateCubicDerivative,
  remapThroughMidpoint,
} from '../geometry/bezierMath.js';

/** Control points in a single cubic, and in a split (two-cubic) curve. */
const CUBIC_POINTS = 4;
const SPLIT_POINTS = 7;
/** Index where the second cubic of a split curve starts. */
const JOIN = 3;

/**
 * Nominal length used when fitting a dash pattern to a Bezier link.
 *
 * The true arc length varies per link and measuring it here would cost a
 * quadrature sweep per link per frame, so a constant is used and the pattern is
 * allowed to be approximate.
 */
const NOMINAL_DASH_LENGTH = 100;

/** Overlap between the two halves of a split curve, in pixels. */
const SEAM_OVERLAP_PX = 0.5;

const distance = (a, b) => Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));

/**
 * Projects a point onto the ray leaving `(originX, originY)` at `angle`.
 *
 * Used to turn positions along a curve into positions along a straight gradient
 * axis: the scalar projection is how far up the axis the colour stop belongs.
 */
export function projectOntoRay(pointX, pointY, angle, originX, originY) {
  const bearing = Math.atan2(pointY - originY, pointX - originX);
  const separation = Math.sqrt(
    (pointX - originX) * (pointX - originX) + (pointY - originY) * (pointY - originY)
  );
  // The component of the offset that lies along the ray.
  const along = separation * Math.cos(bearing - angle);
  return {
    x: originX + along * Math.cos(angle),
    y: originY + along * Math.sin(angle),
  };
}

/**
 * A linear gradient along a ray, with its two stops placed by projection.
 *
 * The axis runs from `(axisStartX, axisStartY)` to the projection of
 * `(axisEndX, axisEndY)` onto the ray at `angle`. The two colour stops are placed
 * at the projections of `stopA` and `stopB`, expressed as fractions of the axis
 * length, so a stop lands where the curve actually reaches that colour.
 *
 * `divisor` scales the stop separation: the caller passes 0.5 when it has only half
 * the blend band to work from and wants it doubled, exploiting the band's symmetry
 * about the midpoint.
 *
 * When the axis is too short to reach `stopB`, the axis endpoint is extended out to
 * it and `undrawnFrac` reports the fraction of the span still uncovered, so the
 * caller can lay a second gradient over the remainder. Which end moves depends on
 * `isFirstHalf`: the far end for the first half of a curve, the near end for the
 * second, since the gradient runs outwards from the midpoint in both cases.
 *
 * @param {boolean} isFirstHalf whether this covers the first half of the curve
 * @returns {{gradient: object, undrawnFrac: number}}
 */
export function buildTangentGradient(
  axisStartX,
  axisStartY,
  axisEndX,
  axisEndY,
  angle,
  stopAX,
  stopAY,
  isFirstHalf,
  stopBX,
  stopBY,
  divisor,
  colour,
  colour2,
  opacity
) {
  const axisStart = { x: axisStartX, y: axisStartY };
  const axisEnd = projectOntoRay(axisEndX, axisEndY, angle, axisStartX, axisStartY);
  const firstStop = projectOntoRay(stopAX, stopAY, angle, axisStartX, axisStartY);

  let secondStop;
  let undrawnFrac = 0;

  if (stopBX === stopAX && stopBY === stopAY) {
    // The two stops coincide, so the colour changes abruptly rather than fading.
    secondStop = firstStop;
  } else {
    const projected = projectOntoRay(stopBX, stopBY, angle, axisStartX, axisStartY);
    secondStop = {
      x: firstStop.x + (projected.x - firstStop.x) / divisor,
      y: firstStop.y + (projected.y - firstStop.y) / divisor,
    };

    const wanted = distance(secondStop, firstStop);
    // Mutated in place, which is how the axis gets extended.
    const movableEnd = isFirstHalf ? axisEnd : axisStart;
    const available = distance(movableEnd, firstStop);

    if (available < wanted) {
      movableEnd.x = secondStop.x;
      movableEnd.y = secondStop.y;
      undrawnFrac = (wanted - available) / wanted;
    }
  }

  // Recomputed after any extension above, so the fractions are against the final
  // axis rather than the original one.
  const axisLength = distance(axisEnd, axisStart);
  const firstOffset = distance(firstStop, axisStart) / axisLength;
  const secondOffset = distance(secondStop, axisStart) / axisLength;

  return {
    gradient: {
      type: 'gradient',
      direction: { start: axisStart, end: axisEnd },
      stops: [
        { ...toColorAndOpacity(isFirstHalf ? colour : colour2, opacity), offset: Math.min(1, firstOffset) },
        { ...toColorAndOpacity(isFirstHalf ? colour2 : colour, opacity), offset: Math.min(1, secondOffset) },
      ],
    },
    undrawnFrac,
  };
}

/**
 * Stroke styles for a two-colour Bezier link.
 *
 * `transition` is the fraction of the curve spent blending, centred on the
 * midpoint: the band runs from fraction `(1 - transition) / 2` to
 * `(1 + transition) / 2`.
 *
 * FOUR CORRUPTIONS FIXED (GAPS.md §2). Every reference to the `ys` array inside the
 * two fallback branches had been replaced by a string literal from the same
 * event-name list seen elsewhere in the bundle:
 *
 *   `Math.atan2(-NaN, t[6] - t[3])`        -> `ys[6] - ys[3]`
 *   `uf(t[3], "foreground", t[6], "expand", ...)` -> `ys[3]`, `ys[6]`
 *   `..., t[3], "foreground", ...`         -> `ys[3]` (twice, once per branch)
 *   `Math.atan2(-NaN, t[3] - t[0])`        -> `ys[3] - ys[0]`
 *
 * These are tightly constrained rather than guessed: `buildTangentGradient` takes
 * its coordinates as alternating x/y pairs, and in every corrupted slot the x
 * partner survives and names its index. A y coordinate at index k can only be
 * `ys[k]`. Likewise `Math.atan2` needs the y delta matching the surviving x delta.
 * Both fallbacks were dead — `atan2(-NaN, …)` is NaN, so the gradient axis had no
 * direction and the whole style came out unusable.
 *
 * @param {number[]} xs control-point x values, 4 or 7 of them
 * @param {number[]} ys control-point y values
 * @param {number} midpoint curve parameter of the colour change, 0..2
 * @returns {object[]} one or two stroke styles
 */
export function buildBezierGradients(xs, ys, midpoint, colour, colour2, opacity, transition) {
  const bandStartFraction = (1 - transition) / 2;
  const bandEndFraction = (1 + transition) / 2;
  const styles = [];

  const endParameter = xs.length === CUBIC_POINTS ? 1 : 2;
  /** Where the cubic containing the midpoint begins. */
  const midCubic = midpoint < 1 ? 0 : JOIN;

  // The gradient axis runs along the tangent at the midpoint.
  const tangentX = evaluateAcrossSplit(evaluateCubicDerivative, xs, midpoint);
  const tangentY = evaluateAcrossSplit(evaluateCubicDerivative, ys, midpoint);
  const tangentAngle = Math.atan2(tangentY, tangentX);

  const bandStartParam = remapThroughMidpoint(endParameter, midpoint, bandStartFraction);
  const bandStartX = evaluateAcrossSplit(evaluateCubic, xs, bandStartParam);
  const bandStartY = evaluateAcrossSplit(evaluateCubic, ys, bandStartParam);

  const bandEndParam = remapThroughMidpoint(endParameter, midpoint, bandEndFraction);
  const bandEndX = evaluateAcrossSplit(evaluateCubic, xs, bandEndParam);
  const bandEndY = evaluateAcrossSplit(evaluateCubic, ys, bandEndParam);

  const midX = evaluateAcrossSplit(evaluateCubic, xs, midpoint);
  const midY = evaluateAcrossSplit(evaluateCubic, ys, midpoint);

  const isSingleCubic = xs.length === CUBIC_POINTS;

  if (isSingleCubic || bandEndParam <= 1 || bandStartParam >= 1) {
    // The whole blend band sits inside one cubic, so one gradient covers it. The
    // solid pushes handle a band that starts or ends outside this cubic: that side
    // is a flat colour rather than part of the fade.
    if (bandStartParam >= 1) {
      styles.push({ type: 'solid', ...toColorAndOpacity(colour, opacity) });
    }

    styles.push(
      buildTangentGradient(
        xs[midCubic],
        ys[midCubic],
        xs[midCubic + JOIN],
        ys[midCubic + JOIN],
        tangentAngle,
        bandStartX,
        bandStartY,
        true,
        bandEndX,
        bandEndY,
        1,
        colour,
        colour2,
        opacity
      ).gradient
    );

    if (bandEndParam <= 1 && xs.length === SPLIT_POINTS) {
      styles.push({ type: 'solid', ...toColorAndOpacity(colour2, opacity) });
    }
  } else if (midpoint < 1) {
    // Midpoint in the first cubic, band spilling into the second. Only half the
    // band is available here, so the divisor of 0.5 doubles it — the band is
    // symmetric about the midpoint, so its far half mirrors its near half.
    const first = buildTangentGradient(
      xs[midCubic],
      ys[midCubic],
      xs[midCubic + JOIN],
      ys[midCubic + JOIN],
      tangentAngle,
      bandStartX,
      bandStartY,
      true,
      midX,
      midY,
      0.5,
      colour,
      colour2,
      opacity
    );
    styles.push(first.gradient);

    if (first.undrawnFrac) {
      // Cover the remainder along the second cubic's chord.
      const chordAngle = Math.atan2(ys[6] - ys[JOIN], xs[6] - xs[JOIN]);
      styles.push(
        buildTangentGradient(
          xs[JOIN],
          ys[JOIN],
          xs[6],
          ys[6],
          chordAngle,
          bandEndX,
          bandEndY,
          false,
          xs[JOIN],
          ys[JOIN],
          first.undrawnFrac,
          colour,
          colour2,
          opacity
        ).gradient
      );
    } else {
      styles.push({ type: 'solid', ...toColorAndOpacity(colour2, opacity) });
    }
  } else {
    // Mirror image: midpoint in the second cubic, band spilling back into the first.
    const second = buildTangentGradient(
      xs[midCubic],
      ys[midCubic],
      xs[midCubic + JOIN],
      ys[midCubic + JOIN],
      tangentAngle,
      bandEndX,
      bandEndY,
      false,
      midX,
      midY,
      0.5,
      colour,
      colour2,
      opacity
    );

    // The first half's style is pushed first, so the styles stay in curve order.
    if (second.undrawnFrac) {
      const chordAngle = Math.atan2(ys[JOIN] - ys[0], xs[JOIN] - xs[0]);
      styles.push(
        buildTangentGradient(
          xs[0],
          ys[0],
          xs[JOIN],
          ys[JOIN],
          chordAngle,
          bandStartX,
          bandStartY,
          true,
          xs[JOIN],
          ys[JOIN],
          second.undrawnFrac,
          colour,
          colour2,
          opacity
        ).gradient
      );
    } else {
      styles.push({ type: 'solid', ...toColorAndOpacity(colour, opacity) });
    }

    styles.push(second.gradient);
  }

  return styles;
}

/**
 * Converts a Bezier link into a draw command and hands it to `emit`.
 *
 * A split link is emitted as two segments rather than one seven-point curve,
 * because each half may carry its own stroke style. The second half's first control
 * point is pulled back half a pixel along the join tangent so the two halves
 * overlap — the same seam-hiding trick the arc renderer uses, for the same reason.
 *
 * @param {boolean} isShadow drawing the shadow pass rather than the stroke
 */
export function renderBezier(
  shape,
  viewport,
  isShadow,
  backgroundOpacity,
  glyphOpacity,
  emit,
  options,
  zoomScale,
  timeMs
) {
  const xs = shape.bezier.xs.map(viewport.x);
  const ys = shape.bezier.ys.map(viewport.y);
  const adaptiveStyling = options.zoom && options.zoom.adaptiveStyling;

  let strokeWidth = isShadow ? viewport.sw(shape.width) : viewport.w(shape.width);
  strokeWidth = Math.max(adaptiveStyling ? detailForScale(viewport.getZoomScale()) : 1, strokeWidth);

  if (options._rendering && options._rendering.canvasSkipItemsOutOfView) {
    // Cull against the control points' bounding box. A cubic is contained by its
    // control hull, so this never discards something visible.
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let at = 0; at < xs.length; at++) {
      minX = Math.min(minX, xs[at]);
      maxX = Math.max(maxX, xs[at]);
      minY = Math.min(minY, ys[at]);
      maxY = Math.max(maxY, ys[at]);
    }
    const offScreen =
      minX > viewport.scale(viewport.width()) ||
      maxX < 0 ||
      minY > viewport.scale(viewport.height()) ||
      maxY < 0;
    if (offScreen) return;
  }

  let styles;
  let dashing;

  if (isShadow) {
    const shadowColour = shape.colour && shape.shadowColour;
    if (!shadowColour) return;
    styles = [{ type: 'solid', ...toColorAndOpacity(shadowColour) }];
  } else {
    const combined = combinedOpacity(shape.itemPrimitives, backgroundOpacity, glyphOpacity);
    const opacity = combined === null ? 1 : combined;

    styles =
      shape.colour2 && shape.colour2 !== shape.colour
        ? buildBezierGradients(
            xs,
            ys,
            shape.bezier.midpoint,
            shape.colour,
            shape.colour2,
            opacity,
            options.linkStyle.transition
          )
        : [{ type: 'solid', ...toColorAndOpacity(shape.colour, opacity) }];

    dashing = resolveStrokePattern(
      shape.lineStyle,
      shape.flowVelocity,
      1,
      zoomScale,
      timeMs,
      NOMINAL_DASH_LENGTH,
      strokeWidth
    );
  }

  const firstSegment = {
    strokeStyle: styles[0],
    offset: 0,
    xs: xs.slice(0, CUBIC_POINTS),
    ys: ys.slice(0, CUBIC_POINTS),
  };

  let segments;
  if (xs.length < SPLIT_POINTS && ys.length < SPLIT_POINTS) {
    segments = [firstSegment];
  } else {
    // Nudge the second half backwards along the join tangent so the halves overlap.
    const joinTangent = normalizeVector(xs[4] - xs[JOIN], ys[4] - ys[JOIN]);
    const secondXs = xs.slice(JOIN, SPLIT_POINTS);
    const secondYs = ys.slice(JOIN, SPLIT_POINTS);
    secondXs[0] = xs[JOIN] - joinTangent[0] * SEAM_OVERLAP_PX;
    secondYs[0] = ys[JOIN] - joinTangent[1] * SEAM_OVERLAP_PX;

    // The dash phase for the second half is the first half's arc length, so the
    // pattern continues across the join. Measured only when actually dashing.
    // `FINE_QUADRATURE` reads indices 0..3, so this measures the first cubic.
    const dashPhase = dashing ? bezierLength(xs, ys, FINE_QUADRATURE) : -1;

    segments = [
      firstSegment,
      {
        xs: secondXs,
        ys: secondYs,
        offset: dashPhase,
        // A single style spans both halves, so the second carries none of its own.
        strokeStyle: styles.length === 1 ? undefined : styles[1],
      },
    ];
  }

  emit({ type: shape.type, strokeWidth, dashing, segments });
}
