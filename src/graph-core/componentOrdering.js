/**
 * Deciding which components are laid out together and in what left-to-right order.
 *
 * A graph with several disconnected components gets laid out in two groups. Some components are **ordered** — they
 * are arranged deliberately, side by side, in an order derived either from a caller-supplied seed or from where
 * their nodes already sit. The rest are handed to the general-purpose packer to fill space wherever it can.
 *
 * The ordered group is packed as a **single block**: `partitionComponentsForPacking` merges all their vertices into
 * one synthetic pseudo-component and puts it at the front of the packing list, so the packer treats the deliberate
 * arrangement as one indivisible unit and cannot shuffle its members.
 *
 * Refactored from the minified bundle:
 *   yb -> partitionComponentsForPacking   pb -> orderComponentsByPosition
 */

import { mergeInto } from '../chart/coreUtils.js';

/**
 * Splits components into an ordered group and a free-packing group.
 *
 * With seed ids, the components those ids belong to become the ordered group, in the order the seeds are given —
 * first mention wins, so a later seed in an already-claimed component does not move it. Every other component goes
 * to the packing group.
 *
 * With no seed ids **every** component is ordered, and the packing group holds nothing but the merged block.
 *
 * The returned `packingComponents` always begins with `{vertices, edges: []}`, the merged pseudo-component. Note its
 * `edges` is deliberately empty: the packer only needs the vertices to compute an outline, and the real edges stay
 * on the individual components.
 *
 * @param {Array<{c: (string|number), vertices: Object}>} components
 * @param {Object<string, object>} itemsById
 * @param {Array<string>} seedIds ids whose components should be ordered; may be empty
 * @returns {{orderedComponents: Array<string|number>, packingComponents: Array<object>}}
 *   `orderedComponents` holds component **keys**; `packingComponents` holds component **objects**
 */
export function partitionComponentsForPacking(components, itemsById, seedIds) {
  /** Component keys, in the order they should be arranged. */
  const orderedComponents = [];

  /** Whole component objects for the packer to place freely. */
  const packingComponents = [];

  /** All vertices of the ordered components, pooled into one block. */
  let mergedVertices = {};

  const claimed = {};

  if (seedIds.length > 0) {
    seedIds.forEach((seedId) => {
      const componentKey = itemsById[seedId].c;
      if (claimed[componentKey]) return;

      orderedComponents.push(componentKey);
      claimed[componentKey] = true;
      mergedVertices = mergeInto(mergedVertices, components[componentKey].vertices);
    });

    // Only worth scanning when the seeds did not cover everything.
    if (orderedComponents.length < components.length) {
      components.forEach((component) => {
        if (claimed[component.c]) return;
        packingComponents.push(component);
        claimed[component.c] = true;
      });
    }
  } else {
    components.forEach((component) => {
      mergedVertices = mergeInto(mergedVertices, component.vertices);
      orderedComponents.push(component.c);
    });
  }

  // The ordered group packs as one unit, ahead of everything else.
  packingComponents.unshift({ vertices: mergedVertices, edges: [] });

  return { orderedComponents, packingComponents };
}

/**
 * Orders the ordered group by where their nodes currently sit along one axis.
 *
 * Each component is scored by the mean coordinate of its **real, currently-mapped** nodes. Dummies are excluded
 * because their positions are interpolated artefacts of the chain they belong to, not places the user put anything;
 * and a node is only counted when its `vMap` lookup is non-negative, which is how a node still present in the model
 * but not in the current view is left out.
 *
 * A component with no countable node scores `undefined` and sorts **last**. Two such components keep their original
 * relative order, which is why the incoming index is captured before sorting.
 *
 * The point of scoring by existing position is stability: on a re-layout, components stay roughly where the user
 * last saw them instead of being reshuffled by whatever order they happen to be stored in.
 *
 * INVARIANT this relies on. Scores are collected into an array indexed by the component's **position** in
 * `components`, then looked up by component **key**. That only works because `components` is an array indexed by
 * its own keys — `components[k].c === k`. The same assumption is present in `createDummyInserter`
 * (`components[from.c].vertices`), so it holds throughout the layout, but it is worth knowing if component keys ever
 * become non-numeric.
 *
 * @param {Array<{c: (string|number), vertices: Object}>} components
 * @param {string} axis property to average, e.g. `'x'`
 * @param {Object<string, object>} itemsById
 * @param {Array<string>} seedIds passed through to the partition step
 * @param {{state: {vertexMap: {getUniqueInverse: Function}}}} model maps internal ids back to original ones
 * @param {{vMap: Map}} view a non-negative entry means the node is currently mapped
 * @returns {{orderedComponents: Array<string|number>, packingComponents: Array<object>}}
 */
export function orderComponentsByPosition(
  components, axis, itemsById, seedIds, model, view,
) {
  const partitioned = partitionComponentsForPacking(components, itemsById, seedIds);

  /** Mean axis coordinate per component, by position in `components`. */
  const meanByPosition = [];

  components.forEach((component) => {
    let total = 0;
    let counted = 0;

    for (const id of Object.keys(component.vertices)) {
      const item = itemsById[id];
      const isReal = item.duType === undefined;
      const isMapped = view.vMap.get(model.state.vertexMap.getUniqueInverse(id)) >= 0;

      if (isReal && isMapped) {
        total += item[axis];
        counted++;
      }
    }

    meanByPosition.push(counted > 0 ? total / counted : undefined);
  });

  /** Incoming order, so unscored components can keep it. */
  const incomingIndex = new Map(
    partitioned.orderedComponents.map((key, at) => [key, at]),
  );

  const sorted = partitioned.orderedComponents.slice();

  sorted.sort((leftKey, rightKey) => {
    const left = meanByPosition[leftKey];
    const right = meanByPosition[rightKey];

    if (left === undefined && right === undefined) {
      return incomingIndex.get(leftKey) - incomingIndex.get(rightKey);
    }
    if (left !== undefined && right !== undefined) return left - right;

    // Exactly one is unscored, and it goes last.
    return left === undefined ? 1 : -1;
  });

  return {
    orderedComponents: sorted,
    packingComponents: partitioned.packingComponents,
  };
}
