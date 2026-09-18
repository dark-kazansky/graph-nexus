/**
 * Drawing a smooth-area primitive onto a canvas.
 *
 * A "smooth area" is a filled outline built from move and line commands — used for the area under a
 * time-bar series. It has no SVG equivalent, which is why the SVG exporter maps this primitive to a no-op.
 *
 * Artifact provenance: `$v` -> `drawSmoothArea` (16537-16555).
 */

import { fade } from '../core/color.js';
import { PathCommand } from '../core/constants.js';

/**
 * Traces the primitive's segments and paints them.
 *
 * Note the paint order: **stroke first, then fill**. That is deliberate and not interchangeable — a canvas
 * stroke straddles the path, half inside and half out, so filling afterwards covers the inner half and leaves
 * a stroke of half the nominal width sitting outside the shape. Filling first would leave the full stroke
 * visible over the fill's edge. The artifact's order is preserved.
 *
 * Unrecognised segment types are skipped rather than throwing, which matters because the segment list is
 * built from user data.
 *
 * @param {CanvasRenderingContext2D} context
 * @param {object} primitive `{segments, closed, stroke, fill}`
 */
export function drawSmoothArea(context, primitive) {
  context.beginPath();

  primitive.segments.forEach(segment => {
    switch (segment.type) {
      case PathCommand.MoveTo:
        context.moveTo(segment.value[0], segment.value[1]);
        break;
      case PathCommand.LineTo:
        context.lineTo(segment.value[0], segment.value[1]);
        break;
      default:
        break;
    }
  });

  if (primitive.closed) context.closePath();

  const { width, colour, opacity } = primitive.stroke;
  context.strokeStyle = fade(colour, opacity);
  context.lineWidth = width;

  if (primitive.fill) {
    context.fillStyle = fade(primitive.fill.colour, primitive.fill.opacity);
  }

  context.stroke();
  if (primitive.fill) context.fill();
}
