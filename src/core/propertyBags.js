/**
 * Id remapping and per-vertex property construction.
 *
 * `DefaultIdMapping` stays lazy: while every pair it is built from is the
 * identity (`from === to`) it allocates nothing and `get` returns its argument.
 * Only a genuinely permuting pair forces the forward/backward arrays into
 * existence. That matters because most graphs are loaded without remapping.
 *
 * Refactored from the minified bundle. Names come from the `ka` namespace
 * object at line 3466:
 *   ia -> DefaultIdMapping        sa -> buildFromLabeledIterators
 *   la -> buildPropertyBagFrom    ca -> buildPropertyBag
 *   ua -> buildProperty           da -> buildLabelMapping
 *   fa -> defineLazyProperty      ha -> defineLazyProperties
 * Internal helpers, not exported by the original namespace:
 *   ra -> lookupOrIdentity        aa -> normalisePropertySpec
 */

import { ArrayPropertyMap, ConstantPropertyMap, StringLabelMap } from '../geometry/vertexArrays.js';
import { fromRange, map as mapIterator, single } from './lazyIterators.js';

/** A null table means "identity"; past the end of a real table means "absent". */
function lookupOrIdentity(id, table) {
  if (table === null) return id;
  return id < table.length ? table[id] : -1;
}

/**
 * Bidirectional id mapping. Absent entries are `-1`.
 *
 * `set` is intentionally a no-op: a mapping is fixed once built, and callers
 * share the interface with the mutable property maps.
 */
export class DefaultIdMapping {
  /**
   * Identity mapping over `size` ids, allocating nothing.
   *
   * NOTE: spelled `identiy` in the original, with one call site. The typo is
   * preserved as an alias at the bottom of this file.
   */
  static identity(size) {
    return new DefaultIdMapping(null, null, size);
  }

  /** Maps every id to absent. */
  static emptyMap(size) {
    return new DefaultIdMapping([], null, size);
  }

  /**
   * Builds from an iterator of `[from, to]` pairs. Negative `from` is skipped.
   *
   * Stays in the allocation-free identity form until a pair actually permutes,
   * at which point the tables are seeded with the identity covering everything
   * seen so far and filled from there.
   */
  static fromIdPairs(pairs) {
    let forward = null;
    let backward = null;
    let maxId = -1;
    let step = pairs.next();

    // Phase 1: identity so far, nothing allocated.
    for (; step.done === false; step = pairs.next()) {
      const [from, to] = step.value;
      if (from < 0) continue;

      maxId = Math.max(from, maxId);

      if (from !== to) {
        forward = [];
        backward = [];
        for (let id = 0; id < maxId; id++) {
          forward.push(id);
          backward.push(id);
        }
        break;
      }
    }

    // Phase 2: explicit tables. Resumes on the pair that broke phase 1, since
    // the loop has no initialiser.
    for (; step.done === false; step = pairs.next()) {
      const [from, to] = step.value;
      if (from < 0) continue;

      maxId = Math.max(from, maxId);

      while (forward.length <= from) forward.push(-1);
      while (backward.length <= to) backward.push(-1);

      forward[from] = to;
      if (to >= 0) backward[to] = from;
    }

    return new DefaultIdMapping(forward, backward, maxId + 1);
  }

  constructor(forward, backward, size) {
    this.fwd = forward;
    this.bwd = backward;
    this.emptyValue = -1;
    this.start = 0;
    this.size = size;
    this.end = size;
  }

  get(id) {
    return lookupOrIdentity(id, this.fwd);
  }

  getUniqueInverse(id) {
    return lookupOrIdentity(id, this.bwd);
  }

  /** The inverse as a one-element iterator, matching `StringLabelMap`. */
  getInverse(id) {
    return single(this.getUniqueInverse(id));
  }

  has(id) {
    return this.start <= id && id < this.end;
  }

  set() {}
}

/** Preserves the original misspelling; see `identity`. */
DefaultIdMapping.identiy = DefaultIdMapping.identity;

/* ------------------------------------------------------ property building */

/**
 * A property spec is either a mapping function, or
 * `{ map, defaultValue }` where a missing `map` means "constant".
 *
 * @returns {{map: Function|null, defaultValue: *}}
 */
function normalisePropertySpec(spec) {
  if (typeof spec === 'function') return { map: spec, defaultValue: null };

  return {
    map: spec.map !== undefined ? spec.map : null,
    defaultValue: spec.defaultValue,
  };
}

