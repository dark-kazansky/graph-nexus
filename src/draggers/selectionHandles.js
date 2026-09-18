/**
 * The eight resize handles drawn around a selected item.
 *
 * Corners are drawn as circles and edge midpoints as squares, which gives the two kinds
 * different affordances at a glance: a corner resizes both axes, an edge only one.
 *
 * Each handle is emitted as an ordinary primitive with its own id, so the existing hit
 * testing picks it up with no special cases — and the id doubles as the CSS cursor name,
 * which is why they read `nw-resize`, `n-resize` and so on.
 *
 * Refactored from the minified bundle:
 *   yh -> drawResizeHandles   xh -> drawSquareHandle   vh -> drawCircleHandle
 *   Ah -> drawHandlesForPrimitive
 */

import { NAMED_COLORS } from '../core/color.js';
import { primitiveBounds } from '../render/primitiveBounds.js';

/** Handle half-extent, before scaling. */
const HANDLE_HALF_SIZE = 4;

/** Handle outline width. */
const HANDLE_BORDER_WIDTH = 1;

/** Suffix that turns a compass direction into a CSS resize cursor. */
const CURSOR_SUFFIX = '-resize';

/**
 * Outline colour for a handle.
 *
 * White, so a handle stays visible against a dark node or a dark background — except when
 * the handle itself is transparent, in which case an outline would give away an invisible
 * handle's position.
 */
function outlineColourFor(fillColour) {
  const isTransparent = fillColour === 'transparent' || fillColour === NAMED_COLORS.transparent;
  return isTransparent ? NAMED_COLORS.transparent : NAMED_COLORS.white;
}

/**
 * A square handle, used at edge midpoints.
 *
 * @param {object} sink receives primitives; `rect` and `circle` are the only methods used
 * @param {number} halfSize half the handle's extent, in view pixels
 */
export function drawSquareHandle(sink, viewport, point, halfSize, borderWidth, id, fillColour) {
  const x = viewport.x(point.x);
  const y = viewport.y(point.y);
  sink.rect(
    x - halfSize,
    y - halfSize,
    x + halfSize,
    y + halfSize,
    fillColour,
    borderWidth,
    outlineColourFor(fillColour),
    true,
    id,
    -1
  );
}

/**
 * A circular handle, used at corners.
 *
 * The radius is one pixel larger than the square handles' half-size: a circle inscribed in
 * a square reads as smaller than it, so matching the numbers exactly would make the
 * corners look undersized next to the edges.
 */
export function drawCircleHandle(sink, viewport, point, halfSize, borderWidth, id, fillColour) {
  sink.circle(
    viewport.x(point.x),
    viewport.y(point.y),
    halfSize + 1,
    fillColour,
    borderWidth,
    outlineColourFor(fillColour),
    true,
    id,
    -1,
    undefined,
    false
  );
}

/**
 * Draws all eight handles around a bounding box.
 *
 * Emitted clockwise from the top-left. Midpoints are computed with `Math.floor`, so a box
 * of odd width puts its midpoint handle half a pixel left of true centre rather than
 * landing on a fractional coordinate and blurring.
 *
 * @param {{x1, y1, x2, y2}} bounds in world coordinates
 * @param {number} scale handle size multiplier
 * @param {string} idPrefix item id the handles belong to
 * @param {string} idSeparator joined to `idPrefix` ahead of the direction, forming a sub-id
 */
export function drawResizeHandles(sink, viewport, bounds, scale, idPrefix, fillColour, idSeparator) {
  const halfWidth = Math.floor((bounds.x2 - bounds.x1) / 2);
  const halfHeight = Math.floor((bounds.y2 - bounds.y1) / 2);
  const halfSize = Math.floor(HANDLE_HALF_SIZE * scale);
  const prefix = idPrefix + idSeparator;

  const corner = (point, direction) =>
    drawCircleHandle(
      sink,
      viewport,
      point,
      halfSize,
      HANDLE_BORDER_WIDTH,
      `${prefix}${direction}${CURSOR_SUFFIX}`,
      fillColour
    );
  const edge = (point, direction) =>
    drawSquareHandle(
      sink,
      viewport,
      point,
      halfSize,
      HANDLE_BORDER_WIDTH,
      `${prefix}${direction}${CURSOR_SUFFIX}`,
      fillColour
    );

  corner({ x: bounds.x1, y: bounds.y1 }, 'nw');
  edge({ x: bounds.x1 + halfWidth, y: bounds.y1 }, 'n');
  corner({ x: bounds.x2, y: bounds.y1 }, 'ne');
  edge({ x: bounds.x2, y: bounds.y1 + halfHeight }, 'e');
  corner({ x: bounds.x2, y: bounds.y2 }, 'se');
  edge({ x: bounds.x2 - halfWidth, y: bounds.y2 }, 's');
  corner({ x: bounds.x1, y: bounds.y2 }, 'sw');
  edge({ x: bounds.x1, y: bounds.y2 - halfHeight }, 'w');
}

/** Draws handles around a primitive, using its own bounds. */
export function drawHandlesForPrimitive(
  sink,
  viewport,
  shape,
  scale,
  idPrefix,
  fillColour,
  idSeparator
) {
  drawResizeHandles(
    sink,
    viewport,
    primitiveBounds(shape),
    scale,
    idPrefix,
    fillColour,
    idSeparator
  );
}
