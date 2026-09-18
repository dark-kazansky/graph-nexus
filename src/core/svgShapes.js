/**
 * Emitting chart primitives as SVG elements.
 *
 * One function per primitive kind. Each builds an element and appends it to a parent, so the exporter walks
 * the chart once and each primitive writes itself.
 *
 * The attribute helpers below exist because SVG splits what canvas treats as one concept: a canvas stroke
 * is a style plus a width plus a dash pattern set on the context, whereas SVG needs `stroke`,
 * `stroke-opacity`, `stroke-width`, `stroke-dasharray`, `stroke-dashoffset` and sometimes `stroke-linecap`
 * as separate attributes. Building them as objects and spreading them keeps each shape emitter readable.
 *
 * Artifact provenance (16630-16716):
 *
 *   `d` -> `rotationTransform`     `f` -> `strokeAttributes`   `x` -> `fillAttributes`
 *   `v` -> `outlineAttributes`     `h` -> `appendArc`          `g` -> `appendLine`
 *   `p` -> `appendBezier`          `m` -> `appendPath`         `A` -> `appendCircle`
 *   `w` -> `appendRectangle`
 */

import { arcPath, pathFromPoints, roundedRectanglePath } from './svgPaths.js';
import { createSvgElement } from './svgElements.js';

/** Radians to degrees. SVG's `rotate()` takes degrees; the chart works in radians throughout. */
const DEGREES_PER_RADIAN = 180 / Math.PI;

/**
 * A dash shorter than this gets rounded caps.
 *
 * Very short dashes render as barely-visible slivers with the default butt caps; rounding them makes a
 * dotted line read as dots. Artifact value, applied only when dashing is present.
 */
const ROUND_CAP_DASH_THRESHOLD = 1;

/**
 * An SVG `transform` placing the origin and rotating about it.
 *
 * Order matters and is not commutative: translate first, then rotate, so the rotation happens about the
 * primitive's own origin rather than the document's.
 *
 * @param {{angle: number, origin: {x: number, y: number}}} rotation angle in radians
 * @returns {string}
 */
export function rotationTransform(rotation) {
  const { angle, origin } = rotation;
  const degrees = angle * DEGREES_PER_RADIAN;
  return `translate(${origin.x} ${origin.y}) rotate(${degrees})`;
}

/**
 * Stroke attributes for a line-like primitive.
 *
 * A gradient stroke cannot be expressed inline, so it is registered as a `<linearGradient>` in the
 * document's defs and referenced by id — which is why this needs `addGradient` rather than being pure.
 * A gradient carries its own stops, so no separate opacity attribute is emitted for it.
 *
 * `extraDashOffset` is added to the pattern's own offset. That is how a dashed link animates: the same
 * dash pattern is emitted repeatedly with a growing offset.
 *
 * @param {{type?: string, colour?: string, opacity?: number}} strokeStyle
 * @param {number} width
 * @param {{dash: number, gap: number, dashOffset?: number}} [dashing]
 * @param {number} [extraDashOffset]
 * @param {Function} addGradient registers a gradient and returns its id
 * @returns {Object<string, string>}
 */
export function strokeAttributes(strokeStyle, width, dashing, extraDashOffset = 0, addGradient) {
  const attributes = {};

  if (strokeStyle.type === 'gradient') {
    attributes.stroke = `url(#${addGradient(strokeStyle)})`;
  } else {
    attributes.stroke = strokeStyle.colour;
    attributes['stroke-opacity'] = `${strokeStyle.opacity}`;
  }

  attributes['stroke-width'] = `${width}`;

  if (dashing) {
    attributes['stroke-dasharray'] = `${dashing.dash} ${dashing.gap}`;
    attributes['stroke-dashoffset'] = `${(dashing.dashOffset || 0) + extraDashOffset}`;
    if (dashing.dash < ROUND_CAP_DASH_THRESHOLD) attributes['stroke-linecap'] = 'round';
  }

  return attributes;
}

/**
 * Fill attributes, or an explicit `none`.
 *
 * The explicit `fill: 'none'` matters: SVG's default fill is **black**, so an unfilled shape emitted
 * without this attribute would come out solid.
 *
 * @param {{colour: string, opacity: number}} [fill]
 * @returns {Object<string, string>}
 */
export function fillAttributes(fill) {
  return fill
    ? { fill: fill.colour, 'fill-opacity': `${fill.opacity}` }
    : { fill: 'none' };
}

/**
 * Outline attributes for a filled shape, or an explicit `none`.
 *
 * Distinct from `strokeAttributes` because a shape outline is simpler: no gradients, and no dash offset.
 * A zero-width stroke is treated as no stroke — SVG would otherwise still emit a hairline in some
 * renderers.
 *
 * @param {{colour: string, opacity: number, width: number}} [stroke]
 * @param {{dash: number, gap: number}} [dashing]
 * @returns {Object<string, string>}
 */
export function outlineAttributes(stroke, dashing) {
  if (stroke && stroke.width > 0) {
    const attributes = {
      stroke: stroke.colour,
      'stroke-opacity': `${stroke.opacity}`,
      'stroke-width': `${stroke.width}`,
    };
    if (dashing) attributes['stroke-dasharray'] = `${dashing.dash} ${dashing.gap}`;
    return attributes;
  }
  return { stroke: 'none' };
}

/**
 * Appends an arc, one path per segment.
 *
 * Segments exist because a single arc may change colour along its length — a link carrying several
 * aggregated links, for instance. Each segment gets its own path with its own stroke, and its own
 * `offset` so a dash pattern continues across the join rather than restarting.
 *
 * @param {Element} parent
 * @param {object} primitive
 * @param {Function} addGradient
 */
