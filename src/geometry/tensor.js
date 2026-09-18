/**
 * Strided views over typed arrays, up to rank 3.
 *
 * A view owns a shape, a strides vector and an offset into a flat typed array,
 * so slicing is free: a slice is a new view over the same buffer. Iteration
 * goes through `getNextIndex`, which walks the flat buffer using the last
 * stride and returns -1 when the view is exhausted. That keeps the numeric
 * kernels below free of per-element index arithmetic.
 *
 * Refactored from the minified bundle:
 *   rs -> TensorView          ss -> Rank0View     as -> Rank1View
 *   ls -> Rank2View           cs -> Rank3View
 *   Kr -> tensorUtils         us -> tensorFrom    ds -> tensorOfShape
 *   fs -> allocateTypedArray  hs -> slice         gs -> unstack
 *   ps -> cloneTensor         ms -> fillTensor    ys -> minMax
 *   bs -> sum                 xs -> addScalar     vs -> multiplyScalar
 *   ws -> standardDeviationAndMean
 *   Ms -> addScaled           Is -> dot
 */

import { fill } from '../core/arrayOps.js';

/* ------------------------------------------------------------- utilities */

/** Total element count implied by a shape. A scalar (empty shape) has size 1. */
function sizeFromShape(shape) {
  return shape.reduce((product, extent) => product * extent, 1);
}

/** Row-major strides: the last axis is contiguous. */
function computeStrides(shape) {
  const strides = new Array(shape.length);
  strides[shape.length - 1] = 1;
  for (let axis = shape.length - 2; axis >= 0; axis--) {
    strides[axis] = strides[axis + 1] * shape[axis + 1];
  }
  return strides;
}

/** Flat index of the view's last element. */
function lastIndex(view) {
  let index = view.offset;
  for (let axis = 0; axis < view.rank; axis++) {
    index += view.strides[axis] * (view.shape[axis] - 1);
  }
  return index;
}

function throwUnknownDType(dtype) {
  throw new Error(`Unknown data type ${dtype}`);
}

/** Recursively flattens nested arrays into `target`. */
function flatten(value, target = []) {
  if (Array.isArray(value)) value.forEach(entry => flatten(entry, target));
  else target.push(value);
  return target;
}

const isTypedArray = value => !!value?.buffer && value.buffer instanceof ArrayBuffer;

/** Shape inferred from nested arrays, assuming the first row is representative. */
function inferShape(value) {
  if (isTypedArray(value)) return [value.length];
  if (!Array.isArray(value)) return [];

  const shape = [];
  let level = value;
  while (level instanceof Array) {
    shape.push(level.length);
    level = level[0];
  }
  return shape;
}

function inferDType(value, fallback) {
  if (value instanceof Float32Array) return 'f32';
  if (value instanceof Int32Array) return 'i32';
  if (value instanceof Float64Array) return 'f64';
  return fallback;
}

function copyToTypedArray(values, dtype) {
  switch (dtype) {
    case 'f32':
      return new Float32Array(values);
    case 'i32':
      return new Int32Array(values);
    case 'f64':
      return new Float64Array(values);
    default:
      throwUnknownDType(dtype);
      return null;
  }
}

/** Reuses the input when it is already the requested dtype. */
function asTypedArray(values, dtype) {
  if (inferDType(values) === dtype) return values;
  return copyToTypedArray(Array.isArray(values) ? flatten(values) : values, dtype);
}

/* ------------------------------------------------------------ view classes */

export class TensorView {
  constructor(
    shape,
    dtype,
    values,
    size = sizeFromShape(shape),
    offset = 0,
    strides = computeStrides(shape)
  ) {
    this.shape = shape;
    this.dtype = dtype;
    this.values = values;
    this.size = size;
    this.offset = offset;
    this.strides = strides;
    this.rank = shape.length;
    this.lastIndex = lastIndex(this);
    this.lastStride = this.strides[this.rank - 1];
    // True when the view covers an unbroken span, so it can be walked linearly.
    this.contiguous = this.lastIndex - offset === size - 1;
  }

  /**
   * Advances a flat index. Pass a negative value to start; returns -1 once the
   * view is exhausted, which is what every kernel below loops on.
   *
   * DEFECT, TRANSCRIBED (artifact 2136, identical): the start branch returns
   * `offset` **without checking it against `lastIndex`**, so an EMPTY view
   * (`size 0`, `lastIndex -1`) still yields one index. Every kernel then reads
   * one element past the end of a zero-length buffer and gets `undefined`, so
   * `sum` and `dot` of an empty view are `NaN` rather than 0.
   *
   * `standardDeviationAndMean` guards `count === 0` explicitly, which is the
   * evidence that empty views do reach these kernels — and that the guard is
   * there because this walk does not handle them. The behaviour is pinned by
   * `core-tensor.mjs` rather than fixed: no caller passes an empty view, and a
   * bound check here would change what every kernel returns for one.
   */
  getNextIndex(index) {
    if (index < 0) return this.offset;
    const next = index + this.lastStride;
    return next > this.lastIndex ? -1 : next;
  }
}

