/**
 * Aggregate-link lifecycle management.
 *
 * Groups visible links by endpoint pair, optionally partitions them by a data
 * property and arrow direction, then describes the aggregate links to merge or
 * delete. Child links are attached through `_parentAggregate`; disabling
 * aggregation performs one final deletion pass and releases every child.
 *
 * Refactored from artifact QM, test.js lines 21463–21688:
 *   `QM` -> `createAggregateLinkManager`
 *
 * CORRUPTION FIXED — three array equality callbacks compared the left-hand
 * array itself with each right-hand element. They now compare corresponding
 * elements. The broken callbacks discarded valid children, forced unchanged
 * aggregates to update, and reported unchanged groups as changed.
 */

/** Return true when two ordered arrays contain the same elements. */
function arraysEqual(left, right) {
  return left !== undefined && right !== undefined &&
    left.length === right.length && left.every((element, index) => element === right[index]);
}

/**
 * @typedef {object} AggregateLinkModel
 * @property {() => Record<string, object>} getLinks
 * @property {(id: string) => object|undefined} getLinkByID
 * @property {(id: string) => boolean} isItemShown
 * @property {(id: string, includeSelf: boolean) => string[]} getAncestryIds
 * @property {(link: object|undefined) => boolean} isFullyBackedOff
 * @property {(linkId: string, id1: string, id2: string) => {a1?: boolean, a2?: boolean}|undefined} getArrowheadsRelativeToParentAggregateIdOrder
 * @property {(id1: string, id2: string, children: string[]) => {a1?: boolean, a2?: boolean}} getAggregateLinkArrows
 * @property {(force: boolean) => void} ensureShownItemsCached
 */

/**
 * @typedef {(links: object[], includeSelf: boolean) => {
 *   adjacencyGroups: Record<string, string[]>,
 *   incidence: Record<string, {id1: string, id2: string}>
 * }} GroupVisibleLinks
 */

/**
 * Create an aggregate-link manager around an injected model interface.
 *
 * @param {AggregateLinkModel} model
 * @param {GroupVisibleLinks} groupVisibleLinks groups links by their visible
 * endpoint pair and maps each link id to that pair
 */
