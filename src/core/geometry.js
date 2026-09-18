/**
 * Geometry helpers.
 *
 * Shapes used throughout:
 *   Box       { x1, y1, x2, y2 }
 *   Point     { x, y }
 *   Circle    { x, y, r }
 *   Triangle  { x1, y1, x2, y2, x3, y3 }
 *   Padding   { top, right, bottom, left }
 *   Size      { width, height }
 *   Delta     { dx, dy }
 *
 * Refactored from the minified bundle:
 *   ce -> expandBox            ue -> scaleBox
 *   de -> scaleCircle          fe -> scaleTriangle
 *   he -> scaleDelta           ge -> mapNonZero
 *   me -> scalePadding         ye -> growPadding
 *   be -> addPaddingToSize     xe -> expandBoxByPadding
 *   ve -> offsetPointByPadding Me -> normalizeVector
 *   Ie -> cosineBetween        Pe -> boxAroundCenter
 *   Fe -> boxAroundCircle      Ge -> boxAroundTriangle
 *   ze -> unionBoxes           Ve -> unionBoxList
 *   Xe -> boxAroundPoints      We -> createUniformBox
 *   Ne -> createPadding        Ue -> createSize
 *   je -> translateBox         Ke -> toQuad
 *   He -> toPadding
 */

import { forEachValue, isFiniteNumber, isString } from '../chart/coreUtils.js';

/* ------------------------------------------------------------- factories */

/** Box centred on the origin extending `extent` in every direction. */
export function createUniformBox(extent = -Infinity) {
  return { x1: -extent, y1: -extent, x2: extent, y2: extent };
}

export function createPadding(amount = 0) {
  return { top: amount, right: amount, bottom: amount, left: amount };
}

export function createSize(width = 0, height = width) {
  return { width, height };
}

/* ------------------------------------------------------------ conversion */

export function boxAroundCenter(rect, offsetX = 0, offsetY = 0) {
  const halfWidth = rect.width / 2;
  const halfHeight = rect.height / 2;
  return {
    x1: rect.x - halfWidth + offsetX,
    y1: rect.y - halfHeight + offsetY,
    x2: rect.x + halfWidth + offsetX,
    y2: rect.y + halfHeight + offsetY,
  };
}

export function boxAroundCircle(circle) {
  return {
    x1: circle.x - circle.r,
    y1: circle.y - circle.r,
    x2: circle.x + circle.r,
    y2: circle.y + circle.r,
  };
}

export function boxAroundTriangle(triangle) {
  return {
    x1: Math.min(triangle.x1, triangle.x2, triangle.x3),
    y1: Math.min(triangle.y1, triangle.y2, triangle.y3),
    x2: Math.max(triangle.x1, triangle.x2, triangle.x3),
    y2: Math.max(triangle.y1, triangle.y2, triangle.y3),
  };
}

export function boxAroundPoints(points) {
  let { x1, y1, x2, y2 } = createUniformBox();
  forEachValue(points, point => {
    x1 = Math.min(x1, point.x);
    y1 = Math.min(y1, point.y);
    x2 = Math.max(x2, point.x);
    y2 = Math.max(y2, point.y);
  });
  return { x1, y1, x2, y2 };
}

/* ---------------------------------------------------------- box algebra */

export function unionBoxes(box, others) {
  return others.reduce(
    (union, other) => ({
      x1: Math.min(union.x1, other.x1),
      y1: Math.min(union.y1, other.y1),
      x2: Math.max(union.x2, other.x2),
      y2: Math.max(union.y2, other.y2),
    }),
    { ...box }
  );
}

export function unionBoxList(boxes) {
  return boxes.length > 0 ? unionBoxes(boxes[0], boxes.slice(1)) : null;
}

export function expandBox(box, amount) {
  return {
    x1: box.x1 - amount,
    y1: box.y1 - amount,
    x2: box.x2 + amount,
    y2: box.y2 + amount,
  };
}

export function expandBoxByPadding(box, padding) {
  return {
    x1: box.x1 - padding.left,
    y1: box.y1 - padding.top,
    x2: box.x2 + padding.right,
    y2: box.y2 + padding.bottom,
  };
}

