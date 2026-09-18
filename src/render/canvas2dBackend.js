/**
 * The canvas 2D backend: turns draw commands into `CanvasRenderingContext2D` calls.
 *
 * Everything above this layer produces plain command objects. This is the only place
 * that touches a context, which is what allows the same commands to be replayed to a
 * WebGL backend or an SVG exporter.
 *
 * Refactored from the minified bundle:
 *   zf -> applyDash        Vf -> resetDash          Xf -> resolveStyle
 *   Wf -> createGradient   Nf -> addGradientStop
 *   Uf -> strokeArc        jf -> strokeBezier       Jf -> strokeLine
 *   _f -> strokePath       Hf -> drawCircle         Qf -> drawImage
 *   qf -> beginRotation    th -> drawRect           eh -> drawRoundedRect
 *   nh -> drawText         ih -> drawTriangle
 */

import { NAMED_COLORS, fade } from '../core/color.js';
import { applyFont } from '../chart/textMeasurement.js';

const TWO_PI = 2 * Math.PI;

/**
 * A triangle narrower or shorter than this is not drawn.
 *
 * Sub-pixel arrowheads render as a smudge rather than a shape, and there are a great
 * many of them, so skipping is both cheaper and cleaner.
 */
const MIN_TRIANGLE_EXTENT = 1;

/**
 * Whether `resetDash` does anything.
 *
 * PRESERVED, AND DEAD (GAPS.md §2). The artifact wraps the whole body in `if (0)`. The
 * body is a complete and obviously-correct dash reset, and it is called after every
 * dashed draw, so the *intent* is unambiguous — but the guard is not. `if (0)` is almost
 * certainly a runtime capability check (most plausibly the `setLineDash` probe) that a
 * build-time constant-folding pass evaluated outside a browser and collapsed to false.
 *
 * Consequence: dash state is never cleared, so a dashed draw leaks its pattern and its
 * round `lineCap` onto whatever is drawn next.
 *
 * Left disabled because guessing the original condition would change rendering on a
 * guess. Flip this to `true` to restore the evident intent.
 */
const DASH_RESET_ENABLED = false;

/** Reused so applying a dash does not allocate per draw. */
const dashPattern = [0, 0];
const noDash = [];

/**
 * Applies a dash pattern to the context.
 *
 * A dot — a dash of 1px or less — gets round caps so it renders as a circle rather than
 * a tiny square. Anything longer gets butt caps, so the dash length is exactly what was
 * solved for rather than being extended by half a cap at each end.
 */
export function applyDash(context, dashing) {
  context.lineCap = dashing.dash > 1 ? 'butt' : 'round';
  dashPattern[0] = dashing.dash;
  dashPattern[1] = dashing.gap;
  context.setLineDash(dashPattern);
}

/** Clears the dash pattern and cap. Currently a no-op — see `DASH_RESET_ENABLED`. */
export function resetDash(context) {
  if (DASH_RESET_ENABLED) {
    dashPattern[0] = 0;
    context.setLineDash(noDash);
    context.lineCap = 'butt';
    context.lineDashOffset = 0;
  }
}

export function addGradientStop(gradient, stop) {
  gradient.addColorStop(stop.offset, fade(stop.colour, stop.opacity));
}

export function createGradient(context, style) {
  const gradient = context.createLinearGradient(
    style.direction.start.x,
    style.direction.start.y,
    style.direction.end.x,
    style.direction.end.y
  );
  for (let at = 0; at < style.stops.length; at++) addGradientStop(gradient, style.stops[at]);
  return gradient;
}

/** A style as the context wants it: a `CanvasGradient` or a colour string. */
export function resolveStyle(context, style) {
  return style.type === 'gradient' ? createGradient(context, style) : fade(style.colour, style.opacity);
}

/**
 * Strokes a multi-segment arc.
 *
 * Each segment carries its own style and its own distance along the arc, so the dash
 * offset is advanced per segment. That is what keeps a dash pattern continuous across
 * the sub-arcs a two-colour arc is decomposed into.
 */
export function strokeArc(context, command) {
  const { dashing, strokeWidth, x, y, r, segments } = command;

  let baseOffset = 0;
  if (dashing) {
    applyDash(context, dashing);
    baseOffset = dashing.dashOffset || 0;
  }
  context.lineWidth = strokeWidth;

  segments.forEach(segment => {
    if (dashing) context.lineDashOffset = segment.offset + baseOffset;
    context.beginPath();
    context.strokeStyle = resolveStyle(context, segment.strokeStyle);
    context.arc(x, y, r, segment.startAngle, segment.endAngle, false);
    context.stroke();
  });

  if (dashing) resetDash(context);
}

/**
 * Strokes a Bezier curve, possibly in two halves.
 *
 * A segment *with* a style opens a new sub-path; one *without* continues the current
 * path. That is how a single style spanning both halves of a split curve is drawn as one
 * continuous stroke, while two different styles become two strokes.
 */
