# Chronograph-to-Graph-Nexus Mapping and Verification Plan

**Status:** Approved by user on 2026-03-22  
**Companion inventory:** `inventory.md`

## Overview

Add Chronograph as a third Graph Nexus component named `timeline`, alongside the existing `chart` and `timebar`. The implementation will be original, readable ES-module code whose behavior is checked against `chronograph.js`; the bundle will not be shipped, imported, evaluated, or copied into the runtime. The existing TimeBar remains the histogram/range-filter component. The Timeline receives the Chronograph entity/event row visualization API.

The locked implementation stack is browser JavaScript ES modules, Canvas 2D, DOM Pointer/Keyboard/Wheel events, `ResizeObserver` with a window-resize fallback, `requestAnimationFrame`, Blob/Object URL APIs, the existing `createEmitter` event convention, esbuild for CommonJS and UMD, and the existing dependency-free runtime. No framework, date library, rendering library, worker, or server dependency will be added.

The current checkout contains a large pre-existing, uncommitted architecture migration: the active implementation is the compact `src/graph-nexus.js` plus `src/engine/*.js`, while the prior modular implementation has been moved under `legacy/`. This plan targets the active working-tree architecture and will not restore or modify the legacy tree.

## Approved Compatibility Decisions

The user approved all recommendations on 2026-03-22.

1. **Component/API exposure:** Keep `GraphNexus.create('id')` defaulting to a chart. Add `GraphNexus.create({container, type:'timeline'})`, synchronous `GraphNexus.createTimeline(definition)`, and the named ESM export `createTimeline`. The async generic creator returns the same timeline through Graph Nexus's callback proxy and component registry.
2. **TimeBar separation:** Do not reinterpret TimeBar data or methods. Add separate Timeline wrappers: React `Timeline`, Vue `GraphNexusTimeline`, and Angular `GraphNexusTimelineComponent` (`<graph-nexus-timeline>`).
3. **Reference defaults:** Follow executable bundle defaults, not conflicting prose: `showEventFolds:false`, `scales.twelveHourClock:false`, and `showWarnings:false`. Tests will pin these values.
4. **Hidden controller export:** Implement the undocumented named `createTimelineWithController(controller)` as an ESM test/injection seam. Do not advertise it on `GraphNexus` or in public docs.
5. **Lifecycle extension:** Add `destroy()` and `setContainer()` to the Graph Nexus Timeline because registry cleanup and framework unmounting require them. The bundle does not expose them, despite its docs claiming both. They are additive and do not alter source-compatible calls.
6. **No hidden expiry/branding gate:** Do not reproduce the bundle's obfuscated channel strings, hardcoded attribution fallback, or Date-based render cutoff. These are not user-facing timeline functions and would create an unexpected outage.
7. **Parity standard:** Match documented and source-observable API, state, geometry, targeting, timing, and appearance with deterministic tolerances. Do not require byte-identical pixels, minified internal class structure, exact private object identity, or implementation bugs that have no observable contract.
8. **Documentation:** Update the existing Chrono documentation notices/import examples and README after implementation so they no longer say the feature is unavailable. Preserve historical migration/background prose unless it contradicts the shipped API.

## Source Files and Responsibilities

### New timeline implementation

- `src/engine/timeline.js`: public factory and orchestration. Own canvas creation, component state composition, render scheduling, resize/DPR handling, public Timeline method facade, lifecycle, and PNG export.
- `src/engine/timeline/defaults.js`: the executable default option/type values and immutable enum/format tables. Keeping defaults centralized makes source/doc conflicts testable.
- `src/engine/timeline/validation.js`: strict method and data validation, `ChronoGraphValidationError`, recoverable `ChronoGraphValidationWarning`, supported color parsing, and contextual error construction.
- `src/engine/timeline/time.js`: Date/number wall-time conversion, millisecond/microsecond/nanosecond safe resolution, range import/export, adaptive interval selection, date formatting, arithmetic, and day/week/month/year wrapping.
- `src/engine/timeline/model.js`: normalized entities/events/types/charts/stacks/markers; identity-based updates; inheritance; id/reference checks; focus/highlight/pin/reveal; range indexes; and query methods.
- `src/engine/timeline/rows.js`: nested group tree, all five orderings, run compression, pinned rows, focus-neighbor visibility, lens rows/scrolling, row animation targets, and row lookup.
- `src/engine/timeline/aggregation.js`: event screen-density levels, summary packing, heatmap buckets/values/colors/directions, reveal state, same-time fold state, and summary-to-event traceability.
- `src/engine/timeline/render.js`: Canvas drawing primitives and complete draw order for background, rows, labels/glyphs/controls, entity lines, events/summaries/folds/heatmap, charts/stacks, markers, scales/guides, pings, marquee, and lens overlays. It records hit regions and position-query bounds from the same geometry used to paint.
- `src/engine/timeline/interaction.js`: pointer/touch/mouse/keyboard/wheel normalization, target payloads, delayed hover, click/double-click/long-press recognition, drag modes, cancelable default actions, synthetic pointer movement, and state event emission.

