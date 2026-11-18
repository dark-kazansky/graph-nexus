import { aggregateEvents, resolveEventColor } from './aggregation.js';
import { deriveRows } from './rows.js';
import {
  formatTime, normalizeTime, selectInterval, splitWrappedRange, toEpochNanoseconds, wrapTime,
} from './time.js';
import { multiplyColorAlpha } from './validation.js';

const SCALE_ROWS = 3;
const GLYPH_RADIUS = 4;
const CONTROL_SIZE = 12;

function unionBounds(current, next) {
  if (!current) return { ...next };
  return {
    x1: Math.min(current.x1, next.x1), x2: Math.max(current.x2, next.x2),
    y1: Math.min(current.y1, next.y1), y2: Math.max(current.y2, next.y2),
  };
}

function roundedRect(ctx, x, y, width, height, radius = 2) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function truncate(ctx, label, maximumWidth, maximumCharacters) {
  let value = label.length > maximumCharacters ? `${label.slice(0, Math.max(0, maximumCharacters - 1))}…` : label;
  while (value.length && ctx.measureText(value).width > maximumWidth) value = value.length < 2 ? '' : `${value.slice(0, -2)}…`;
  return value;
}

function eventStroke(ctx, model, event, entityId) {
  const mode = event.style.color;
  if (['from', 'to', 'entity', 'inverse'].includes(mode) && event.endpoints.all.length > 1) {
    const from = resolveEventColor(model, event, event.endpoints.from[0]);
    const to = resolveEventColor(model, event, event.endpoints.to[0] || event.endpoints.from[0]);
    if (from !== to && ctx.createLinearGradient) {
      const gradient = ctx.createLinearGradient(0, 0, 0, 1);
      gradient.addColorStop(0, from);
      gradient.addColorStop(1, to);
      return gradient;
    }
  }
  return resolveEventColor(model, event, entityId);
}

function eventLineWidth(event) {
  if (typeof event.style.lineWidth === 'number') return event.style.lineWidth;
  const value = event.input.data?.[event.style.lineWidth];
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0.5, Math.min(12, Math.sqrt(Math.abs(value)))) : 1.5;
}

