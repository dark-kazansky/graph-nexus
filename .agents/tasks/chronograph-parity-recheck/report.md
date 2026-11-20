# Chronograph parity recheck

## Summary answer

**Overall verdict: CHANGES_REQUESTED.** The current Graph Nexus Timeline is a broad port, but it does not have complete behavioral parity with `/Users/dark_kazansky/Working-Space/Graph Nexus/chronograph.js`.

All reference Timeline methods exist, the core data schema is substantially present, Date/number wall-time semantics work, the package exposes Timeline through ESM/CJS/UMD, and React/Vue/Angular wrappers exist. The remaining differences affect visible output and public contracts: safe time spans, fit behavior, defaults, lens state, target names, direct state events, chart interaction/scaling, entity glyphs, markers, directed events, calendar scales, heatmap transitions, row ordering/compression, lifecycle cleanup, typings, and docs.

Of the prior 16 findings, **13 are fully confirmed, one is confirmed against the approved lifecycle extension, one is partially confirmed, and one is refuted as an exact-reference claim**. Finding 2, marker-driven resolution selection, describes a desirable approved enhancement, but the reference itself also excludes markers from resolution selection. No prior finding is demonstrably fixed in the inspected runtime.

Fresh comparison also found important issues outside the prior 16:

- The live reference defaults are `showEventFolds:true`, `twelveHourClock:true`, and `showWarnings:true`; Graph Nexus and its docs use `false` for all three.
- `fit()` can produce a zero-width range for a one-time dataset, which then divides by zero in rendering. Reference `fit()` supplies minimum width and padding.
- Reference `fit()`, `pan()`, and `zoom()` return `undefined`; Graph Nexus returns range objects and types them that way.
- Direct `focus`, `highlight`, `pin`, `lens`, and `range` calls do not emit source state events, while Graph Nexus emits `why:'auto'` events.
- Reference chart stacks share one vertical min/max scale. Graph Nexus normalizes each chart independently.
- React and Vue package subpaths have no declaration files.

### Evidence gathered

- Directly inspected both named reference exports and the validated facade. Reference exports only `createTimeline` and `createTimelineWithController`; its facade has the 27 Chronograph methods plus `private`.
- Instantiated reference and current timelines side by side in Chromium and compared live options, method returns, fit ranges, and state-event emission.
- Ran `node tests/timeline-unit.mjs`: 15/15 groups passed.
- Ran `npm test`: graph-engine, camera3d, and layout3d passed.
- Ran `tests/timeline.html` directly in Chromium with file access, without starting a server: 41/41 browser checks passed.
- Verified the existing CJS bundle exposes `createTimeline` and omits `createTimelineWithController`.
- Did not run a build because it writes generated files. Did not start the documented HTTP server, as required by this read-only investigation.

The passing suites do not establish parity. Several tests assert the current reduced behavior, including premature time fallback, false defaults, internal target names, direct `auto` state events, marker hit regions, and per-chart stack scaling.

## Evidence and parity matrix

Reference citations use line plus byte offset because `chronograph.js` is minified into nine physical lines.

