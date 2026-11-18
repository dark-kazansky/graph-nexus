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
  return times[b.id].count - times[a.id].count
    || Number((times[a.id].first ?? 0n) - (times[b.id].first ?? 0n))
    || compareText(a.id, b.id);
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
        style: type,
      });
    }
    if (group.children.size) flattenGroups(group.children, output, typeState);
    else group.entities.forEach(entity => output.push({
      id: entity.id, type: 'entity', label: entity.style.label,
      entityIds: [entity.id], entity, depth: group.path.length,
    }));
  });
}

function compressRows(rows, capacity, pinned) {
  const fixed = rows.filter(row => row.type === 'entity' && pinned.has(row.id));
  const candidates = rows.filter(row => row.type === 'entity' && !pinned.has(row.id));
  if (fixed.length + candidates.length <= capacity) return [...fixed, ...rows.filter(row => !pinned.has(row.id))];
  const slots = Math.max(1, capacity - fixed.length);
  const chunkSize = Math.max(1, Math.ceil(candidates.length / slots));
  const runs = [];
  for (let index = 0; index < candidates.length; index += chunkSize) {
    const members = candidates.slice(index, index + chunkSize);
    const first = members[0];
    runs.push({
      id: rowId('run', [first.id, members.at(-1).id]), type: members.length === 1 ? 'entity' : 'run',
      label: members.length === 1 ? first.label : `${first.label} – ${members.at(-1).label}`,
      entityIds: members.flatMap(row => row.entityIds), entity: members.length === 1 ? first.entity : undefined,
      depth: Math.min(...members.map(row => row.depth)),
    });
  }
  return [...fixed, ...runs];
}

function applyLens(rows, lensId, height, standardHeight, offset = 0) {
  if (!lensId) return { rows, lens: null };
  const index = rows.findIndex(row => row.entityIds.includes(lensId));
  if (index < 0) return { rows, lens: null };
  const detailCount = Math.max(1, Math.floor(height / standardHeight) - 2);
  const half = Math.floor(detailCount / 2);
  const start = Math.max(0, Math.min(rows.length - detailCount, index - half + offset));
  const end = Math.min(rows.length, start + detailCount);
  return {
    rows,
    lens: {
      entityId: lensId, rowIndex: index, start, end,
      firstEntityId: rows[start]?.entityIds[0] || null,
      lastEntityId: rows[end - 1]?.entityIds.at(-1) || null,
      canScrollUp: start > 0, canScrollDown: end < rows.length,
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
  const entities = (relevant.size ? allEntities.filter(entity => relevant.has(entity.id)) : allEntities.filter(() => Object.keys(normalized.events).length === 0));
  const times = eventTimes(normalized);
  const keyOrder = new Map(Object.keys(normalized.entities).map((id, index) => [id, index]));
  entities.sort((a, b) => compareEntities(a, b, normalized.ordering, times, keyOrder));
  if (focus.size && options.focus.reorder) entities.sort((a, b) => Number(!focus.has(a.id)) - Number(!focus.has(b.id)));

  const natural = [];
  flattenGroups(makeGroups(entities), natural, normalized.entityTypes);
  const height = Math.max(0, y2 - y1);
  const standardHeight = options.entities.standardRowHeight;
  const entityRows = natural.filter(row => row.type === 'entity');
  const compressed = entityRows.length * standardHeight > height;
  let rows = compressed ? compressRows(natural, Math.max(1, Math.floor(height / Math.max(3, standardHeight / 3))), pinned) : natural;
  const lensed = applyLens(rows, model.lens(), height, standardHeight, lensOffset);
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
  return {
    rows, visibleRows, rowIndex, entityIndex, compressed, lens: lensed.lens,
    bounds: { y1, y2 }, standardRowHeight: standardHeight,
  };
}

export function getRowEntityIds(snapshot, id) {
  const row = snapshot?.rowIndex[id];
  return row ? [...row.entityIds] : null;
}

export function lensScrollOffset(snapshot, direction) {
  if (!snapshot?.lens) return 0;
  const delta = direction < 0 ? -1 : 1;
  if (delta < 0 && !snapshot.lens.canScrollUp) return 0;
  if (delta > 0 && !snapshot.lens.canScrollDown) return 0;
  return delta;
}
