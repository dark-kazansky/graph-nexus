const compareText = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function eventTimes(normalized) {
  const times = Object.fromEntries(Object.keys(normalized.entities).map(id => [id, { first: null, last: null, count: 0 }]));
  Object.values(normalized.events).forEach(event => {
    event.endpoints.all.forEach(id => {
      const entry = times[id];
      if (!entry) return;
      const start = event.range.start.epochNanoseconds;
      const end = event.range.end.epochNanoseconds;
      entry.first = entry.first === null || start < entry.first ? start : entry.first;
      entry.last = entry.last === null || end > entry.last ? end : entry.last;
      entry.count += 1;
    });
  });
  return times;
}

function topologyCost(order, weights, outside = new Map()) {
  const positions = new Map(order.map((item, index) => [item, index]));
  let total = 0;
  weights.forEach((weight, key) => {
    const [left, right] = key;
    total += weight * Math.abs(positions.get(left) - positions.get(right));
  });
  order.forEach((item, index) => {
    const pull = outside.get(item);
    if (pull) total += pull.left * index + pull.right * (order.length - 1 - index);
  });
  return total;
}

function optimizeTopology(items, weights, outside, keyOrder) {
  if (items.length < 2) return items;
  const source = [...items].sort((left, right) => keyOrder(left) - keyOrder(right));
  let best = source; let bestCost = topologyCost(best, weights, outside);
  if (source.length <= 8) {
    const used = new Set(); const candidate = [];
    const visit = () => {
      if (candidate.length === source.length) {
        const cost = topologyCost(candidate, weights, outside);
        if (cost < bestCost) { best = [...candidate]; bestCost = cost; }
        return;
      }
      source.forEach(item => {
        if (used.has(item)) return;
        used.add(item); candidate.push(item); visit(); candidate.pop(); used.delete(item);
      });
    };
    visit();
    return best;
  }
  const degrees = new Map(source.map(item => [item, 0]));
  weights.forEach((weight, [left, right]) => {
    degrees.set(left, degrees.get(left) + weight); degrees.set(right, degrees.get(right) + weight);
  });
  const remaining = [...source].sort((left, right) => degrees.get(right) - degrees.get(left) || keyOrder(left) - keyOrder(right));
  best = [remaining.shift()];
  remaining.forEach(item => {
    let nextBest = null; let nextCost = Infinity;
    for (let index = 0; index <= best.length; index++) {
      const candidate = [...best.slice(0, index), item, ...best.slice(index)];
      const cost = topologyCost(candidate, weights, outside);
      if (cost < nextCost) { nextBest = candidate; nextCost = cost; }
    }
    best = nextBest;
  });
  return best;
}

function topologyPairs(normalized) {
  const pairs = [];
  Object.values(normalized.events).forEach(event => {
    const ids = event.endpoints.all;
    for (let left = 0; left < ids.length; left++) {
      for (let right = left + 1; right < ids.length; right++) pairs.push([ids[left], ids[right]]);
    }
  });
  return pairs;
}

function compareEntities(a, b, ordering, times, keyOrder) {
  if (ordering === 'keyorder') return keyOrder.get(a.id) - keyOrder.get(b.id);
  if (ordering === 'alphabetical') return compareText(a.style.label, b.style.label) || compareText(a.id, b.id);
  if (ordering === 'firstevent') {
    const left = times[a.id].first ?? 2n ** 126n;
    const right = times[b.id].first ?? 2n ** 126n;
    return left < right ? -1 : left > right ? 1 : compareText(a.id, b.id);
  }
  if (ordering === 'lastevent') {
    const left = times[a.id].last ?? -(2n ** 126n);
    const right = times[b.id].last ?? -(2n ** 126n);
    return left > right ? -1 : left < right ? 1 : compareText(a.id, b.id);
  }
  return keyOrder.get(a.id) - keyOrder.get(b.id);
}

function groupPath(entity) {
  const values = (entity.style.groupBy || []).map(key => String(entity.input.data?.[key] ?? '')).reverse();
  return [entity.typeName, ...values];
}

function rowId(kind, parts) {
  return `_${kind}|${parts.map(encodeURIComponent).join('|')}`;
}