export function appendArc(parent, primitive, addGradient) {
  const { x, y, r, segments, dashing, strokeWidth } = primitive;

  segments.forEach(segment => {
    const { startAngle, endAngle, strokeStyle, offset } = segment;
    const path = createSvgElement('path', {
      d: arcPath(x, y, r, startAngle, endAngle),
      fill: 'none',
      ...strokeAttributes(strokeStyle, strokeWidth, dashing, offset, addGradient),
    });
    parent.appendChild(path);
  });
}

/**
 * Appends a straight line as a two-command path.
 *
 * A path rather than `<line>` so that dashing, gradients and offsets are handled by exactly the same code
 * as every other stroked primitive.
 *
 * @param {Element} parent
 * @param {object} primitive
 * @param {Function} addGradient
 */
export function appendLine(parent, primitive, addGradient) {
  const { start, end, strokeStyle, strokeWidth, dashing, offset } = primitive;

  const path = createSvgElement('path', {
    d: `M ${start.x} ${start.y} L ${end.x} ${end.y}`,
    fill: 'none',
    ...strokeAttributes(strokeStyle, strokeWidth, dashing, offset, addGradient),
  });
  parent.appendChild(path);
}

/**
 * Appends a cubic bezier, one path per segment.
 *
 * Each segment carries four x and four y values: the start point, two control points, and the end point.
 *
 * RECONSTRUCTION (decoder table). The artifact reads `f(a || "combo".strokeStyle, o, i, l)`.
 * `"combo"` is `n[0]`, and the local `n` is the segment array — so the fallback is
 * `segments[0].strokeStyle`, the first segment's style. As written the expression is
 * `undefined` (a string has no `strokeStyle`), which would make a segment with no style of its own emit
 * `stroke: undefined`. Corroborated by the shape of the code: a per-segment style falling back to the
 * whole curve's leading style is the only reading in which the fallback does anything.
 *
 * @param {Element} parent
 * @param {object} primitive
 * @param {Function} addGradient
 */
export function appendBezier(parent, primitive, addGradient) {
  const { segments, strokeWidth, dashing } = primitive;

  segments.forEach(segment => {
    const { xs, ys, strokeStyle, offset } = segment;
    const path = createSvgElement('path', {
      d: `M ${xs[0]} ${ys[0]} C ${xs[1]} ${ys[1]} ${xs[2]} ${ys[2]} ${xs[3]} ${ys[3]}`,
      fill: 'none',
      ...strokeAttributes(
        strokeStyle || segments[0].strokeStyle,
        strokeWidth, dashing, offset, addGradient,
      ),
    });
    parent.appendChild(path);
  });
}

/**
 * Appends an arbitrary point sequence as a path.
 *
 * `{ type: 'solid', ...stroke }` supplies `solid` as a **default**, not a forcing — the spread comes second,
 * so a stroke that names its own type still wins. That matters: a path primitive whose stroke is a gradient
 * does take the gradient branch. Worth stating because the property order makes it easy to read the other
 * way round, and reversing it would silently disable gradient-stroked paths.
 *
 * @param {Element} parent
 * @param {object} primitive
 * @param {Function} addGradient
 */
export function appendPath(parent, primitive, addGradient) {
  const { dashing, stroke, segments, isClosed } = primitive;

  const path = createSvgElement('path', {
    d: pathFromPoints(segments, isClosed),
    fill: 'none',
    ...strokeAttributes({ type: 'solid', ...stroke }, stroke.width, dashing, 0, addGradient),
  });
  parent.appendChild(path);
}

/**
 * Appends a circle.
 *
 * @param {Element} parent
 * @param {object} primitive
 */
export function appendCircle(parent, primitive) {
  const { x, y, r, fill, stroke, dashing } = primitive;

  const circle = createSvgElement('circle', {
    cx: `${x}`,
    cy: `${y}`,
    r: `${r}`,
    ...fillAttributes(fill),
    ...outlineAttributes(stroke, dashing),
  });
  parent.appendChild(circle);
}

/**
 * Appends a rectangle, rounded or square.
 *
 * Emitted as a `<rect>` when every corner radius is zero and as a `<path>` otherwise, because `<rect>`'s
 * `rx`/`ry` apply to all four corners equally and the chart rounds corners independently.
 *
 * The element is wrapped in a `<g>`. That looks redundant, and for a plain rectangle it is — but a
 * rotation is applied to the group, and grouping means a later transform composes with the shape rather
 * than replacing its own attributes. Preserved.
 *
 * @param {Element} parent
 * @param {object} primitive
 * @param {Function} addGradient
 */
export function appendRectangle(parent, primitive, addGradient) {
  const { x1, y1, x2, y2, fill, stroke, cornerRadii, rotation } = primitive;

  const attributes = {};
  if (rotation) attributes.transform = rotationTransform(rotation);

  let tagName;
  if (cornerRadii && cornerRadii.some(radius => radius > 0)) {
    tagName = 'path';
    attributes.d = roundedRectanglePath(x1, x2, y1, y2, cornerRadii);
  } else {
    tagName = 'rect';
    attributes.height = `${y2 - y1}`;
    attributes.width = `${x2 - x1}`;
    attributes.x = `${x1}`;
    attributes.y = `${y1}`;
  }

  const fillAttrs = fill?.type === 'gradient'
    ? { fill: `url(#${addGradient(fill)})` }
    : fillAttributes(fill);

  const shape = createSvgElement(tagName, { ...attributes, ...fillAttrs, ...outlineAttributes(stroke) });
  const group = createSvgElement('g', {});
  group.appendChild(shape);
  parent.appendChild(group);
}