/**
 * Builds one property map over `count` slots.
 *
 * The `map` here is called with the **slot index**, unlike
 * `buildPropertyBagFrom`, which calls it with a value from the iterator.
 */
export function buildProperty(count, spec) {
  const { map, defaultValue } = normalisePropertySpec(spec);
  if (map === null) return ConstantPropertyMap.fromSize(count, defaultValue);

  const buffer = [];
  for (let index = 0; index < count; index++) buffer.push(map(index));
  return ArrayPropertyMap.wrapArray(buffer);
}

/** Builds a named bag of properties, each over `count` slots. */
export function buildPropertyBag(count, specs) {
  return Object.keys(specs).reduce((bag, key) => {
    bag[key] = buildProperty(count, specs[key]);
    return bag;
  }, {});
}

/**
 * Builds a named bag from an iterator of `[index, value]` pairs, applying each
 * property's `map` to the **value**.
 *
 * Constant properties are recognised up front and never allocate a buffer, so
 * the single pass over the iterator only touches the mapped ones.
 *
 * @param {{next: Function, size?: number}} pairs
 * @param {number} [count] slot count; defaults to `pairs.size`
 */
export function buildPropertyBagFrom(pairs, specs, count) {
  const slots = count !== undefined ? count : pairs.size;
  const bag = {};
  const mapped = [];

  Object.keys(specs).forEach(key => {
    const { map, defaultValue } = normalisePropertySpec(specs[key]);

    if (map === null) {
      bag[key] = ConstantPropertyMap.fromSize(slots, defaultValue);
      return;
    }

    const buffer = [];
    for (let index = 0; index < slots; index++) buffer.push(defaultValue);
    mapped.push({ buffer, map });
    bag[key] = ArrayPropertyMap.wrapArray(buffer);
  });

  for (let step = pairs.next(); !step.done; step = pairs.next()) {
    const [index, value] = step.value;
    if (index < 0 || index >= slots) continue;

    for (let which = 0; which < mapped.length; which++) {
      const property = mapped[which];
      property.buffer[index | 0] = property.map(value);
    }
  }

  return bag;
}

/**
 * Maps each slot's value through a label map to produce an id mapping.
 *
 * Reuses one `[from, to]` pair, which is safe because `fromIdPairs` consumes it
 * before advancing.
 */
export function buildLabelMapping(values, labels) {
  const ABSENT = -1;
  const pair = [ABSENT, ABSENT];

  const pairs = mapIterator(fromRange(values.start, values.end), index => {
    const value = values.get(index);
    const target = labels.getUniqueInverse(value);
    pair[0] = index;
    pair[1] = target !== undefined ? target : ABSENT;
    return pair;
  });

  return DefaultIdMapping.fromIdPairs(pairs);
}

/**
 * Builds vertex and edge label maps from an iterator of vertex labels and one
 * of `[fromLabel, toLabel, edgeLabel]` triples, translating the labels to
 * indices via the vertex map.
 *
 * @param {object} builder must expose `buildKeyed(triples, vertexCount)`
 */
export function buildFromLabeledIterators(vertexLabels, edges, builder) {
  const vertexMap = StringLabelMap.fromValues(vertexLabels);

  const toIndices = ([from, to, edge]) => [
    vertexMap.getUniqueInverse(from),
    vertexMap.getUniqueInverse(to),
    edge,
  ];

  const keyed = builder.buildKeyed(mapIterator(edges, toIndices), vertexLabels.size);
  const edgeMap = StringLabelMap.fromKeyValuePairs(keyed);

  return { vertexMap, edgeMap };
}

/* --------------------------------------------------------- lazy properties */

/**
 * Defines an enumerable getter that computes its value on first access and
 * caches it. Does nothing if the key is already present.
 *
 * @param {Function} factory called with `target`
 */
export function defineLazyProperty(target, key, factory) {
  if (target[key] !== undefined) return;

  let cached;
  Object.defineProperty(target, key, {
    enumerable: true,
    get() {
      if (cached === undefined) cached = factory(target);
      return cached;
    },
  });
}

export function defineLazyProperties(target, factories) {
  Object.keys(factories).forEach(key => defineLazyProperty(target, key, factories[key]));
}

/** Namespace fragment matching the graph module's `ka`. */
export const propertyBagApi = {
  DefaultIdMapping,
  buildFromLabeledIterators,
  buildPropertyBagFrom,
  buildPropertyBag,
  buildProperty,
  buildLabelMapping,
  defineLazyProperty,
  defineLazyProperties,
};
