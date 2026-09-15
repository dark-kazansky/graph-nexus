/**
 * In-place array operations.
 *
 * These all mutate their input and avoid allocation; they back the layout and
 * sorting hot paths, which is why they exist alongside the higher-level
 * helpers in coreUtils.
 *
 * Refactored from the minified bundle:
 *   _r -> fill               $r -> swap
 *   ts -> lowerBound         es -> fillSequential
 *   ns -> applyPermutation    os -> removeInPlace
 *   is -> findSortedRun
 *
 * RECONSTRUCTED (declaration lost from the artifact, see GAPS.md):
 *   qr -> ascending
 */

/**
 * RECONSTRUCTED. Default ordering predicate for `lowerBound`. It is used as
 * `compare(element, target)` and its result is treated as a boolean, so it is
 * a strict "comes before" test rather than a three-way comparator.
 */
export const ascending = (left, right) => left < right;

export function fill(array, value) {
  for (let index = 0; index < array.length; index++) array[index] = value;
}

export function swap(array, left, right) {
  const temporary = array[left];
  array[left] = array[right];
  array[right] = temporary;
}

/** Fills with consecutive integers and returns the array. */
export function fillSequential(array, start = 0) {
  let next = start;
  for (let index = 0, length = array.length; index < length; index++) array[index] = next++;
  return array;
}

/**
 * Binary search for the leftmost position at which `target` could be inserted
 * while keeping the range ordered.
 *
 * @param {ArrayLike} array         must be sorted according to `comesBefore`
 * @param {*} target
 * @param {(element: *, target: *) => boolean} comesBefore
 * @param {number} offset           start of the range to search
 * @param {number} length           length of the range
 * @returns {number} an index in [offset, offset + length]
 */
export function lowerBound(
  array,
  target,
  comesBefore = ascending,
  offset = 0,
  length = array.length - offset
) {
  let start = offset;
  let remaining = length;

  while (remaining > 0) {
    const half = remaining >> 1;
    const middle = (start | 0) + half;

    if (comesBefore(array[middle], target)) {
      start = middle + 1;
      remaining -= half + 1;
    } else {
      remaining = half;
    }
  }

  return start;
}

/**
 * Reorders `array` in place by gathering: afterwards
 * `array[i] === original[permutation[i]]`. So `permutation[i]` names the index
 * to pull *from*, not the destination to push to. Works cycle by cycle.
 *
 * Destroys `permutation`: visited entries are marked by bitwise-complementing
 * them, which is why indices must be non-negative on entry.
 */
export function applyPermutation(array, permutation) {
  for (let index = 0; index < permutation.length; index++) {
    if (permutation[index] < 0) {
      // Already visited as part of an earlier cycle; restore the value.
      permutation[index] = ~permutation[index];
      continue;
    }

    let from = index;
    let to = permutation[index];
    while (to !== index) {
      swap(array, from, to);
      from = to;
      to = permutation[from];
      permutation[from] = ~to;
    }
  }
}

/**
 * Compacts the array by shifting kept elements left over the removed ones.
 *
 * The array is not truncated; the caller is expected to use the returned count
 * (e.g. `array.length -= removed`).
 *
 * @param {(element: *, index: number) => boolean} shouldKeep returns true to
 *   retain the element - note this is a keep predicate, not a remove one
 * @returns {number} how many elements were removed
 */
export function removeInPlace(array, shouldKeep) {
  let removed = 0;
  const length = array.length;

  for (let index = 0; index < length; index++) {
    const element = array[index];
    array[index - removed] = element;
    if (!shouldKeep(element, index)) removed++;
  }

  return removed;
}

/**
 * Finds the first run of two or more consecutive elements that are ordered
 * with respect to each other.
 *
 * @returns {[number, number] | null} half-open `[start, end)`, or null
 */
export function findSortedRun(array, inOrder, from = 0) {
  const length = array.length;

  for (let start = from; start < length; start++) {
    const first = array[start];
    let end = start;
    while (end + 1 < length && inOrder(first, array[end + 1])) end++;
    if (end - start > 0) return [start, end + 1];
  }

  return null;
}