export function translateBox(box, offsetX, offsetY) {
  return {
    x1: box.x1 + offsetX,
    y1: box.y1 + offsetY,
    x2: box.x2 + offsetX,
    y2: box.y2 + offsetY,
  };
}

/* -------------------------------------------------------------- scaling */

export function scaleBox(box, factor) {
  return { x1: box.x1 * factor, y1: box.y1 * factor, x2: box.x2 * factor, y2: box.y2 * factor };
}

export function scaleCircle(circle, factor) {
  return { x: circle.x * factor, y: circle.y * factor, r: circle.r * factor };
}

export function scaleTriangle(triangle, factor) {
  return {
    x1: triangle.x1 * factor,
    y1: triangle.y1 * factor,
    x2: triangle.x2 * factor,
    y2: triangle.y2 * factor,
    x3: triangle.x3 * factor,
    y3: triangle.y3 * factor,
  };
}

export function scaleDelta(delta, factor) {
  return { dx: delta.dx * factor, dy: delta.dy * factor };
}

export function scalePadding(padding, factor) {
  return {
    top: padding.top * factor,
    right: padding.right * factor,
    bottom: padding.bottom * factor,
    left: padding.left * factor,
  };
}

export function growPadding(padding, amount) {
  return {
    top: padding.top + amount,
    right: padding.right + amount,
    bottom: padding.bottom + amount,
    left: padding.left + amount,
  };
}

export function addPaddingToSize(size, padding) {
  return {
    width: size.width + padding.left + padding.right,
    height: size.height + padding.top + padding.bottom,
  };
}

/** Shifts a point so it stays centred inside asymmetric padding. */
export function offsetPointByPadding({ x, y }, padding) {
  return {
    x: x + (padding.left - padding.right) / 2,
    y: y + (padding.top - padding.bottom) / 2,
  };
}

/** Maps each entry of a 4-tuple, leaving zeroes as zero. */
export function mapNonZero(values, transform) {
  if (values === null || values === undefined) return undefined;
  return values.map((value, index, all) => (value === 0 ? 0 : transform(value, index, all)));
}

/* -------------------------------------------------------------- vectors */

const MIN_VECTOR_LENGTH = 0.0001;

/** Unit vector as `[x, y]`. Guards against division by zero. */
export function normalizeVector(x, y) {
  const length = Math.max(MIN_VECTOR_LENGTH, Math.sqrt(x * x + y * y));
  return [x / length, y / length];
}

/** Cosine of the angle between two vectors. */
export function cosineBetween(x1, y1, x2, y2) {
  const [ax, ay] = normalizeVector(x1, y1);
  const [bx, by] = normalizeVector(x2, y2);
  return ax * bx + ay * by;
}

/* ----------------------------------------------- CSS-style shorthand */

/**
 * Normalizes a CSS-style shorthand into `[top, right, bottom, left]`.
 * Accepts a number, a whitespace-separated string, or an array of 1-4 numbers.
 * Returns undefined for anything unparseable.
 */
export function toQuad(value) {
  if (isFiniteNumber(value)) return [value, value, value, value];

  let parts;

  if (isString(value)) {
    parts = value.trim().split(/\s+/).map(Number.parseFloat);
    if (!parts.every(isFiniteNumber)) return undefined;
  } else if (Array.isArray(value) && value.every(isFiniteNumber)) {
    parts = value;
  } else {
    return undefined;
  }

  switch (parts.length) {
    case 1: {
      const [all] = parts;
      return [all, all, all, all];
    }
    case 2: {
      const [vertical, horizontal] = parts;
      return [vertical, horizontal, vertical, horizontal];
    }
    case 3: {
      const [top, horizontal, bottom] = parts;
      return [top, horizontal, bottom, horizontal];
    }
    case 4:
      return parts;
    default:
      return undefined;
  }
}

/** Same input as `toQuad`, returned as a Padding object. */
export function toPadding(value) {
  const quad = toQuad(value);
  if (quad === undefined) return undefined;
  const [top, right, bottom, left] = quad;
  return { top, right, bottom, left };
}