function drawGlyph(ctx, row, x, y, options, hitRegions) {
  const entity = row.entity;
  if (!entity) return;
  const glyph = entity.style.glyph;
  if (glyph === false) return;
  const color = typeof glyph === 'object' && glyph.color ? glyph.color : entity.style.color;
  const icon = (typeof glyph === 'object' && glyph.fontIcon) || entity.style.fontIcon;
  if (icon?.text) {
    ctx.fillStyle = icon.color || color;
    ctx.font = `${icon.fontWeight || 'normal'} ${Math.max(8, row.height * 0.55 * (icon.scale ?? 1))}px ${icon.fontFamily || options.fontFamily}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(icon.text, x + (icon.dx || 0), y + (icon.dy || 0));
  } else {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, GLYPH_RADIUS, 0, Math.PI * 2); ctx.fill();
  }
  hitRegions.push({ targetType: 'glyph', id: entity.id, x1: x - 7, x2: x + 7, y1: y - 7, y2: y + 7 });
}

function drawRows(ctx, model, rows, geometry, hitRegions, entityPositions) {
  const options = model.options();
  const focus = new Set(model.focus());
  const highlight = new Set(model.highlight());
  rows.visibleRows.forEach(row => {
    const centre = (row.y1 + row.y2) / 2;
    const active = row.entityIds.some(id => focus.has(id));
    const highlighted = row.entityIds.some(id => highlight.has(id));
    if (active) { ctx.fillStyle = options.focus.backgroundColor; ctx.fillRect(0, row.y1, geometry.width, row.height); }
    if (highlighted) { ctx.fillStyle = options.highlightColor; ctx.fillRect(0, row.y1, geometry.width, row.height); }
    if (row.type === 'group' || row.type === 'run') {
      ctx.fillStyle = multiplyColorAlpha(options.highlightColor, row.type === 'group' ? 0.45 : 0.25);
      ctx.fillRect(0, row.y1, geometry.width, Math.max(1, row.height));
    }
    const representative = row.entity || model.normalized.entities[row.entityIds[0]];
    hitRegions.push({
      targetType: row.type, id: row.id, label: row.label, entityIds: [...row.entityIds],
      x1: 0, x2: geometry.timeline.x2, y1: row.y1, y2: row.y2,
    });
    const lineColor = representative?.style.color || '#3ebd93';
    const showLine = options.entities.showLines === 'always'
      || (options.entities.showLines === 'individualEvents' && row.type === 'entity');
    if (showLine) {
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = Math.max(0.5, representative?.style.lineWidth || 1);
      ctx.beginPath(); ctx.moveTo(geometry.timeline.x1, centre); ctx.lineTo(geometry.timeline.x2, centre); ctx.stroke();
    }
    const glyphX = options.entities.glyphPosition === 'left' ? 12 + row.depth * 8 : geometry.label.x2 - 12;
    drawGlyph(ctx, row, glyphX, centre, options, hitRegions);
    const textX = options.entities.glyphPosition === 'left' ? glyphX + 10 : 8 + row.depth * 8;
    if (options.entities.labelBackgroundColor) {
      ctx.fillStyle = options.entities.labelBackgroundColor;
      ctx.fillRect(textX - 2, row.y1, Math.max(0, geometry.label.x2 - textX), row.height);
    }
    ctx.font = `${Math.max(8, Math.min(14, row.height * 0.55))}px ${options.fontFamily}`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = representative?.style.labelColor || '#e5e8eb';
    ctx.fillText(truncate(ctx, row.label || '', Math.max(0, geometry.label.x2 - textX - 34), options.entities.truncateLabelsAt), textX, centre);
    if (row.type === 'entity') {
      let right = geometry.label.x2 - 4;
      if (options.controls.pin.show) {
        ctx.strokeStyle = model.getPinnedEntityIds().includes(row.id) ? '#ffffff' : '#9aa5b1';
        ctx.strokeRect(right - CONTROL_SIZE, centre - CONTROL_SIZE / 2, CONTROL_SIZE, CONTROL_SIZE);
        hitRegions.push({ targetType: 'pin', id: row.id, label: row.label, x1: right - CONTROL_SIZE, x2: right, y1: centre - CONTROL_SIZE / 2, y2: centre + CONTROL_SIZE / 2 });
        right -= CONTROL_SIZE + 4;
      }
      if (options.controls.focus.show) {
        ctx.strokeStyle = focus.has(row.id) ? '#ffffff' : '#9aa5b1';
        ctx.beginPath(); ctx.arc(right - CONTROL_SIZE / 2, centre, CONTROL_SIZE / 2, 0, Math.PI * 2); ctx.stroke();
        hitRegions.push({ targetType: 'focus', id: row.id, label: row.label, x1: right - CONTROL_SIZE, x2: right, y1: centre - CONTROL_SIZE / 2, y2: centre + CONTROL_SIZE / 2 });
        right -= CONTROL_SIZE + 4;
      }
      ctx.strokeStyle = model.lens() === row.id ? '#ffffff' : '#9aa5b1';
      ctx.beginPath(); ctx.moveTo(right - CONTROL_SIZE / 2, centre - 5); ctx.lineTo(right, centre);
      ctx.lineTo(right - CONTROL_SIZE / 2, centre + 5); ctx.lineTo(right - CONTROL_SIZE, centre); ctx.closePath(); ctx.stroke();
      hitRegions.push({ targetType: 'lensControl', action: 'open', id: row.id, label: row.label, x1: right - CONTROL_SIZE, x2: right, y1: centre - CONTROL_SIZE / 2, y2: centre + CONTROL_SIZE / 2 });
    }
    row.entityIds.forEach(id => { entityPositions[id] = { x1: geometry.timeline.x1, x2: geometry.timeline.x2, y1: row.y1, y2: row.y2 }; });
  });
}

function arrow(ctx, x, y, direction, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y); ctx.lineTo(x - 5, y - 3 * direction); ctx.lineTo(x + 5, y - 3 * direction); ctx.closePath(); ctx.fill();
}

function drawIndividualEvents(ctx, model, rows, aggregation, xForTime, hitRegions, eventPositions) {
  const options = model.options();
  aggregation.individual.forEach(event => {
    const segments = splitWrappedRange(event.range, options.scales.wrapping);
    const eventBounds = [];
    segments.forEach(segment => {
      const x1 = xForTime(segment.start); const x2 = xForTime(segment.end);
      const rowList = event.endpoints.all.map(id => rows.entityIndex[id]).filter(Boolean);
      if (!rowList.length) return;
      const centres = rowList.map(row => (row.y1 + row.y2) / 2);
      const top = Math.min(...centres); const bottom = Math.max(...centres);
      const lineWidth = eventLineWidth(event);
      const color = eventStroke(ctx, model, event, event.endpoints.all[0]);
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = lineWidth;
      if (x1 === x2 || Math.abs(x2 - x1) < 1) {
        ctx.beginPath(); ctx.moveTo(x1, top); ctx.lineTo(x1, bottom); ctx.stroke();
        centres.forEach((y, index) => {
          ctx.beginPath(); ctx.arc(x1, y, Math.max(2.5, lineWidth + 1), 0, Math.PI * 2); ctx.fill();
          if (event.style.showArrows && index >= event.endpoints.from.length) arrow(ctx, x1, y, 1, resolveEventColor(model, event, event.endpoints.all[index]));
        });
      } else {
        centres.forEach(y => {
          ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke();
          ctx.fillRect(x1 - 2, y - 2, 4, 4); ctx.fillRect(x2 - 2, y - 2, 4, 4);
        });
      }
      const bounds = { x1: Math.min(x1, x2) - 4, x2: Math.max(x1, x2) + 4, y1: top - 5, y2: bottom + 5 };
      eventBounds.push(bounds);
      hitRegions.push({ targetType: 'event', id: event.id, eventIds: [event.id], ...bounds });
    });
    if (eventBounds.length) {
      const combined = eventBounds.reduce(unionBounds, null);
      eventPositions[event.id] = eventBounds.length > 1 ? { ...combined, wrappedSegments: eventBounds.map(item => ({ ...item })) } : combined;
    }
  });
}

function drawSummaries(ctx, aggregation, hitRegions, eventPositions) {
  aggregation.summaries.forEach(summary => {
    ctx.fillStyle = multiplyColorAlpha(summary.color, 0.65);
    ctx.beginPath(); ctx.arc(summary.x, summary.y, 6, 0, Math.PI * 2); ctx.fill();
    const bounds = { x1: summary.x - 7, x2: summary.x + 7, y1: summary.y - 7, y2: summary.y + 7 };
    hitRegions.push({ targetType: 'eventSummary', id: summary.id, eventIds: [...summary.eventIds], range: summary.range, ...bounds });
    summary.eventIds.forEach(id => { eventPositions[id] = bounds; });
  });
}

function drawFolds(ctx, model, rows, aggregation, xForTime, hitRegions, eventPositions) {
  aggregation.folds.forEach(fold => {
    const x = xForTime({ epochNanoseconds: fold.time });
    const relatedRows = new Set();
    fold.eventIds.forEach(id => model.normalized.events[id].endpoints.all.forEach(entityId => {
      const row = rows.entityIndex[entityId]; if (row) relatedRows.add(row);
    }));
    const rowList = [...relatedRows];
    if (!rowList.length) return;
    const y1 = Math.min(...rowList.map(row => row.y1)); const y2 = Math.max(...rowList.map(row => row.y2));
    ctx.strokeStyle = '#e5e8eb'; ctx.lineWidth = fold.open ? 3 : 1;
    ctx.beginPath(); ctx.moveTo(x, y1); ctx.lineTo(x, y2); ctx.stroke();
    const bounds = { x1: x - 5, x2: x + 5, y1, y2 };
    hitRegions.push({ targetType: 'fold', id: fold.id, eventIds: [...fold.eventIds], ...bounds });
    fold.eventIds.forEach(id => { eventPositions[id] = bounds; });
  });
}

function drawHeatmap(ctx, aggregation, hitRegions, eventPositions) {
  aggregation.heatmap.forEach(cell => {
    ctx.fillStyle = cell.color; ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
    const bounds = { x1: cell.x, x2: cell.x + cell.width, y1: cell.y, y2: cell.y + cell.height };
    hitRegions.push({ targetType: 'cell', id: cell.rowId, eventIds: [...cell.eventIds], range: cell.range, subItem: { subId: cell.id, x: cell.x + cell.width / 2, y: cell.y + cell.height / 2, width: cell.width, height: cell.height, value: cell.value }, ...bounds });
    cell.eventIds.forEach(id => { eventPositions[id] = unionBounds(eventPositions[id], bounds); });
  });
}

function chartRows(model) {
  const assigned = new Set();
  const rows = [];
  Object.values(model.normalized.stacks).forEach(stack => {
    const charts = stack.chartIds.map(id => model.normalized.charts[id]);
    charts.forEach(chart => assigned.add(chart.id));
    rows.push({ id: stack.id, label: stack.label, labelColor: stack.labelColor, charts });
  });
  Object.values(model.normalized.charts).forEach(chart => {
    if (!assigned.has(chart.id)) rows.push({ id: chart.id, label: chart.style.label, labelColor: chart.style.labelColor, charts: [chart] });
  });
  return rows;
}

function drawCharts(ctx, model, geometry, xForTime, hitRegions) {
  if (model.options().scales.wrapping !== 'off' || geometry.chart.y2 <= geometry.chart.y1) return [];
  const rows = chartRows(model);
  const height = (geometry.chart.y2 - geometry.chart.y1) / Math.max(1, rows.length);
  rows.forEach((row, rowIndex) => {
    const y1 = geometry.chart.y1 + rowIndex * height; const y2 = y1 + height;
    ctx.fillStyle = row.labelColor; ctx.font = `11px ${model.options().fontFamily}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(truncate(ctx, row.label, geometry.label.x2 - 8, 40), 8, (y1 + y2) / 2);
    hitRegions.push({ targetType: 'timeSeriesChart', id: row.id, label: row.label, x1: 0, x2: geometry.label.x2, y1, y2 });
    const values = row.charts.flatMap(chart => chart.data.map(point => point.value));
    const minimum = Math.min(0, ...values); const maximum = Math.max(1, ...values); const span = maximum - minimum || 1;
    row.charts.forEach(chart => {
      const points = chart.data.map((point, index) => ({ point, index, x: xForTime(point), y: y2 - 4 - ((point.value - minimum) / span) * Math.max(1, height - 8) }))
        .filter(point => point.x >= geometry.timeline.x1 - 2 && point.x <= geometry.timeline.x2 + 2);
      if (!points.length) return;
      ctx.save();
      ctx.strokeStyle = chart.style.color; ctx.fillStyle = chart.style.color; ctx.lineWidth = 1.5;
      ctx.setLineDash(chart.style.lineStyle === 'dashed' ? [4, 4] : []);
      ctx.beginPath();
      points.forEach(({ x, y }, index) => {
        if (index === 0) ctx.moveTo(x, y);
        else if (chart.style.type === 'step') { ctx.lineTo(x, points[index - 1].y); ctx.lineTo(x, y); }
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      if (chart.style.fillAreaAlpha > 0) {
        ctx.lineTo(points.at(-1).x, y2 - 3); ctx.lineTo(points[0].x, y2 - 3); ctx.closePath();
        ctx.fillStyle = multiplyColorAlpha(chart.style.color, chart.style.fillAreaAlpha); ctx.fill();
      }
      ctx.restore();
      points.forEach(({ point, index, x, y }) => hitRegions.push({
        targetType: 'timeSeriesChart', id: row.id,
        subItem: { index, subId: chart.id, time: new Date(point.time.getTime()), timeNanoseconds: point.timeNanoseconds, value: point.value, x, y },
        x1: x - 5, x2: x + 5, y1: y - 5, y2: y + 5,
      }));
    });
  });
  return rows;
}

function drawMarkers(ctx, model, geometry, xForTime, hitRegions) {
  model.normalized;
  const markers = model._markers || [];
  const labels = { top: -Infinity, bottom: -Infinity };
  markers.forEach((marker, index) => {
    const x1 = xForTime(marker.range.start); const x2 = xForTime(marker.range.end);
    const style = marker.style; const color = style.color || '#3ebd93';
    if (x1 !== x2) { ctx.fillStyle = multiplyColorAlpha(color, 0.2); ctx.fillRect(Math.min(x1, x2), geometry.timeline.y1, Math.abs(x2 - x1), geometry.timeline.y2 - geometry.timeline.y1); }
    if (style.showLine) { ctx.strokeStyle = color; ctx.beginPath(); ctx.moveTo(x1, geometry.timeline.y1); ctx.lineTo(x1, geometry.timeline.y2); ctx.stroke(); }
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x1, geometry.timeline.y1, 4, 0, Math.PI * 2); ctx.fill();
    ['top', 'bottom'].forEach(position => {
      if (!style[`showAt${position[0].toUpperCase()}${position.slice(1)}`]) return;
      const y = position === 'top' ? geometry.timeline.y1 - 4 : geometry.timeline.y2 + 4;
      const labelX = Math.max(x1, labels[position] + 8);
      ctx.fillStyle = style.labelColor || color; ctx.textAlign = 'left'; ctx.textBaseline = position === 'top' ? 'bottom' : 'top';
      const text = truncate(ctx, style.label, Math.max(0, geometry.width - labelX), 40); ctx.fillText(text, labelX, y); labels[position] = labelX + ctx.measureText(text).width;
    });
    const bounds = { x1: x1 - 4, x2: x1 + 4, y1: geometry.timeline.y1 - 6, y2: geometry.timeline.y1 + 6 };
    hitRegions.push({ targetType: 'marker', id: `_marker|${index}`, ...bounds });
  });
}

