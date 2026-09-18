/**
 * SVG path-data builders, used by the SVG and PDF exporters.
 *
 * The exporters cannot draw — they emit path strings — so every shape the canvas renderer produces with
 * primitives has to be expressed here as an SVG `d` attribute.
 *
 * Artifact provenance (16168-16190):
 *
 *   `Kv` -> `arcPath`   `Hv` -> `roundedRectanglePath`   `Qv` -> `pathFromPoints`
 */

/**
 * The `d` attribute for a circular arc.
 *
 * Angles are in radians, measured the same way `Math.cos`/`Math.sin` measure them, so 0 is to the right
 * and angles increase clockwise in SVG's y-down coordinate system.
 *
 * The **large-arc flag** is the only real decision here. An arc between two points has two possible
 * paths — the short way and the long way — and SVG picks between them with this flag rather than from
 * the angles, which it never sees. A sweep of at most half a turn is the short way.
 *
 * The sweep flag is fixed at `1`, so arcs are always drawn in the direction of increasing angle. A
 * caller wanting the other direction swaps the endpoints.
 *
 * @param {number} centreX
 * @param {number} centreY
 * @param {number} radius
 * @param {number} startAngle radians
 * @param {number} endAngle radians
 * @returns {string} SVG path data
 */
export function arcPath(centreX, centreY, radius, startAngle, endAngle) {
  const pointAt = angle => ({
    x: centreX + radius * Math.cos(angle),
    y: centreY + radius * Math.sin(angle),
  });

  const start = pointAt(startAngle);
  const end = pointAt(endAngle);
  const largeArcFlag = endAngle - startAngle <= Math.PI ? '0' : '1';

  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArcFlag} 1 ${end.x} ${end.y}`;
}

/**
 * The `d` attribute for a rectangle with independently rounded corners.
 *
 * Traced clockwise from just right of the top-left corner: along the top, round the top-right, down the
 * right side, and so on back to the start. Each corner is a quarter-circle arc of its own radius, which
 * is why the four are separate rather than one value — a node can be rounded on one side only.
 *
 * **Corner order is `[topLeft, topRight, bottomRight, bottomLeft]`**, matching the CSS convention. Worth
 * stating because the artifact destructures them as `[i, r, s, a]` with nothing to indicate which is
 * which; the order is recovered from where each is used along the trace.
 *
 * The result is assembled with newlines and then joined with spaces — the artifact builds it as a
 * template literal for legibility and flattens it, and path data is whitespace-insensitive.
 *
 * @param {number} left
 * @param {number} right
 * @param {number} top
 * @param {number} bottom
 * @param {[number, number, number, number]} corners `[topLeft, topRight, bottomRight, bottomLeft]`
 * @returns {string} SVG path data
 */
export function roundedRectanglePath(left, right, top, bottom, [topLeft, topRight, bottomRight, bottomLeft]) {
  return [
    `M ${left + topLeft} ${top}`,
    `H ${right - topRight}`,
    `A ${topRight} ${topRight} 0 0 1 ${right} ${top + topRight}`,
    `V ${bottom - bottomRight}`,
    `A ${bottomRight} ${bottomRight} 0 0 1 ${right - bottomRight} ${bottom}`,
    `H ${left + bottomLeft}`,
    `A ${bottomLeft} ${bottomLeft} 0 0 1 ${left} ${bottom - bottomLeft}`,
    `V ${top + topLeft}`,
    `A ${topLeft} ${topLeft} 0 0 1 ${left + topLeft} ${top}`,
    'Z',
  ].join(' ');
}

/**
 * The `d` attribute for a sequence of points.
 *
 * Each point carries its own command `type` — `'M'` to move, `'L'` to line, `'A'` for an arc — so a
 * caller can build a mixed path in one pass.
 *
 * Arcs are **circular only**: both SVG radii are set from the single `radius`, and the flags are fixed
 * at `0 0 1` (small arc, positive sweep). A point of type `'A'` with no radius degenerates to radius
 * zero, which SVG treats as a straight line — so a malformed arc silently becomes a line rather than
 * breaking the path.
 *
 * @param {Array<{type: string, x: number, y: number, radius?: number}>} points
 * @param {boolean} [close] append `Z`
 * @returns {string} SVG path data
 */
export function pathFromPoints(points, close) {
  const parts = [];

  points.forEach(point => {
    if (point.type === 'A') {
      const radius = point.radius || 0;
      parts.push('A', radius, radius, 0, 0, 1, point.x, point.y);
    } else {
      parts.push(point.type, point.x, point.y);
    }
  });

  if (close) parts.push('Z');

  return parts.join(' ');
}