This split is chosen over one large `timeline.js`: the source feature is larger than the existing graph entry point, and time/model/geometry logic needs isolated unit tests. The facade remains in `src/engine/` to match current engine imports.

### Existing integration files

- `src/engine/events.js`: add a live `defaultPrevented` field and a way for Timeline to run default behavior only after handlers. Existing graph/TimeBar payload shapes and bind/unbind behavior stay unchanged.
- `src/graph-nexus.js`: import the Timeline factory; accept `type:'timeline'`; register and unregister it; add `GraphNexus.createTimeline`; include approved async methods in callback wrapping; export named creation functions without changing the chart default.
- `src/graph-nexus-umd.js`: no special implementation if the default object owns `createTimeline`; verify the generated global exposes it.
- `src/graph-nexus.d.ts`: define all Chronograph data, option, result, event, target/sub-item, and Timeline types; add timeline creation overloads and wrapper-safe lifecycle methods. Preserve current Chart/TimeBar declarations.
- `integrations/react/index.js`: make the shared hook choose `set()` for Timeline and `load()` for Chart/TimeBar; export `Timeline` while preserving default `Chart`.
- `integrations/vue/index.js`: support a third component name and `set()` update path; export `GraphNexusTimeline`.
- `integrations/angular/graph-nexus.component.ts`: extend the base component type and update path; export `GraphNexusTimelineComponent` with timeline-specific inputs.
- `package.json`: add a dedicated `test:timeline` command and include it in the appropriate validation workflow; do not add dependencies or alter package entry points.
- `README.md`: add a minimal Timeline creation and data example and distinguish Timeline from TimeBar.
- `API Document/chrono-graph-nexus/js/*.html` and matching React pages: remove “not available yet” notices and update package/import/wrapper names. This is a content correction, not a source of additional requirements.

### Tests

- `tests/timeline-unit.mjs`: pure model/time/validation/ordering/aggregation tests using injectable dimensions and clocks.
- `tests/timeline.html`: browser fixture with deterministic fonts, dimensions, DPR handling, source bundle reference instance, and new Timeline instances.
- `tests/timeline.spec.mjs`: Playwright API/render/interaction/differential suite driven by the inventory ids.
- `tests/api.html`: add smoke coverage for generic `GraphNexus.create({type:'timeline'})`, registry cleanup, callbacks, and coexistence; leave existing checks intact.
- `tests/api.spec.mjs`: unchanged unless a shared helper is needed.

## Feature-to-Architecture Traceability

