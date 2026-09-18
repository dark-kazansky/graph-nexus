/**
 * Moving items between combos.
 *
 * Transferring a node into a combo is more than reassigning a parent. Links touching it have to be
 * re-expressed at the right level of the hierarchy, combos left empty by the move have to be hidden,
 * combos that gained members have to be resized, and all of that has to happen in an order where each
 * step can rely on the previous one. This module holds those mechanics; `uncombine` uses the same
 * machinery with a null destination.
 *
 * Extracted from `ax`, the public combo API (artifact 13543-13610).
 *
 * Artifact provenance:
 *
 *   `Y` -> `resizeChangedCombos`   `Z` -> `validateTransferTargets`
 *   `O` -> `rerouteNeighbourLinks` `P` -> `applyTransfer`
 *
 * ORDERING IS THE WHOLE DESIGN. Two different traversal orders appear here and they run opposite ways:
 *
 *   - **Resizing goes deepest-first.** A combo's size depends on its children's sizes, so the innermost
 *     must settle before anything containing it is measured.
 *   - **Emptiness checks go shallowest-first.** Deciding whether a combo is empty depends on whether
 *     its children have already been marked empty, and a child is marked before its parent is asked.
 *
 * Getting either backwards produces plausible-looking output that is wrong only for nested combos,
 * which is exactly the case least likely to be noticed.
 */

import { toIdSet } from './comboItemBuilders.js';
import { collectDescendants } from './comboQueries.js';
import { toArray } from '../chart/coreUtils.js';

/**
 * Recomputes the layout and size of every combo whose contents changed.
 *
 * **Deepest first**, so a parent is measured only after its children have settled.
 *
 * The growth calculation is the subtle part. `layoutCombo` returns the radius the combo now needs; the
 * current radius comes from its stored open-combo dimensions. Their difference is how much it must
 * grow — but only for an **open** combo, because a closed one is drawn at a fixed size regardless of
 * what it contains, so its contents' layout cannot change its footprint.
 *
 * The final guard means a shrink is applied only when resizing was explicitly requested: with no
 * options, or with `resize` set, any change goes through, but otherwise only growth does. That stops
 * an unrelated operation from silently shrinking combos the user has sized by hand.
 *
 * @param {object} pending the combo pending-change accumulator
 * @param {Function} ancestryDepthOf returns nesting depth for an id
 * @param {{resize?: boolean}} [options]
 * @param {string[]} [comboIds] defaults to every combo whose contents changed
 */
export function resizeChangedCombos(
  pending,
  ancestryDepthOf,
  options,
  comboIds = pending.getChangingComboNodeIds(),
) {
  const deepestFirst = [...comboIds].sort((a, b) => ancestryDepthOf(b) - ancestryDepthOf(a));

  deepestFirst.forEach(comboId => {
    const combo = pending.getNodeComboProperty(comboId);
    const openStyle = pending.getNodeProperty(comboId, 'oc') || {};
    const currentRadius = pending.getDiameterFromExtents(openStyle.w, openStyle.h) / 2;
    const requiredRadius = pending.layoutCombo(comboId, undefined, options);
    const growth = combo.open ? requiredRadius - currentRadius : 0;

    if (!options || options.resize || growth > 0) {
      pending.adjustForNewComboSize(comboId, growth);
    }
  });
}

/**
 * Checks that a transfer is legal, and returns the nodes to move.
 *
 * Three rejections, all thrown rather than reported, because each indicates a caller error rather than
 * a runtime condition:
 *
 *   - an `undefined` destination. Note that **`null` is valid** — it means "move to top level" — so this
 *     is specifically about the argument being absent rather than empty.
 *   - an id that does not exist.
 *   - moving a combo **into its own descendant**, which would create a cycle. Caught by building the
 *     destination's ancestry as a set and rejecting any id in it.
 *
 * Links among the ids are silently skipped: only nodes are transferred, and their links are re-routed
 * afterwards by `rerouteNeighbourLinks`.
 *
 * Returns the nodes twice over — as a map for lookup and as an ordered list — because the caller needs
 * both, and the order is the caller's order, which determines final placement.
 *
 * @param {object} deps
 * @param {object} deps.model
 * @param {Function} deps.ancestryIdsOf
 * @param {string|null} destinationId
 * @param {string[]} ids
 * @returns {{nodes: Object<string, object>, order: string[]}}
 */
export function validateTransferTargets({ model, ancestryIdsOf }, destinationId, ids) {
  const nodes = {};
  const order = [];

  if (destinationId === undefined) {
    throw new Error('[combo().transfer] function must be passed a valid transfer destination');
  }

  // Only build the ancestry when there is a destination; top level has none.
  const destinationAncestry = destinationId ? toIdSet(ancestryIdsOf(destinationId)) : {};

  toArray(ids).forEach(id => {
    const item = model.getByID(id);
    if (!item) throw new Error('[combo().transfer] function must be passed valid ids');
    if (destinationAncestry[item.id]) {
      throw new Error('[combo().transfer] cannot transfer a combo inside itself');
    }
    if (item.type === 'node') {
      nodes[item.id] = item;
      order.push(item.id);
    }
  });

  return { nodes, order };
}