| Surface | Reference behavior | Current behavior | Assessment |
|---|---|---|---|
| Exports and creation | Two named exports; synchronous id or `{container,options}` creation; validated controller seam (`chronograph.js:8`, offsets 196539 and 235600). | Timeline engine exports both factories; root adds Graph Nexus factory/registry/error exports (`src/engine/timeline.js:453-482`, `src/graph-nexus.js:2496-2509,2528-2655`). | **Core parity**, with approved additive integration. |
| Canvas/host | Focusable responsive canvas, unique id, 100×100 fallback, CSS-pixel API geometry. | Present (`src/engine/timeline.js:50-73,83-102`). Browser checks pass. | **Substantial parity**. |
| Lifecycle | Reference facade has no `destroy` or `setContainer`. | Both are approved additions (`src/engine/timeline.js:310-328`). Calls remain usable after destroy. | **Intentional addition, incorrect approved behavior after destroy**. |
| Public method inventory | All reference methods are present. | All are present, plus `destroy`, `setContainer`, and `toString` (`src/engine/timeline.js:459-470`). | **API coverage complete; exact surface differs**. |
| Method returns | Reference `fit`, `pan`, and `zoom` return `undefined` (live comparison; reference facade at `chronograph.js:8`, offset 147600). | They return range objects (`src/engine/timeline.js:202-240`); declarations say so (`src/graph-nexus.d.ts:623-627`). | **Incorrect**. |
| Fit | Reference pads a two-point range to about 110.6% and gives a one-point range a nonzero minimum width. | `fit()` assigns raw bounds (`src/engine/timeline/model.js:373-379`). One-point data yields width 0, then `xForTime` divides by that width (`src/engine/timeline/render.js:497-499`). | **Blocking missing behavior**. |
| Data model | Required entity/event dictionaries, types, ordering, charts, stacks, endpoint forms, point/range times. | Implemented with strict normalization and type inheritance (`src/engine/timeline/model.js:15-319`). | **Substantial parity**. |
| Atomicity and defensive getters | Reference validates before forwarding but generally returns shallow copies. | Candidate models are swapped after validation and getters deep clone (`src/engine/timeline/model.js:341-372,441-455`). | **Parity or intentional hardening**. |
| Options and defaults | Live reference returns folds/12-hour/warnings all `true`; static defaults agree (`chronograph.js:1`, offsets 9350-10250). | All three are `false` (`src/engine/timeline/defaults.js:138,147,151`). | **Incorrect source parity**. Approval artifacts are internally inconsistent because they also say the executable bundle is authoritative. |
| Entity/type styling | Color, labels, lines, inheritance, type glyphs, controls, focus/highlight are present. | Model support is broad (`src/engine/timeline/model.js:69-146`). | **Partial parity** because default glyph rendering is wrong. |
| Grouping/order/compression/lens | Reference uses topology-aware `shorteneventlines`, preserves group boundaries, exposes `entityGroup`/`entityRun`, and updates lens center on scroll (`chronograph.js:8`, offsets 167588, 188673, 216630). | Count/time sort; compression discards group rows and chunks all entities; scrolling only changes an offset (`src/engine/timeline/rows.js:19-35,88-111`; `src/engine/timeline.js:350-353`). | **Blocking incorrect behavior**. |
| Events and types | Point/range events, inheritance, directions, widths, literal/derived colors are modeled. | Broad model support exists (`src/engine/timeline/model.js:148-195`; `src/engine/timeline/aggregation.js:14-29`). | **Partial parity**; directed rendering is wrong. |
| Event summaries/folds | Reference adapts joins/segments by density and animates folds; folds default true. | Simplified screen-x summaries and folds exist (`src/engine/timeline/aggregation.js:112-160`). | **Partial/unverified visual parity**. |
| Heatmap | Reference aligns aggregation with scale state and time-animates detail/heatmap/reveal transitions (`chronograph.js:8`, offsets 173000-195200). | Bucket width is `width/sqrt(eventCount)` and alpha is immediate (`src/engine/timeline/aggregation.js:67-108,170-188`). At full heatmap alpha, `individual` still contains all unsummarized events and the renderer ignores `detailAlpha`. | **Blocking incorrect behavior**. |
| Time representation | Reference chooses millisecond/microsecond/nanosecond resolution around a midpoint and uses Date local components versus numeric UTC. | The conversion semantics and ordinary round trips match (`src/engine/timeline/time.js:18-87`; passing unit checks). | **Parity except safe-span threshold**. |
| Marker precision | Reference resolution summary includes events and chart points, not markers; markers are imported through the already-selected resolution (`chronograph.js:8`, offsets 160248-162100). | Same behavior (`src/engine/timeline/model.js:275-277,495-513`). | **Exact reference parity, but fails the approved stronger marker-precision acceptance criterion**. |
| Wrapping | Day/week/month/year base views, range splitting, chart suppression, and wrapped queries exist. | Implemented (`src/engine/timeline/time.js:199-267`; `src/engine/timeline/render.js:287`). | **Substantial parity**; marker use of wrapped segments is missing. |
| Scale ticks/localization | Reference uses calendar arithmetic and distinct `MMMM`/`MMMMM`; built-in 12-hour formats include AM/PM (`chronograph.js:1`, offsets 41004-43000). | Month/year ticks add average nanoseconds; only `MMMM` is tokenized and always uses in-date names; 12-hour conversion does not add AM/PM (`src/engine/timeline/render.js:381-422`; `src/engine/timeline/time.js:173-194`). | **Blocking incorrect behavior**. |
| Scale guide | Guide, snapping, top/bottom labels, colors, format, width exist. | Implemented (`src/engine/timeline/render.js:425-448`). | **Substantial parity**, exact precision formatting not fully verified. |
| Markers | Reference derives color/text from scale options, renders top and bottom circles/icons independently, splits wrapped bands, and filters markers hidden at both edges (`chronograph.js:8`, offsets 161585, 173319, 201894-203500). | Hard-coded green, inherited incidental font, unconditional top circle, no bottom symbol, endpoint-only wrapped band, and top-only hit box (`src/engine/timeline/render.js:329-355`). | **Blocking partial parity**. |
| Time-series charts | Reference supports styles, stacks, shared stack min/max, nearest point selection, persistent highlight, and unique point ids (`chronograph.js:8`, offsets 113600-117700 and 219028). | Styles/stacks draw, but each chart gets its own min/max and only ±5 px point boxes are interactive; no highlight state or paint (`src/engine/timeline/render.js:287-323`; `src/engine/timeline/interaction.js:101-111`). | **Blocking partial parity**. |
| Pointer targets | Reference returns `entityGroup`, `entityRun`, and `null` for background; marker is not in the reference public target map (`chronograph.js:8`, `Wl/Bl` around offset 130900; docs `API Document/chrono-graph-nexus/js/api.html:412`). | Emits `group`, `run`, `background`, and an extra `marker` target (`src/engine/timeline/render.js:98,353`; `src/engine/timeline.js:329-331`). | **Incorrect public contract**. |
| Pointer payloads | Reference supplies pointer/modifier/time/range/id/event/sub-item fields and nearest chart-point data. | Most fields exist (`src/engine/timeline/interaction.js:58-89`), but chart point `subId` is only chart id and nearest-point resolution is absent. | **Partial parity**. |
| Event names/default actions | All 19 reference names are present; click, drag, wheel, keyboard, touch and delayed hover paths exist. | Names and main defaults exist (`src/engine/timeline/defaults.js:21-25`; `src/engine/timeline/interaction.js`). | **Substantial parity**, with direct-state and duplicate-handler differences. |
| Event dispatch | Reference draw has no argument; direct focus/highlight/pin/lens/range setters suppress state events; duplicate registrations are retained (`chronograph.js:1` event bus and `chronograph.js:8`, offsets 147600-152600). | Draw gets a synthetic object; direct setters emit `why:'auto'`; `Set` deduplicates handlers (`src/engine/timeline.js:103,203,241-245`; `src/engine/events.js:25-31`). | **Major incorrect contract**. Async handler-error isolation is an approved Graph Nexus deviation. |
| Validation | Reference schema validates types/properties but accepts surplus JavaScript arguments. | Current facade rejects every unsupported arity (`src/engine/timeline.js:384-452`). | **Intentional approved strictness**, not exact reference behavior. Runtime schemas otherwise broadly align. |
| Color support | Named colors, 3/6 hex, rgb/rgba, alpha/composite/interpolation/RMS averaging. | Implemented and unit-tested (`src/engine/timeline/validation.js:52-117`). | **Parity**. |
| PNG export | Reference redraws and returns `{url}` or rejects null Blob. | Implemented (`src/engine/timeline.js:291-309`). | **Functional parity**, with pending-destroy race. |
| Package formats | Reference is ESM-only; approved Graph Nexus integration requires ESM/CJS/UMD and registry coexistence. | Source, CJS, and UMD creation surfaces work. | **Approved extension present**. |
| Wrappers | Approved React/Vue/Angular Timeline components call `set` and clean up. | Present (`integrations/react/index.js:13-65`, `integrations/vue/index.js:13-55`, `integrations/angular/graph-nexus.component.ts:23-99`). | **Runtime surface present**, marker path/docs and typings incomplete. |
| Type declarations | Root Timeline model/options/events/API are declared. | Several public contracts are wrong or too broad (`src/graph-nexus.d.ts:362,428,477,623-627`); React/Vue subpaths have no declarations (`package.json:33-36`). | **Major incomplete/incorrect typings**. |
| Documentation | Chrono JS/React guides and README exist. | Several examples/defaults/contracts are false; site landing page still says Timeline is not included (`API Document/site/index.html:56`). | **Major documentation mismatch**. |
| Hidden expiry/branding/channel behavior | Present in reference private generator and channel info (`chronograph.js:8`, offset 199000+). | Omitted. | **Intentional approved deviation**. |