function makeGroups(entities) {
  const roots = new Map();
  entities.forEach(entity => {
    const path = groupPath(entity);
    let level = roots;
    path.forEach((part, index) => {
      if (!level.has(part)) level.set(part, { key: part, path: path.slice(0, index + 1), entities: [], children: new Map() });
      const group = level.get(part);
      group.entities.push(entity);
      level = group.children;
    });
  });
  return roots;
}

function orderTopologyGroups(roots, normalized, keyOrder) {
  const pairs = topologyPairs(normalized);
  const entityById = normalized.entities;
  const firstOrder = item => Math.min(...item.entities.map(entity => keyOrder.get(entity.id)));
  const contains = (item, id) => item.entities.some(entity => entity.id === id);
  const orderLevel = (groups, parent = null, parentSiblings = [], inheritedSides = new Map()) => {
    if (!parent && !groups.size) return;
    let items = parent && !groups.size ? [...parent.entities] : [...groups.values()];
    const members = item => item.id ? [item.id] : item.entities.map(entity => entity.id);
    const itemFor = id => items.find(item => members(item).includes(id));
    const weights = new Map(); const outside = new Map(items.map(item => [item, { left: 0, right: 0 }]));
    pairs.forEach(([leftId, rightId]) => {
      const left = itemFor(leftId); const right = itemFor(rightId);
      if (left && right && left !== right) weights.set([left, right], 1);
      else if (left || right) {
        const inside = left || right; const externalId = left ? rightId : leftId;
        let side = inheritedSides.get(externalId);
        if (!side && parentSiblings.length) {
          const parentIndex = parentSiblings.indexOf(parent);
          const siblingIndex = parentSiblings.findIndex(sibling => contains(sibling, externalId));
          if (siblingIndex >= 0) side = siblingIndex < parentIndex ? 'left' : 'right';
        }
        if (side) outside.get(inside)[side] += 1;
      }
    });
    const orderKey = item => item.id ? keyOrder.get(item.id) : firstOrder(item);
    if (!parent) {
      items.sort((left, right) => {
        const leftOrder = normalized.entityTypes.resolved[left.key]?.order ?? 0;
        const rightOrder = normalized.entityTypes.resolved[right.key]?.order ?? 0;
        return leftOrder - rightOrder || orderKey(left) - orderKey(right);
      });
      const ordered = [];
      for (let index = 0; index < items.length;) {
        const order = normalized.entityTypes.resolved[items[index].key]?.order ?? 0;
        let end = index + 1;
        while (end < items.length && (normalized.entityTypes.resolved[items[end].key]?.order ?? 0) === order) end++;
        ordered.push(...optimizeTopology(items.slice(index, end), weights, outside, orderKey)); index = end;
      }
      items = ordered;
    } else items = optimizeTopology(items, weights, outside, orderKey);
    if (groups.size) {
      groups.clear(); items.forEach(item => groups.set(item.key, item));
      items.forEach(item => {
        const sides = new Map(inheritedSides);
        items.forEach((sibling, index) => {
          if (sibling === item) return;
          sibling.entities.forEach(entity => sides.set(entity.id, index < items.indexOf(item) ? 'left' : 'right'));
        });
        orderLevel(item.children, item, items, sides);
      });
    } else parent.entities = items;
  };
  orderLevel(roots);
}

function flattenGroups(groups, output, typeState) {
  [...groups.values()].forEach(group => {
    const type = typeState.resolved[group.path[0]] || typeState.resolved.default;
    const isType = group.path.length === 1;
    const label = isType ? (type.typeLabel === false ? '' : type.typeLabel || group.key) : group.key;
    if (label || group.children.size) {
      output.push({
        id: rowId('group', group.path), type: 'group', label,
        entityIds: group.entities.map(entity => entity.id), depth: group.path.length - 1,
        groupPath: [...group.path], style: type,
      });
    }
    if (group.children.size) flattenGroups(group.children, output, typeState);
    else group.entities.forEach(entity => output.push({
      id: entity.id, type: 'entity', label: entity.style.label,
      entityIds: [entity.id], entity, depth: group.path.length,
      groupPath: [...group.path],
    }));
  });
}

