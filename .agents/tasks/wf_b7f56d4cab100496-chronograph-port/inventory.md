# Chronograph Feature Inventory and Requirements

**Status:** Approved by user on 2026-03-22  
**Primary source:** `/Users/dark_kazansky/Working-Space/Graph Nexus/chronograph.js` (235,711 bytes, ES module bundle)  
**Supporting evidence:** `API Document/chrono-graph-nexus/js/*.html`, used only to explain behavior found in the bundle. Where documentation and executable defaults disagree, the approved decision is to follow the executable bundle.

## Summary

Port the Chronograph timeline component into Graph Nexus as a new timeline component without replacing or changing the existing graph chart or time bar. The port must cover the bundle's public exports, data model, rendering, navigation, query/state APIs, event contract, validation, high-resolution time support, PNG export, and responsive canvas behavior. It must remain dependency-free and fit the current ES-module/CommonJS/UMD and framework-wrapper structure.

Approved assumptions:

- “All features” means all externally observable behavior and both module exports in `chronograph.js`, not a literal copy of private implementation details.
- The new timeline is distinct from the existing histogram-style `TimeBar`; existing TimeBar inputs and behavior remain unchanged.
- The executable bundle is authoritative when its defaults conflict with the nearby documentation.
- Hidden date-expiry/channel/branding code is an artifact, not a product feature, and will not be reproduced.

## Functional Requirements and Feature Inventory

### Creation, host, and lifecycle

| ID | Feature implemented by `chronograph.js` | Required behavior |
|---|---|---|
| CG-001 | `createTimeline(componentDefinition)` export | Synchronously create and return a timeline from a container id or `{ container, options }`. Resolve an HTMLElement or id, create a focusable high-DPI canvas, set the host overflow to hidden, and size to its parent with a 100×100 fallback. |
| CG-002 | `createTimelineWithController(controller)` export | Wrap a compatible low-level controller with the validated public Timeline facade, including its `private` controller inspection surface. This undocumented export is approved as a named ESM test/injection seam, omitted from `GraphNexus` and public docs. |
| CG-003 | Responsive canvas | Track parent width/height and device-pixel-ratio changes, redraw on resize, and preserve CSS-pixel coordinates in API/event results. The source uses `ResizeObserver` when available and an animation-frame fallback otherwise. |
| CG-004 | Independent timeline component | Multiple timelines can coexist with generated unique canvas ids. No remote transfer, storage, plugin, or runtime dependency is used. |
| CG-005 | Source lifecycle gap | The bundle does not expose `destroy()` or `setContainer()` even though the adjacent docs describe them. The approved Graph Nexus integration adds both for disposal, registry cleanup, and framework unmounting. |

### Public Timeline API

