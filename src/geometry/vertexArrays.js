/**
 * Per-vertex value containers behind one interface.
 *
 * All three expose `get`/`set`/`has` plus a `[start, end)` range, so an
 * algorithm can take a real array, a constant, or a keyed sequence without
 * branching. `ConstantPropertyMap` in particular lets a caller pass "every vertex
 * has weight 1" without allocating anything.
 *
 *   _s -> ArrayPropertyMap   qs -> ConstantPropertyMap   $s -> StringLabelMap
 *
 * These are the bundle's own public names, recovered from the `ka` namespace
 * object at line 3466 rather than invented.
 */

import { single } from '../core/lazyIterators.js';

/** Thin wrapper over an existing array or typed array. */
export class ArrayPropertyMap {
  static wrapArray(buffer) {
    return new ArrayPropertyMap(buffer);
  }

  constructor(buffer) {
    this.buffer = buffer;
    this.start = 0;
    this.size = buffer.length;
    this.end = buffer.length;
  }

  get(index) {
    return this.buffer[index];
  }

  set(index, value) {
    this.buffer[index] = value;
  }

  has(index) {
    return this.start <= index && index < this.end;
  }
}

/** The same value for every index. `set` is deliberately a no-op. */
export class ConstantPropertyMap {
  static fromSize(size, value) {
    return new ConstantPropertyMap(size, value);
  }

  constructor(size, value) {
    this.size = size;
    this.value = value;
    this.start = 0;
    this.end = size;
  }

  get() {
    return this.value;
  }

  set() {}

  has(index) {
    return this.start <= index && index < this.end;
  }
}

/**
 * Bidirectional index/value mapping: `get(i)` gives the value at a slot,
 * `getUniqueInverse(value)` gives the slot back. Values must be unique.
 */
export class StringLabelMap {
  /** Assigns slots in first-seen order, skipping duplicates. */
  static fromValues(values) {
    const buffer = [];
    const inverse = {};
    let next = 0;

    for (let step = values.next(); step.done === false; step = values.next()) {
      const value = step.value;
      if (inverse[value] === undefined) {
        inverse[value] = next;
        buffer.push(value);
        next++;
      }
    }

    return new StringLabelMap(buffer, inverse);
  }

  /**
   * Builds from explicit `[index, value]` pairs.
   *
   * @throws {Error} if a value repeats, or if the indices leave a gap. Gaps are
   *   detected by counting the placeholder slots pushed while growing the
   *   buffer and requiring every one of them to be filled.
   */
  static fromKeyValuePairs(pairs) {
    const buffer = [];
    const inverse = {};
    let unfilled = 0;

    for (let step = pairs.next(); step.done === false; step = pairs.next()) {
      const [index, value] = step.value;

      if (inverse[value] !== undefined) throw new Error(`Value must be unique: ${value}`);
      if (index < 0) continue;

      while (buffer.length <= index) {
        buffer.push(null);
        unfilled++;
      }

      buffer[index] = value;
      inverse[value] = index;
      unfilled--;
    }

    if (unfilled > 0) throw new Error('Keys must be contiguous');
    return new StringLabelMap(buffer, inverse);
  }

  constructor(buffer, inverse) {
    this.buffer = buffer;
    this.inverse = inverse;
    this.start = 0;
    this.size = buffer.length;
    this.end = buffer.length;
  }

  get(index) {
    return this.buffer[index];
  }

  set(index, value) {
    this.buffer[index] = value;
    this.inverse[value] = index;
  }

  has(index) {
    return this.start <= index && index < this.end;
  }

  getUniqueInverse(value) {
    return this.inverse[value];
  }

  /** The inverse lookup as a one-element iterator, for uniform consumption. */
  getInverse(value) {
    return single(this.inverse[value]);
  }
}
