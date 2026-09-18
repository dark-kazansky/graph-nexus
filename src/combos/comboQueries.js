/**
 * Read-only queries over the combo hierarchy.
 *
 * Walking a combo's contents, asking whether an id is a combo, finding an item's enclosing combo,
 * and measuring nesting depth. All of these read the model and none of them mutate it, which is why
 * they form a module rather than staying in the combo API closure.
 *
 * Extracted from `ax`, the public combo API (artifact 13326-14117).
 *
 * Artifact provenance:
 *
 *   `S` -> `collectDescendants`   `L` -> `comboContents`   `B` -> `anyIsCombo`
 *   `T` -> `findEnclosingCombo`   `R` -> `ancestryDepth`
 */

import { cloneDeep, toArray, applyDefaults, isFiniteNumber } from '../chart/coreUtils.js';

/** The `parent` strategies `findEnclosingCombo` accepts. */
const PARENT_STRATEGIES = ['top', 'first'];

/** `anyIsCombo` accepts only these item-type filters. */
const ITEM_TYPE_PATTERN = /^(node|link|all)$/;

/**
 * Gathers everything inside a combo, recursing through nested combos.
 *
 * Leaf items — plain nodes and links — are always collected. **Intermediate combos are collected
 * only when `includeCombos` is set**, which is the distinction between "give me the real items in
 * here" and "give me everything in here including the sub-combos". The recursion happens either
 * way; the flag decides whether the container joins its own contents.
 *
 * Accumulates into a caller-supplied object so the recursion has somewhere shared to write. Callers
 * starting a fresh walk pass nothing.
 *
 * Links are visited before nodes, preserved from the artifact. It matters only for the order of the
 * returned arrays, but callers that render in array order would draw differently if it changed.
 *
 * Missing ids are skipped rather than throwing: a combo's member list can outlive the items in it.
 *
 * @param {object} deps
 * @param {object} deps.model
 * @param {object} combo the combo item to walk
 * @param {{nodes: object[], links: object[]}} [into] accumulator, for the recursion
 * @param {boolean} [includeCombos] whether intermediate combos are collected too
 * @returns {{nodes: object[], links: object[]}}
 */
export function collectDescendants({ model }, combo, into = null, includeCombos = false) {
  const record = combo._combo;
  const collected = into || { nodes: [], links: [] };
  const { nodeIds = [] } = record;

  const visitLink = linkId => {
    const link = model.getLinkByID(linkId);
    if (!link) return;
    if (link._combo) {
      collectDescendants({ model }, link, collected, includeCombos);
      if (includeCombos) collected.links.push(link);
    } else {
      collected.links.push(link);
    }
  };

  const visitNode = nodeId => {
    const node = model.getNodeByID(nodeId);
    if (!node) return;
    if (node._combo) {
      collectDescendants({ model }, node, collected, includeCombos);
      if (includeCombos) collected.nodes.push(node);
    } else {
      collected.nodes.push(node);
    }
  };

  record.linkIds.forEach(visitLink);
  nodeIds.forEach(visitNode);

  return collected;
}

/**
 * The contents of a combo, as a detached copy.
 *
 * Returns `null` for an id that is not a combo — including one that does not exist — rather than an
 * empty result, so callers can tell "not a combo" from "an empty combo".
 *
 * The copy strips internal underscore-prefixed fields and derived properties, because this is a
 * public API return value and those fields are not part of the contract.
 *
 * @param {object} deps
 * @param {object} deps.model
 * @param {string} itemId
 * @returns {{nodes: object[], links: object[]}|null}
 */
export function comboContents({ model }, itemId) {
  let contents = null;
  const item = model.getByID(itemId);

  if (item && item._combo) {
    contents = collectDescendants({ model }, item, contents, false);
  }

  // Cloning `null` yields `null`, so the not-a-combo case falls through unchanged.
  return cloneDeep(contents, cloneDeep.filterUnderscores, cloneDeep.dPropFilter);
}

