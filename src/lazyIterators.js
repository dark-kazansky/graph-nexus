/**
 * Lazy iterator primitives.
 *
 * A deliberately minimal protocol: an iterator is `{ next(): { value, done },
 * size? }`. Most combinators reuse a single mutable result object per iterator
 * rather than allocating one per step, which matters because these run inside
 * layout inner loops. The consequence is that a result must be read before
 * `next()` is called again - do not retain it.
 *
 * `size` is present only when it is known cheaply, and is a hint for
 * preallocation, not a guarantee.
 *
 * Refactored from the minified bundle:
 *   jr -> DONE               Er -> empty        kr -> single
 *   Cr -> map                Sr -> forEach      Lr -> take
 *   Br -> flatMap            Tr -> reduce       Rr -> filter
 *   Yr -> fromRange          Or -> fromArray    Pr -> fromArrayMapped
 *   Fr -> fromArrayDirect    Gr -> toArray      zr -> toArrayMapped
 *   Vr -> toArrayDirect      Xr -> pairs        Wr -> last
 *
 * `Gr` is exported as `drainToArray` rather than `toArray`, because
 * coreUtils already exports a `toArray` that wraps a value in an array. The
 * original `toArray` key is retained on the `iterators` namespace below.
 *   Nr -> first              Ur -> withSize     Qr -> iterators
 *
 * RECONSTRUCTED (declarations lost from the artifact, see GAPS.md):
 *   Zr -> linspace           Dr -> from
 */

/** Shared terminal result. Never mutated. */
export const DONE = Object.freeze({ value: null, done: true });

/* -------------------------------------------------------------- creation */

export function empty() {
  return { next: () => DONE, size: 0 };
}

export function single(value) {
  let result = { value, done: false };
  return {
    next: () => {
      const current = result;
      result = DONE;
      return current;
    },
    size: 1,
  };
}

/**
 * Ascending or descending arithmetic sequence over [start, end), exclusive of
 * `end`. A negative `step` counts down.
 */
export function fromRange(start, end, step = 1) {
  let current = start;
  const size = Math.round((end - start) / step);
  const result = { value: start, done: false };

  return {
    next: () => {
      if ((step > 0 && current >= end) || (step < 0 && current <= end)) result.done = true;
      result.value = current;
      current += step;
      return result;
    },
    size,
  };
}

/**
 * RECONSTRUCTED. `count` evenly spaced values from `start` to `stop`
 * inclusive, matching the `linspace` name the bundle's namespace gives it.
 * The original signature was lost; this follows the usual convention.
 */
export function linspace(start, stop, count) {
  if (count <= 0) return empty();
  if (count === 1) return single(start);

  const step = (stop - start) / (count - 1);
  let emitted = 0;
  const result = { value: start, done: false };

  return {
    next: () => {
      if (emitted >= count) {
        result.done = true;
        return result;
      }
      // Compute from the index so floating-point error does not accumulate,
      // and so the final value is exactly `stop`.
      result.value = emitted === count - 1 ? stop : start + step * emitted;
      emitted++;
      return result;
    },
    size: count,
  };
}

function fromArrayDirect(array) {
  const result = { value: null, done: false, i: -1 };
  return {
    next: () => {
      result.i++;
      if (result.i < array.length) result.value = array[result.i];
      else result.done = true;
      return result;
    },
    size: array.length,
  };
}

function fromArrayMapped(array, transform) {
  const result = { value: null, done: false, i: -1 };
  return {
    next: () => {
      result.i++;
      if (result.i < array.length) result.value = transform(array[result.i], result.i);
      else result.done = true;
      return result;
    },
    size: array.length,
  };
}

/** Iterates an array, optionally mapping each element as it is produced. */
export function fromArray(array, transform) {
  return transform !== undefined ? fromArrayMapped(array, transform) : fromArrayDirect(array);
}

/**
 * RECONSTRUCTED. Generic adapter, per the `from` name in the bundle's
 * namespace. Accepts an array, an existing iterator of this protocol, or any
 * JS iterable. Exact original behaviour is unknown.
 */