function drawScale(ctx, model, geometry, position, xForTime, range, hitRegions) {
  const options = model.options();
  if (!options.scales[`showAt${position === 'top' ? 'Top' : 'Bottom'}`]) return;
  const y1 = position === 'top' ? 0 : geometry.height - geometry.scaleHeight;
  if (options.scales.backgroundColor) { ctx.fillStyle = options.scales.backgroundColor; ctx.fillRect(0, y1, geometry.width, geometry.scaleHeight); }
  if (options.scales.borderColor) { ctx.strokeStyle = options.scales.borderColor; ctx.beginPath(); ctx.moveTo(0, position === 'top' ? geometry.scaleHeight - 0.5 : y1 + 0.5); ctx.lineTo(geometry.width, position === 'top' ? geometry.scaleHeight - 0.5 : y1 + 0.5); ctx.stroke(); }
  const interval = selectInterval(range.start.epochNanoseconds, range.end.epochNanoseconds, Math.max(1, geometry.timeline.x2 - geometry.timeline.x1), 70);
  const step = BigInt(Math.max(1, Math.round(interval.nanoseconds)));
  let tick = range.start.epochNanoseconds - range.start.epochNanoseconds % step;
  if (tick < range.start.epochNanoseconds) tick += step;
  const format = interval.unit === 'year' ? 'yyyy' : interval.unit === 'month' ? 'MMM yyyy' : interval.unit === 'day' || interval.unit === 'week' ? 'MMM d' : interval.unit === 'hour' || interval.unit === 'minute' ? 'HH:mm' : 'HH:mm:ss';
  ctx.font = `${options.scales.textSize}px ${options.fontFamily}`; ctx.fillStyle = options.scales.textColor; ctx.strokeStyle = options.scales.borderColor || options.scales.textColor; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  hitRegions.push({ targetType: 'scale', id: `_scale-${position}`, range, x1: geometry.timeline.x1, x2: geometry.timeline.x2, y1, y2: y1 + geometry.scaleHeight });
  let count = 0;
  while (tick <= range.end.epochNanoseconds && count++ < 1000) {
    const time = normalizeTime(Number(tick / 1000000n), Number(tick % 1000000n));
    const endTick = tick + step;
    const intervalEnd = normalizeTime(Number(endTick / 1000000n), Number(endTick % 1000000n));
    const x = xForTime(time); const nextX = xForTime(intervalEnd);
    const baseY = position === 'top' ? geometry.scaleHeight - 1 : y1 + 1;
    ctx.beginPath(); ctx.moveTo(x, baseY); ctx.lineTo(x, baseY + (position === 'top' ? -5 : 5)); ctx.stroke();
    ctx.fillText(formatTime(time.time, time.timeNanoseconds, format, options.scales), x, baseY + (position === 'top' ? -12 : 12));
    hitRegions.push({ targetType: 'scale', id: `_scale-${position}-${tick}-${endTick}`, range: { start: time, end: intervalEnd }, x1: Math.max(geometry.timeline.x1, x), x2: Math.min(geometry.timeline.x2, nextX), y1, y2: y1 + geometry.scaleHeight });
    tick = endTick;
  }
}