## Re-evaluation of the 16 prior findings

| # | Prior finding | Result | Severity | Evidence and conclusion |
|---:|---|---|---|---|
| 1 | Safe-span downgrade | **Confirmed** | Blocking | Reference threshold uses approximately `MAX_SAFE - MIN_SAFE` around a midpoint (`chronograph.js:8`, offset 160127). Current compares full extent to only `MAX_SAFE` (`src/engine/timeline/time.js:105-108`), halving safe nano/micro spans. The unit test at `tests/timeline-unit.mjs:84-108` asserts the premature downgrade rather than the reference boundary. |
| 2 | Markers omitted from resolution selection | **Refuted as exact-reference mismatch; confirmed only against stronger approved AC** | Major requirement gap, not parity gap | Reference `Ic` summarizes event and chart time only, then `xc` imports markers through that resolution (`chronograph.js:8`, offsets 160248-162100). Current does the same (`src/engine/timeline/model.js:275-277,495-513`). Do not call this a source-port defect without explicitly choosing a behavior improvement. |
| 3 | Lens scrolling leaves stale center | **Confirmed** | Blocking | Reference wheel/scrollbar path resolves the next visible entity and calls `setLensCentralEntityId(...,'user')` (`chronograph.js:8`, offset 216630). Current only increments `lensOffset` (`src/engine/timeline.js:350-353`), so `lens()` and events become stale. |
| 4 | Incompatible target names | **Confirmed** | Blocking | Reference row target values are `entityGroup` and `entityRun`; background maps to `null` (`chronograph.js:8`, offsets 188673 and 130900). Current publishes row internals and background (`src/engine/timeline/render.js:98`; `src/engine/timeline.js:329-331`), and typings encode them (`src/graph-nexus.d.ts:428`). |
| 5 | Draw event gets an argument | **Confirmed** | Major | Reference calls `fire('draw')` (`chronograph.js:8`, offset 152542). Current sends `{targetType:'background',...}` (`src/engine/timeline.js:103`), and typings repeat it (`src/graph-nexus.d.ts:477`). |
| 6 | Missing nearest chart-point highlight | **Confirmed** | Blocking | Reference has `findClosestTimeSeriesChartDataPoint`, stores highlight state, and paints the highlight (`chronograph.js:8`, offsets 114690,116100,219028). Current exposes only ±5 px boxes (`src/engine/timeline/render.js:320-322`) and entity-only hover highlighting (`src/engine/timeline/interaction.js:101-111`). |
| 7 | Omitted entity glyph draws circle | **Confirmed** | Blocking | Reference normalized glyph remains `undefined` when neither entity nor type supplies one (`chronograph.js:8`, `hc/fc` around offset 157000). Current only exits for `glyph === false`, so `undefined` draws a circle and adds a glyph hit (`src/engine/timeline/render.js:61-77`). |
| 8 | Marker rendering/hit data incomplete | **Partially confirmed** | Blocking | Color, text sizing, top/bottom symbols, wrapped bands, and collision geometry are confirmed gaps (`src/engine/timeline/render.js:329-355` versus `chronograph.js:8`, offsets 173319 and 201894-203500). The demanded marker label/range pointer payload is not reference parity: reference public target mapping has no marker target. Current's extra marker target is itself an incompatibility. |
| 9 | Directed joins/arrows/gradients wrong | **Confirmed** | Blocking | Current uses deduplicated endpoint index for target arrows, draws arrows only for point events, and builds y=0..1 gradients (`src/engine/timeline/render.js:40-49,185-224`). Reference gradient drawing uses actual endpoints (`chronograph.js:8`, offsets 72900-74400) and preserves source/target roles. |
| 10 | Non-calendar scale ticks/localization | **Confirmed** | Blocking | Current increments all intervals by fixed nanoseconds (`src/engine/timeline/render.js:381-405`), though calendar rounding exists separately. Current formatter never recognizes reference `MMMMM` and does not add AM/PM (`src/engine/timeline/time.js:173-194`). Reference uses calendar interval functions and unambiguous 12-hour defaults (`chronograph.js:1`, offsets 41004-44000). |
| 11 | Heatmap buckets/transitions static | **Confirmed, and more severe than stated** | Blocking | Current buckets by event-count square root and computes instantaneous alpha (`src/engine/timeline/aggregation.js:67-108,170-188`). The renderer does not consume `detailAlpha`, so high-density individual events remain fully drawn underneath heatmap cells. Reference has timed reveal/detail phases (`chronograph.js:8`, offsets 194922-195500). |
| 12 | `shorteneventlines` and compression topology | **Confirmed** | Blocking | Current fallback ordering is count/first/id (`src/engine/timeline/rows.js:32-35`). Its compressor removes all group rows and chunks every entity candidate together (`src/engine/timeline/rows.js:88-111`). Reference uses adjacency optimization and stops runs at group boundaries (`chronograph.js:8`, offsets 167588 and 188673). |
| 13 | Permanent resize frame polling | **Confirmed** | Major | Current starts `monitor()` even after creating a `ResizeObserver` (`src/engine/timeline.js:114-124`). Reference schedules continuous checks only when `ResizeObserver` is absent or another draw is dirty (`chronograph.js:8`, offsets 147990 and 151900-152700). |
| 14 | Calls/resources after destroy | **Confirmed against approved lifecycle extension** | Blocking | Reference has no public destroy method, so this is not an exact-reference feature. The approved extension requires clean failure. Current state/query methods still run, `setContainer` can reattach the canvas, and a pending `toBlob` callback can create a URL after cleanup (`src/engine/timeline.js:291-328,459-470`). |
| 15 | Invalid React marker examples | **Confirmed** | Major | Wrapper sends `data` to `set()` (`integrations/react/index.js:13,49-50`); `TimelineData` and runtime root keys reject `markers` (`src/engine/timeline/model.js:15,224-226`; `src/graph-nexus.d.ts:342-350`). Invalid examples remain in React markers (`markers.html:98`), time zones (`time-zones.html:111,138`), and export (`export.html:94-105`). |
| 16 | Heatmap declaration allows mixed arrays | **Confirmed** | Major | Runtime enforces one homogeneous mode (`src/engine/timeline/validation.js:156-179`), while `TimelineHeatmapColor` is an array of a union (`src/graph-nexus.d.ts:362`). Reference schema defines separate array alternatives (`chronograph.js:1`, around offset 20700). |

