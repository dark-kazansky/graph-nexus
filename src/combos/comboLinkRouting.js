/**
 * Routing links to the right level of the combo hierarchy.
 *
 * When nodes are folded into combos, the links between them have to be re-expressed. A link whose
 * endpoints are now inside two different combos is represented by a **combo link** joining those
 * combos, not the original nodes; a link whose endpoints ended up inside the *same* combo becomes
 * internal and is carried by that combo. This module creates, retires and re-parents those links.
 *
 * Extracted from `ex`, the combo pending-change accumulator (artifact 12425-13288). It holds no
 * state of its own — every mutation goes through the accumulator passed in — so unlike the rest of
 * `ex` it lifts out cleanly.
 *
 * Artifact provenance:
 *
 *   `nt` -> `refreshComboLinkFlags`   `it` -> `createComboLink`
 *   `rt` -> `ensureComboLinkFor`      `st` -> `routeRawLinks`
 *   `at` -> `routeComboLink`
 *
 * ---------------------------------------------------------------------------------------------
 * THREE RECONSTRUCTIONS, AND WHY THIS REGION TURNED OUT TO BE RECOVERABLE
 *
 * This region was previously abandoned as unreconstructible. That judgement was wrong, and the
 * reason is worth recording: its damage is dominated by **lost call sites**, not lost code. Only
 * ten literal-substitution sites exist in the region's 1,693 lines, while fourteen functions in
 * `ex` are declared and never called. A lost call site leaves the callee's body intact, so the
 * algorithm survives — only the wiring is missing, and the wiring is recoverable by matching each
 * dead function's *shape* against the damaged statement that needs it.
 *
 * `ensureComboLinkFor` alone contained three separate injuries, and each dead function it needed
 * was identifiable by arity and return shape:
 *
 *   1. `const e = t.id * (180 / Math.PI)`  (signature 7: a call replaced by a radians conversion)
 *      `e` is then read for `.id1`, `.id2` and `.parentId`. Exactly one function in `ex` returns
 *      that shape — `connectionBetween` (`tt`), which returns `{id1, id2, parentId}` — and it is
 *      dead. So `e = connectionBetween(t.id)`.
 *
 *   2. `const o = rt(e.id1, nt, t => false)` — a three-argument call to a one-parameter function,
 *      which cannot be right. This is the "callee replaced by another in-scope function" variant.
 *      `createComboLink` (`it`) takes exactly three parameters, is dead, and returns an object with
 *      the `.id` the next line reads. So the callee is `createComboLink`.
 *
 *   3. That call's second argument, `nt`, is a *function* where an endpoint id belongs, and its
 *      third, `t => false`, is a lambda where a template object belongs. Both are corruptions of
 *      the surrounding scope's bindings: the second is `e.id2` (the partner of `e.id1` already in
 *      argument one), and the third is `t`, the raw link being routed — `createComboLink` clones
 *      its third argument as a style template, and mirroring the original link is the only reading
 *      that makes the resulting combo link resemble what it replaces.
 *
 * The first two are firm; the third argument's identity is inferred from `createComboLink`'s body
 * and is flagged in GAPS section 5.
 * ---------------------------------------------------------------------------------------------
 */

import { cloneDeep, isFiniteNumber } from '../chart/coreUtils.js';

/**
 * Builds the combo link-routing operations.
 *
 * @param {object} deps
 * @param {object} deps.pending      the combo pending-change accumulator (`createComboPendingChanges`)
 * @param {object} deps.model        the chart model (`s`)
 * @param {Function} deps.generateId mints a fresh item id (`o`)
 * @param {object} [deps.defaultStyles] optional `{comboLinks: {...}}` style defaults (`t.defaultStyles`)
 * @returns {object} the routing operations
 */
