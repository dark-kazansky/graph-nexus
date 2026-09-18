/**
 * The pending-change store for combo operations.
 *
 * Collapsing a combo, expanding one, or moving nodes between combos are all edits that have to be assembled before
 * any of them is applied — a single user action can create nodes, retarget links, reparent subtrees and delete
 * emptied combos, and the chart must see one consistent change rather than a dozen intermediate states. This is the
 * store those edits accumulate in.
 *
 * Three collections do the work:
 *
 *   - a **merge list** of whole items to add or replace, kept compact so lookups stay O(1)
 *   - a **property map** of per-id patches, layered over the model without touching it
 *   - a **removal set**, which every read consults so a deleted item is invisible immediately
 *
 * Reads go through `propertyOf`, which checks pending patches first, then the merge list, then the underlying model.
 * That ordering is what lets callers interrogate the *result* of the edit while still building it.
 *
 * SCOPE. This is the intact half of `ex` (artifact lines 12425–13288). `ex` also contains combo sizing and layout,
 * which is corrupted beyond reconstruction — see GAPS §0 for the per-function detail and §2 signature 8 for why.
 * Nothing here depends on that half.
 *
 * Refactored from the minified bundle, `ex`'s internals:
 *   X -> dropFromMergeList     N -> addToMergeList        W -> mergeListEntry
 *   A/I -> propertyOf          E -> resolvedItem          B -> patchFor
 *   T/R -> setProperty         Y -> patchItem             Z -> setOffset
 *   D -> setComboField         C -> comboOf               L -> forEachComboMember
 *   z -> reparent              V -> reparentAll           U -> addToCombo
 *   j -> addNodesToCombo       K -> addLinksToCombo       H -> ancestryOf
 *   tt -> connectionBetween    lt -> removeFirst          ct -> detachFromParent
 *   ft -> removeItem           ht -> removeItems          mt -> translateSubtree
 *   pt -> existingComboLink    gt -> markSelected         At -> radialDistance
 */

import { cloneDeep, mergeInto } from '../chart/coreUtils.js';
import { addMissing } from '../core/comboHelpers.js';

/**
 * Once nulled entries exceed this share of the merge list, it is rebuilt.
 *
 * Deleting by index would be O(n) each time and would invalidate every later index, so entries are nulled instead
 * and the list is compacted in one pass when it gets too sparse. Half is a deliberate trade: compaction is O(n), so
 * amortised cost stays constant while never letting the list grow past twice its live size.
 */
const COMPACTION_THRESHOLD = 0.5;

/**
 * Creates a pending-change store over a model.
 *
 * @param {object} model needs `getByID`, `getRawItems`, `neighbourLinkIds`, `privateGetLinksBetween`
 * @param {string} shape `'rectangle'` or `'circle'`; only affects distance measurement
 * @returns {object} the operations documented below
 */