## Additional confirmed findings

### A. Source defaults were inventoried incorrectly

**Severity: major.** A live side-by-side `options()` call returned:

- Reference: `events.showEventFolds:true`, `scales.twelveHourClock:true`, `showWarnings:true`.
- Current: all three `false`.

The static reference constants also use `!0` for all three (`chronograph.js:1`, offsets 9350-10250). Current defaults and both JS/React API docs say false (`src/engine/timeline/defaults.js:138,147,151`; `API Document/chrono-graph-nexus/js/api.html:602,654,665`). The prior approval record says to follow the executable bundle, so its contradictory false-value assertion cannot establish a clean intentional deviation.

### B. `fit()` has wrong padding, minimum width, and return contract

**Severity: blocking.** Fresh live comparison found:

- Two points 1000 ms apart: reference fit width 1106 ms; current 1000 ms.
- One point: reference fit width 95,040,000 ms; current 0 ms.

Current then divides by `range.end - range.start` (`src/engine/timeline/render.js:498`), producing invalid x geometry. Reference and docs also return `void`, while current returns `TimelineRangeResult` (`src/engine/timeline.js:202`; `src/graph-nexus.d.ts:623`; `API Document/chrono-graph-nexus/js/api.html:125-129`). `pan()` and `zoom()` have the same return mismatch.