| ID | API | Observable contract |
|---|---|---|
| CG-010 | `set(data)` | Replace all entities, events, types, ordering, time-series charts, and stacks; recalculate rows/ranges and redraw. Change detection uses object identity through the state tree, so changed nested values require changed ancestor objects. |
| CG-011 | `fit()` | Fit all event and chart times. Under wrapping, fit the complete wrapped base interval. |
| CG-012 | `range()` / `range(start,end,startNanoseconds?,endNanoseconds?)` | Get or set the visible range. Return `{start,end,startNanoseconds,endNanoseconds}` with Date values. Apply pan/zoom limits and wrapped-base semantics. |
| CG-013 | `pan('left'|'right', amount=0.3)` | Move by a multiple of the current range subject to pan limits. |
| CG-014 | `zoom('in'|'out')` | Zoom about the view center subject to data and `zoomOutLimit` constraints. |
| CG-015 | `focus()` / `focus(ids)` | Get/set focused entity/event ids. Focused events retain connected entities; only focus-connected content remains visible; charts are unaffected. Unknown ids do not become active focus ids. |
| CG-016 | `highlight()` / `highlight(ids)` | Get/set highlighted row/entity ids and draw their highlight backgrounds. |
| CG-017 | `pin(entityIds,pinned=true)` and `getPinnedEntityIds()` | Pin/unpin entities; pinned entities remain separate from compressed/group rows. |
| CG-018 | `lens()` / `lens(entityId|null)` | Get/set the entity centered in the detail lens. Handle unavailable/unknown entities as no lens. Support opening, closing, and vertical lens scrolling. |
| CG-019 | `labelAreaWidth()` / `labelAreaWidth('auto'|'fixed',width?)` | Auto-fit visible labels or use a draggable fixed width; return `{mode,width}`. Fixed width is clamped to usable canvas bounds. |
| CG-020 | `markers()` / `markers(marker[])` | Clone, set, query, lay out, and render unlimited point/range markers. |
| CG-021 | `reveal()` / `reveal(eventIds)` | Get/set individual events revealed over heatmap cells, including row fading and fold suppression while reveal is active. |
| CG-022 | `ping(eventIds, options?)` | Animate individual or grouped event pulse rings with configurable color, repeat, spread, stroke width, and duration. Ignore missing event ids. |
| CG-023 | `setOrdering(name)` | Reorder rows by `firstevent`, `lastevent`, `keyorder`, `alphabetical`, or `shorteneventlines`. |
| CG-024 | `getEntity(id)` / `getEvent(id)` | Return a copy of the original input object, or `null` when absent. Dates/ranges are returned as Dates. |
| CG-025 | `getEntityPosition(id)` | Return visible row bounds `{x1,x2,y1,y2}` in CSS pixels, or `null`. |
| CG-026 | `getEventPosition(id)` | Return visible event bounds `{x1,x2,y1,y2,wrappedSegments?}` in CSS pixels, or `null` when outside the current presentation. |
| CG-027 | `getRowEntityIds(rowId)` | Return ids represented by a normal/grouped row, or `null` for no row. |
| CG-028 | `getInRangeItems({focus=true}?)` | Return `{entities,events}` id dictionaries for items in the current range, either respecting or disregarding focus. |
| CG-029 | `inRange(Date|number|TimeRange|eventId,nanoseconds?)` | Test whether a point/range/event intersects the current range, including wrapped segments. Missing event ids return false. |
| CG-030 | `options()` / `options(partial)` | Deep-merge accepted nested options, enforce minimum row height, recalculate affected state, redraw, and return a defensive public-options copy. Internal debug options remain hidden. |
| CG-031 | `on(name,handler)` / `off(name,handler)` | Register/remove handlers for only the supported names. Preserve registration order and permit removal during dispatch without corrupting the current dispatch. |
| CG-032 | `export({type:'png'})` | Asynchronously redraw current state to the timeline canvas, produce a PNG Blob URL, and reject if canvas encoding fails. |

### Entity model and rows

| ID | Feature | Required behavior |
|---|---|---|
| CG-040 | Entity dictionaries | Accept required `entities: {[id]: Entity}`. Id is the dictionary key; label defaults to id. Entities appear when associated events are relevant to the visible range. |
| CG-041 | Entity styling | Resolve per-entity `color`, `labelColor`, `lineWidth`, `fadeOutsideRange`, deprecated `fontIcon`, `glyph`, `label`, custom `data`, and `type`. |
| CG-042 | Entity types and inheritance | Support a customizable `default` type and recursive `baseType` inheritance for style, grouping, order, glyph, and label properties. An entity using an undeclared type receives an implicit default-derived type. Missing referenced base types are fatal. |
| CG-043 | Nested grouping | Group each type by its `groupBy` data keys, innermost first; create nested group/type rows and labels; support false/custom `typeLabel`; warn when a grouping value is non-string. |
| CG-044 | Group/run compression | When rows exceed available height, render all data at compressed density, form entity runs/group rows, and expose represented ids through pointer payloads and `getRowEntityIds`. |
| CG-045 | Lens detail | Enlarge a centered subset of compressed rows, draw open/close control and scrollbar, preserve all dataset rows, and scroll entity-by-entity. |
| CG-046 | Entity controls | Render optional focus and pin controls on eligible entity rows with hover and active states. |
| CG-047 | Entity labels/glyphs | Auto-size/position labels, truncate in auto width mode, draw glyph left/right, support glyph fill and nested font icon, type glyphs, and inherited colors. Optional legacy entity circles remain supported. |
| CG-048 | Entity line presentation | Draw persistent horizontal lines with configurable visibility (`always`, `individualEvents`, `never`), widths, active-range fade, focus/highlight backgrounds, and group spacing. |

### Event model and rendering