export function createAggregateLinkManager(model, groupVisibleLinks) {
  let wasEnabled = false;

  function collectLinkGroups() {
    const visibleLinks = [];
    const aggregates = [];
    Object.keys(model.getLinks()).forEach(id => {
      const link = model.getLinkByID(id);
      if (!link) return;
      if (link._isAggregate) aggregates.push(link);
      if (model.isItemShown(id)) visibleLinks.push(link);
    });

    const { adjacencyGroups, incidence } = groupVisibleLinks(visibleLinks, true);
    aggregates.forEach(link => {
      if (!incidence[link.id]) {
        const key = link.id1 > link.id2 ? link.id1 + link.id2 : link.id2 + link.id1;
        if (!adjacencyGroups[key]) adjacencyGroups[key] = [link.id];
      }
    });

    return {
      getIncidence(link) { return incidence[link.id] !== undefined ? incidence[link.id] : link; },
      linkGroups: adjacencyGroups,
    };
  }

  function getArrowheadsRelativeToEndpoints(linkId, endpoint1, endpoint2) {
    let a1 = false;
    let a2 = false;
    const link = model.getLinkByID(linkId);
    if (!link) return undefined;
    const ancestry1 = model.getAncestryIds(link.id1, false);
    const ancestry2 = model.getAncestryIds(link.id2, false);
    if (link.a1 && ancestry1.includes(endpoint1)) a1 = true;
    else if (link.a1 && ancestry2.includes(endpoint1)) a2 = true;
    if (link.a2 && ancestry2.includes(endpoint2)) a2 = true;
    else if (link.a2 && ancestry1.includes(endpoint2)) a1 = true;
    return { a1, a2 };
  }

  function getAggregateArrows(endpoint1, endpoint2, childIds) {
    let a1 = false;
    let a2 = false;
    childIds.forEach(id => {
      const arrows = getArrowheadsRelativeToEndpoints(id, endpoint1, endpoint2);
      if (arrows) {
        a1 = a1 || arrows.a1;
        a2 = a2 || arrows.a2;
      }
    });
    return { a1, a2 };
  }

  function getBackgroundStateFromChildren(childIds) {
    return childIds.map(id => model.getLinkByID(id)?.bg).every(background => background === true);
  }

  function reconcileGroup(groupIds, getIncidence, previouslyEnabled, enabled, options, allowSelf) {
    const eventProps = [];
    const aggregateId = (id1, id2, property, value, direction) => {
      const endpoints = [id1, id2].sort();
      const propertySuffix = value !== undefined && property !== undefined ? `-${property}-${value}` : '';
      const directionSuffix = direction ? `-${direction}` : '';
      return `_aggregate_${endpoints[0]}-${endpoints[1]}${propertySuffix}${directionSuffix}`;
    };
    const firstLink = ids => {
      for (const id of ids) {
        const link = model.getLinkByID(id);
        if (link) return getIncidence(link);
      }
      return null;
    };

    let unaggregatedLinks = [];
    const currentAggregates = {};
    groupIds.forEach(id => {
      const link = model.getLinkByID(id);
      if (!link) return;
      if (link._isAggregate) {
        const key = aggregateId(link.id1, link.id2, link._aggregateByProp,
          link._aggregateByValue, link._aggregateDirection);
        currentAggregates[key] = { children: link._aggregateChildren || [], link };
        link._aggregateChildren?.forEach(childId => {
          const child = model.getLinkByID(childId);
          if (child?._parentAggregate) unaggregatedLinks.push(child);
        });
      } else unaggregatedLinks.push(link);
    });
    unaggregatedLinks = Array.from(new Set(unaggregatedLinks));

    const noLongerBetweenPair = [];
    const first = firstLink(groupIds);
    if (first === null) {
      return { newLinkGroupIds: [], linkGroupEventProps: [], linksToMerge: [], linksToDelete: [] };
    }
    const endpoints = [first.id1, first.id2].sort();
    unaggregatedLinks = unaggregatedLinks.filter(link => {
      let currentEndpoints = [];
      if (model.isItemShown(link.id)) {
        const incidence = getIncidence(link);
        currentEndpoints = [incidence.id1, incidence.id2].sort();
      }
      // Artifact: endpoints.every((element, i) => endpoints === currentEndpoints[i]).
      if (!arraysEqual(endpoints, currentEndpoints) || model.isFullyBackedOff(link)) {
        noLongerBetweenPair.push(link.id);
        return false;
      }
      return true;
    });

    const desired = {};
    const aggregateBy = typeof options === 'object' && typeof options.aggregateBy === 'string'
      ? options.aggregateBy : undefined;
    if (enabled) {
      let values = aggregateBy !== undefined
        ? unaggregatedLinks.map(link => link.d ? link.d[aggregateBy] : undefined)
        : [undefined];
      values = Array.from(new Set(values));
      values.forEach(value => {
        const links = aggregateBy === undefined ? unaggregatedLinks : unaggregatedLinks.filter(link =>
          link.d !== undefined && link.d[aggregateBy] === value && link.d[aggregateBy] !== undefined);
        const directions = { all: [], from: [], to: [], both: [], none: [] };
        if (typeof options !== 'boolean' && options?.aggregateByDirection) {
          const [low, high] = endpoints;
          links.forEach(link => {
            const { a1, a2 } = model.getArrowheadsRelativeToParentAggregateIdOrder(link.id, low, high) || {};
            if (a1 && a2) directions.both.push(link);
            else if (a1 && !a2) directions.to.push(link);
            else if (a2 && !a1) directions.from.push(link);
            else directions.none.push(link);
          });
        } else directions.all = links;

        Object.keys(directions).forEach(directionName => {
          const directionLinks = directions[directionName];
          const direction = directionName === 'all' ? undefined : directionName;
          const id = aggregateId(endpoints[0], endpoints[1], aggregateBy, value, direction);
          let shouldCreate = directionLinks.length > 0;
          if (!allowSelf && endpoints[0] === endpoints[1]) shouldCreate = false;
          if (shouldCreate && model.isItemShown(endpoints[0]) && model.isItemShown(endpoints[1])) {
            desired[id] = {
              change: 'none',
              link: { type: 'link', id, id1: endpoints[0], id2: endpoints[1], _isAggregate: true,
                _aggregateChildren: Array.from(new Set(directionLinks.map(link => link.id))),
                _aggregateByValue: value, _aggregateByProp: aggregateBy, _aggregateDirection: direction },
            };
          }
        });
      });

      Object.keys(desired).forEach(id => {
        if (!currentAggregates[id]) desired[id].change = 'created';
        // Artifact compared currentAggregates[id].children itself to every new element.
        else desired[id].change = arraysEqual(currentAggregates[id].children,
          desired[id].link._aggregateChildren) ? 'none' : 'updated';
      });
      Object.keys(currentAggregates).forEach(id => {
        if (!desired[id]) desired[id] = { link: currentAggregates[id].link, change: 'deleted' };
      });
    } else if (previouslyEnabled) {
      Object.values(currentAggregates).forEach(({ link }) => {
        desired[link.id] = { link, change: 'deleted' };
      });
    }

    let linksToRelease = [...noLongerBetweenPair];
    const claimedChildren = [];
    const linksToDelete = [];
    const linksToMerge = [];
    Object.values(desired).forEach(entry => {
      const link = entry.link;
      const children = link._aggregateChildren || [];
      const arrows = model.getAggregateLinkArrows(link.id1, link.id2, children);
      const background = getBackgroundStateFromChildren(children) || undefined;
      if (entry.change === 'none') {
        children.forEach(id => {
          const child = model.getLinkByID(id);
          if (child) child._parentAggregate = link.id;
        });
        if (arrows.a1 !== !!currentAggregates[link.id].link.a1 ||
            arrows.a2 !== !!currentAggregates[link.id].link.a2) entry.change = 'updated';
        claimedChildren.push(...children);
        if (entry.change === 'none') return;
      }

      const reportedChange = entry.change;
      if (reportedChange === 'created' && model.getLinkByID(link.id)) entry.change = 'updated';
      const attachChildren = (aggregateLinkId, ids) => {
        let parentId;
        ids?.forEach(id => {
          const child = model.getLinkByID(id);
          if (child) {
            child._parentAggregate = aggregateLinkId;
            if (!parentId) parentId = child.parentId || undefined;
          }
        });
        return parentId;
      };

      if (reportedChange !== 'deleted') {
        let result;
        if (reportedChange === 'updated') {
          const oldChildren = currentAggregates[link.id].link._aggregateChildren || [];
          result = currentAggregates[link.id].link;
          result._aggregateChildren = children;
          claimedChildren.push(...children);
          linksToRelease.push(...oldChildren.filter(id => !children.includes(id) &&
            model.getLinkByID(id)?._parentAggregate));
          result.parentId = attachChildren(result.id, children);
          result.a1 = arrows.a1;
          result.a2 = arrows.a2;
        } else {
          result = { type: 'link', id: link.id, id1: link.id1, id2: link.id2, w: 1,
            a1: arrows.a1, a2: arrows.a2, _isAggregate: true, _aggregateChildren: children,
            _aggregateByValue: link._aggregateByValue, _aggregateByProp: aggregateBy,
            _aggregateDirection: link._aggregateDirection, _edit: [], _noHalos: true,
            _x: 0, _y: 0, _disableHitTesting: false };
          if (background !== undefined) result.bg = background;
          result.parentId = attachChildren(result.id, children);
          claimedChildren.push(...children);
        }
        groupIds.push(link.id);
        linksToMerge.push(result);
      } else {
        linksToDelete.push(link.id);
        groupIds = groupIds.filter(id => id !== link.id);
        linksToRelease.push(...children);
      }
      eventProps.push({ aggregateByValue: link._aggregateByValue,
        aggregateByDirection: link._aggregateDirection, id: link.id, id1: link.id1,
        id2: link.id2, links: children, change: reportedChange });
    });

    groupIds.push(...linksToRelease);
    linksToRelease = linksToRelease.filter(id => !claimedChildren.includes(id));
    linksToRelease.forEach(id => {
      const link = model.getLinkByID(id);
      if (link) link._parentAggregate = undefined;
    });
    groupIds = groupIds.filter(id => !claimedChildren.includes(id) && !noLongerBetweenPair.includes(id));
    return { newLinkGroupIds: Array.from(new Set(groupIds)), linkGroupEventProps: eventProps,
      linksToDelete, linksToMerge };
  }

  function processGroups(groups, getIncidence, previouslyEnabled, enabled, options, allowSelf) {
    const result = { linksToMerge: [], linksToDelete: [], changedLinkGroups: [], eventProps: [] };
    groups.forEach(originalGroup => {
      const group = originalGroup.filter(id => {
        const link = model.getLinkByID(id);
        return !link?._parentAggregate && !model.isFullyBackedOff(link) && !link?._du;
      });
      if (group.length === 0) return;
      const reconciled = reconcileGroup(group, getIncidence, previouslyEnabled, enabled, options, allowSelf);
      result.eventProps.push(...reconciled.linkGroupEventProps);
      result.linksToDelete.push(...reconciled.linksToDelete);
      result.linksToMerge.push(...reconciled.linksToMerge);
      // Artifact compared `group` itself with each `newLinkGroupIds` element.
      if (!arraysEqual(group, reconciled.newLinkGroupIds)) result.changedLinkGroups.push(reconciled.newLinkGroupIds);
    });
    return result;
  }

  function processAllLinkAggregations(options, allowSelf, processAllGroups = false, selectedGroups = []) {
    const enabled = !!options;
    let result;
    if (wasEnabled || enabled) {
      model.ensureShownItemsCached(true);
      const { getIncidence, linkGroups } = collectLinkGroups();
      result = processGroups(processAllGroups ? Object.values(linkGroups) : selectedGroups,
        getIncidence, wasEnabled, enabled, options, allowSelf);
    }
    if (!enabled && wasEnabled) {
      Object.values(model.getLinks()).forEach(link => {
        if (link._parentAggregate) link._parentAggregate = undefined;
      });
    }
    wasEnabled = enabled;
    return result;
  }

  return { processAllLinkAggregations, getAggregateArrows, getBackgroundStateFromChildren };
}