### C. Programmatic state events do not match reference

**Severity: major.** In a live side-by-side test, direct `focus('a')`, `highlight('b')`, `pin('a')`, `lens('a')`, and `range(900,1100)` emitted no corresponding reference events. Current emitted all five with `why:'auto'` and added cancelation fields. Reference reserves events for user actions and automatic model corrections; the facade uses a `direct` reason to suppress direct-setter events (`chronograph.js:8`, offsets 147600-151900 and 223500-225500). Current explicitly routes direct calls through `auto` (`src/engine/timeline.js:203,241-245`). `tests/timeline.html:170-174` currently validates the wrong behavior.

The shared `Set` emitter also deduplicates duplicate `on(name, sameHandler)` registrations (`src/engine/events.js:25-31`), while the reference array bus retains duplicates (`chronograph.js:1`, initial event bus). This is a smaller compatibility difference.

### D. Chart stacks use the wrong vertical scale and point identity

**Severity: major.** Reference computes row-wide min/max across all charts in a stack, then passes that shared scale to every child chart (`chronograph.js:8`, offsets 182598 and 116100). Current computes min/max inside each chart loop (`src/engine/timeline/render.js:298-300`). This changes comparative chart geometry.

Reference point ids combine chart id and ordered index; nearest-point interaction derives the chart id from that unique sub-id (`chronograph.js:8`, offsets 114690 and 214000). Current `subItem.subId` is only `chart.id` (`src/engine/timeline/render.js:320-322`), so different points in one chart are not uniquely identified and delayed hover keys collide.