| ID | Feature | Required behavior |
|---|---|---|
| CG-050 | Event dictionaries | Accept required `events: {[id]: Event}` with globally unique entity/event ids. Event `entityIds` accepts an array (first source, rest targets) or `{from,to?}` strings/arrays. At least one source is required. |
| CG-051 | Point and duration events | Accept `time` as Date, UTC millisecond number, or `{start,end,startNanoseconds?,endNanoseconds?}` and normalize reversed ranges. Draw point joins or duration segments aligned to entity rows. |
| CG-052 | Event styling | Resolve custom `data`, `type`, `fontIcon`, numeric/data-property `lineWidth`, `showArrows`, and color. Data-driven widths are distributed into readable screen widths. |
| CG-053 | Event types and inheritance | Support customizable `default`, recursive `baseType`, and implicit default-derived undeclared event types. Missing referenced base types are fatal. |
| CG-054 | Directed/multi-entity joins | Preserve source/target membership and support `joinStyle:'auto'|'horizontal'`, event line visibility, directional arrowheads, uni- and multi-directional events, one-entity events, and simultaneous source/target roles. |
| CG-055 | Event colors | Support literal CSS color and `from`, `to`, `entity`, `inverse`; derive solid or row-to-row gradients from entity colors, including documented multi-entity fallback behavior. |
| CG-056 | Event detail adaptation | At wide scales show individual joins, lines, arrows, durations, and font icons. At crowded scales aggregate overlapping joins/line portions into summaries using modal/averaged colors. |
| CG-057 | Event summaries | Render aggregated join and translucent line summaries; hit-test them as `eventSummary`; return all summarized `eventIds` and aggregate time span. |
| CG-058 | Event folds | At sufficient zoom, combine same-time events into an openable fold, animate expansion and view adjustment, expose fold hit data, and allow at most one open fold. Bundle default is **false**, although docs claim true. |

### Heatmap

| ID | Feature | Required behavior |
|---|---|---|
| CG-060 | Automatic heatmap transition | Fade from individual events to time-bucket cells as active visible events reach `heatmapThreshold` (bundle default 100), with adaptive buckets tied to scale precision. |
| CG-061 | Heatmap values/direction | Aggregate count or finite `event.data[heatmapValue]`; filter row contributions by `any`, `from`, or `to`; handle point and duration overlap. |
| CG-062 | Heatmap color modes | Support null event/entity-derived colors, one fixed color, percentile palette (`string[]`), numeric steps (`{value,color}[]`), and event-type priority (`{eventType,color}[]`). Apply value-dependent alpha. |
| CG-063 | Heatmap presentation | Optional cell padding, entity-line behavior, reveal alpha animation, maximum revealed-cell alpha, and hit-test cells with `{x,y,width,height,value}` sub-item data. |

### Time, scales, and markers

| ID | Feature | Required behavior |
|---|---|---|
| CG-070 | Adaptive dual scale | Draw independently configurable top/bottom two-tier scales, choose intervals from nanoseconds through millennia based on pixels/time, and support scale interval hit testing/double-click zoom. |
| CG-071 | High-resolution time | Select millisecond, microsecond, or nanosecond internal integer resolution from supplied fractions; retain sub-millisecond precision where safe and return Date plus nanoseconds. If data span exceeds safe integer limits (about 570 years at microseconds or 208 days at nanoseconds), reduce precision and optionally warn. |
| CG-072 | Date/number semantics | Treat Date fields as local wall-clock components and numeric fields as UTC millisecond components, matching source conversion behavior. Return local Date objects; do not add timezone conversion. |
| CG-073 | Scale localization | Support `dmy`/`mdy`, 12/24-hour clock, six name arrays, 29 format slots, and format tokens for 1–9 fractional digits, seconds/minutes/hours, day/month names, and 2/4-digit years. |
| CG-074 | Scale wrapping | Support `off`, day, week (Monday start), 31-day month, and leap-aware year pattern views. Map API/event times to documented 2000 base ranges, split wrapped durations, fit base interval, hide charts, and account for Feb 29 gaps. |
| CG-075 | Pan/zoom bounds | `panLimit:'auto'|'off'`; `zoomOutLimit:'auto'|{unit,value}` for year through nanosecond; derive minimum useful width and retain data in view in auto mode. |
| CG-076 | Scale guide | Pointer-time guide with independent top/bottom readout, configurable line/text colors, format/auto precision, width, and event snapping distance. |
| CG-077 | Markers | Render point markers as circles/icons and range markers as bands, with top/bottom labels, line toggles, label truncation/collision handling, individual colors, and folded-time placement. |

### Time-series charts