export function createComboLinkRouting({ pending, model, generateId, defaultStyles }) {
  /** Whether an item is already scheduled for removal, in which case it is not worth routing. */
  const isBeingRemoved = id => Boolean(pending.pendingChange().idsToRemoveMap[id]);

  /**
   * Recomputes a combo link's arrowheads and hidden flag from the links it stands for.
   *
   * A combo link aggregates several underlying links, which may point in either direction. Its
   * `a1`/`a2` arrowheads are therefore the **union** of its members' arrowheads, mapped onto the
   * combo link's own orientation — a member pointing the opposite way contributes its `a2` to the
   * combo link's `a1`. The loop exits as soon as both ends have an arrow, since nothing further can
   * change the answer.
   *
   * `hi` (hidden) is the opposite: an **intersection**. The combo link is hidden only while every
   * member is hidden, so one visible member makes it visible.
   *
   * @param {string} comboLinkId
   */
  function refreshComboLinkFlags(comboLinkId) {
    if (isBeingRemoved(comboLinkId)) return;

    const ownFirstEndpoint = pending.propertyOf(comboLinkId, 'id1');
    const memberIds = pending.comboOf(comboLinkId).linkIds;
    const memberCount = memberIds.length;

    let hasArrowAtFirst = false;
    let hasArrowAtSecond = false;
    let allHidden = true;

    for (let i = 0; i < memberCount; i += 1) {
      const memberArrowAtFirst = Boolean(pending.propertyOf(memberIds[i], 'a1'));
      const memberArrowAtSecond = Boolean(pending.propertyOf(memberIds[i], 'a2'));

      // RECONSTRUCTION (signature 7). The artifact reads `(n[t] * (180 / Math.PI)).id1`, a radians
      // conversion standing where a call belonged — and the result is immediately dereferenced for
      // `.id1`, so the call returned an item. `resolvedItem` is the accumulator's item lookup.
      const sameOrientation = ownFirstEndpoint === pending.resolvedItem(memberIds[i]).id1;

      hasArrowAtFirst = hasArrowAtFirst || (sameOrientation ? memberArrowAtFirst : memberArrowAtSecond);
      hasArrowAtSecond = hasArrowAtSecond || (sameOrientation ? memberArrowAtSecond : memberArrowAtFirst);
      if (hasArrowAtFirst && hasArrowAtSecond) break;
    }

    for (let i = 0; i < memberCount; i += 1) {
      if (!pending.propertyOf(memberIds[i], 'hi')) {
        allHidden = false;
        break;
      }
    }

    pending.patchItem({
      id: comboLinkId, a1: hasArrowAtFirst, a2: hasArrowAtSecond, hi: allHidden,
    });
  }

  /**
   * Mints a combo link between two ids, styled after a template.
   *
   * The template is cloned with underscore-prefixed keys stripped, because those are internal
   * bookkeeping fields on the source item and must not be inherited by the new link.
   *
   * Configured combo-link defaults are then layered on top. Each is applied only when present, and
   * the numeric ones only when actually numeric, so a partially specified `defaultStyles.comboLinks`
   * leaves the template's own values alone rather than overwriting them with `undefined`.
   *
   * The new link starts with no parent and an empty member list; callers attach it.
   *
   * @param {string} firstEndpointId
   * @param {string} secondEndpointId
   * @param {object} template item to inherit styling from
   * @returns {object} the new combo link
   */
  function createComboLink(firstEndpointId, secondEndpointId, template) {
    const link = cloneDeep(template, key => cloneDeep.filterUnderscores(key));

    link.id = generateId();
    link.id1 = firstEndpointId;
    link.id2 = secondEndpointId;

    const comboLinkDefaults = defaultStyles?.comboLinks;
    if (comboLinkDefaults) {
      if (isFiniteNumber(comboLinkDefaults.b1)) link.b1 = comboLinkDefaults.b1;
      if (isFiniteNumber(comboLinkDefaults.b2)) link.b2 = comboLinkDefaults.b2;
      if (comboLinkDefaults.c) link.c = comboLinkDefaults.c;
      if (comboLinkDefaults.ls) link.ls = comboLinkDefaults.ls;
      if (isFiniteNumber(comboLinkDefaults.w)) link.w = comboLinkDefaults.w;
    }

    link.off = 0;
    link.parentId = undefined;
    link._combo = { linkIds: [] };

    return link;
  }

  /**
   * Finds, or creates, the combo link that should carry a given raw link.
   *
   * See the header for the three reconstructions in this function.
   *
   * @param {object} rawLink the underlying link being represented
   * @returns {string} the id of the combo link that carries it
   */
  function ensureComboLinkFor(rawLink) {
    // RECONSTRUCTION 1. `connectionBetween` lifts the link's endpoints to the shallowest level at
    // which they differ, which is the level the combo link belongs at.
    const connection = pending.connectionBetween(rawLink.id);

    let comboLinkId = pending.existingComboLink(connection.id1, connection.id2);

    if (!comboLinkId) {
      // RECONSTRUCTIONS 2 and 3: the callee, and its second and third arguments.
      const created = createComboLink(connection.id1, connection.id2, rawLink);
      comboLinkId = created.id;
      pending.addToMergeList(created);

      // A combo link between two children of the same combo is owned by that combo. At top level
      // `parentId` is null and there is nothing to attach it to.
      if (connection.parentId !== null) {
        pending.addLinksToCombo([comboLinkId], connection.parentId);
      }
    }

    return comboLinkId;
  }

  /**
   * Re-parents a batch of raw links to whichever combo should now own them.
   *
   * Each link falls into one of three cases, decided by where its endpoints now live:
   *
   *   - **Neither endpoint is inside a combo.** The link belongs at top level. It only needs work
   *     if it is currently parented somewhere, in which case it is moved out.
   *   - **Both endpoints share a parent**, or one endpoint *is* the other's parent. The link is
   *     internal to that combo, which takes ownership.
   *   - **Otherwise** the endpoints are in different combos, and the link is represented by a combo
   *     link at the shallowest differing level.
   *
   * The work is done in two passes over the grouped result. The first (`addToCombo`) registers the
   * links as members of their new owners; the second (`reparentAll`) sets each link's `parentId`.
   * Separating them matters because membership lists and parent pointers are two halves of the same
   * relationship, and a link must be a member of its new owner before anything reads its parent.
   *
   * @param {object[]} rawLinks
   */
  function routeRawLinks(rawLinks) {
    /** New owner id -> link ids moving into it. */
    const byNewOwner = {};
    /** Links moving out to top level. */
    const toTopLevel = [];

    rawLinks.forEach(link => {
      if (isBeingRemoved(link.id)) return;

      const firstParent = pending.propertyOf(link.id1, 'parentId');
      const secondParent = pending.propertyOf(link.id2, 'parentId');

      if (firstParent || secondParent) {
        let newOwner;
        if (firstParent === secondParent || firstParent === link.id2) {
          newOwner = firstParent;
        } else if (secondParent === link.id1) {
          newOwner = secondParent;
        } else {
          newOwner = ensureComboLinkFor(link);
        }

        if (link.parentId !== newOwner) {
          if (!byNewOwner[newOwner]) byNewOwner[newOwner] = [];
          byNewOwner[newOwner].push(link.id);
        }
      } else if (link.parentId !== null) {
        toTopLevel.push(link.id);
      }
    });

    const newOwnerIds = Object.keys(byNewOwner);

    newOwnerIds.forEach(ownerId => {
      pending.addToCombo([], byNewOwner[ownerId], ownerId);
    });
    pending.addToCombo([], toTopLevel, null);

    newOwnerIds.forEach(ownerId => {
      pending.reparentAll(byNewOwner[ownerId], ownerId);
    });
    pending.reparentAll(toTopLevel, null);
  }

  /**
   * Attaches a single combo link to the correct owner.
   *
   * The narrow case of `routeRawLinks` for a link that is already a combo link: if one endpoint is
   * the other's parent the link is internal to it, otherwise it sits with the first endpoint's
   * parent. Falls back to top level when neither applies.
   *
   * @param {object} comboLink
   */
  function routeComboLink(comboLink) {
    if (isBeingRemoved(comboLink.id)) return;

    const firstParent = pending.propertyOf(comboLink.id1, 'parentId');
    const secondParent = pending.propertyOf(comboLink.id2, 'parentId');
    const owner = secondParent === comboLink.id1 ? secondParent : firstParent;

    pending.addLinksToCombo([comboLink.id], owner || null);
  }

  return {
    refreshComboLinkFlags,
    createComboLink,
    ensureComboLinkFor,
    routeRawLinks,
    routeComboLink,
  };
}
