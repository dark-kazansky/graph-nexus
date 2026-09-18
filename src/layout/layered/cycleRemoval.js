/**
 * Making a graph acyclic by reversing as few edges as possible.
 *
 * A hierarchy layout needs every edge pointing from an earlier level to a later one. Real data has
 * cycles, so some edges must be flipped — and *which* matters, because a reversed edge is drawn against
 * its true direction and the user will notice.
 *
 * The selection heuristic is a three-tier preference, tried in order:
 *
 *  1. An edge whose direction carries no meaning (`netDirection === 0`) — free to flip.
 *  2. Otherwise the edge appearing in the **most** cycles, since one flip then breaks several.
 *  3. Otherwise one edge per cycle.
 *
 * Within a cycle, edges whose direction was *inferred* rather than stated are preferred, and among those
 * the one with the weakest direction signal.
 *
 * Refactored from the minified bundle:
 *   ey -> weakestDirectedEdge   $m -> chooseEdgesToReverse
 *   ty -> reverseEdges          Hm -> makeAcyclic
 */

import { buildIncidence, enumerateCycles, findCyclicSubgraph } from './cycleDetection.js';

/**
 * The edge within a cycle that is cheapest to reverse.
 *
 * Edges with `directionInferred` are preferred outright — their direction was guessed rather than given,
 * so flipping one misrepresents nothing the user asserted. Only if none are inferred is the whole set
 * considered.
 *
 * Among the candidates, the smallest `|netDirection|` wins: that is the edge whose orientation is least
 * strongly supported by the surrounding graph.
 */
export function weakestDirectedEdge(edges) {
  const inferred = edges.filter(edge => edge.directionInferred);
  const candidates = inferred.length > 0 ? inferred : edges;

  return candidates.reduce(
    (best, edge) => (Math.abs(edge.netDirection) < Math.abs(best.netDirection) ? edge : best),
  );
}

/**
 * Picks the edges to reverse, given the cycles found and those already reversed.
 *
 * Already-reversed edges are filtered out of every cycle first, so the same edge is not flipped back and
 * forth between rounds. When a cycle has nothing left to offer, its first edge is used as a last resort.
 *
 * @param {Array<Array<object>>} cycles
 * @param {Object<string, true>} alreadyReversed
 * @returns {Object<string, true>} edge ids to reverse
 */
export function chooseEdgesToReverse(cycles, alreadyReversed) {
  const perCycleChoice = {};
  const freeToReverse = {};
  const usableCycles = [];

  // A single cycle needs no comparison between cycles.
  if (cycles.length === 1) {
    const usable = cycles[0].filter(edge => !alreadyReversed[edge.id]);
    const chosen = usable.length > 0 ? weakestDirectedEdge(usable) : cycles[0][0];
    return { [chosen.id]: true };
  }

  cycles.forEach((cycle) => {
    const usable = cycle.filter(edge => !alreadyReversed[edge.id]);

    let chosen;
    if (usable.length > 0) {
      chosen = weakestDirectedEdge(usable);
      usableCycles.push(usable);
    } else {
      chosen = cycle[0];
    }

    // Zero net direction means nothing in the graph argues for this orientation.
    if (chosen.netDirection === 0) freeToReverse[chosen.id] = true;

    perCycleChoice[chosen.id] = true;
  });

  // Tier 1: reverse only the edges that cost nothing.
  if (Object.keys(freeToReverse).length > 0) return freeToReverse;

  // Tier 2: the single edge shared by the most cycles.
  const occurrences = {};
  let mostShared;
  let highestCount = -1;

  usableCycles.forEach((cycle) => {
    cycle.forEach(({ id }) => {
      const count = occurrences[id] = occurrences[id] ? ++occurrences[id] : 1;
      if (count >= highestCount) {
        mostShared = id;
        highestCount = count;
      }
    });
  });

  // Only worth it if the edge really is shared; otherwise this is no better than tier 3.
  if (highestCount > 1) return { [mostShared]: true };

  // Tier 3: one per cycle.
  return perCycleChoice;
}

/**
 * Flips `head` and `tail` on the named edges, in place.
 *
 * The loop stops as soon as every named edge has been found, so a long edge list is not walked in full
 * for a couple of reversals.
 *
 * Note the second assignment reads the **already updated** `head`, which is what makes the pair a swap
 * rather than two independent tests. Written out:
 *
 *   head was id1  ->  head becomes id2, then tail sees head === id2 and becomes id1
 *   head was id2  ->  head becomes id1, then tail sees head !== id2 and becomes id2
 *
 * Correct either way, but only because of the ordering — preserved as found rather than rewritten to a
 * temporary, since the artifact's form is what the tests pin.
 *
 * @param {Array<{id, id1, id2, head, tail}>} edges mutated in place
 * @param {Object<string, true>} toReverse
 */
export function reverseEdges(edges, toReverse) {
  let remaining = Object.keys(toReverse).length;

  for (let at = 0; at < edges.length && remaining > 0; at++) {
    const edge = edges[at];
    if (!toReverse[edge.id]) continue;

    edge.head = edge.head === edge.id1 ? edge.id2 : edge.id1;
    edge.tail = edge.head === edge.id2 ? edge.id1 : edge.id2;
    remaining--;
  }
}

/**
 * Reverses edges until the graph is acyclic.
 *
 * Each round finds one cyclic component, enumerates its cycles, chooses edges, reverses them, and
 * rebuilds the incidence from scratch. Rebuilding rather than patching is the simple choice: a reversal
 * changes which vertices are reachable from where, and the component structure with it.
 *
 * Reversed edges accumulate in a set that `chooseEdgesToReverse` filters against, so the same edge is not
 * flipped repeatedly between rounds.
 *
 * @param {Array<{id, id1, id2, head, tail, netDirection?, directionInferred?}>} edges mutated in place
 */
export function makeAcyclic(edges) {
  const reversed = {};

  let incidence = buildIncidence(edges, true);
  const excluded = new Set();
  let cyclic = findCyclicSubgraph(incidence, excluded, true);

  while (cyclic) {
    const cycles = enumerateCycles(cyclic, excluded);
    const toReverse = chooseEdgesToReverse(cycles, reversed);

    reverseEdges(edges, toReverse);
    Object.keys(toReverse).forEach((id) => {
      reversed[id] = true;
    });

    incidence = buildIncidence(edges, true);
    // Cleared because exclusions from the previous round were about the old orientation.
    excluded.clear();
    cyclic = findCyclicSubgraph(incidence, excluded, true);
  }
}