export class Rank0View extends TensorView {
  constructor(...args) {
    super(...args);
    this.rankType = 0;
  }

  index() {
    return this.offset | 0;
  }

  get() {
    return this.values[this.index()];
  }

  set(value) {
    this.values[this.index()] = value;
  }
}

export class Rank1View extends TensorView {
  constructor(shape, dtype, values, size, offset, strides) {
    super(shape, dtype, values, size, offset, strides);
    this.rankType = 1;
    this.stride0 = this.strides[0];
  }

  index(i) {
    return (this.offset + i * this.stride0) | 0;
  }

  get(i) {
    return this.values[this.index(i)];
  }

  set(i, value) {
    this.values[this.index(i)] = value;
  }
}

export class Rank2View extends TensorView {
  constructor(shape, dtype, values, size, offset, strides) {
    super(shape, dtype, values, size, offset, strides);
    this.rankType = 2;
    this.stride0 = this.strides[0];
    this.stride1 = this.strides[1];
  }

  index(i, j) {
    return (this.offset + i * this.stride0 + j * this.stride1) | 0;
  }

  get(i, j) {
    return this.values[this.index(i, j)];
  }

  set(i, j, value) {
    this.values[this.index(i, j)] = value;
  }
}

export class Rank3View extends TensorView {
  constructor(shape, dtype, values, size, offset, strides) {
    super(shape, dtype, values, size, offset, strides);
    this.rankType = 3;
    this.stride0 = this.strides[0];
    this.stride1 = this.strides[1];
    this.stride2 = this.strides[2];
  }

  index(i, j, k) {
    return (this.offset + i * this.stride0 + j * this.stride1 + k * this.stride2) | 0;
  }

  get(i, j, k) {
    return this.values[this.index(i, j, k)];
  }

  set(i, j, k, value) {
    this.values[this.index(i, j, k)] = value;
  }
}

function getViewCtor(rank) {
  switch (rank) {
    case 0:
      return Rank0View;
    case 1:
      return Rank1View;
    case 2:
      return Rank2View;
    case 3:
      return Rank3View;
    default:
      throw new Error(`${rank} views not implemented`);
  }
}

/** Namespace matching the bundle's `Kr`. */
export const tensorUtils = {
  getViewCtor,
  sizeFromShape,
  lastIndex,
  throwUnknownDType,
  computeStrides,
  inferShape,
  inferDType,
  asTypedArray,
  copyToTypedArray,
  flatten,
};

/* ------------------------------------------------------------- allocation */

export function allocateTypedArray(dtype, size, fillValue) {
  let values;
  switch (dtype) {
    case 'f64':
      values = new Float64Array(size);
      break;
    case 'f32':
      values = new Float32Array(size);
      break;
    case 'i32':
      values = new Int32Array(size);
      break;
    default:
      throwUnknownDType(dtype);
  }

  if (fillValue !== undefined) fill(values, fillValue);
  return values;
}

/** Zero-filled (or `fillValue`-filled) view of the given shape. */
export function tensorOfShape(shape, dtype = 'f32', fillValue) {
  const size = sizeFromShape(shape);
  const values = allocateTypedArray(dtype, size, fillValue);
  const Ctor = getViewCtor(shape.length);
  return new Ctor(shape, dtype, values, size);
}

/** View over existing data: a typed array, a nested array, or a scalar. */
export function tensorFrom(data, shape, dtype) {
  const resolvedShape = shape ?? inferShape(data);
  const resolvedDType = dtype ?? inferDType(data, 'f32');

  const values = isTypedArray(data) || Array.isArray(data) ? data : [data];
  const typed = asTypedArray(values, resolvedDType);

  const Ctor = getViewCtor(resolvedShape.length);
  return new Ctor(resolvedShape, resolvedDType, typed);
}

/* -------------------------------------------------------------- reshaping */

/**
 * Views a sub-region without copying. Pass an integer per axis to fix that
 * axis, or anything else (conventionally `"all"`) to keep it.
 *
 * @example slice(matrix, 2, 'all')  // row 2, as a rank-1 view
 */
