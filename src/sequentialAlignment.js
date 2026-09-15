/**
 * Helpers for the sequential layout's horizontal alignment.
 *
 * The sequential layout uses the Brandes-Köpf method: nodes are gathered into vertical **blocks** that should
 * share an x coordinate, blocks are grouped into **classes**, and each class is then shifted so it clears its
 * neighbours. These two functions handle the preparation and the class shifting; the block-building itself is
 * separate.
 *
 * Refactored from the minified bundle: `zy` -> poolLevelsAcrossComponents, `Zy` -> shiftedX.
 */

import { DUMMY_ID_PREFIX } from './layoutGeometry.js';

/** Matches the synthetic ids created by the dummy phase. */
const DUMMY_ID_PATTERN = new RegExp(`^${DUMMY_ID_PREFIX}`);

/** A dummy created to detour a same-level edge, as opposed to one bridging levels. */
const isIntraDummy = item => DUMMY_ID_PATTERN.test(item.id) && item.duType === 'intra';

/**
 * Merges every component's levels into one shared set of levels.
 *
 * The sequential layout places all components on **common level lines**, unlike the hierarchy layout which
 * positions each component separately and then restores it. So level 0 of every component becomes one level 0
 * here.
 *
 * Same-level **detour** dummies are excluded, along with any edge touching one. Those dummies exist to route an
 * edge off its own level and back, which is a drawing concern — including them in the alignment would let a
 * detour drag its endpoints sideways to line up with a node that is not really there.
 *
 * Chain dummies are kept: they represent genuine intermediate positions a long edge must pass through, and
 * aligning them is exactly what makes long edges come out straight.
 *
 * @param {string[]} componentKeys
 * @param {Object<string, Array<{vertices: string[], edges: Array}>>} byComponentAndLevel
 * @param {Object<string, object>} itemsById
 * @returns {Array<{vertices: string[], edges: Array}>} pooled levels
 */
export function poolLevelsAcrossComponents(componentKeys, byComponentAndLevel, itemsById) {
  const pooled = [];

  componentKeys.forEach((componentKey) => {
    const levels = byComponentAndLevel[componentKey];

    for (let level = 0; level < levels.length; level++) {
      if (!pooled[level]) pooled[level] = { vertices: [], edges: [] };

      pooled[level].vertices = pooled[level].vertices.concat(
        levels[level].vertices.filter(id => !isIntraDummy(itemsById[id])),
      );

      pooled[level].edges = pooled[level].edges.concat(
        levels[level].edges.filter(edge => !(
          DUMMY_ID_PATTERN.test(edge.id)
          && (isIntraDummy(itemsById[edge.id1]) || isIntraDummy(itemsById[edge.id2]))
        )),
      );
    }
  });

  return pooled;
}

/**
 * Applies a vertex's class shift to its x coordinate.
 *
 * Only a **block root** carries a shift — every other member of a block inherits its root's position, so
 * shifting them individually would tear the block apart. Hence the early return.
 *
 * The shift itself belongs to the class, identified by following the root to its `sink`. It is computed lazily
 * and memoised onto the sink: the first root of a class to ask pays for the calculation, and the rest read it
 * back. That matters because this is called once per vertex and the calculation walks the whole class.
 *
 * The shift is the **minimum** over the class's recorded separations, each combined with the shift of the class
 * it is measured against — so a chain of dependent classes resolves transitively. `Infinity` marks an
 * unresolved or unconstrained shift and is treated as "no shift", not as an enormous one.
 *
 * @param {object} vertex needs `id`, `root`
 * @param {number} x the unshifted coordinate
 * @param {Object<string, object>} itemsById
 * @returns {number}
 */
export function shiftedX(vertex, x, itemsById) {
  if (vertex.root !== vertex.id) return x;

  const sinkOf = () => itemsById[itemsById[vertex.root].sink];

  const memoised = sinkOf().shift;
  if (memoised !== undefined) {
    return memoised < Infinity ? x + memoised : x;
  }

  const separations = sinkOf().shiftData;
  let shift = Infinity;

  for (let at = 0; at < separations.length; at++) {
    let distance = separations[at].dist;
    // Add the other class's own shift, if it has been resolved.
    const against = itemsById[separations[at].vert];
    if (against.shift < Infinity) distance += against.shift;
    shift = Math.min(shift, distance);
  }

  sinkOf().shift = shift;

  return shift < Infinity ? x + shift : x;
}