| ID | Feature | Required behavior |
|---|---|---|
| CG-080 | Chart datasets | Accept chart dictionaries containing sorted `{time,timeNanoseconds?,value}` data, defaults for labels/colors, and independent min/max scaling. |
| CG-081 | Chart styles | Draw `linear` or `step` lines, solid/dashed strokes, optional filled area alpha, and chart labels/colors in a configurable top/bottom section occupying `sizePercent`. |
| CG-082 | Stacks | Combine chart ids into shared rows with stack label/color, suppress child labels, and leave unstacked charts in separate rows. |
| CG-083 | Chart interaction | Hit-test/highlight nearest data point and expose `targetType:'timeSeriesChart'` plus `subItem {index,subId,time,timeNanoseconds,value,x,y}`. Charts share timeline scale and disappear during scale wrapping. |

### Input and event contract

| ID | Feature | Required behavior |
|---|---|---|
| CG-090 | Pointer/touch targeting | Hit-test background, scale, entity, group/run, event, summary, fold, cell, glyph, focus/pin controls, label border, lens controls/scrollbar, and chart points. |
| CG-091 | Pointer payload | Supply CSS-pixel `x/y`, button/pointer id/type, modifier keys (`alt`,`ctrl`,`meta`,`shift`,`consistentCtrl`), target id/type/label, time/range plus nanoseconds, event ids, optional sub-item, `defaultPrevented`, and `preventDefault()`. |
| CG-092 | Supported events | `click`, `context-menu`, `double-click`, `drag-start`, `drag-move`, `drag-end`, `draw`, `focus`, `highlight`, `hover`, `lens`, `key-down`, `key-up`, `pin`, `pointer-down`, `pointer-up`, `pointer-move`, `range`, `wheel`. |
| CG-093 | Cancelable defaults | Event handlers can call `preventDefault()` before source default actions. Handler errors must not corrupt internal dispatch. |
| CG-094 | Drag behavior | Default area-specific drag: timeline pan, scale marquee-to-range, fixed label width resize, and lens scrollbar. `drag-start` exposes `setDragOptions({type})` to replace with `lensScrollbar`, `pan`, `marqueeRange`, `labelAreaWidth`, or null. Escape cancels; Shift selects marquee behavior. |
| CG-095 | Wheel behavior | Horizontal wheel pans. Vertical wheel zooms around pointer, except lens regions scroll the lens. Expose deltas/deltaMode and allow cancelation. |
| CG-096 | Click/double/context behavior | Focus/pin controls toggle state; folds toggle; lens controls open/close. Double-click background clears focus, entity toggles focus, and scale zooms to interval. Right-click and long-press fire context-menu and suppress click unless canceled. Support double tap. |
| CG-097 | Hover/synthetic movement | Configurable delayed hover; pointer-move also fires when animation or panning moves content under a stationary pointer. |
| CG-098 | State events | Focus/highlight/lens/pin/range events include updated values and `why:'auto'|'user'`; draw fires after each rendered frame. Range emission is debounced during continuous motion. |

### Validation and defensive behavior

| ID | Feature | Required behavior |
|---|---|---|
| CG-100 | Strict runtime API validation | Validate arity, overload, primitive/interface/array/union types, finite/positive/bounded numbers, Date validity, mounted containers, allowed event names/options, duplicate array members, colors, and unknown object properties. |
| CG-101 | Validation failures | Throw errors named `ChronoGraphValidationError` with contextual multi-line messages; `export()` converts argument validation failures into rejected promises. Do not partially apply invalid `set` or option data. |
| CG-102 | Data integrity | Reject entity/event id collisions, malformed direction definitions, missing required fields, invalid type members, duplicate `groupBy` entries, and invalid chart/marker points. Preserve caller-owned data via defensive copies at output boundaries. |
| CG-103 | Color formats | Accept CSS named colors, `#rgb`, `#rrggbb`, `rgb(r,g,b)`, and `rgba(r,g,b,a)` within source bounds; reject other strings. Support alpha multiplication, compositing, gradients, and RMS color averaging used by summaries. |
| CG-104 | Warnings | Emit named `ChronoGraphValidationWarning` console warnings for recoverable issues such as lossy time-resolution fallback and non-string grouping values only when `showWarnings` permits. Bundle default is **false**, although docs imply warnings are normally shown. |

### Executable defaults found in the bundle

These values must be tested because several differ from the adjacent docs:

