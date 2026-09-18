/**
 * Inferring which way an aggregated edge points.
 *
 * A hierarchy layout needs a direction per edge, but the underlying links may disagree — some drawn one
 * way, some the other, some with no arrowheads at all. This resolves the aggregate into a single
 * `head`/`tail` pair, and records **how confident** that resolution is so `chooseEdgesToReverse` can
 * prefer flipping the weakly-directed ones.
 *
 * Three tiers of evidence, strongest first:
 *
 *  1. **Arrowheads.** Each member link contributes `+sign` for a head-end arrow and `-sign` for a
 *     tail-end one, where `sign` records whether the link runs with or against the aggregate. A non-zero
 *     total is a stated direction.
 *  2. **Unarrowed links.** Links with no arrowheads still contribute their orientation, more weakly.
 *  3. **Id order.** With no evidence at all, the larger id becomes the head — arbitrary, but stable, so
 *     the layout does not shuffle between renders.
 *
 * Refactored from the minified bundle: `my` -> inferEdgeDirections.
 */

/**
 * Returns copies of `edges` carrying `head`, `tail`, `netDirection` and `directionInferred`.
 *
 * `netDirection` is the winning tier's total, and its **magnitude** is the confidence: the reversal
 * heuristic picks the smallest. `directionInferred` is true when no arrowheads spoke, which marks the
 * edge as safe to flip — the direction was deduced, not asserted.
 *
 * Note the fallback tier still yields `netDirection: 0`, so an edge with no evidence at all reports zero
 * confidence and is the first candidate for reversal. That is what makes the heuristic's tier 1 fire.
 *
 * @param {Array<{id1: string, id2: string, links: Array<{sign: number, a1?: boolean, a2?: boolean}>}>} edges
 */
export function inferEdgeDirections(edges) {
  return edges.map((edge) => {
    let arrowed = 0;
    let unarrowed = 0;

    edge.links.forEach((link) => {
      if (link.a1) arrowed += link.sign;
      if (link.a2) arrowed -= link.sign;
      // Only links with neither arrowhead contribute here, so the two tiers never double-count.
      if (!link.a1 && !link.a2) unarrowed -= link.sign;
    });

    let head;
    if (arrowed !== 0) {
      head = arrowed > 0 ? edge.id1 : edge.id2;
    } else if (unarrowed !== 0) {
      head = unarrowed > 0 ? edge.id1 : edge.id2;
    } else {
      // No evidence: the larger id wins, purely for stability.
      head = edge.id1 < edge.id2 ? edge.id2 : edge.id1;
    }

    const directionInferred = arrowed === 0;
    const netDirection = directionInferred ? unarrowed : arrowed;
    const tail = head === edge.id2 ? edge.id1 : edge.id2;

    return { ...edge, directionInferred, netDirection, head, tail };
  });
}
