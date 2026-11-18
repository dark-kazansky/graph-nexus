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

function lineLength(order, normalized) {
  const positions = new Map(order.map((entity, index) => [entity.id, index]));
  return Object.values(normalized.events).reduce((total, event) => {
    const indexes = event.endpoints.all.map(id => positions.get(id)).filter(index => index !== undefined);
    return indexes.length < 2 ? total : total + Math.max(...indexes) - Math.min(...indexes);
  }, 0);
}

function topologyOrder(entities, normalized, keyOrder) {
  if (entities.length < 3) return entities;
  const compareKeyOrder = (left, right) => keyOrder.get(left.id) - keyOrder.get(right.id);
  let order = [...entities].sort(compareKeyOrder);
  if (order.length <= 8) {
    let best = order;
    let bestLength = lineLength(best, normalized);
    const source = [...order];
    const used = new Set();
    const candidate = [];
    const visit = () => {
      if (candidate.length === source.length) {
        const length = lineLength(candidate, normalized);
        if (length < bestLength) { best = [...candidate]; bestLength = length; }
        return;
      }
      source.forEach(entity => {
        if (used.has(entity.id)) return;
        used.add(entity.id); candidate.push(entity); visit(); candidate.pop(); used.delete(entity.id);
      });
    };
    visit();
    return best;
  }
  let improved = true;
  while (improved) {
    improved = false;
    let bestLength = lineLength(order, normalized);
    for (let from = 0; from < order.length; from++) {
      for (let to = 0; to < order.length; to++) {
        if (from === to) continue;
        const next = [...order];
        const [entity] = next.splice(from, 1);
        next.splice(to, 0, entity);
        const length = lineLength(next, normalized);
        if (length < bestLength) { order = next; bestLength = length; improved = true; }
      }
    }
  }
  return order;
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
  const values = (entity.style.groupBy || []).map(key => String(entity.input.data?.[key] ?? ''));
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

function flattenGroups(groups, output, typeState) {
  [...groups.values()].sort((a, b) => {
    if (a.path.length === 1) {
      const left = typeState.resolved[a.key]?.order ?? 0;
      const right = typeState.resolved[b.key]?.order ?? 0;
      if (left !== right) return left - right;
    }
    return compareText(a.key, b.key);
  }).forEach(group => {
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
  if (normalized.ordering === 'shorteneventlines') entities = topologyOrder(entities, normalized, keyOrder);
  if (focus.size && options.focus.reorder) entities.sort((a, b) => Number(!focus.has(a.id)) - Number(!focus.has(b.id)));

  const natural = [];
  flattenGroups(makeGroups(entities), natural, normalized.entityTypes);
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