function drawPings(ctx, model, rows, pings, xForTime, now) {
  pings.forEach(ping => {
    const elapsed = now - ping.start;
    const cycle = elapsed / ping.options.time;
    if (cycle >= ping.options.repeat) return;
    const amount = cycle % 1;
    ping.ids.forEach(id => {
      const event = model.normalized.events[id]; if (!event) return;
      const x = xForTime(event.range.start);
      event.endpoints.all.forEach(entityId => {
        const row = rows.entityIndex[entityId]; if (!row) return;
        ctx.strokeStyle = multiplyColorAlpha(ping.options.color, 1 - amount); ctx.lineWidth = ping.options.strokeWidth;
        ctx.beginPath(); ctx.arc(x, (row.y1 + row.y2) / 2, Math.max(1, ping.options.spread * amount), 0, Math.PI * 2); ctx.stroke();
      });
    });
  });
}

export function renderTimeline(ctx, size, model, state = {}) {
  const options = model.options();
  const width = Math.max(1, size.width); const height = Math.max(1, size.height);
  const scaleHeight = Math.round(options.scales.textSize * SCALE_ROWS);
  const top = options.scales.showAtTop ? scaleHeight : 0; const bottom = options.scales.showAtBottom ? scaleHeight : 0;
  ctx.clearRect(0, 0, width, height); ctx.fillStyle = options.backgroundColor; ctx.fillRect(0, 0, width, height);
  ctx.font = `12px ${options.fontFamily}`;
  const allLabels = Object.values(model.normalized.entities).map(entity => entity.style.label);
  const autoWidth = Math.min(width * 0.55, Math.max(90, ...allLabels.map(label => ctx.measureText(label).width + 58)));
  const labelWidth = state.labelAreaMode === 'fixed' ? Math.max(40, Math.min(width - 40, state.labelAreaWidth)) : autoWidth;
  const chartAvailable = options.scales.wrapping === 'off' && Object.keys(model.normalized.charts).length > 0;
  const contentHeight = Math.max(0, height - top - bottom);
  const chartHeight = chartAvailable ? contentHeight * Math.min(100, options.timeSeriesCharts.sizePercent) / 100 : 0;
  const chartAtTop = options.timeSeriesCharts.position === 'top';
  const chart = chartAtTop ? { y1: top, y2: top + chartHeight } : { y1: height - bottom - chartHeight, y2: height - bottom };
  const events = chartAtTop ? { y1: chart.y2, y2: height - bottom } : { y1: top, y2: chart.y1 };
  const geometry = {
    width, height, scaleHeight, label: { x1: 0, x2: labelWidth },
    timeline: { x1: labelWidth, x2: width, y1: top, y2: height - bottom }, chart, events,
  };
  const publicRange = model.range();
  const range = { start: normalizeTime(publicRange.start, publicRange.startNanoseconds), end: normalizeTime(publicRange.end, publicRange.endNanoseconds) };
  const xForTime = value => {
    const raw = value.epochNanoseconds === undefined ? normalizeTime(value.time, value.timeNanoseconds || 0) : value;
    const wrapped = options.scales.wrapping === 'off' ? raw : wrapTime(raw.time, raw.timeNanoseconds, options.scales.wrapping);
    return geometry.timeline.x1 + Number(wrapped.epochNanoseconds - range.start.epochNanoseconds) / Number(range.end.epochNanoseconds - range.start.epochNanoseconds) * (geometry.timeline.x2 - geometry.timeline.x1);
  };
  const rows = deriveRows(model, { y1: events.y1, y2: events.y2, lensOffset: state.lensOffset || 0 });
  const hitRegions = [];
  const entityPositions = Object.create(null); const eventPositions = Object.create(null);
  drawRows(ctx, model, rows, geometry, hitRegions, entityPositions);
  const aggregation = aggregateEvents(model, rows, { xForTime, timelineBounds: geometry.timeline, foldState: state.foldState });
  drawHeatmap(ctx, aggregation, hitRegions, eventPositions);
  drawSummaries(ctx, aggregation, hitRegions, eventPositions);
  drawFolds(ctx, model, rows, aggregation, xForTime, hitRegions, eventPositions);
  drawIndividualEvents(ctx, model, rows, aggregation, xForTime, hitRegions, eventPositions);
  const charts = drawCharts(ctx, model, geometry, xForTime, hitRegions);
  drawMarkers(ctx, model, geometry, xForTime, hitRegions);
  drawPings(ctx, model, rows, state.pings || [], xForTime, state.now || Date.now());
  drawScale(ctx, model, geometry, 'top', xForTime, range, hitRegions); drawScale(ctx, model, geometry, 'bottom', xForTime, range, hitRegions);
  ctx.strokeStyle = '#9aa5b1'; ctx.beginPath(); ctx.moveTo(labelWidth + 0.5, top); ctx.lineTo(labelWidth + 0.5, height - bottom); ctx.stroke();
  hitRegions.push({ targetType: 'labelAreaBorder', id: '_labelAreaBorder', x1: labelWidth - 4, x2: labelWidth + 4, y1: top, y2: height - bottom });
  if (rows.lens) {
    const lensY1 = rows.rows[rows.lens.start]?.y1 || events.y1;
    const lensY2 = rows.rows[rows.lens.end - 1]?.y2 || events.y2;
    ctx.strokeStyle = options.showLensHighlight ? '#ffffff' : '#9aa5b1'; ctx.strokeRect(1, lensY1, width - 2, Math.max(1, lensY2 - lensY1));
    ctx.strokeRect(2, events.y1 + 2, 16, 16); ctx.beginPath(); ctx.moveTo(6, events.y1 + 6); ctx.lineTo(14, events.y1 + 14); ctx.moveTo(14, events.y1 + 6); ctx.lineTo(6, events.y1 + 14); ctx.stroke();
    hitRegions.push({ targetType: 'lensControl', action: 'close', id: '_lensClose', x1: 2, x2: 18, y1: events.y1 + 2, y2: events.y1 + 18 });
    const track = { x1: 20, x2: 28, y1: events.y1 + 2, y2: events.y2 - 2 };
    ctx.strokeRect(track.x1, track.y1, track.x2 - track.x1, Math.max(1, track.y2 - track.y1));
    const rowCount = Math.max(1, rows.rows.length); const visibleCount = Math.max(1, rows.lens.end - rows.lens.start);
    const thumbHeight = Math.max(10, (track.y2 - track.y1) * visibleCount / rowCount);
    const travel = Math.max(0, track.y2 - track.y1 - thumbHeight);
    const thumbY = track.y1 + travel * rows.lens.start / Math.max(1, rowCount - visibleCount);
    ctx.fillStyle = '#9aa5b1'; ctx.fillRect(track.x1 + 1, thumbY, track.x2 - track.x1 - 2, thumbHeight);
    hitRegions.push({ targetType: 'lensScrollbar', id: '_lensScrollbar', subItem: { x: track.x1, y: thumbY, width: track.x2 - track.x1, height: thumbHeight }, ...track });
  }
  if (state.marquee) { ctx.fillStyle = 'rgba(229,232,235,0.2)'; ctx.fillRect(state.marquee.x1, events.y1, state.marquee.x2 - state.marquee.x1, events.y2 - events.y1); }
  return { geometry, rows, aggregation, charts, hitRegions, entityPositions, eventPositions, xForTime, range };
}