| Inventory IDs | Implementation owner | Verification |
|---|---|---|
| CG-001–CG-005 | `timeline.js`, `graph-nexus.js`, wrappers | Creation by id/element, generated ids, DPR/resize, detach/reattach/destroy, three-component coexistence |
| CG-010–CG-032 | `timeline.js`, `model.js`, `rows.js`, `time.js` | One API matrix test per overload, invalid call, unknown id, defensive return, and callback path |
| CG-040–CG-048 | `model.js`, `rows.js`, `render.js` | Entity/type inheritance fixtures, nested groups, all orderings, compression/lens, pin/focus, glyph/label/line pixel assertions |
| CG-050–CG-058 | `model.js`, `aggregation.js`, `render.js` | Direction/range/color/type fixtures, detail-level zoom sweep, summary ids, one-open-fold invariant |
| CG-060–CG-063 | `aggregation.js`, `render.js` | Threshold cross-fade, all color/value/direction modes, reveal animation, cell hit payload |
| CG-070–CG-077 | `time.js`, `render.js`, `interaction.js` | Scale interval snapshots, localization tokens, three resolutions, five wrapping modes, limits, guide snap, marker collisions |
| CG-080–CG-083 | `model.js`, `render.js`, `interaction.js` | Linear/step/dashed/fill charts, stack rows, placement, nearest-point payload, wrapping suppression |
| CG-090–CG-098 | `interaction.js`, `events.js` | Pointer/touch/keyboard/wheel synthesis, every target/event, default cancellation, drag override, stationary-pointer updates |
| CG-100–CG-104 | `validation.js`, `model.js`, `time.js` | Table-driven valid/invalid schemas, atomicity, exact error names, warning toggle, every color form |

No inventory id is mapped to the existing `timebar.js`; that separation prevents regressions and avoids forcing incompatible data models together.

## Core Design

### Creation and facade

`createTimeline(definition)` will resolve a mounted element synchronously, validate initial options, append one focusable canvas, construct model/view/renderer/input objects, schedule the first frame, and return the Timeline facade. `GraphNexus.create({type:'timeline'})` will call that factory inside the existing promise/registry path. The timeline's mutating methods remain synchronous where the source is synchronous; only `export()` returns a Promise. The Graph Nexus callback proxy will wrap only the async export for direct parity, while the generic `create` remains asynchronous as today.

The source validates overloads before delegating. The port will use explicit method validators rather than a generated API metadata system. Validation rules and defaults remain centralized and table-driven so TypeScript declarations, tests, and runtime checks describe the same surface.

### Model and update semantics

The public data shape remains dictionaries rather than Graph Nexus item arrays. `set()` first validates the complete candidate and builds a temporary normalized model. It swaps state only after every type chain, id, event endpoint, chart stack, and time value succeeds. The model retains the previous input references and reuses unchanged normalized branches when references are identical, reproducing referential update detection without mutating caller data.

Entity and event styles resolve in this order: executable built-in default, user `default` type, recursive base types, concrete type, item override. Missing named item types are synthesized from default as the source does. A missing base type or inheritance cycle is fatal. The model owns these invariants because every renderer/query needs one resolved representation.

Rows derive from the normalized model plus visible range and UI state. `rows.js` owns grouping, ordering, compression, pinning, focus visibility, and lens placement. Rendering never invents rows; query APIs and hit testing consume the same row snapshot. This ensures `getRowEntityIds`, visual rows, and pointer ids cannot diverge.

### Time representation

`time.js` chooses one integer unit per loaded model. Milliseconds use the Unix epoch. Microseconds/nanoseconds use a midpoint zero to keep values within safe integers. Date input is converted from local components into an internal UTC-like wall-clock number exactly as the source does; numeric input is already UTC milliseconds. Output reverses that conversion into local Date objects plus a nanosecond remainder.

Events and marker ranges normalize start/end order. The visible range must have positive width. Wrapping maps each linear timestamp to a fixed 2000 base interval, splits ranges at wrap boundaries, and excludes the leap-day gap for yearly views. All range checks, painting, positions, markers, heatmaps, and event payloads use this shared conversion layer. Time-series rows are hidden whenever wrapping is not `off`.

### Rendering and hit testing

One animation-frame scheduler coalesces state changes. Each frame sizes the backing canvas from CSS dimensions and DPR, computes rows and detail levels, paints in stable back-to-front order, and builds hit regions from exact painted geometry. The renderer writes entity/event bounds into the same frame snapshot used by `getEntityPosition` and `getEventPosition`.

The detail level depends on active event count and screen spacing. Widely separated events render individually. Overlapping geometry packs into event summaries. Crossing `heatmapThreshold` cross-fades toward adaptive time buckets. Same-time individual events can form one animated fold; the fold state object enforces a single open fold and disables folds while reveal is active.