function runRow(members) {
  const first = members[0];
  if (members.length === 1) return first;
  return {
    id: rowId('run', [first.id, members.at(-1).id]), type: 'run',
    label: `${first.label} – ${members.at(-1).label}`,
    entityIds: members.flatMap(row => row.entityIds), depth: Math.min(...members.map(row => row.depth)),
    groupPath: first.groupPath,
  };
}

function compressRows(rows, capacity, pinned) {
  const fixed = rows.filter(row => row.type === 'entity' && pinned.has(row.id));
  const body = rows.filter(row => row.type !== 'entity' || !pinned.has(row.id)).map(row => row.type === 'group'
    ? { ...row, entityIds: row.entityIds.filter(id => !pinned.has(id)) }
    : row);
  const entityCount = body.filter(row => row.type === 'entity').length;
  if (fixed.length + body.length <= capacity) return [...fixed, ...body];

  const groups = [];
  body.forEach((row, index) => {
    if (row.type !== 'entity') return;
    const key = row.groupPath.join('\0');
    let group = groups.at(-1);
    if (!group || group.key !== key) {
      group = { key, indexes: [], rows: [] };
      groups.push(group);
    }
    group.indexes.push(index); group.rows.push(row);
  });
  const groupSlots = Math.max(groups.length, capacity - fixed.length - (body.length - entityCount));
  const slots = new Map(groups.map(group => [group.key, 1]));
  let remaining = Math.max(0, groupSlots - groups.length);
  while (remaining > 0) {
    const group = groups
      .filter(item => slots.get(item.key) < item.rows.length)
      .sort((a, b) => b.rows.length / slots.get(b.key) - a.rows.length / slots.get(a.key))[0];
    if (!group) break;
    slots.set(group.key, slots.get(group.key) + 1); remaining -= 1;
  }
  const replacements = new Map();
  groups.forEach(group => {
    const count = slots.get(group.key);
    const size = Math.ceil(group.rows.length / count);
    const compressed = [];
    for (let index = 0; index < group.rows.length; index += size) compressed.push(runRow(group.rows.slice(index, index + size)));
    replacements.set(group.indexes[0], { indexes: new Set(group.indexes), rows: compressed });
  });
  const output = [];
  body.forEach((row, index) => {
    const replacement = replacements.get(index);
    if (replacement) output.push(...replacement.rows);
    else if (row.type !== 'entity' || !groups.some(group => group.indexes.includes(index))) output.push(row);
  });
  return [...fixed, ...output];
}

function applyLens(rows, entityRows, lensId, height, standardHeight, offset = 0) {
  if (!lensId) return { rows, lens: null };
  const centerIndex = entityRows.findIndex(row => row.id === lensId);
  if (centerIndex < 0) return { rows, lens: null };
  const detailCount = Math.max(1, Math.min(entityRows.length, Math.floor(height / standardHeight) - 2));
  const half = Math.floor(detailCount / 2);
  const maximumStart = Math.max(0, entityRows.length - detailCount);
  const startEntity = Math.max(0, Math.min(maximumStart, centerIndex - half + offset));
  const detail = entityRows.slice(startEntity, startEntity + detailCount);
  const detailIds = new Set(detail.map(row => row.id));
  let insertion = rows.findIndex(row => row.type !== 'group' && row.entityIds.some(id => detailIds.has(id)));
  if (insertion < 0) insertion = rows.length;
  const compact = [];
  rows.forEach((row, index) => {
    if (index === insertion) compact.push(...detail);
    if (row.type === 'group') { compact.push(row); return; }
    const remaining = row.entityIds.filter(id => !detailIds.has(id));
    if (!remaining.length) return;
    if (remaining.length === row.entityIds.length) compact.push(row);
    else {
      const members = remaining.map(id => entityRows.find(item => item.id === id)).filter(Boolean);
      compact.push(runRow(members));
    }
  });
  if (insertion === rows.length) compact.push(...detail);
  const start = compact.findIndex(row => row.id === detail[0]?.id);
  const end = start + detail.length;
  return {
    rows: compact,
    lens: {
      entityId: lensId, rowIndex: compact.findIndex(row => row.id === lensId), start, end,
      entityStart: startEntity, entityCount: entityRows.length,
      firstEntityId: detail[0]?.id || null, lastEntityId: detail.at(-1)?.id || null,
      previousEntityId: entityRows[centerIndex - 1]?.id || null,
      nextEntityId: entityRows[centerIndex + 1]?.id || null,
      canScrollUp: centerIndex > 0, canScrollDown: centerIndex + 1 < entityRows.length,
    },
  };
}