export function strokeBezier(context, command) {
  const { dashing, strokeWidth, segments } = command;

  let baseOffset = 0;
  if (dashing) {
    applyDash(context, dashing);
    baseOffset = dashing.dashOffset || 0;
    context.lineDashOffset = dashing.dashOffset || 0;
  }
  context.lineWidth = strokeWidth;
  context.beginPath();

  segments.forEach((segment, index) => {
    const { strokeStyle, offset, xs, ys } = segment;
    if (strokeStyle) {
      if (index > 0) {
        // Close off the previous style's stroke before switching.
        context.stroke();
        context.closePath();
        if (dashing) context.lineDashOffset = offset + baseOffset;
        context.beginPath();
      }
      context.strokeStyle = resolveStyle(context, strokeStyle);
      context.moveTo(xs[0], ys[0]);
    }
    context.bezierCurveTo(xs[1], ys[1], xs[2], ys[2], xs[3], ys[3]);
  });

  context.stroke();
  context.closePath();
  if (dashing) resetDash(context);
}

export function strokeLine(context, command) {
  const { dashing, strokeWidth, strokeStyle, start, end } = command;

  if (dashing) {
    applyDash(context, dashing);
    context.lineDashOffset = dashing.dashOffset || 0;
  }
  context.lineWidth = strokeWidth;
  context.beginPath();
  context.strokeStyle = resolveStyle(context, strokeStyle);
  context.moveTo(start.x, start.y);
  context.lineTo(end.x, end.y);
  context.stroke();
  context.closePath();
  if (dashing) resetDash(context);
}

/**
 * Strokes an explicit path of move / line / arc commands.
 *
 * `arcTo` takes the corner point as its control point and a radius, which is exactly the
 * form the rounded-rect path builder emits.
 */
export function strokePath(context, command) {
  const { dashing, stroke, segments, isClosed } = command;

  if (dashing) {
    applyDash(context, dashing);
    context.lineDashOffset = dashing.dashOffset || 0;
  }
  context.lineWidth = stroke.width;
  context.strokeStyle = fade(stroke.colour, stroke.opacity);
  context.beginPath();

  segments.forEach(segment => {
    if (segment.type === 'M') {
      context.moveTo(segment.x, segment.y);
    } else if (segment.type === 'L') {
      context.lineTo(segment.x, segment.y);
    } else if (segment.type === 'A') {
      context.arcTo(
        segment.initialTangentTo.x,
        segment.initialTangentTo.y,
        segment.x,
        segment.y,
        segment.radius || 0
      );
    }
  });

  if (isClosed) context.closePath();
  context.stroke();
  if (dashing) resetDash(context);
}

export function drawCircle(context, command) {
  const { fill, stroke, dashing, x, y, r } = command;

  // Set even when there is no fill, so a stale style cannot leak in.
  context.fillStyle = fill ? fade(fill.colour, fill.opacity) : NAMED_COLORS.transparent;

  const hasStroke = stroke && stroke.width > 0;
  if (hasStroke) {
    if (dashing) applyDash(context, dashing);
    context.lineWidth = stroke.width;
    context.strokeStyle = fade(stroke.colour, stroke.opacity);
  }

  context.beginPath();
  context.arc(x, y, r, 0, TWO_PI, false);
  context.closePath();

  if (fill) context.fill();
  if (hasStroke) {
    context.stroke();
    if (dashing) resetDash(context);
  }
}

/**
 * Draws an image.
 *
 * `globalAlpha` is saved and restored rather than reset to 1, because the caller may
 * already have set an alpha for the whole layer.
 *
 * @param {{getHTMLElement: Function}} imageStore resolves a URL to a loaded element
 */
export function drawImage(context, command, imageStore) {
  const { src, specifier, rotation, x1, y1, x2, y2, alpha } = command;

  const element = src.type === 'url' ? imageStore.getHTMLElement(src.url, specifier) : src.el;
  // Not loaded yet. A later frame will draw it.
  if (!element) return;

  const previousAlpha = context.globalAlpha;
  context.globalAlpha = alpha;

  if (rotation) {
    context.save();
    context.translate(rotation.origin.x, rotation.origin.y);
    context.rotate(rotation.angle);
  }

  context.imageSmoothingQuality = 'high';
  context.drawImage(element, x1, y1, x2 - x1, y2 - y1);

  if (rotation) context.restore();
  context.globalAlpha = previousAlpha;
}

/**
 * Applies a command's rotation to the context, if it has one, and returns its bounds.
 *
 * The matching `restore` is the caller's responsibility — `drawRect` and
 * `drawRoundedRect` each do it on their own exit path.
 */
