/**
 * Mutable node/link model store.
 *
 * Artifact provenance (20751-21328):
 *   `jM` -> `isFullyBackedOff`
 *   `KM` -> `createItemModel`   (PARTIAL: erased operands are injected seams)
 */
import { cloneDeep, forEachValue, idWithoutSuffix, mergeInto } from '../chart/coreUtils.js';

/** Artifact `jM` (20751): a link is excluded from offset processing once fully backed off. */
export function isFullyBackedOff(link) {
  return (link?.b1 || 0) + (link?.b2 || 0) >= 1;
}

/**
 * Mutable item/model store reconstructed from artifact `KM` (20751–21328).
 *
 * The artifact lost operands for ID ancestry decoding, consistency propagation, attached-link
 * propagation, and property metadata. Those operations are explicit seams rather than guessed:
 * callers may inject the original domain implementations when available.
 */
export function createItemModel({
  normalizeId = idWithoutSuffix,
  ancestryParts = id => [id],
  ensureConsistency: propagateConsistency = () => {},
  updateAttachedLinks: propagateAttachedLinks = () => {},
  cloneItem = value => cloneDeep(value, undefined, cloneDeep.dPropFilter),
  isGeometryProperty = () => false,
  isHaloProperty = () => false,
} = {}) {
  let nodes = {};
  let links = {};
  let rawItems = null;
  let shownNodes = null;
  let shownLinks = null;
  let shownLinkIds = null;
  let shownNodeCount = 0;
  const revealedLinks = new Set();

  const invalidateRaw = () => { rawItems = null; };
  const invalidateShown = () => {
    shownNodes = null;
    shownLinks = null;
    shownLinkIds = null;
  };
  const invalidateAll = () => { invalidateRaw(); invalidateShown(); };

  function getNodeByID(id) { return nodes[normalizeId(id)] || null; }
  function getLinkByID(id) { return links[normalizeId(id)] || null; }
  function getByID(id) { return getNodeByID(id) || getLinkByID(id); }
  function getByIdAndType(id, type) {
    return type === 'node' ? getNodeByID(id) : type === 'link' ? getLinkByID(id) : getByID(id);
  }
  function getNodes() { return nodes; }
  function getLinks() { return links; }
  function getRevealedLinks() { return revealedLinks; }
  function isRevealedLink(id) { return revealedLinks.has(id); }
  function hidden(id) { return Boolean(getByID(id)?.hi); }
  function isSelfLink(idOrLink) {
    const link = typeof idOrLink === 'object' ? idOrLink : getLinkByID(idOrLink);
    return Boolean(link && link.id1 === link.id2);
  }

  function load(nextNodes, nextLinks) {
    nodes = nextNodes;
    links = nextLinks;
    revealedLinks.clear();
    invalidateAll();
  }

  function setItem(item) {
    const dictionary = item.type === 'node' ? nodes : links;
    const previous = dictionary[item.id];
    dictionary[item.id] = item;
    if (previous) {
      if (previous._combo) item._combo = previous._combo;
      if (previous.parentId) item.parentId = previous.parentId;
      if (previous._offset) item._offset = previous._offset;
    }
    invalidateAll();
  }

  function mergeNodes(items) {
    const merged = [];
    forEachValue(items, item => {
      nodes[item.id] = mergeInto(nodes[item.id] || {}, item);
      nodes[item.id]._noHalos = false;
      merged.push(nodes[item.id]);
    });
    invalidateAll();
    return merged;
  }

  function mergeLinks(items) {
    const withoutOffsets = {};
    forEachValue(items, item => {
      links[item.id] = mergeInto(links[item.id] || {}, item);
      links[item.id]._noHalos = false;
      if (links[item.id].off === undefined) withoutOffsets[item.id] = links[item.id];
    });
    invalidateAll();
    return withoutOffsets;
  }

  function mergeItemProps(props) {
    const item = getByID(props.id);
    if (item) mergeInto(item, props);
    invalidateAll();
    return item;
  }

  function removeItems(ids, onAggregateRemoved) {
    const deletedNodes = {};
    const deletedLinks = {};
    ids.forEach(id => {
      if (links[id]) { removeRevealedLink(id); deletedLinks[id] = links[id]; delete links[id]; }
      if (nodes[id]) { deletedNodes[id] = true; delete nodes[id]; }
    });
    forEachValue(links, (link, id) => {
      if (deletedNodes[link.id1] || deletedNodes[link.id2]) {
        if (link._isAggregate && onAggregateRemoved) onAggregateRemoved(id);
        removeRevealedLink(id);
        deletedLinks[id] = link;
        delete links[id];
      }
    });
    invalidateAll();
    return { deletedNodes, deletedLinks };
  }

  function destroy() {
    nodes = {};
    links = {};
    revealedLinks.clear();
    invalidateAll();
  }

  function getRawItems() {
    if (!rawItems) rawItems = [...Object.values(links), ...Object.values(nodes)];
    return rawItems;
  }

  function idsToLinksDict(ids) {
    const result = {};
    ids.forEach(id => { if (links[id]) result[id] = links[id]; });
    return result;
  }

  function getAncestryIds(id, omitSyntheticComboLink = false) {
    let current = id;
    const result = [];
    let depth = 0;
    do {
      if (!(omitSyntheticComboLink && depth === 1 && String(current).includes('_combolink'))) result.unshift(current);
      current = getByID(current)?.parentId;
      depth++;
    } while (current);
    return result;
  }

  function ancestryItems(id) {
    const ids = ancestryParts(id);
    return ids.map(part => getByID(part)).map(item => item || null);
  }
  function parentItems(id) { const result = getAncestryIds(id); result.pop(); return result.map(getByID); }
  function allParentsOpen(id, includeVisibility = false) {
    const item = getByID(id);
    return !item?.parentId || parentItems(id).every(parent => parent && parent._combo && parent._combo.open && (!includeVisibility || !parent.hi));
  }
  function allParentsVisible(id) {
    const item = getByID(id);
    return Boolean(item) && (!item.parentId || parentItems(id).every(parent => !parent?.hi));
  }
  function topParentId(id) {
    let result = id;
    let parentId = getByID(result)?.parentId;
    while (parentId) {
      result = parentId;
      const next = getByID(result)?.parentId;
      parentId = next === result ? null : next;
    }
    return result;
  }
  function isComboId(id, type) { return Boolean(getByIdAndType(id, type)?._combo); }
  function isTopComboId(id, type) { const item = getByIdAndType(id, type); return Boolean(item?._combo && !item.parentId); }

  function firstVisibleItemInAncestry(id) {
    const item = getByID(id);
    if (!item || item.hi) return null;
    if (item.type === 'link' && revealedLinks.has(id) && bothEndsShown(id)) return item;
    const chain = parentItems(id); chain.push(item);
    let visible = null;
    chain.every(candidate => {
      if (!candidate || candidate.hi) { visible = null; return false; }
      if (candidate.id === id) { visible = item; return false; }
      if (candidate._combo) { visible = candidate; return candidate._combo.open; }
      return false;
    });
    return visible;
  }

  function bothEndsShown(idOrLink) {
    const link = typeof idOrLink === 'object' ? idOrLink : getLinkByID(idOrLink);
    if (!link || link.hi) return false;
    if (!link.parentId) return true;
    if (!allParentsVisible(link.parentId)) return false;
    const first = firstVisibleItemInAncestry(link.id1);
    if (link.id1 === link.id2 && first) return true;
    const second = firstVisibleItemInAncestry(link.id2);
    return Boolean(first && second && first.id !== second.id);
  }
  function bothEndsForeground(idOrLink) {
    const link = typeof idOrLink === 'object' ? idOrLink : getLinkByID(idOrLink);
    return Boolean(link && !getNodeByID(link.id1)?.bg && !getNodeByID(link.id2)?.bg);
  }

  function ensureShownItemsCached(force = false) {
    if (!shownNodes || !shownLinks || force) {
      shownNodes = {};
      shownNodeCount = 0;
      Object.values(nodes).forEach(node => {
        if (!node.hi && allParentsOpen(node.id, true)) { shownNodes[node.id] = node; shownNodeCount++; }
      });
      shownLinks = {};
      Object.values(links).forEach(link => {
        const explicitlyRevealed = revealedLinks.has(link.id)
          || link._aggregateChildren?.some(id => revealedLinks.has(id));
        if (!link.hi && (explicitlyRevealed ? bothEndsShown(link) : allParentsOpen(link.id, true))) shownLinks[link.id] = link;
      });
      shownLinkIds = Object.keys(shownLinks);
    }
    return shownNodeCount;
  }
  function getShownNodes() { ensureShownItemsCached(); return shownNodes; }
  function getShownLinks() { ensureShownItemsCached(); return shownLinks; }
  function getShownLinkIds() { ensureShownItemsCached(); return shownLinkIds; }
  function isItemShown(id) { ensureShownItemsCached(); return Boolean(shownNodes[id] || shownLinks[id]); }

  function addRevealedLinks(byId) {
    const added = [];
    Object.keys(byId).forEach(id => {
      if (byId[id] && getLinkByID(id)) { revealedLinks.add(id); added.push(getLinkByID(id)); }
    });
    invalidateShown();
    return added;
  }
  function removeRevealedLink(id) { const removed = revealedLinks.delete(id); if (removed) invalidateShown(); }
  function canBeRevealed(id) { const link = getLinkByID(id); return Boolean(link && !link._combo); }

  function setLinkOffset(id, offset) { const link = links[id]; if (!link) return false; link.off = offset; return true; }
  function processOffsets(groups, selectedGroups, includeGhosted, endpointMapper, setter, excludeAggregates) {
    const mapEndpoints = endpointMapper || (link => link);
    const normalizeZero = value => value === 0 ? 0 : value;
    const normalizedOffset = link => {
      let offset = link.off === undefined ? 1e6 : link.off;
      const endpoints = mapEndpoints(link, []);
      if (endpoints.id1 > endpoints.id2) offset = normalizeZero(-offset);
      return offset;
    };
    forEachValue(selectedGroups || groups, (_selected, key) => {
      let ids = groups[+key];
      if (!includeGhosted) ids = ids.filter(id => !links[id]?.gh);
      ids = ids.filter(id => links[id] && !isFullyBackedOff(links[id]));
      if (excludeAggregates) ids = ids.filter(id => !links[id]._parentAggregate);
      ids.sort((left, right) => normalizedOffset(links[left]) - normalizedOffset(links[right]) || String(left).localeCompare(String(right)));
      if (!ids.length) return;
      const first = mapEndpoints(links[ids[0]], []);
      const self = first.id1 === first.id2;
      const spacing = self ? 20 : 40;
      const start = self ? 0 : -0.5 * spacing * (ids.length - 1);
      ids.forEach((id, index) => {
        const link = links[id];
        const endpoints = mapEndpoints(link, []);
        let offset = start + index * spacing;
        if (endpoints.id1 > endpoints.id2) offset = -offset;
        setter(link, normalizeZero(offset));
      });
    });
  }

  function moveNode(id, x, y, onMoved) {
    const node = nodes[id];
    if (!node) return;
    if (node._combo) {
      const dx = x - node.x, dy = y - node.y;
      visitNodeAndAllChildNodes(id, child => { child.x += dx; child.y += dy; onMoved(child.id); });
    } else { node.x = x; node.y = y; onMoved(id); }
  }
  function visitNodeAndAllChildNodes(id, visit) {
    const queue = [id];
    while (queue.length) {
      const node = nodes[queue.shift()];
      if (!node) continue;
      visit(node);
      if (node._combo) queue.push(...node._combo.nodeIds);
    }
  }
  function findAllComboChildren(into, id) {
    const item = nodes[id] || links[id];
    if (!item?._combo) return;
    if (item.type === 'node') item._combo.nodeIds.forEach(childId => { if (nodes[childId]?._combo) findAllComboChildren(into, childId); into.push(childId); });
    item._combo.linkIds.forEach(childId => into.push(childId));
  }

  function setProp(ids, prop, value) {
    const changed = new Set();
    ids.forEach(id => { const item = getByID(id); if (item) { item[prop] = value; changed.add(id); } });
    ensureConsistency(prop, changed);
    return changed;
  }
  function hasProp(id, prop) { return Boolean(getByID(id)?.[prop]); }
  function ensureConsistency(prop, changed = new Set()) {
    propagateConsistency(nodes, links, prop, changed);
    if (prop === 'hi') invalidateShown();
  }
  function updateAttachedLinks(changedNodeIds, prop, callback) {
    const aggregateParents = {};
    forEachValue(links, link => {
      if (link[prop] && !nodes[link.id1]?.[prop] && !nodes[link.id2]?.[prop]
          && (changedNodeIds[link.id1] || changedNodeIds[link.id2])) {
        link[prop] = false;
        if (link.parentId && links[link.parentId]) aggregateParents[link.parentId] = true;
      }
    });
    propagateAttachedLinks(aggregateParents, prop, links, callback);
    invalidateShown();
  }

  function applyChanges(changes, matchByPattern, moveNodes, forbidParentChanges, allowAggregateBackground = true) {
    const dirtied = new Set(), moved = new Set(), resized = new Set(), images = new Set();
    let buffersAffected = 0, hiddenChanged = false;
    changes.forEach(change => {
      const id = normalizeId(change.id);
      const matches = matchByPattern
        ? getRawItems().filter(item => new RegExp(id, 'im').test(item.id))
        : [getByID(id)].filter(Boolean);
      matches.forEach(item => {
        const patch = cloneItem(change);
        if (moveNodes && item.type === 'node' && (patch.x !== undefined || patch.y !== undefined)) {
          moveNode(item.id, patch.x ?? item.x, patch.y ?? item.y, movedId => moved.add(movedId));
        }
        let onlyMoved = true;
        forEachValue(patch, (value, key) => {
          if (key === 'id' || key === 'type' || key === 'x' || key === 'y') return;
          onlyMoved = false;
          if ((key === 'id1' || key === 'id2') && value !== item[key]) throw new Error('You cannot change the ends of an existing link');
          if (key === 'parentId' && forbidParentChanges && value !== item[key]) throw new Error('You cannot manually change the parentId of an item');
          if (key === 'hi' && item._isAggregate) return;
          if (key === 'bg' && !allowAggregateBackground && item._isAggregate && value !== Boolean(item[key])) return;
          if ((key === 'w' || key === 'h') && item.type === 'node' && (value !== 'auto' || item[key] === 'auto')) resized.add(item);
          if (key === 'oc' && item.oc) item.oc = mergeInto(item.oc, value);
          else item[key] = value;
          if (key === 'hi' || key === 'bg' || key === 'parentId') hiddenChanged = true;
          if (key === 'g' || key === 'u' || key === 't1' || key === 't2') images.add(item);
          if (isHaloProperty(key)) item._noHalos = false;
          buffersAffected = Math.max(buffersAffected, isGeometryProperty(key) ? 1 : 2);
        });
        (onlyMoved ? moved : dirtied).add(item.id);
      });
    });
    if (hiddenChanged) invalidateShown();
    return { changeSets: { dirtied, moved, hidden: hiddenChanged, resized, images }, buffersAffected };
  }

  function serializeItems() {
    return getRawItems().filter(item => !item._combo && !item._aggregateChildren)
      .map(item => cloneDeep(item, cloneDeep.filterUnderscores, cloneDeep.dPropFilter));
  }
  function getArrowheadsRelativeToParentAggregateIdOrder(linkId, firstParentId, secondParentId) {
    const link = getLinkByID(linkId); if (!link) return undefined;
    const firstAncestry = getAncestryIds(link.id1), secondAncestry = getAncestryIds(link.id2);
    return {
      a1: Boolean(link.a1 && (firstAncestry.includes(firstParentId) || secondAncestry.includes(firstParentId))),
      a2: Boolean(link.a2 && (secondAncestry.includes(secondParentId) || firstAncestry.includes(secondParentId))),
    };
  }
  function getAggregateLinkArrows(firstParentId, secondParentId, childIds) {
    let a1 = false, a2 = false;
    childIds.forEach(id => { const arrows = getArrowheadsRelativeToParentAggregateIdOrder(id, firstParentId, secondParentId); if (arrows) { a1 ||= arrows.a1; a2 ||= arrows.a2; } });
    return { a1, a2 };
  }
  function _validateCombos() {
    const childrenByParent = {};
    const recordParent = item => {
      if (!item.parentId) return;
      const parent = getByID(item.parentId);
      if (!parent) throw new Error(`The ${item.type} '${item.id}' has parentId = '${item.parentId}' but the parent item is not present in the model.`);
      if (!parent._combo) throw new Error(`The ${item.type} '${item.id}' has parentId = '${item.parentId}' but the parent item has no _combo property.`);
      (childrenByParent[item.parentId] ||= {})[item.id] = true;
    };
    getRawItems().forEach(recordParent);
    getRawItems().forEach(combo => {
      if (!combo._combo) return;
      const listed = {};
      [...(combo._combo.nodeIds || []), ...(combo._combo.linkIds || [])].forEach(id => {
        listed[id] = true;
        const child = getByID(id);
        if (!child) throw new Error(`The combo ${combo.type} '${combo.id}' has a child item '${id}' in its _combo property, but this item is not present in the model.`);
        if (!childrenByParent[combo.id]?.[id]) throw new Error(`The combo ${combo.type} '${combo.id}' has a child item '${id}' in its _combo property, but this item's parentId property is ${child.parentId ? `set to '${child.parentId}'` : 'undefined.'}`);
      });
      Object.keys(childrenByParent[combo.id] || {}).forEach(id => {
        if (!listed[id]) throw new Error(`The ${getByID(id).type} '${id}' has parentId set to '${combo.id}' but is not included in the parent's _combo property.`);
      });
    });
  }

  return {
    addRevealedLinks, allParentsOpen, allParentsVisible, applyChanges, bothEndsForeground,
    bothEndsShown, canBeRevealed, destroy, ensureConsistency, ensureShownItemsCached,
    firstVisibleItemInAncestry, findAllComboChildren, getArrowheadsRelativeToParentAggregateIdOrder,
    getAggregateLinkArrows, getAncestryIds, getByID, getByIdAndType, getLinkByID, getLinks,
    getNodeByID, getNodes, getRawItems, getRevealedLinks, getShownNodes, getShownLinkIds,
    getShownLinks, hasProp, hidden, idsToLinksDict, isComboId, isFullyBackedOff,
    isItemShown, isRevealedLink, isSelfLink, isTopComboId, load, mergeItemProps, mergeLinks,
    mergeNodes, moveNode, processOffsets, removeItems, removeRevealedLink, serializeItems, setItem,
    setLinkOffset, setProp, topParentId, updateAttachedLinks, visitNodeAndAllChildNodes, _validateCombos,
  };
}

export default createItemModel;