### E. Framework subpath typings are missing

**Severity: major.** `graph-nexus/react` and `graph-nexus/vue` export JavaScript files only (`package.json:33-34`), with no adjacent declarations or `types` conditions. The root declaration does not declare wrapper props or component types. Angular ships TypeScript source and is typed. Runtime wrapper syntax exists, but typed React/Vue integration is incomplete.

### F. Public/private surface differs beyond approved lifecycle

**Severity: minor.** Reference `private` exposes a small object containing `getScaleInfo`, `options`, and channel info (`chronograph.js:8`, offset 196539). Current exposes the full mutable controller/model (`src/engine/timeline.js:468`) and adds a custom `toString()` not present in reference (`src/engine/timeline.js:470`). Types reduce `private` to `unknown`, but runtime consumers can observe and mutate substantially more state.

### G. Documentation landing and examples remain inconsistent

**Severity: major.** The main docs landing page still says Chrono is not included (`API Document/site/index.html:56`), while README and package exports say it is. Besides invalid marker examples, the API docs advertise reference target names but runtime returns different names (`API Document/chrono-graph-nexus/js/api.html:412` versus `src/graph-nexus.d.ts:428`). The docs also describe void method returns while typings/runtime return ranges.

## Conclusions

### Exact or substantial parity

- Core synchronous creation by id/object and independent canvases.
- Complete reference method-name inventory.
- Entity/event/type/chart/stack input categories and most validation.
- Focus/highlight/pin/reveal state operations at the model level.
- Date local-component and numeric UTC semantics.
- Ordinary millisecond/microsecond/nanosecond round trips.
- Day/week/month/year wrapping fundamentals and chart suppression while wrapped.
- Color parsing and derived color utilities.
- PNG export success/failure shape while alive.
- ESM/CJS/UMD Timeline availability and Graph Nexus registry coexistence.
- Runtime React/Vue/Angular wrapper creation and `set(data)` update path.