/**
 * Whether **any** of the given ids is a combo.
 *
 * Note the `some` rather than `every`: this answers "is there a combo in here?", so a mixed batch
 * reports true. Preserved from the artifact, and worth knowing because the name reads either way.
 *
 * @param {object} deps
 * @param {object} deps.model
 * @param {string|string[]} ids
 * @param {{type?: 'node'|'link'|'all'}} [options]
 * @returns {boolean}
 */
export function anyIsCombo({ model }, ids, options) {
  const idList = toArray(ids);
  const resolved = applyDefaults(options, { type: 'all' });

  if (!ITEM_TYPE_PATTERN.test(resolved.type)) {
    throw new TypeError(
      "[combo().isCombo] opts type property should be either 'node', 'link' or 'all'",
    );
  }

  return idList.some(id => model.isComboId(id, resolved.type));
}

/**
 * The combo enclosing an item, by one of two strategies.
 *
 * `'top'` returns the outermost combo in the item's ancestry; `'first'` returns its immediate
 * parent. An unrecognised strategy falls back to `'top'` rather than throwing.
 *
 * Returns `null` when there is no enclosing combo. The third rejection —
 * `parentComboId === id` — filters out an item reported as its own ancestor, which is what
 * `topParentId` returns for a top-level item.
 *
 * **Shape follows the input**: a single id in gives a single result out, an array gives an array.
 *
 * @param {object} deps
 * @param {object} deps.model
 * @param {Function} deps.ancestryIdsOf
 * @param {string|string[]} ids
 * @param {{parent?: 'top'|'first'}} [options]
 * @returns {string|null|Array<string|null>}
 */
export function findEnclosingCombo({ model }, ids, options) {
  const resolved = applyDefaults(options, { parent: 'top' });

  if (!Array.isArray(ids) && !isFiniteNumber(ids) && typeof ids !== 'string') {
    throw new Error('[combo().find] Incorrect argument passed');
  }

  const strategies = {
    top(id) {
      const parentComboId = model.topParentId(id);
      return { parentComboId, isCombo: model.isTopComboId(parentComboId, 'all') };
    },
    first(id) {
      const item = model.getByID(id);
      const parentComboId = item ? item.parentId : null;
      return {
        parentComboId,
        isCombo: Boolean(parentComboId) && model.isComboId(parentComboId, 'all'),
      };
    },
  };

  const strategy = strategies[resolved.parent] ? strategies[resolved.parent] : strategies.top;
  const wasSingle = !Array.isArray(ids);

  const found = toArray(ids).map(id => {
    const { parentComboId, isCombo } = strategy(id);
    const missing = parentComboId === null || parentComboId === undefined;
    if (missing || !isCombo || parentComboId === id) return null;
    return parentComboId;
  });

  return wasSingle ? found[0] : found;
}

/**
 * How deeply an item is nested.
 *
 * Used to order combo operations outermost-first or innermost-first, which matters because resizing
 * a combo depends on its children already being sized.
 *
 * @param {object} deps
 * @param {Function} deps.ancestryIdsOf returns the ancestry id list for an item
 * @param {string} itemId
 * @returns {number}
 */
export function ancestryDepth({ ancestryIdsOf }, itemId) {
  return ancestryIdsOf(itemId).length;
}

/**
 * The ids of every leaf node inside a combo.
 *
 * RECONSTRUCTION. The artifact expresses this inline as:
 *
 *     S(e).nodes.map(t => S(e).nodes.id)
 *
 * a callback that ignores its own parameter and instead reads `.id` off the **array** — which is
 * `undefined` for every element, so the result is an array of `undefined`. This is the
 * "callback naming the collection instead of the element" corruption that
 * `npm run audit:substitutions` reports; the repair is the only one that makes the expression
 * meaningful. It is also wasteful as written, walking the combo once per element, so the walk is
 * hoisted here.
 *
 * @param {object} deps
 * @param {object} deps.model
 * @param {object} combo
 * @returns {string[]}
 */
export function leafNodeIdsOf({ model }, combo) {
  return collectDescendants({ model }, combo).nodes.map(node => node.id);
}