export function from(source, transform) {
  if (source === null || source === undefined) return empty();

  if (Array.isArray(source)) return fromArray(source, transform);

  // Already one of ours.
  if (typeof source.next === 'function') {
    return transform === undefined ? source : map(source, transform);
  }

  if (typeof source[Symbol.iterator] === 'function') {
    return fromArray([...source], transform);
  }

  return single(transform === undefined ? source : transform(source, 0));
}

/* ----------------------------------------------------------- combinators */

export function map(source, transform) {
  let index = 0;
  const result = { value: null, done: false };

  const mapped = {
    next: () => {
      const step = source.next();
      if (step.done) result.done = true;
      else result.value = transform(step.value, index++);
      return result;
    },
    size: 0,
  };

  if ('size' in source) mapped.size = source.size;
  return mapped;
}

export function filter(source, predicate) {
  return {
    next: () => {
      for (;;) {
        const step = source.next();
        if (step.done || predicate(step.value)) return step;
      }
    },
  };
}

export function take(source, count) {
  if (count === 0) return empty();

  let remaining = count;
  const exhausted = { value: null, done: true };
  return { next: () => (remaining-- > 0 ? source.next() : exhausted) };
}

export function flatMap(source, toIterator) {
  let inner = empty();
  let index = 0;

  return {
    next: () => {
      let step = inner.next();
      while (step.done) {
        const outer = source.next();
        if (outer.done) break;
        inner = toIterator(outer.value, index++);
        step = inner.next();
      }
      return step;
    },
  };
}

/**
 * Yields consecutive pairs, reusing one two-element array. Elements are
 * consumed two at a time; a trailing odd element is dropped.
 */
export function pairs(source, buffer = [null, null]) {
  const result = { value: buffer, done: false };

  const paired = {
    next: () => {
      let step = source.next();
      if (step.done) {
        result.done = true;
        return result;
      }
      buffer[0] = step.value;

      step = source.next();
      if (step.done) {
        result.done = true;
        return result;
      }
      buffer[1] = step.value;

      return result;
    },
    size: 0,
  };

  if ('size' in source) paired.size = Math.floor(source.size / 2);
  return paired;
}

/** Overrides the size hint without touching the underlying sequence. */
export function withSize(source, size) {
  return { next: () => source.next(), size };
}

/* ------------------------------------------------------------- consumers */

export function forEach(source, visit) {
  for (let index = 0, step = source.next(); !step.done; index++, step = source.next()) {
    visit(step.value, index);
  }
}

export function reduce(source, combine, initial) {
  let accumulated = initial;
  for (let step = source.next(), index = 0; !step.done; step = source.next(), index++) {
    accumulated = combine(accumulated, step.value, index);
  }
  return accumulated;
}

function toArrayMapped(source, transform, target = []) {
  for (let step = source.next(), index = 0; !step.done; step = source.next(), index++) {
    target.push(transform(step.value, index));
  }
  return target;
}

function toArrayDirect(source, target = []) {
  for (let step = source.next(); !step.done; step = source.next()) target.push(step.value);
  return target;
}

/**
 * Drains into an array. The second argument is either a transform or the
 * target array to append to.
 */
export function drainToArray(source, transformOrTarget, target) {
  return typeof transformOrTarget === 'function'
    ? toArrayMapped(source, transformOrTarget, target)
    : toArrayDirect(source, transformOrTarget);
}

export function last(source, fallback) {
  let value = fallback;
  for (let step = source.next(); !step.done; step = source.next()) value = step.value;
  return value;
}

export function first(source, fallback) {
  const step = source.next();
  return step.done ? fallback : step.value;
}

/** Namespace object matching the bundle's `Qr`. */
export const iterators = {
  __proto__: null,
  empty,
  single,
  map,
  forEach,
  take,
  flatMap,
  reduce,
  filter,
  fromRange,
  linspace,
  from,
  fromArray,
  toArray: drainToArray,
  pairs,
  last,
  first,
  withSize,
};