/**
 * Re-expresses every link touching the moved nodes at its new level in the hierarchy.
 *
 * Links are separated into two kinds because they need opposite treatment. A **combo link** stands for
 * a group of underlying links, so it is re-parented itself *and* its members are collected for
 * re-routing — the members may now belong somewhere else entirely, or need no combo link at all. A
 * **raw link** is simply re-routed.
 *
 * Order matters: combo links are re-parented first, so that when the raw links are routed the combo
 * links they might attach to are already where they belong.
 *
 * @param {object} deps
 * @param {object} deps.model
 * @param {object} deps.routing combo link routing (`createComboLinkRouting`)
 * @param {string[]} nodeIds the moved nodes
 */
export function rerouteNeighbourLinks({ model, routing }, nodeIds) {
  const rawLinks = {};
  const comboLinks = {};

  model.neighbourLinkIds(nodeIds).forEach(linkId => {
    const link = model.getLinkByID(linkId);
    if (!link) return;

    if (link._combo) {
      comboLinks[link.id] = link;
      link._combo.linkIds.forEach(memberId => {
        const member = model.getLinkByID(memberId);
        if (member) rawLinks[member.id] = member;
      });
    } else {
      rawLinks[link.id] = link;
    }
  });

  Object.values(comboLinks).forEach(routing.routeComboLink);
  routing.routeRawLinks(Object.values(rawLinks));
}

/**
 * Performs a transfer: moves the nodes, re-routes their links, and works out what to show and hide.
 *
 * `toShow` and `toHide` are **output parameters**, appended to rather than returned. Preserved from the
 * artifact, which threads them through several stages; flagged because the signature makes them look
 * like inputs.
 *
 * The two visibility decisions are worth spelling out.
 *
 * **Showing.** Visible nodes being moved are collected as show candidates, then the whole list is
 * discarded if the destination is itself visible — in that case they will be visible by virtue of being
 * inside it, and an explicit show would be redundant. Only a *hidden* destination requires them to be
 * shown deliberately.
 *
 * **Hiding.** Every combo that lost a member is a candidate to be hidden, since a combo with nothing
 * visible in it should not be drawn. Each is checked **shallowest-first**, and that ordering has a
 * consequence worth knowing — see the note on `childAlreadyEmpty` below: a nested emptied branch
 * collapses only one level per operation, not all at once.
 *
 * @param {object} deps
 * @param {object} deps.model
 * @param {object} deps.routing
 * @param {Function} deps.ancestryDepthOf
 * @param {object} pending the accumulator
 * @param {Object<string, object>} nodes nodes being moved, keyed by id
 * @param {string[]} order the order to move them in
 * @param {string|null} destinationId
 * @param {string[]} toShow OUTPUT — appended to
 * @param {string[]} toHide OUTPUT — appended to
 */
export function applyTransfer(
  { model, routing, ancestryDepthOf },
  pending,
  nodes,
  order,
  destinationId,
  toShow,
  toHide,
) {
  /** Parent id -> whether it has been determined empty. `false` means "candidate, not yet decided". */
  const emptinessCandidates = {};

  pending.transferNodesToCombo(order, destinationId);

  /** Every item affected, including the descendants of any moved combo. */
  const affected = {};

  Object.values(nodes).forEach(node => {
    affected[node.id] = node;

    if (node._combo) {
      collectDescendants({ model }, node, null, true).nodes.forEach(descendant => {
        affected[descendant.id] = descendant;
      });
    }

    if (!node.hi) toShow.push(node.id);
    if (node.parentId) emptinessCandidates[node.parentId] = false;
  });

  // Removals also empty their parents, so those count as candidates too.
  pending.getIdsToRemove().forEach(removedId => {
    const parentId = pending.getProperty(removedId, 'parentId');
    if (parentId) emptinessCandidates[parentId] = false;
  });

  rerouteNeighbourLinks({ model, routing }, Object.keys(affected));

  // A visible destination makes an explicit show redundant.
  if (toShow.length > 0 && !pending.getProperty(destinationId, 'hi')) {
    toShow.length = 0;
  }

  const shallowestFirst = Object.keys(emptinessCandidates)
    .sort((a, b) => ancestryDepthOf(a) - ancestryDepthOf(b));

  shallowestFirst.forEach(comboId => {
    if (pending.removingItem(comboId)) return;

    let hasVisibleContent = false;
    pending.forEachChild(comboId, childId => {
      const childHidden = pending.getProperty(childId, 'hi');
      /**
       * A child already determined empty does not count as content.
       *
       * ⚠️ **This condition is unreachable as the artifact orders the traversal.** Candidates are
       * visited shallowest-first, so a parent is always examined *before* any of its children have
       * been marked, and `emptinessCandidates[childId]` is therefore still `false` (its initial
       * "candidate, undecided" value) or absent. It can never be `true` at the moment it is read.
       *
       * The check only makes sense under the *opposite* order, which is presumably what was intended:
       * with deepest-first, an emptied child would already be marked and its parent would collapse
       * too, so a whole emptied branch would disappear in one operation instead of one level at a time.
       *
       * Preserved as the artifact has it, and the tests assert the actual (one-level) behaviour so that
       * changing the sort shows up as a deliberate change. Reversing it is a plausible bug fix but a
       * real behaviour change — nested combos would start vanishing in cases where they currently
       * linger — so it is yours to decide. See GAPS section 5.
       */
      const childAlreadyEmpty = emptinessCandidates[childId]
        && emptinessCandidates[childId] !== false;
      if (!childHidden && !childAlreadyEmpty) hasVisibleContent = true;
    });

    if (!hasVisibleContent) {
      emptinessCandidates[comboId] = true;
      toHide.push(comboId);
    }
  });
}
