/**
 * Circle and rounded-rectangle rendering.
 *
 * The interesting problem here is dashing a rounded rectangle. A dash pattern has
 * to be fitted to a known length, but a rounded rect is a mix of straight edges and
 * arcs, and a corner tight enough relative to the stroke width cannot be dashed
 * legibly at all. So the outline is decomposed into *runs*: stretches that can be
 * dashed as one continuous length, separated where a corner is too tight. Tight
 * corners are emitted as their own solid sub-paths, and each run is dashed
 * independently.
 *
 * Refactored from the minified bundle:
 *   mf -> buildRoundedRectPath   yf -> resolveBorderWidth
 *   bf -> resolveFillAndStroke   Af -> renderCircle
 *   ff/hf/gf/pf -> CORNER_DIRECTIONS
 */

import { combinedOpacity, toColorAndOpacity } from '../core/color.js';
import { solveDashPattern } from './dashPatterns.js';
import { transformPointByAnchor } from '../geometry/anchorTransforms.js';

const TWO_PI = 2 * Math.PI;

/**
 * Per-corner arrival and departure directions, as unit vectors from the corner
 * point, in traversal order: top-left, top-right, bottom-right, bottom-left.
 *
 * Each entry is `[inX, inY, outX, outY]`. At the top-left the path arrives from
 * below (up the left edge) and leaves rightward along the top, and so on clockwise.
 * Expressing corners this way means one routine handles all four.
 */
const CORNER_DIRECTIONS = [
  [0, 1, 1, 0],
  [-1, 0, 0, 1],
  [0, -1, -1, 0],
  [1, 0, 0, -1],
];

/**
 * Pixels of fill that must remain inside a circle before its border starts being
 * thinned.
 */
const BORDER_FADE_MARGIN = 4;

/** Thinnest a faded border may become before it is simply not drawn. */
const MIN_FADED_BORDER = 0.2;

/** Radius below which a circle is faded out instead of drawn at full strength. */
const TINY_CIRCLE_RADIUS = 2.5;
/** Radius at which that fade reaches zero. */
const VANISHING_CIRCLE_RADIUS = 1.5;

const distance = (ax, ay, bx, by) => Math.sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by));

/**
 * Decomposes a rounded rectangle into dashable runs and hands each to `emit`.
 *
 * A corner is "tight" when its radius is less than half the stroke width — at that
 * point the arc is shorter than the stroke is wide, so a dash placed on it would
 * read as a blob. Tight corners break the outline:
 *
 *   radius 0            a square corner. The adjoining edges are extended *past*
 *                       the corner by half the stroke width, which mitres it, and
 *                       the run is broken there. No separate piece is needed.
 *   0 < radius < sw/2   the corner is emitted as its own solid sub-path, built from
 *                       an explicit move-line-arc-line, and the run breaks around it.
 *   radius >= sw/2      a normal arc, appended to the current run.
 *
 * Runs that meet at the start point are rejoined at the end, so a rectangle broken
 * only at, say, the top-left still yields one continuous run rather than two that
 * happen to abut.
 *
 * @param {{x1: number, y1: number, x2: number, y2: number}} bounds
 * The emitted contract distinguishes solid pieces by the **absence** of `dashing`,
 * not by a flag — a run with no `dashing` key is to be stroked solid.
 *
 * @param {Function} emit receives `{segments, isClosed, dashing?}` per run
 * @param {number} strokeWidth
 * @param {number[]} [radii] per corner, in traversal order
 */