export function beginRotation(context, command) {
  const { x1, y1, x2, y2, rotation } = command;
  if (rotation) {
    context.save();
    context.translate(rotation.origin.x, rotation.origin.y);
    context.rotate(rotation.angle);
  }
  return { x1, y1, x2, y2 };
}

/**
 * Draws a rectangle, routing to the rounded variant when any corner has a radius.
 *
 * CORRUPTION FIXED (GAPS.md §2). The artifact tested
 * `e.cornerRadii.some(t => e > 0)` — the callback's parameter is `t`, but the body
 * compares `e`, the command object, to zero. That is `false` for any object, so **no
 * rectangle was ever drawn rounded** and `drawRoundedRect` was unreachable dead code.
 *
 * A `some` callback's parameter is the element, and the only meaningful test is whether
 * that radius is positive. This is the same callback-parameter-shadowing family as the
 * dead WebGL blocklist; `npm run audit:substitutions` lists eleven instances.
 */
export function drawRect(context, command) {
  const { x1, y1, x2, y2 } = beginRotation(context, command);
  const { stroke, rotation, fill } = command;

  let fillStyle;
  if (fill) fillStyle = resolveStyle(context, fill);

  const isRounded = command.cornerRadii !== undefined && command.cornerRadii.some(r => r > 0);
  if (isRounded) {
    drawRoundedRect(context, command, fillStyle, { x1, y1, x2, y2 });
    return;
  }

  if (fillStyle) {
    context.fillStyle = fillStyle;
    context.fillRect(x1, y1, x2 - x1, y2 - y1);
  }
  if (stroke && stroke.width >= 0) {
    context.lineWidth = stroke.width;
    context.strokeStyle = fade(stroke.colour, stroke.opacity);
    context.strokeRect(x1, y1, x2 - x1, y2 - y1);
  }
  if (rotation) context.restore();
}

/**
 * Draws a rectangle with per-corner radii, clockwise from the top-left.
 *
 * Radii are ordered top-left, top-right, bottom-right, bottom-left, matching the corner
 * order used when the path was solved.
 */
export function drawRoundedRect(context, command, fillStyle, bounds) {
  const { x1, y1, x2, y2 } = bounds;
  const { cornerRadii, stroke, rotation } = command;

  context.beginPath();
  context.moveTo(x1 + cornerRadii[0], y1);
  context.arcTo(x2, y1, x2, y1 + cornerRadii[1], cornerRadii[1]);
  context.arcTo(x2, y2, x2 - cornerRadii[2], y2, cornerRadii[2]);
  context.arcTo(x1, y2, x1, y2 - cornerRadii[3], cornerRadii[3]);
  context.arcTo(x1, y1, x1 + cornerRadii[0], y1, cornerRadii[0]);
  context.closePath();

  if (fillStyle) {
    context.fillStyle = fillStyle;
    context.fill();
  }
  if (stroke && stroke.width >= 0) {
    // Floored at 1: a sub-pixel stroke on a curve antialiases away to nothing.
    context.lineWidth = Math.max(1, stroke.width);
    context.strokeStyle = fade(stroke.colour, stroke.opacity);
    context.stroke();
  }

  if (rotation) context.restore();
}

export function drawText(context, command) {
  const { x, y, size, isBold, fontFamily, colour, textAlign, rotation } = command;

  applyFont(context, size, isBold, fontFamily);
  context.fillStyle = fade(colour.colour, colour.opacity);
  context.textAlign = textAlign;

  if (rotation) {
    context.save();
    context.translate(rotation.origin.x, rotation.origin.y);
    context.rotate(rotation.angle);
  }

  // Middle baseline so a label centres on its anchor regardless of font metrics.
  context.textBaseline = 'middle';
  context.fillText(command.text, x, y);

  if (rotation) context.restore();
}

export function drawTriangle(context, command) {
  const { x1, x2, x3, y1, y2, y3, rotation, fill, stroke } = command;

  if (rotation) {
    context.save();
    context.translate(rotation.origin.x, rotation.origin.y);
    context.rotate(rotation.angle);
  }

  const bigEnough =
    Math.abs(x2 - x1) > MIN_TRIANGLE_EXTENT || Math.abs(y2 - y1) > MIN_TRIANGLE_EXTENT;

  if (bigEnough) {
    context.beginPath();
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
    context.lineTo(x3, y3);
    // Back to the start explicitly as well as closing, so the join at the first vertex
    // is mitred like the other two.
    context.lineTo(x1, y1);
    context.closePath();

    if (fill) {
      context.fillStyle = fade(fill.colour, fill.opacity);
      context.fill();
    }
    if (stroke && stroke.colour && stroke.width >= 0) {
      context.lineWidth = Math.max(1, stroke.width);
      context.strokeStyle = fade(stroke.colour, stroke.opacity);
      context.stroke();
    }
  }

  if (rotation) context.restore();
}