Time-series charts use their own vertical row scales but the shared horizontal time transform. The scale renderer selects from fixed nanosecond-to-millennia interval candidates, then applies caller format/name overrides. Markers, scale guides, chart points, heatmap cells, and all controls add typed hit regions.

### Interaction and events

DOM listeners normalize mouse, pen, and touch into one payload. Dispatch occurs before the default action. `preventDefault()` updates `defaultPrevented`; interaction code checks it before panning, zooming, focusing, pinning, opening folds/lens, changing ranges, or resizing labels. `drag-start` receives a bound `setDragOptions` callback that can replace the selected drag mode before movement begins.

The Timeline uses the Graph Nexus event emitter but does not add legacy `bind/unbind`, because those are not in the Chronograph bundle. Existing chart and TimeBar still retain them. Focus/highlight/pin/lens/range emissions distinguish `user` from `auto`. Render-driven synthetic pointer movement re-hit-tests the last pointer position after geometry changes.

### Export

`export({type:'png'})` validates before work, forces current row/layout calculation and a complete draw, then calls `canvas.toBlob('image/png')`. Success returns `{url: URL.createObjectURL(blob)}` to match the source. A null blob rejects with `Error('Failed to export timeline to blob.')`. The source does not return the Blob or revoke prior URLs; exact source behavior is retained unless lifecycle approval includes revoking URLs on `destroy()`.

## External Input Validation

No artificial item-count or string-length limits will be introduced because the source has none.

- **Container:** required id string or HTMLElement; id must resolve to a mounted element. Failure is fatal before canvas creation. Direct creation throws; generic `GraphNexus.create` rejects.
- **Method calls:** required argument count and exact supported overload; extra arguments are ignored only where ordinary JavaScript/source does so. Invalid arguments throw `ChronoGraphValidationError`; `export` rejects with it.
- **Data root:** required plain object with required plain-object `entities` and `events`; optional plain dictionaries/types/charts/stacks and valid ordering. Unknown public fields are rejected. Validation/build is atomic.
- **Ids and references:** dictionary keys are strings; entity/event ids cannot collide; an event needs at least one source and every endpoint must refer to an entity; stack chart ids must resolve. Failure is fatal from `set()` with no state change.
- **Times:** Date must be valid; number must be finite; range needs valid start/end; nanosecond offsets must be finite. Reversed item ranges normalize, but a visible range setter with equal endpoints is fatal and reversed endpoints follow source-observed behavior verified by differential tests.
- **Numbers:** positivity/non-negativity and `[0,1]` constraints follow metadata per property. `standardRowHeight` is accepted nonnegative then clamped to 14. Non-finite values are rejected where source metadata requires finite values.
- **Colors:** only source-supported named, 3/6-digit hex, integer rgb, and rgba syntax/ranges. Invalid color is fatal during validation.
- **Type inheritance:** missing base and cycles are fatal. Unknown concrete item types are recoverable and synthesized from default.
- **Grouping data:** missing values group under an empty value. Non-string present values remain usable but emit one recoverable validation warning when warnings are enabled.
- **Font icons:** unloaded/missing font family is recoverable; canvas font fallback draws whatever the browser resolves. No log is emitted.
- **Queries:** unknown ids return `null`, `false`, or are omitted according to each API. They are not logged.

## Failure Handling and Logging

| Operation | Failure | Recoverability and caller result | Logging |
|---|---|---|---|
| Direct creation | Bad/missing container or 2D context | Fatal; throw before returning and remove any partially added canvas | None |
| Generic creation | Same as above | Fatal; returned Promise rejects; registry is unchanged | None |
| `set` / `options` / marker setter | Schema, color, reference, type chain, or time error | Fatal for that call; throw `ChronoGraphValidationError`; retain prior model/options/markers and view | None |
| High-resolution selection | Requested precision unsafe for total span | Recoverable; choose next coarser safe resolution and continue | One `ChronoGraphValidationWarning` via `console.warn` only when `showWarnings:true` |
| Non-string group value | Value can still form a key | Recoverable; stringify/group consistently | Warning only when enabled |
| Unknown getter/query id | Item not present/visible | Recoverable; documented null/false/empty result | None |
| Event handler throws | Consumer bug | Other handlers/default action remain well-defined under Graph Nexus emitter convention; rethrow asynchronously | Uncaught browser error, no duplicate console logging |
| ResizeObserver unavailable | Browser capability absent | Recoverable; use window resize plus frame-time size check | None |
| PNG encoding returns null/throws | Browser/canvas export failure | Fatal to export only; Promise rejects; timeline remains usable | None |
| Object URL cleanup | Timeline destroyed | Revoke URLs created by this component if lifecycle extension is approved; exported URL otherwise remains caller-owned during component life | None |
| Destroy called twice | Already destroyed | Recoverable no-op, matching existing Graph Nexus components | None |
| Method after destroy | Component unavailable | Fatal call with clear `Timeline has been destroyed` error | None |

