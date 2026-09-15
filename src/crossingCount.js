/**
 * Counting edge crossings between two adjacent levels.
 *
 * This is the Barth–Jünger–Mutzel accumulator-tree method. Sort the edges by their endpoint on the fixed level,
 * then sweep them in that order inserting each free-level endpoint into a complete binary tree of counters; each
 * insertion adds the weight already sitting to its right, which is exactly the number of crossings that edge
 * creates. That is O(E log V) rather than the O(E²) of comparing every pair.
 *
 * Crossings are weighted by `numLinks`, so a bundle standing in for five parallel edges counts as five.
 *
 * Refactored from the minified bundle:
 *   ob -> sortEdgesByEndpointOrder   sb -> compareNeighbourSets
 *   rb -> countCrossingsWeighted     ib -> countCrossingsBetweenLevels
 */

/**
 * Sorts edges lexicographically by their two endpoints' positions within their levels.
 *
 * PRESERVED DEVIATION (GAPS §5). The comparator returns `1` for two edges with identical endpoint positions, never
 * `0`, so it claims `a > b` *and* `b > a`. That is an inconsistent comparator, and the order it produces for equal
 * elements is formally unspecified. It does not affect the crossing count — parallel edges between the same pair
 * cross each other zero times in any arrangement — so this is left as found rather than "corrected" to `0`, which
 * would silently change the array order the caller goes on to use.
 *
 * @param {Array<object>} edges sorted in place
 * @param {Object<string, object>} itemsById
 * @param {string} fixedEnd property naming the endpoint on the fixed level
 * @param {string} freeEnd property naming the endpoint on the level being ordered
 */
export function sortEdgesByEndpointOrder(edges, itemsById, fixedEnd, freeEnd) {
  edges.sort((left, right) => {
    const leftFixed = itemsById[left[fixedEnd]].orderPos;
    const leftFree = itemsById[left[freeEnd]].orderPos;
    const rightFixed = itemsById[right[fixedEnd]].orderPos;
    const rightFree = itemsById[right[freeEnd]].orderPos;

    const before = leftFixed < rightFixed
      || (leftFixed === rightFixed && leftFree < rightFree);

    return before ? -1 : 1;
  });
}

/**
 * Pools two nodes' edge lists and reports whether swapping the nodes could possibly change anything.
 *
 * `common` is true when each list has exactly as many edges as there are distinct endpoints across both — which
 * means both nodes connect to the very same neighbours, once each. Two such nodes are interchangeable as far as
 * crossings go, so the caller skips the count entirely and passes an empty edge list instead.
 *
 * @param {Array<object>} leftEdges
 * @param {Array<object>} rightEdges
 * @param {string} endpoint property naming the far endpoint
 * @returns {{verts: string[], edges: Array<object>, common: boolean}}
 */
export function compareNeighbourSets(leftEdges, rightEdges, endpoint) {
  const pooled = leftEdges.concat(rightEdges);

  const seen = {};
  pooled.forEach((edge) => {
    seen[edge[endpoint]] = true;
  });

  const verts = Object.keys(seen);
  const distinct = verts.length;

  return {
    verts,
    edges: pooled,
    common: leftEdges.length === distinct && rightEdges.length === distinct,
  };
}

/**
 * The weighted number of crossings among a set of edges spanning two levels.
 *
 * Positions on the free level are compacted to a dense 0..n-1 range first, because the accumulator tree is indexed
 * by leaf slot and sized to a power of two. Note the compaction maps duplicate positions to a **single** slot — two
 * edges reaching the same node do occupy the same position, so this is right, though it leaves slot 0 unused
 * whenever the lowest position is duplicated.
 *
 * The tree is a flat array over `2 * size - 1` nodes: leaves start at `size - 1`, and a node at index `k` has its
 * sibling at `k + 1` when `k` is odd. Walking from a leaf to the root, every time the path arrives from a left
 * child the right sibling's accumulated weight is weight already inserted at a *higher* position — that is, edges
 * this one crosses.
 *
 * @param {Array<object>} edges mutated: sorted in place
 * @param {Object<string, object>} itemsById
 * @param {string} fixedEnd
 * @param {string} freeEnd
 * @returns {number} weighted crossing count
 */
export function countCrossingsWeighted(edges, itemsById, fixedEnd, freeEnd) {
  // A single edge cannot cross anything.
  if (edges.length < 2) return 0;

  sortEdgesByEndpointOrder(edges, itemsById, fixedEnd, freeEnd);

  const freePositions = edges.map(edge => itemsById[edge[freeEnd]].orderPos);
  freePositions.sort((a, b) => a - b);

  /** Free-level position -> dense slot. Duplicates collapse onto the last slot assigned. */
  const slotOf = {};
  freePositions.forEach((position, slot) => {
    slotOf[position] = slot;
  });

  const insertions = edges.map((edge) => {
    const slot = slotOf[itemsById[edge[freeEnd]].orderPos];
    // The undefined branch is unreachable: every position here came from the same set the map was built over.
    return { index: slot, multiplier: slot === undefined ? 0 : edge.numLinks };
  });

  // Round the leaf count up to a power of two so the tree is complete.
  let size = 1;
  while (size < insertions.length) size *= 2;

  const tree = new Int32Array(2 * size - 1);
  const firstLeaf = size - 1;

  let crossings = 0;

  for (let at = 0; at < insertions.length; at++) {
    const { index, multiplier } = insertions[at];

    let node = index + firstLeaf;
    tree[node] += multiplier;

    while (node > 0) {
      // Odd index means a left child, so the right sibling holds weight at higher positions.
      if (node % 2) crossings += tree[node + 1] * multiplier;

      node = Math.floor((node - 1) / 2);
      tree[node] += multiplier;
    }
  }

  return crossings;
}

/**
 * Crossings between a level and the one above it.
 *
 * Which level is treated as fixed is chosen by size: the **larger** level takes the fixed role. The count is the
 * same either way, so this is purely about the cost of the sort and the width of the tree.
 *
 * Returns 0 for level 0 (nothing above it) and for an index past the end, so callers can sweep without bounds
 * checks.
 *
 * @param {Array<{vertices: string[], edges: Array}>} levels
 * @param {number} levelIndex
 * @param {Object<string, object>} itemsById
 */
export function countCrossingsBetweenLevels(levels, levelIndex, itemsById) {
  if (levelIndex < 1 || levels.length <= levelIndex) return 0;

  const edges = levels[levelIndex].edges;
  const above = levels[levelIndex - 1].vertices;
  const here = levels[levelIndex].vertices;

  return above.length > here.length
    ? countCrossingsWeighted(edges, itemsById, 'id1', 'id2')
    : countCrossingsWeighted(edges, itemsById, 'id2', 'id1');
}
