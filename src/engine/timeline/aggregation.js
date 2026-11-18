import { averageColors, interpolateColor, multiplyColorAlpha, parseColor } from './validation.js';
import { splitWrappedRange } from './time.js';

function eventValue(event, key) {
  if (key === null) return 1;
  const value = event.input.data?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function contributes(event, entityId, direction) {
  if (direction === 'any') return event.endpoints.all.includes(entityId);
  return event.endpoints[direction].includes(entityId);
}

function entityColor(model, id) {
  return model.normalized.entities[id]?.style.color || '#3ebd93';
}

export function resolveEventColor(model, event, rowEntityId) {
  const mode = event.style.color;
  if (!['from', 'to', 'entity', 'inverse'].includes(mode)) return mode;
  const from = event.endpoints.from.map(id => entityColor(model, id));
  const to = event.endpoints.to.map(id => entityColor(model, id));
  if (mode === 'entity') return entityColor(model, rowEntityId || event.endpoints.all[0]);
  if (mode === 'from') return averageColors(from);
  if (mode === 'to') return averageColors(to.length ? to : from);
  const inTarget = event.endpoints.to.includes(rowEntityId);
  return averageColors(inTarget && from.length ? from : to.length ? to : from);
}

function percentile(values, value) {
  if (values.length < 2) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const index = sorted.findLastIndex(item => item <= value);
  return Math.max(0, index) / (sorted.length - 1);
}

function heatmapColor(option, model, entries, value, values) {
  if (typeof option === 'string') return option;
  if (option === null) return averageColors(entries.map(({ event, entityId }) => resolveEventColor(model, event, entityId)));
  if (option.length === 0) return '#3ebd93';
  if (typeof option[0] === 'string') {
    const amount = percentile(values, value);
    const scaled = amount * (option.length - 1);
    const index = Math.min(option.length - 2, Math.floor(scaled));
    return option.length === 1 ? option[0] : interpolateColor(option[index], option[index + 1], scaled - index);
  }
  if (Object.prototype.hasOwnProperty.call(option[0], 'value')) {
    const sorted = [...option].sort((a, b) => a.value - b.value);
    return (sorted.find(step => value <= step.value) || sorted.at(-1)).color;
  }
  for (const priority of option) {
    if (entries.some(({ event }) => event.typeName === priority.eventType)) return priority.color;
  }
  return resolveEventColor(model, entries[0].event, entries[0].entityId);
}

function visibleEvents(model, rows) {
  const rowEntities = new Set(rows.rows.flatMap(row => row.entityIds));
  return Object.values(model.normalized.events).filter(event => model.inRange(event.id)
    && event.endpoints.all.some(id => rowEntities.has(id)));
}

function buildHeatmap(model, rows, events, xForTime, timelineBounds, alpha) {
  if (alpha <= 0) return [];
  const options = model.options().events;
  const width = Math.max(1, timelineBounds.x2 - timelineBounds.x1);
  const bucketWidth = Math.max(4, Math.min(20, width / Math.max(1, Math.sqrt(events.length))));
  const buckets = new Map();
  events.forEach(event => {
    rows.rows.forEach(row => row.entityIds.forEach(entityId => {
      if (!contributes(event, entityId, options.heatmapDirection)) return;
      splitWrappedRange(event.range, model.options().scales.wrapping).forEach(segment => {
        const x1 = xForTime(segment.start);
        const x2 = xForTime(segment.end);
        const first = Math.floor((Math.min(x1, x2) - timelineBounds.x1) / bucketWidth);
        const last = Math.floor((Math.max(x1, x2) - timelineBounds.x1) / bucketWidth);
        for (let bucket = first; bucket <= last; bucket++) {
          const key = `${row.id}|${bucket}`;
          if (!buckets.has(key)) buckets.set(key, { row, bucket, entries: [], value: 0, start: segment.start, end: segment.end });
          const item = buckets.get(key);
          if (segment.start.epochNanoseconds < item.start.epochNanoseconds) item.start = segment.start;
          if (segment.end.epochNanoseconds > item.end.epochNanoseconds) item.end = segment.end;
          item.entries.push({ event, entityId });
          item.value += eventValue(event, options.heatmapValue);
        }
      });
    }));
  });
  const values = [...buckets.values()].map(item => item.value);
  const maximum = Math.max(1, ...values.map(Math.abs));
  return [...buckets.values()].map(item => {
    const padding = options.heatmapPadding ? 1 : 0;
    const color = heatmapColor(options.heatmapColor, model, item.entries, item.value, values);
    return {
      id: `_heatmap|${item.row.id}|${item.bucket}`,
      rowId: item.row.id,
      eventIds: [...new Set(item.entries.map(entry => entry.event.id))],
      x: timelineBounds.x1 + item.bucket * bucketWidth + padding,
      y: item.row.y1 + padding,
      width: Math.max(1, bucketWidth - padding * 2),
      height: Math.max(1, item.row.height - padding * 2),
      value: item.value,
      range: { start: item.start, end: item.end },
      color: multiplyColorAlpha(color, Math.min(1, Math.abs(item.value) / maximum) * alpha),
      alpha,
    };
  });
}

function buildSummaries(model, rows, events, xForTime) {
  const groups = new Map();
  events.forEach(event => event.endpoints.all.forEach(entityId => {
    const row = rows.entityIndex[entityId];
    if (!row) return;
    const x = xForTime(event.range.start);
    const key = `${row.id}|${Math.round(x / 8)}`;
    if (!groups.has(key)) groups.set(key, { row, events: [], x });
    groups.get(key).events.push(event);
  }));
  return [...groups.values()].filter(group => group.events.length > 1).map((group, index) => ({
    id: `_eventSummary|${index}`,
    rowId: group.row.id,
    eventIds: [...new Set(group.events.map(event => event.id))],
    range: {
      start: group.events.reduce((a, event) => event.range.start.epochNanoseconds < a.epochNanoseconds ? event.range.start : a, group.events[0].range.start),
      end: group.events.reduce((a, event) => event.range.end.epochNanoseconds > a.epochNanoseconds ? event.range.end : a, group.events[0].range.end),
    },
    x: group.x,
    y: (group.row.y1 + group.row.y2) / 2,
    y1: Math.min(...group.events.flatMap(event => event.endpoints.all.map(id => rows.entityIndex[id]).filter(Boolean).map(row => (row.y1 + row.y2) / 2))),
    y2: Math.max(...group.events.flatMap(event => event.endpoints.all.map(id => rows.entityIndex[id]).filter(Boolean).map(row => (row.y1 + row.y2) / 2))),
    color: averageColors(group.events.map(event => resolveEventColor(model, event, group.row.entityIds[0]))),
  }));
}

function buildFolds(model, events, reveal, openFoldTime, openedAt, xForTime, now) {
  if (!model.options().events.showEventFolds || reveal.size) return [];
  const distinctX = [...new Set(events.map(event => Math.round(xForTime(event.range.start))))].sort((a, b) => a - b);
  const minimumGap = distinctX.length < 2 ? Infinity : Math.min(...distinctX.slice(1).map((value, index) => value - distinctX[index]));
  if (minimumGap < 8) return [];
  const groups = new Map();
  events.forEach(event => {
    if (event.range.start.epochNanoseconds !== event.range.end.epochNanoseconds) return;
    const key = event.range.start.epochNanoseconds.toString();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(event);
  });
  return [...groups.entries()].filter(([, items]) => items.length > 1).map(([time, items]) => ({
    id: `_fold|${time}`, time: BigInt(time), eventIds: items.map(item => item.id), open: time === openFoldTime,
    progress: time === openFoldTime ? Math.min(1, Math.max(0, (now - openedAt) / 180)) : 0,
  }));
}

export class FoldState {
  constructor() { this.openTime = null; this.openedAt = 0; }
  toggle(time, now = Date.now()) {
    const value = time === null ? null : String(time);
    this.openTime = this.openTime === value ? null : value;
    this.openedAt = this.openTime ? now : 0;
    return this.openTime;
  }
  clearForReveal(revealIds) { if (revealIds.length) { this.openTime = null; this.openedAt = 0; } }
}

/** Select detail, summary, fold, and heatmap presentations from one event snapshot. */
export function aggregateEvents(model, rows, {
  xForTime, timelineBounds, foldState = new FoldState(), now = Date.now(),
} = {}) {
  const events = visibleEvents(model, rows);
  const reveal = new Set(model.reveal());
  foldState.clearForReveal([...reveal]);
  const threshold = model.options().events.heatmapThreshold;
  const heatmapAlpha = threshold === 0 ? 1 : Math.max(0, Math.min(1, (events.length - threshold * 0.8) / Math.max(1, threshold * 0.2)));
  const folds = heatmapAlpha < 1 ? buildFolds(model, events, reveal, foldState.openTime, foldState.openedAt, xForTime, now) : [];
  const foldEvents = new Set(folds.flatMap(fold => fold.eventIds));
  const summaries = heatmapAlpha < 1 ? buildSummaries(model, rows, events.filter(event => !reveal.has(event.id) && !foldEvents.has(event.id)), xForTime) : [];
  const summarized = new Set(summaries.flatMap(summary => summary.eventIds));
  const closedFoldEvents = new Set(folds.filter(fold => !fold.open).flatMap(fold => fold.eventIds));
  const openFoldEvents = new Set(folds.filter(fold => fold.open).flatMap(fold => fold.eventIds));
  const individual = events.filter(event => reveal.has(event.id) || openFoldEvents.has(event.id) || (!summarized.has(event.id) && !closedFoldEvents.has(event.id)));
  const heatmap = buildHeatmap(model, rows, events.filter(event => !reveal.has(event.id)), xForTime, timelineBounds, heatmapAlpha);
  return {
    events, individual, summaries, folds, heatmap,
    detailAlpha: 1 - heatmapAlpha,
    heatmapAlpha,
    revealedEventIds: [...reveal],
  };
}