## Significant Invariants

- `model.js` enforces globally unique entity/event ids, resolvable endpoints, valid type chains, and one normalized time resolution because all downstream layers depend on them.
- `time.js` owns safe-integer arithmetic and wrap/base-range conversion because duplicating conversions in render/query code would create inconsistent dates.
- `rows.js` owns the one-row-snapshot rule for rendering, queries, and hit testing.
- `aggregation.js` owns exactly one open fold and the reveal/fold exclusion rule.
- `timeline.js` owns atomic state swaps and exactly one scheduled frame per dirty cycle.
- `interaction.js` owns dispatch-before-default and `preventDefault` enforcement.
- `render.js` owns CSS-pixel geometry; only canvas setup applies DPR scaling.
- `graph-nexus.js` owns component registry uniqueness and cleanup, as it already does for Chart and TimeBar.

## Edge Cases

Tests and implementation will cover empty entities/events; entities without visible events; one-entity events; self-role events appearing in both from/to; duration events crossing wrap boundaries; reversed duration ranges; identical timestamps; sub-millisecond offsets crossing a millisecond; dates in years 0–99; leap years/Feb 29; month lengths; negative epochs; very large spans that force precision loss; all events outside range; unknown focus/highlight/pin/reveal ids; nested/missing grouping values; inherited and implicit types; chart points supplied unsorted or at equal times; empty/missing stack members; zero/negative chart values; tiny/zero-size hosts; DPR changes; pointer leaving/cancel during drag; long press followed by click; resize during animation; and export during a pending frame.

## Verification Approach

### Unit tests

Unit-test pure validators, color parsing/compositing, type inheritance, entity/event normalization, ordering, grouping, focus neighbor expansion, range queries, safe resolution selection, every date format token, interval rounding, all wrapping modes, heatmap bucket/color calculations, summary packing, chart sorting/scales, and marker range conversion. Inject dimensions, `now`, and animation time so results are deterministic.

### Browser integration tests

Use Playwright against fixed-size hosts. Exercise creation, registry/lifecycle, resize and DPR, public methods, Canvas output, all hit targets, event payloads, cancelable defaults, touch/double-tap/long-press, drag overrides, wheel behavior, lens/folds, and PNG decoding. Pixel tests sample stable interior regions with color tolerances rather than compare whole anti-aliased canvases.

### Differential tests against `chronograph.js`

Load the reference bundle only in the test page and create source/new timelines side-by-side from shared fixtures. Compare source-observable getters, range/nanosecond values, row/item positions within tolerance, event target/payload fields, default option values, ordering, focus/pin/reveal state, export signature, and selected pixel regions. The test suite must use a fixed browser clock before the source's hidden render cutoff; the production port will have no cutoff. Differences caused by approved lifecycle additions, omitted hidden gating, and Graph Nexus event-error isolation are recorded rather than treated as defects.

### Regression/build validation

Run:

```text
npm run build
npm test
npx serve . -l 5050
BASE_URL=http://localhost:5050 npm run test:api
BASE_URL=http://localhost:5050 npm run test:timeline
```

Then inspect the built CJS and UMD surfaces for Timeline creation and run representative timeline behavior from each build, not only the source ESM. Existing API/render assertions in `tests/api.html` must remain unchanged and passing.

## Approval Record

The user approved all seven recommendations on 2026-03-22. No consequential planning ambiguity remains.

## Review Findings

No design review has been supplied yet. This section will record each finding and its resolution after review.