### Intentional approved deviations

- Add `GraphNexus.create({type:'timeline'})`, registry/callback integration, CJS/UMD, and framework wrappers.
- Add `destroy()` and `setContainer()` for Graph Nexus lifecycle, although current post-destroy behavior does not meet the approved extension.
- Omit hidden expiry, branding fallback, and channel behavior.
- Isolate event-handler failures according to the existing Graph Nexus emitter convention.
- Apply stricter surplus-argument validation and deeper defensive copies than the reference.
- Use Graph Nexus naming for generated canvas ids.

### Missing or incorrect behavior

The blocking items are safe-span resolution, nonzero/padded fit, lens center scrolling, public target normalization, nearest chart-point highlight, no-glyph default, marker layout/wrapping, directed joins/arrows/gradients, calendar scales, real heatmap/detail/reveal transitions, topology-aware ordering/compression, and lifecycle guards/pending-export cleanup.

Major contract issues remain in defaults, method returns, direct state-event emission, stacked-chart scaling and point ids, draw payload, React marker docs, root typings, React/Vue typings, resize scheduling, and the docs landing page.

### Unverified or only weakly verified behavior

The current tests exercise most names but do not differentially establish exact pixels, animation phases/easing, event summary geometry, fold transition timing, ping easing/line-width animation, font-icon fallback, label truncation/collision, pointer payloads for every target, or touch/pinch behavior against the reference. Current pings use linear radius/alpha and constant stroke width (`src/engine/timeline/render.js:451-467`), while the reference uses separate eased alpha/spread/stroke animations (`chronograph.js:8`, around offset 221500), so exact ping rendering is likely non-parity.

## Prioritized remediation

1. **Fix range/time correctness first:** use midpoint endpoint safety for resolution; implement reference padded/minimum-width `fit`; prevent zero-width ranges and rendering division by zero; decide explicitly whether marker-driven resolution is an approved enhancement or reference-compatible behavior.
2. **Restore public contracts:** map targets to `entityGroup`/`entityRun`/`null`; remove the draw argument; suppress direct setter state events; align `fit`/`pan`/`zoom` return values and typings; use unique chart-point sub-ids.
3. **Fix core visual behavior:** no implicit glyph; nearest chart-point selection/highlight; shared stack scaling; directed arrows and real-coordinate gradients; full marker top/bottom/wrapped geometry; calendar scale iteration and localization tokens.
4. **Fix density systems:** implement topology-aware `shorteneventlines` and boundary-preserving compression; tie heatmap buckets to scale intervals; consume detail alpha and animate heatmap/reveal transitions.
5. **Harden lifecycle/performance:** choose ResizeObserver or RAF fallback, not both; reject calls after destroy; track pending exports and revoke any URL created after disposal.
6. **Align integration surfaces:** fix homogeneous heatmap unions; add React/Vue declarations; provide a supported wrapper marker path or use `onReady(...markers())` in all examples.
7. **Correct docs and tests:** resolve the three live-default contradictions, remove the stale “not included” landing text, and replace shallow CG-labelled checks with differential boundary/state/pixel tests for every issue above.
