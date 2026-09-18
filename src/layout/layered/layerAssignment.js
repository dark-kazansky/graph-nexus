/**
 * Assigning hierarchy levels by peeling sources.
 *
 * Repeatedly finds every vertex with no incoming edge *from a still-unassigned vertex*, gives them all the
 * current level, and increments. That yields the longest-path layering: a vertex sits one level below the
 * deepest predecessor that reaches it.
 *
 * The "from a still-unassigned vertex" qualification is what makes a single pass per level enough. A
 * vertex whose only predecessors are already placed is a source *as far as the remaining graph is
 * concerned*, so it can be placed immediately rather than needing another sweep.
 *
 * Refactored from the minified bundle: `iy` -> assignLevelsByPeeling.
 */

import { cloneDeep, forEachValue } from '../../chart/coreUtils.js';

/**
 * Assigns a level to every vertex, writing into `levels`.
 *
 * REQUIRES AN ACYCLIC GRAPH. A cycle leaves every vertex in it with an unassigned predecessor forever, so
 * no round places anything and the recursion never terminates. `makeAcyclic` must run first — but note it
 * deliberately leaves **self-loops** intact, and a self-loop is enough to hang this. See GAPS.md §5.
 *
 * @param {Object<string, string[]>} adjacency tail -> heads
 * @param {Object<string, number>} levels mutated in place
 */
export function assignLevelsByPeeling(adjacency, levels) {
  /*
   * Shallow copy: keys are duplicated but the successor arrays are shared. Safe because nothing here
   * mutates them — the walk tracks progress in `assigned` instead of shrinking the graph.
   */
  const remaining = cloneDeep(adjacency, undefined, () => false);

  let level = 0;
  let unassignedCount = Object.keys(adjacency).length;
  const assigned = {};

  const peelOneLevel = (graph) => {
    if (unassignedCount === 0) return;

    /** Vertices reachable in one step from something not yet placed. */
    const hasUnassignedPredecessor = {};

    forEachValue(graph, (successors, vertex) => {
      // A placed vertex no longer constrains anything.
      if (assigned[vertex]) return;
      successors.forEach((successor) => {
        if (successor) hasUnassignedPredecessor[successor] = true;
      });
    });

    Object.keys(graph).forEach((vertex) => {
      if (hasUnassignedPredecessor[vertex] || assigned[vertex]) return;
      levels[vertex] = level;
      assigned[vertex] = true;
      unassignedCount--;
    });

    level++;
    peelOneLevel(graph);
  };

  peelOneLevel(remaining);
}
