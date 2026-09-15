/**
 * Item enumeration and selection services.
 *
 * Artifact provenance (20633-20750):
 *   `zM` -> `createItemSelection`   (PARTIAL: see below)
 *   `XM` -> `matchesItemScope`
 *   `WM` -> `includeSelectedLinkEndpoints`
 *   `NM` -> `selectLinksBetweenSelectedNodes`
 *
 * PARTIAL: `zM` is structurally complete, but two signature-16 calls inside the
 * artifact lost their original raw/exclusion arguments. Rather than invent them,
 * enumeration is an injected `enumeratePickerItems` seam whose default encodes
 * the highest-confidence inference from surrounding call sites.
 */
const VALID_TYPES = /^(node|link|all)$/;
const VALID_ITEM_SCOPES = /^(underlying|toplevel|all)$/;

/** Return whether an item belongs to the requested hierarchy scope. */
export function matchesItemScope(scope, item) {
  switch (scope) {
    case "toplevel":
      return !item.parentId;
    case "all":
      return true;
    default:
      return !item._combo;
  }
}

/** Mark the endpoint nodes of every selected link. */
export function includeSelectedLinkEndpoints(selected, links) {
  links.forEach(link => {
    if (selected[link.id]) {
      selected[link.id1] = true;
      selected[link.id2] = true;
    }
  });
}

/** Select exactly the links whose two endpoint nodes are selected. */
export function selectLinksBetweenSelectedNodes(selected, links) {
  links.forEach(link => {
    selected[link.id] = Boolean(selected[link.id1] && selected[link.id2]);
  });
}

/**
 * Build item enumeration and selection services.
 *
 * prepareItems(rawItems) supplies the non-raw representation while preserving
 * array indexes. enumeratePickerItems is an explicit seam for two corrupted
 * signature-16 calls whose original raw/exclusion arguments are unrecoverable.
 */
export function createItemSelection(
  eventBus,
  getRawItems,
  {
    prepareItems = items => items,
    enumeratePickerItems = (each, options, callback) =>
      each(options, true, callback, false),
  } = {},
) {
  let preparedItems = null;
  let rawItems = null;

  const invalidate = () => {
    preparedItems = null;
    rawItems = null;
  };

  eventBus.privateOn("redraw", invalidate);

  function each(options, raw, callback, excludeAggregateLinks) {
    if (!options.type || !VALID_TYPES.test(options.type)) {
      throw new TypeError("options type property should be either 'node', 'link' or 'all'");
    }
    if (!options.items || !VALID_ITEM_SCOPES.test(options.items)) {
      throw new TypeError("options items property should be either 'underlying', 'toplevel' or 'all'");
    }

    if (!rawItems) rawItems = getRawItems();
    const selectedItems = raw
      ? rawItems
      : preparedItems || (preparedItems = prepareItems(rawItems));

    if (typeof callback !== "function") return;

    rawItems.forEach((item, index) => {
      if (item.type === "link" && excludeAggregateLinks && item._isAggregate) return;
      if ((options.type === "all" || options.type === item.type) &&
          matchesItemScope(options.items, item)) {
        callback(selectedItems[index]);
      }
    });
  }

  function collect(options) {
    const result = {all: [], nodes: [], links: []};
    enumeratePickerItems(each, options, item => {
      result.all.push(item);
      result[item.type === "node" ? "nodes" : "links"].push(item);
    });
    return result;
  }

  function collectIds(options) {
    const ids = [];
    enumeratePickerItems(each, options, item => ids.push(item.id));
    return ids;
  }

  function pickItems(
    predicate,
    property,
    matchingBucket,
    otherBucket,
    type,
    hideSingletons,
    underlying,
  ) {
    const selected = {};
    const result = {all: {}};
    result[matchingBucket] = {nodes: [], links: []};
    result[otherBucket] = {nodes: [], links: []};
    result.all[matchingBucket] = {nodes: [], links: []};
    result.all[otherBucket] = {nodes: [], links: []};

    const items = collect({type: "all", items: underlying ? "underlying" : "toplevel"});
    const allIds = collectIds({type: "all", items: "all"});
    const candidates = type === "node" ? items.nodes : type === "link" ? items.links : items.all;

    candidates.forEach(item => {
      if (item._isAggregate || predicate(item)) selected[item.id] = true;
    });

    if (type === "link") {
      if (hideSingletons) includeSelectedLinkEndpoints(selected, items.links);
      else items.nodes.forEach(node => { selected[node.id] = true; });
    }

    if (type === "node") selectLinksBetweenSelectedNodes(selected, items.links);

    if (type === "all" && property !== "bg") {
      items.links.forEach(link => {
        selected[link.id] = Boolean(selected[link.id] && selected[link.id1] && selected[link.id2]);
      });
    }

    if (type !== "link" && hideSingletons) {
      const connected = {};
      items.links.forEach(link => {
        connected[link.id1] ||= selected[link.id] && selected[link.id2];
        connected[link.id2] ||= selected[link.id] && selected[link.id1];
      });
      items.nodes.forEach(node => {
        selected[node.id] = Boolean(selected[node.id] && connected[node.id]);
      });
    }

    if (type === "node") {
      items.links.forEach(link => {
        if (!allIds.includes(link.id)) {
          selected[link.id] =
            (allIds.includes(link.id1) && !selected[link.id1] && Boolean(selected[link.id2])) ||
            (allIds.includes(link.id2) && !selected[link.id2] && Boolean(selected[link.id1])) ||
            Boolean(selected[link.id]);
        }
      });
    }

    items.all.forEach(item => {
      const kind = item.type === "node" ? "nodes" : "links";
      const bucket = Boolean(selected[item.id]) === Boolean(item[property])
        ? matchingBucket
        : otherBucket;
      result[bucket][kind].push(item.id);
      result.all[bucket][kind].push(item.id);
    });

    return result;
  }

  function destroy() {
    eventBus.privateOff("redraw", invalidate);
  }

  return {each, pickItems, destroy};
}