export function slice(view, ...indices) {
  const strides = [];
  const shape = [];
  let offset = view.offset;

  for (let axis = 0; axis < indices.length; axis++) {
    const stride = view.strides[axis];
    const index = indices[axis];
    const isFixed = typeof index === 'number' && Number.isFinite(index) && (index | 0) === index;

    if (isFixed) {
      offset += stride * index;
    } else {
      shape.push(view.shape[axis]);
      strides.push(stride);
    }
  }

  const Ctor = getViewCtor(shape.length);
  return new Ctor(shape, view.dtype, view.values, sizeFromShape(shape), offset, strides);
}

/** Splits an axis into one view per index along it. */
export function unstack(view, axis = 0) {
  const selector = new Array(view.rank).fill('all');
  const slices = [];

  for (let index = 0; index < view.shape[axis]; index++) {
    selector[axis] = index;
    slices.push(slice(view, ...selector));
  }

  return slices;
}

/** Deep copy into a freshly allocated, contiguous view. */
export function cloneTensor(view) {
  const copy = tensorOfShape(view.shape, view.dtype);

  const source = view.values;
  const target = copy.values;
  let from = -1;
  let to = -1;

  while ((from = view.getNextIndex(from)) >= 0 && (to = copy.getNextIndex(to)) >= 0) {
    target[to] = source[from];
  }

  return copy;
}

/* --------------------------------------------------------------- kernels */

export function fillTensor(view, value) {
  const values = view.values;
  let index = -1;
  while ((index = view.getNextIndex(index)) >= 0) values[index] = value;
}

/**
 * @param {[number, number]} into reused output, `[min, max]`
 *
 * BEHAVIOUR CHANGE from the artifact, which seeded the maximum with
 * `Number.MIN_VALUE`. That is the smallest *positive* double (5e-324), not the
 * most negative one, so for an all-negative input the reported maximum was
 * 5e-324 instead of the real value. Seeded with `-Number.MAX_VALUE` here.
 * See GAPS.md section 4.
 */
export function minMax(view, into = [0, 0]) {
  let minimum = Number.MAX_VALUE;
  let maximum = -Number.MAX_VALUE;

  const values = view.values;
  let index = -1;
  while ((index = view.getNextIndex(index)) >= 0) {
    if (values[index] > maximum) maximum = values[index];
    if (values[index] < minimum) minimum = values[index];
  }

  into[0] = minimum;
  into[1] = maximum;
  return into;
}

export function sum(view) {
  const values = view.values;
  let total = 0;
  let index = -1;
  while ((index = view.getNextIndex(index)) >= 0) total += values[index];
  return total;
}

export function addScalar(view, addend) {
  const values = view.values;
  let index = -1;
  while ((index = view.getNextIndex(index)) >= 0) values[index] += addend;
}

export function multiplyScalar(view, factor) {
  const values = view.values;
  let index = -1;
  while ((index = view.getNextIndex(index)) >= 0) values[index] *= factor;
}

/**
 * Welford's online algorithm, which is numerically stable where the naive
 * sum-of-squares is not.
 *
 * @param {number} [deltaDegreesOfFreedom] 0 for the population standard
 *   deviation (the default), 1 for the sample one
 * @returns {[number, number]} `[standardDeviation, mean]`
 */
export function standardDeviationAndMean(view, deltaDegreesOfFreedom = 0) {
  const count = view.size;
  if (count === 0) return [NaN, NaN];

  const values = view.values;
  let mean = 0;
  let sumOfSquaredDeltas = 0;
  let seen = 1;
  let index = -1;

  while ((index = view.getNextIndex(index)) >= 0) {
    const value = values[index];
    const previousMean = mean;
    mean += (value - mean) / seen;
    sumOfSquaredDeltas += (value - mean) * (value - previousMean);
    seen++;
  }

  if (count <= 1) return [0, mean];
  return [Math.sqrt(sumOfSquaredDeltas / (count - deltaDegreesOfFreedom)), mean];
}

/** In-place `target += source * scale` (a BLAS axpy). */
export function addScaled(target, source, scale = 1) {
  const targetValues = target.values;
  const sourceValues = source.values;
  let to = -1;
  let from = -1;

  while ((to = target.getNextIndex(to)) >= 0 && (from = source.getNextIndex(from)) >= 0) {
    targetValues[to] += sourceValues[from] * scale;
  }
}

export function dot(left, right) {
  const leftValues = left.values;
  const rightValues = right.values;
  let total = 0;
  let leftIndex = -1;
  let rightIndex = -1;

  while (
    (leftIndex = left.getNextIndex(leftIndex)) >= 0 &&
    (rightIndex = right.getNextIndex(rightIndex)) >= 0
  ) {
    total += leftValues[leftIndex] * rightValues[rightIndex];
  }

  return total;
}