export function createComboPendingChanges(model, shape) {
  /**
   * Items to merge, with an id→index map beside it.
   *
   * `nulls` counts tombstones so compaction can be triggered without scanning. `comboLinkAdj` indexes combo links
   * from **both** endpoints, so a link between two ids can be found without a search.
   */
  let mergeList = { list: [], index: {}, nulls: 0, comboLinkAdj: {} };

  /** Pending property patches, by id. */
  let patches = {};

  /** Ids removed by this change. Consulted by every read. */
  let removed = {};

  /** Ids to select once the change lands, or null for "no change to selection". */
  let selection = null;

  /** Reset everything, discarding the change being built. */
  function reset() {
    mergeList = { list: [], index: {}, nulls: 0, comboLinkAdj: {} };
    patches = {};
    removed = {};
    selection = null;
  }

  /** The accumulated change, in the shape the chart's merge step expects. */
  function pendingChange() {
    return {
      itemsToMergeList: mergeList.list,
      propertiesToSetMap: patches,
      idsToRemoveMap: removed,
      idsToSelectMap: selection,
    };
  }

  /* ------------------------------------------------------------------ merge list */

  /** The pending whole-item entry for an id, or null. */
  function mergeListEntry(id) {
    const at = mergeList.index[id];
    return at === undefined ? null : mergeList.list[at];
  }

  /**
   * Adds an item, or replaces the pending one with the same id.
   *
   * A combo **link** is also indexed by both endpoints in `comboLinkAdj`, which is what makes
   * `existingComboLink` a lookup rather than a scan. Note the replace path deliberately does *not* touch that
   * index: a replacement keeps the same endpoints, so the existing entry still points at the right link id.
   */
  function addToMergeList(item) {
    if (mergeList.index[item.id] !== undefined) {
      mergeList.list[mergeList.index[item.id]] = item;
      return;
    }

    mergeList.index[item.id] = mergeList.list.push(item) - 1;

    if (item.type !== 'link' || item._combo === undefined) return;

    const adjacency = mergeList.comboLinkAdj;
    if (adjacency[item.id1] === undefined) adjacency[item.id1] = {};
    if (adjacency[item.id2] === undefined) adjacency[item.id2] = {};
    adjacency[item.id1][item.id2] = item;
    adjacency[item.id2][item.id1] = item;
  }

  /**
   * Removes an item from the merge list, compacting if it has become too sparse.
   *
   * The entry is nulled rather than spliced, so every other index stays valid. Compaction rebuilds both the list and
   * the index together in one pass.
   */
  function dropFromMergeList(id) {
    const at = mergeList.index[id];
    if (at === undefined) return;

    const dropped = mergeList.list[at];
    mergeList.list[at] = null;
    delete mergeList.index[id];
    mergeList.nulls++;

    const total = mergeList.list.length;
    if (total > 0 && mergeList.nulls / total > COMPACTION_THRESHOLD) {
      mergeList.index = {};
      let write = 0;
      for (let read = 0; read < total; read++) {
        if (mergeList.list[read] === null) continue;
        mergeList.list[write] = mergeList.list[read];
        mergeList.index[mergeList.list[write].id] = write;
        write++;
      }
      mergeList.list.length = write;
      mergeList.nulls = 0;
    }

    // A combo link must also leave the endpoint adjacency, from both sides.
    if (dropped !== null && dropped.type === 'link' && dropped._combo) {
      delete mergeList.comboLinkAdj[dropped.id1][dropped.id2];
      delete mergeList.comboLinkAdj[dropped.id2][dropped.id1];
    }
  }

  /* ------------------------------------------------------------------ reads */

  /**
   * Reads a property, preferring pending state over the model.
   *
   * Three tiers, in order: a pending **patch**, then a pending whole **item**, then the **model**. Each tier is only
   * consulted when the one before it has nothing to say — `undefined` specifically, so a patch setting a property to
   * `null` or `false` still wins.
   *
   * The model tier is cloned by default. Callers that only compare or read scalars can pass `clone: false` to skip
   * that, which matters because this is on the hot path of every combo traversal.
   *
   * PRESERVED DEVIATION (GAPS §5). Because each tier is tested with `!== undefined`, a patch that sets a property
   * **to** `undefined` is invisible here and the read falls through to the model's stale value. `resolvedItem` does
   * honour it, so the clear reaches the merged result — the two read paths disagree. See `reparent` for the
   * consequence.
   */
  function propertyOf(id, property, clone = true) {
    const patch = patches[id];
    if (patch !== undefined && patch[property] !== undefined) return patch[property];

    const pending = mergeListEntry(id);
    if (pending !== null && pending[property] !== undefined) return pending[property];

    const stored = model.getByID(id);
    if (!stored) return undefined;

    return clone ? cloneDeep(stored[property]) : stored[property];
  }

  /**
   * The item as it will be once the change lands, or null if it is being removed.
   *
   * Built by layering the model, then any pending item, then any pending patch. The model copy skips the `d`
   * property — the caller's own data object, which is arbitrary, possibly large and possibly cyclic.
   */
  function resolvedItem(id) {
    if (removed[id]) return null;

    const base = cloneDeep(model.getByID(id), undefined, cloneDeep.dPropFilter) || {};

    const pending = mergeListEntry(id);
    if (pending !== null) mergeInto(base, pending);
    if (patches[id]) mergeInto(base, patches[id]);

    return base;
  }

  /** The combo record on an item, if it is a combo. */
  function comboOf(id, clone = true) {
    return propertyOf(id, '_combo', clone);
  }

  /** Visits every member id of a combo — nodes first, then links. */
  function forEachComboMember(id, visit) {
    const combo = comboOf(id);
    if (!combo) return;
    if (combo.nodeIds) combo.nodeIds.forEach(visit);
    if (combo.linkIds) combo.linkIds.forEach(visit);
  }

  /* ------------------------------------------------------------------ writes */

  /** The patch object for an id, created on demand. */
  function patchFor(id) {
    if (!patches[id]) patches[id] = { id };
    return patches[id];
  }

  /** Sets one pending property. */
  function setProperty(id, property, value) {
    patchFor(id)[property] = value;
  }

  /** Merges a whole object of properties into an id's patch. */
  function patchItem(item) {
    Object.assign(patchFor(item.id), item);
  }

  /** Records a child's offset from its parent, so the relationship survives a move. */
  function setOffset(id, offset) {
    setProperty(id, '_offset', offset);
  }

  /** Sets one field inside an id's combo record, writing the whole record back. */
  function setComboField(id, field, value) {
    const combo = comboOf(id);
    combo[field] = value;
    setProperty(id, '_combo', combo);
  }

  /** Adds ids to the pending selection. */
  function markSelected(ids) {
    selection = selection || {};
    ids.forEach((id) => {
      selection[id] = true;
    });
  }

  /* ------------------------------------------------------------------ movement */

  /**
   * Moves an item and everything inside it by a delta.
   *
   * Recursive through combo membership, because a combo's position is only meaningful if its members move with it.
   * Reads with `clone: false` — these are plain numbers, and cloning them on every node of a large subtree would
   * dominate the cost.
   */
  function translateSubtree(id, dx, dy) {
    const x = propertyOf(id, 'x', false);
    const y = propertyOf(id, 'y', false);
    setProperty(id, 'x', x + dx);
    setProperty(id, 'y', y + dy);

    const combo = comboOf(id);
    if (combo) combo.nodeIds.forEach(memberId => translateSubtree(memberId, dx, dy));
  }

  /* ------------------------------------------------------------------ ancestry */

  /**
   * The chain of ancestors from the outermost combo down to the item itself.
   *
   * Built with `unshift`, so the result reads root-first, which is what `connectionBetween` needs in order to compare
   * two chains from their common end.
   */
  function ancestryOf(id) {
    const chain = [];
    let at = id;
    do {
      chain.unshift(at);
      at = propertyOf(at, 'parentId');
    } while (at);
    return chain;
  }

  /**
   * Where a link between two items should actually be drawn, given the combos they sit in.
   *
   * A link between two deeply nested nodes has to be redrawn between whichever ancestors are currently visible. This
   * walks both ancestry chains from the root until they diverge, and returns the pair of branches to connect plus
   * their shared parent.
   *
   * Three cases, and the asymmetry between them is the point:
   *
   *   - **One chain is a prefix of the other** — one item is an ancestor of the other. The link is drawn from that
   *     ancestor to its own immediate child on the path down to the other end, so both ends come from the longer
   *     chain and the parent is the ancestor itself. Handled twice, once per direction, and both give the same
   *     answer for a given pair — the result does not depend on which end the link was declared from.
   *   - **The chains diverge** — the link is drawn between the two branches at the divergence point, and their
   *     shared parent is the element before it, or `null` if they diverge at the root.
   *
   * @returns {{id1: string, id2: string, parentId: (string|null)}}
   */
  function connectionBetween(link) {
    const fromChain = ancestryOf(propertyOf(link, 'id1'));
    const toChain = ancestryOf(propertyOf(link, 'id2'));

    const shortest = Math.min(fromChain.length, toChain.length);
    let at = 0;
    while (at < shortest && fromChain[at] === toChain[at]) at++;

    // `from` is an ancestor of `to`.
    if (at === fromChain.length) {
      return { id1: toChain[at - 1], id2: toChain[at], parentId: toChain[at - 1] };
    }

    // `to` is an ancestor of `from`.
    if (at === toChain.length) {
      return { id1: fromChain[at - 1], id2: fromChain[at], parentId: fromChain[at - 1] };
    }

    return {
      id1: fromChain[at],
      id2: toChain[at],
      parentId: at === 0 ? null : fromChain[at - 1],
    };
  }

  /** An existing combo link between two ids, from the pending index or from the model. */
  function existingComboLink(fromId, toId) {
    const adjacent = mergeList.comboLinkAdj[fromId];
    if (adjacent !== undefined && adjacent[toId] !== undefined) return adjacent[toId].id;

    // Not pending, so ask the model — skipping any that this change has removed.
    const between = model.privateGetLinksBetween(fromId, toId);
    for (let at = 0; at < between.length; at++) {
      const link = between[at];
      if (link._combo && !removed[link.id]) return link.id;
    }

    return null;
  }

  /* ------------------------------------------------------------------ membership */

  /** Removes the first occurrence of a value from an array, if present. */
  function removeFirst(values, value) {
    if (!values) return;
    const at = values.indexOf(value);
    if (at !== -1) values.splice(at, 1);
  }

  /**
   * Takes an item out of its parent combo, deleting the combo if that empties it.
   *
   * The id is removed from **both** member lists without checking which it belongs to, since an id can only be in
   * one and the other call is a cheap no-op.
   */
  function detachFromParent(id) {
    const parentId = propertyOf(id, 'parentId');
    if (!parentId || removed[parentId]) return;

    const combo = comboOf(parentId);
    removeFirst(combo.nodeIds, id);
    removeFirst(combo.linkIds, id);

    const stillPopulated = (combo.nodeIds && combo.nodeIds.length) || combo.linkIds.length;
    if (stillPopulated) setProperty(parentId, '_combo', combo);
    else removeItem(parentId);
  }

  /**
   * Removes an item, its incident links, and its combo if it was the last member.
   *
   * The guard is what makes this safe to call recursively: `detachFromParent` can call back into here when a combo
   * empties, and a combo containing only this item would otherwise recurse without end.
   */
  function removeItem(id) {
    if (removed[id]) return;

    removed[id] = true;

    // A link to a removed item cannot survive.
    removeItems(model.neighbourLinkIds([id]));

    detachFromParent(id);
    delete patches[id];
    dropFromMergeList(id);
  }

  /** Removes several items. */
  function removeItems(ids) {
    ids.forEach(removeItem);
  }

  /**
   * Moves an item into a combo, or out to the top level when `parentId` is null.
   *
   * A node moving **in** records its offset from the new parent, so the parent can later be moved as a unit. A node
   * moving **out** has that offset cleared. The offset is only recorded if there is not one already, so repeated
   * reparenting does not accumulate error.
   *
   * PRESERVED DEVIATION (GAPS §5). Clearing on the way out writes `_offset: undefined`, which `propertyOf` cannot
   * see — see the note there. So moving a node **out and then back in** within one pending change finds the stale
   * offset still readable, skips measuring, and keeps an offset relative to the *old* parent. Not corrected: the
   * fix would be to change `propertyOf`'s tier test, which alters every read in the store.
   *
   * Reparenting to where the item already is does nothing at all, which is what makes this safe to call
   * indiscriminately over a whole selection.
   */
  function reparent(id, parentId) {
    const current = propertyOf(id, 'parentId') || null;
    if (parentId === current) return;

    detachFromParent(id);
    setProperty(id, 'parentId', parentId);

    if (propertyOf(id, 'type') !== 'node') return;

    if (parentId) {
      if (propertyOf(id, '_offset')) return;
      setOffset(id, {
        x: propertyOf(parentId, 'x') - propertyOf(id, 'x'),
        y: propertyOf(parentId, 'y') - propertyOf(id, 'y'),
      });
      return;
    }

    setOffset(id, undefined);
  }

  /** Reparents several items, cleaning up any that have since been removed. */
  function reparentAll(ids, parentId) {
    ids.forEach((id) => {
      reparent(id, parentId);
      if (removed[id]) detachFromParent(id);
    });
  }

  /**
   * Records ids as members of a combo, and marks them for selection.
   *
   * Writes the combo record back only if something actually changed, which is what `addMissing` reports. Nodes and
   * links are handled in one call so the record is written at most once.
   */
  function addToCombo(nodeIds, linkIds, comboId) {
    if (!comboId) return;

    const combo = comboOf(comboId);
    if (!combo) return;

    let changed = false;

    if (nodeIds && combo.nodeIds && nodeIds.length > 0) {
      changed = addMissing(combo.nodeIds, nodeIds);
      markSelected(nodeIds);
    }

    if (linkIds && linkIds.length > 0) {
      changed = addMissing(combo.linkIds, linkIds) || changed;
      markSelected(linkIds);
    }

    if (changed) setProperty(comboId, '_combo', combo);
  }

  /** Adds nodes to a combo and reparents them into it. */
  function addNodesToCombo(nodeIds, comboId) {
    addToCombo(nodeIds, [], comboId);
    reparentAll(nodeIds, comboId);
  }

  /** Adds links to a combo and reparents them into it. */
  function addLinksToCombo(linkIds, comboId) {
    addToCombo([], linkIds, comboId);
    reparentAll(linkIds, comboId);
  }

  /** Every pending item that is a combo node. */
  function pendingComboIds() {
    const ids = [];
    Object.values(patches).forEach((patch) => {
      const isCombo = patch._combo && !!comboOf(patch.id) && propertyOf(patch.id, 'type') === 'node';
      if (isCombo) ids.push(patch.id);
    });
    return ids;
  }

  /**
   * Distance used when spacing combo members.
   *
   * A rectangular combo measures true 2-D distance from the origin, floored just above zero so a node exactly at the
   * centre still has a direction to be pushed in. A circular one uses the first coordinate alone, the radius already
   * being radial.
   */
  function radialDistance(first, second) {
    if (shape !== 'rectangle') return first;
    return Math.max(0.0001, Math.sqrt(first * first + second * second));
  }

  return {
    reset,
    pendingChange,
    // merge list
    addToMergeList,
    dropFromMergeList,
    mergeListEntry,
    // reads
    propertyOf,
    resolvedItem,
    comboOf,
    forEachComboMember,
    pendingComboIds,
    // writes
    patchFor,
    setProperty,
    patchItem,
    setOffset,
    setComboField,
    markSelected,
    // movement
    translateSubtree,
    // ancestry
    ancestryOf,
    connectionBetween,
    existingComboLink,
    // membership
    removeFirst,
    detachFromParent,
    removeItem,
    removeItems,
    reparent,
    reparentAll,
    addToCombo,
    addNodesToCombo,
    addLinksToCombo,
    // geometry
    radialDistance,
  };
}