export function buildRoundedRectPath({ x1, x2, y1, y2 }, emit, strokeWidth, radii = [0, 0, 0, 0]) {
  const tightThreshold = strokeWidth / 2;

  /**
   * Builds one corner, returning where the path enters and leaves it.
   *
   * `leg` is how far from the corner point those two ends sit. It is negative for a
   * square corner, which pushes the ends outward so the straight edges overlap and
   * form a mitre rather than leaving a notch.
   */
  function buildCorner(cornerX, cornerY, radius, [inX, inY, outX, outY]) {
    let leg;
    const segments = [];

    if (radius === 0) {
      leg = -strokeWidth / 2;
    } else if (radius < tightThreshold) {
      // Overshoot well past the corner so the solid piece certainly covers the
      // stroke on both adjoining edges.
      leg = (3 * strokeWidth) / 2;
      segments.push(
        { type: 'M', x: cornerX + inX * leg, y: cornerY + inY * leg },
        { type: 'L', x: cornerX + inX * radius, y: cornerY + inY * radius },
        {
          type: 'A',
          x: cornerX + outX * radius,
          y: cornerY + outY * radius,
          radius,
          initialTangentTo: { x: cornerX, y: cornerY },
        },
        { type: 'L', x: cornerX + outX * leg, y: cornerY + outY * leg }
      );
    } else {
      leg = radius;
      segments.push({
        type: 'A',
        x: cornerX + outX * radius,
        y: cornerY + outY * radius,
        radius,
        initialTangentTo: { x: cornerX, y: cornerY },
      });
    }

    return {
      start: { x: cornerX + inX * leg, y: cornerY + inY * leg },
      end: { x: cornerX + outX * leg, y: cornerY + outY * leg },
      radius,
      segments,
    };
  }

  const topLeft = buildCorner(x1, y1, radii[0], CORNER_DIRECTIONS[0]);
  const topRight = buildCorner(x2, y1, radii[1], CORNER_DIRECTIONS[1]);
  const bottomRight = buildCorner(x2, y2, radii[2], CORNER_DIRECTIONS[2]);
  const bottomLeft = buildCorner(x1, y2, radii[3], CORNER_DIRECTIONS[3]);

  /** Completed runs, in traversal order. */
  const runs = [];
  let current = {
    isClosed: false,
    segments: [{ type: 'M', x: topLeft.start.x, y: topLeft.start.y }],
    length: 0,
  };
  let cursor = topLeft.start;

  /** Adds a corner, breaking the current run if the corner is too tight to dash. */
  function addCorner(corner) {
    const { segments, radius, end } = corner;

    if (radius < tightThreshold) {
      // A square corner (radius 0) needs no separate piece; a tight arc does.
      current.endOnGap = radius > 0;
      runs.push(current);
      if (radius > 0) {
        runs.push({ segments, length: -1, isClosed: false, isSolid: true });
      }
      current = {
        isClosed: false,
        segments: [{ type: 'M', ...end }],
        length: 0,
        startOnGap: radius > 0,
      };
    } else {
      current.segments.push(...segments);
      current.length += (radius * Math.PI) / 2;
    }

    cursor = end;
  }

  /** Adds a straight edge, accumulating its length for the dash solve. */
  function addEdgeTo({ x, y }) {
    current.segments.push({ type: 'L', x, y });
    current.length += distance(x, y, cursor.x, cursor.y);
    cursor = { x, y };
  }

  addCorner(topLeft);
  addEdgeTo(topRight.start);
  addCorner(topRight);
  addEdgeTo(bottomRight.start);
  addCorner(bottomRight);
  addEdgeTo(bottomLeft.start);
  addCorner(bottomLeft);
  addEdgeTo(topLeft.start);

  if (runs.length === 0) {
    // Nothing broke, so the outline is one closed loop.
    current.isClosed = true;
    runs.push(current);
  } else {
    // The trailing run and the first run are contiguous across the start point, so
    // splice the trailing segments in place of the first run's opening move.
    const first = runs[0];
    first.segments.splice(0, 1, ...current.segments);
    first.length += current.length;
    first.startOnGap = current.startOnGap;
  }

  runs.forEach(run => {
    if (run.isSolid) {
      emit({ segments: run.segments, isClosed: run.isClosed });
      return;
    }

    // A run whose ends abut a gap or close on itself needs no dash at that end.
    // `solveDashPattern` uses the two flags only to count end dashes, so their
    // order does not matter.
    const solved =
      solveDashPattern(
        run.length,
        strokeWidth,
        'dashed',
        run.isClosed || run.endOnGap,
        run.startOnGap
      ) ?? {};
    // Falling back to one dash the length of the run draws it solid, which is the
    // right answer when no pattern fits.
    const { dash = run.length, gap = 0 } = solved;
    // Starting on a gap means shifting the pattern by a whole dash.
    const dashOffset = run.startOnGap ? dash : 0;

    emit({
      segments: run.segments,
      isClosed: run.isClosed,
      dashing: { dash, gap, dashOffset },
    });
  });
}

/**
 * Border width for a circle, in view pixels.
 *
 * A border thick enough to leave less than a few pixels of fill would swallow the
 * shape, so past that point it is thinned in proportion to the fill remaining. This
 * lets a heavily-bordered node shrink gracefully under zoom instead of turning into
 * a solid disc.
 *
 * @returns {number} -1 when no border should be drawn
 */
export function resolveBorderWidth(radius, borderWidth, isShadow) {
  // A shadow is drawn behind the shape, so it does not need this correction.
  if (isShadow) return borderWidth >= 0 ? Math.max(1, borderWidth) : -1;

  if (borderWidth <= 0) return -1;

  const fillRemaining = radius - borderWidth;
  if (fillRemaining < BORDER_FADE_MARGIN) {
    return Math.max(MIN_FADED_BORDER, borderWidth * (fillRemaining / BORDER_FADE_MARGIN));
  }

  return Math.max(1, borderWidth);
}

