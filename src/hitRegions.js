/**
 * Decomposing a rounded rectangle into simple regions for hit testing.
 *
 * Testing a point against a rounded rectangle directly means special-casing the corners. Instead
 * the shape is expressed as a **union of overlapping simple regions** — four rectangles and up to
 * four circles — so a hit test becomes "is the point inside any of these", with no corner logic
 * at all.
 *
 * Refactored from the minified bundle: `Ng` -> roundedRectRegions.
 */

/**
 * The regions whose union is the given rounded rectangle.
 *
 * The four rectangles are arranged as two overlapping pairs rather than a grid:
 *
 *   left and right halves   full height, inset at top and bottom by the radii on that side
 *   top and bottom halves   full width, inset at left and right by the radii on that edge
 *
 * Their union covers everything except the four corner arcs, and a circle at each corner's centre
 * fills those in. Overlap between regions is harmless, since membership is a logical OR.
 *
 * A rectangle with no radii needs no decomposition and is returned as itself.
 *
 * Rectangles carry `x1/y1/x2/y2` and circles carry `cx/cy/r`, so a caller can tell them apart
 * without a type tag.
 *
 * @param {number[]} [radii] top-left, top-right, bottom-right, bottom-left
 * @returns {Array<object>} rectangles first, then any corner circles
 */
export function roundedRectRegions(x1, y1, x2, y2, [topLeft, topRight, bottomRight, bottomLeft] = [0, 0, 0, 0]) {
  if (topLeft === 0 && topRight === 0 && bottomRight === 0 && bottomLeft === 0) {
    return [{ x1, y1, x2, y2 }];
  }

  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;

  const regions = [
    // Left half: shortened by the radii of the two corners down its own edge.
    { x1, x2: midX, y1: y1 + topLeft, y2: y2 - bottomLeft },
    { x1: midX, x2, y1: y1 + topRight, y2: y2 - bottomRight },
    // Top half: narrowed by the radii of the two corners along its own edge.
    { x1: x1 + topLeft, x2: x2 - topRight, y1, y2: midY },
    { x1: x1 + bottomLeft, x2: x2 - bottomRight, y1: midY, y2 },
  ];

  // One circle per rounded corner, centred where the arc's centre is.
  if (topLeft > 0) regions.push({ cx: x1 + topLeft, cy: y1 + topLeft, r: topLeft });
  if (topRight > 0) regions.push({ cx: x2 - topRight, cy: y1 + topRight, r: topRight });
  if (bottomRight > 0) regions.push({ cx: x2 - bottomRight, cy: y2 - bottomRight, r: bottomRight });
  if (bottomLeft > 0) regions.push({ cx: x1 + bottomLeft, cy: y2 - bottomLeft, r: bottomLeft });

  return regions;
}