- Timeline: `backgroundColor:'#242c32'`, `fontFamily:'sans-serif'`, `highlightColor:'#515f6c'`, `hover:150`, `showLensHighlight:true`, `showWarnings:false`.
- Controls: focus/pin shown.
- Entities: glyph left, null label background, circles false, lines `individualEvents`, row height 24 (runtime minimum 14), truncate at 40.
- Events: heatmap color null, direction `any`, padding true, threshold 100, value null, join `auto`, reveal alpha 1, **event folds false**, lines `all`.
- Focus: background `#8b041b`, reorder true, neighbors false.
- Scales: null background, `#e5e8eb` border/text, `mdy`, auto pan limit, top and bottom shown, text size 14, **24-hour clock (`twelveHourClock:false`)**, wrapping off, auto zoom-out limit.
- Scale guide: `#e5e8eb` line/text, auto format, width 1, snap 10, top/bottom readouts false.
- Time-series section: top, 25%.
- Entity type: `#3ebd93`, fade false, label `#e5e8eb`, width 1. Event type: color `entity`, width 1.5, arrows true. Charts: `#e5e8eb`, fill alpha 0.3, solid linear.
- Initial pre-data visible range: 2011-05-06 UTC through creation time.

## Non-Functional Requirements

- Preserve all current Graph Nexus chart, graph-analysis, map, combo, export, WebGL/3D, TimeBar, callback, package-format, and framework-wrapper behavior.
- Use the repository's current JavaScript ES-module stack, esbuild outputs, Canvas 2D rendering, browser APIs, and zero runtime dependencies.
- Do not import or execute `chronograph.js` at runtime. Implement maintainable source modules and use the bundle only as behavioral reference/test oracle.
- Keep time arithmetic safe within `Number.MAX_SAFE_INTEGER`; reduce resolution deterministically with the source warning behavior rather than silently overflowing.
- Avoid network, persistence, global pollution, prototype modification, and hidden expiry/telemetry behavior.
- Rendering and hit-testing must use CSS pixels and remain correct under device pixel ratios and parent resize.

## Acceptance Criteria

1. `chronograph.js` public exports, public Timeline methods, accepted data properties, accepted options, event names/payloads, and visual/interaction systems are each linked to an implementation and at least one verification item; no inventory row remains unaccounted for.
2. A timeline can be created from both a mounted HTMLElement and element id, renders required entities/events, and coexists with existing chart and TimeBar components without changing their APIs.
3. Point/duration, directed/multi-entity, typed/inherited, grouped/compressed/lens, summarized/folded, heatmap/reveal, marker, and time-series/stack fixtures produce the expected state, targets, and visible output.
4. Millisecond, microsecond, and nanosecond fixtures round-trip through `set`, `range`, `inRange`, getters, positions, pointer payloads, and wrapping without unsafe-integer corruption; documented resolution fallback is warned and tested.
5. Every API in CG-010–CG-032 passes getter/setter, valid-input, invalid-input, unknown-id, and relevant wrapped-time tests. `export({type:'png'})` returns a decodable PNG Blob URL and rejects encoding failure.
6. Every event in CG-092 is triggerable where applicable, has the required payload, supports correct `on`/`off`, and cancelable events suppress only their default action.
7. Runtime validation rejects malformed structures without partial state mutation and uses `ChronoGraphValidationError`; recoverable warnings follow `showWarnings`.
8. Source-observed defaults are asserted explicitly, including the three documentation conflicts: event folds, 12-hour clock, and warning visibility.
9. Framework wrappers and TypeScript declarations expose the approved timeline surface while existing Chart and TimeBar wrapper behavior still passes.
10. `npm run build`, `npm test`, `npm run test:api` with the documented HTTP server, and the new timeline browser/differential suite all pass. Validation includes behavior/pixel/state assertions tied to this inventory, not exit codes alone.
11. Existing tracked and untracked user changes present before implementation are not reverted, reformatted, or overwritten outside approved files.

## Out of Scope

- Replacing or merging the existing TimeBar with the timeline.
- Graph/timeline application-specific synchronization beyond exposing the source APIs and events needed to implement it.
- New export formats beyond source PNG export.
- Time-zone database/conversion support; Chronograph intentionally leaves conversion to callers.
- React-version-only behavior not present in `chronograph.js`, unless separately approved as a Graph Nexus wrapper.
- Removed Chronograph pre-2.0 closed-group APIs.
- Private debug-only options removed by the source public facade (`entityUpdateAnimation*`, `highlightLensId`, `maxRevealedCellAlpha`, `revealedCellAnimateTime`, `showShadowCanvas`, `traceEntityRowMovements`).
- Hidden encoded channel strings, hardcoded attribution fallback, and calendar-time render expiration in the bundle; their omission is approved.