/**
 * Fill and stroke styles for a shape, or null when there is nothing to draw.
 *
 * @param {number} borderWidth already resolved; <= 0 means no border
 * @param {number} [opacityScale] extra multiplier, used to fade very small shapes.
 *   Exactly 0 means nothing is drawn at all.
 * @returns {{fill: object|undefined, stroke: object|undefined}|null}
 */
export function resolveFillAndStroke(
  shape,
  borderWidth,
  isShadow,
  backgroundOpacity,
  glyphOpacity,
  opacityScale = 1
) {
  const hasFill = !!(shape.isFilled && shape.fillColour);
  const hasBorder = !!(borderWidth > 0 && shape.borderColour);
  if (!hasFill && !hasBorder) return null;

  let fill;
  let stroke;

  if (isShadow) {
    if (!shape.shadowColour) return null;
    if (hasFill) fill = toColorAndOpacity(shape.shadowColour);
    if (hasBorder) stroke = { ...toColorAndOpacity(shape.shadowColour), width: borderWidth };
  } else {
    if (opacityScale === 0) return null;
    const combined = combinedOpacity(shape.itemPrimitives, backgroundOpacity, glyphOpacity);
    const opacity = (combined === null ? 1 : combined) * opacityScale;
    if (hasFill) fill = toColorAndOpacity(shape.fillColour, opacity);
    if (hasBorder) stroke = { ...toColorAndOpacity(shape.borderColour, opacity), width: borderWidth };
  }

  return { fill, stroke };
}

/** Reused per frame; consumed immediately, so sharing is safe. */
const circleScratch = new Float32Array(3);

/**
 * Converts a circle into a draw command and hands it to `emit`.
 *
 * Very small circles are faded out rather than drawn at full strength, when
 * adaptive styling is on. Below about 1.5px a circle covers less than a pixel and
 * drawing it solid makes dense graphs look like noise, so its opacity is ramped to
 * zero instead — at which point `resolveFillAndStroke` declines it entirely.
 *
 * `zoomScale` and `timeMs` are accepted but unused: circles have no flow animation.
 * They are kept so every shape renderer shares one signature.
 *
 * @param {boolean} skipAdaptive bypass the small-circle fade
 */
export function renderCircle(
  shape,
  viewport,
  isShadow,
  backgroundOpacity,
  glyphOpacity,
  emit,
  options,
  zoomScale,
  timeMs,
  skipAdaptive
) {
  transformPointByAnchor(circleScratch, shape.x, shape.y, shape.itemPrimitives, shape.anchorIndex);

  const cull = options._rendering && options._rendering.canvasSkipItemsOutOfView;
  const centreX = viewport.x(circleScratch[0]);
  const centreY = viewport.y(circleScratch[1]);
  const radius = viewport.worldToViewDistance(shape.r);

  if (cull) {
    const offScreen =
      centreX + radius < 0 ||
      centreX - radius > viewport.scale(viewport.width()) ||
      centreY + radius < 0 ||
      centreY - radius > viewport.scale(viewport.height());
    if (offScreen) return;
  }

  let borderWidth = isShadow ? viewport.sw(shape.borderWidth) : viewport.w(shape.borderWidth);
  borderWidth = shape.noMinBorderWidth
    ? Math.max(1, borderWidth)
    : resolveBorderWidth(radius, borderWidth, isShadow);

  const adaptiveStyling = options.zoom && options.zoom.adaptiveStyling;
  const fadeTinyCircle =
    !skipAdaptive && adaptiveStyling && borderWidth > 0 && radius <= TINY_CIRCLE_RADIUS;
  // Left undefined when no fade applies, so the default of 1 is used downstream.
  const opacityScale = fadeTinyCircle
    ? Math.max(0, radius - VANISHING_CIRCLE_RADIUS) / 2
    : undefined;

  const isPatterned =
    shape.borderStyle !== 'solid' && shape.borderStyle !== 'flow' && shape.borderColour !== undefined;
  const dashing =
    !isShadow && borderWidth >= 0 && isPatterned
      ? // The circumference is the length a pattern must be fitted to, and a circle
        // closes on itself so it needs no dash at the seam.
        solveDashPattern(TWO_PI * radius, borderWidth, shape.borderStyle, true)
      : undefined;

  const style = resolveFillAndStroke(
    shape,
    borderWidth,
    isShadow,
    backgroundOpacity,
    glyphOpacity,
    opacityScale
  );

  if (!style) return;

  emit({ type: shape.type, x: centreX, y: centreY, r: radius, ...style, dashing });
}