/** Derive the one row snapshot shared by rendering, hit testing, and public queries. */
export function deriveRows(model, { y1 = 0, y2 = 100, lensOffset = 0 } = {}) {
  const normalized = model.normalized;
  const options = model.options();
  const focus = new Set(model.focus());
  const pinned = new Set(model.getPinnedEntityIds());
  const relevant = new Set(Object.keys(model.getInRangeItems({ focus: true }).entities));
  pinned.forEach(id => relevant.add(id));
  focus.forEach(id => { if (normalized.entities[id]) relevant.add(id); });
  const allEntities = Object.values(normalized.entities);
  let entities = relevant.size ? allEntities.filter(entity => relevant.has(entity.id)) : allEntities.filter(() => Object.keys(normalized.events).length === 0);
  const times = eventTimes(normalized);
  const keyOrder = new Map(Object.keys(normalized.entities).map((id, index) => [id, index]));
  entities.sort((a, b) => compareEntities(a, b, normalized.ordering, times, keyOrder));
  if (focus.size && options.focus.reorder) entities.sort((a, b) => Number(!focus.has(a.id)) - Number(!focus.has(b.id)));

  const natural = [];
  const groups = makeGroups(entities);
  if (normalized.ordering === 'shorteneventlines') orderTopologyGroups(groups, normalized, keyOrder);
  flattenGroups(groups, natural, normalized.entityTypes);
  const height = Math.max(0, y2 - y1);
  const standardHeight = options.entities.standardRowHeight;
  const entityRows = natural.filter(row => row.type === 'entity');
  const compressed = entityRows.length * standardHeight > height;
  let rows = compressed || pinned.size
    ? compressRows(natural, compressed ? Math.max(1, Math.floor(height / Math.max(3, standardHeight / 3))) : natural.length, pinned)
    : natural;
  const lensed = applyLens(rows, entityRows, model.lens(), height, standardHeight, lensOffset);
  rows = lensed.rows;
  const compactHeight = compressed ? Math.max(3, Math.min(standardHeight, height / Math.max(1, rows.length))) : standardHeight;
  let cursor = y1;
  rows.forEach((row, index) => {
    let rowHeight = compactHeight;
    if (lensed.lens && index >= lensed.lens.start && index < lensed.lens.end) rowHeight = standardHeight;
    row.y1 = cursor;
    row.y2 = Math.min(y2, cursor + rowHeight);
    row.height = row.y2 - row.y1;
    cursor = row.y2;
  });
  const visibleRows = rows.filter(row => row.y1 < y2 && row.y2 > y1 && row.height > 0);
  const rowIndex = Object.fromEntries(rows.map(row => [row.id, row]));
  const entityIndex = Object.create(null);
  rows.forEach(row => row.entityIds.forEach(id => { entityIndex[id] = row; }));
  return { rows, visibleRows, rowIndex, entityIndex, compressed, lens: lensed.lens, bounds: { y1, y2 }, standardRowHeight: standardHeight };
}

export function getRowEntityIds(snapshot, id) {
  const row = snapshot?.rowIndex[id];
  return row ? [...row.entityIds] : null;
}

export function lensScrollOffset(snapshot, direction) {
  if (!snapshot?.lens) return 0;
  if (direction < 0) return snapshot.lens.previousEntityId ? -1 : 0;
  return snapshot.lens.nextEntityId ? 1 : 0;
}

export function lensScrollTarget(snapshot, direction) {
  if (!snapshot?.lens) return null;
  return direction < 0 ? snapshot.lens.previousEntityId : snapshot.lens.nextEntityId;
}
