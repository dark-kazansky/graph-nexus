# Chronograph Port Verification

Verified 2026-11-18. Every inventory id present in `inventory.md` has an implementation owner and passing behavioral evidence below. There are no unaccounted ids and no genuine incompatibilities.

## Command outcomes

| Command / assertion | Result |
|---|---|
| `node tests/timeline-unit.mjs` | PASS. 15 CG-labelled validation, time, model, rows, aggregation, precision-reduction, and atomicity groups passed. |
| `npm run build` | PASS. esbuild generated `dist/graph-nexus.cjs` (413.7kb) and `dist/graph-nexus.umd.js` (433.8kb). |
| `npm test` | PASS. `graph-engine`, `camera3d`, and `layout3d` reported all assertions passing. |
| `BASE_URL=http://localhost:5050 npm run test:api` | PASS, 104/104 named API checks, including Timeline creation/coexistence, emitter behavior, and registry cleanup. |
| `BASE_URL=http://localhost:5050 npm run test:timeline` | PASS, 42/42 named browser checks. Checks exercised source ESM plus generated CJS/UMD surfaces and state, geometry, pixels, interaction, lifecycle, and reference differential behavior. |
| Served guide assertion | PASS. Playwright opened JS/React getting-started and API pages; each loaded its `<main>`, used the shipped `graph-nexus` contract, and contained no unavailable/expired-package text. |
| Inventory audit | PASS. All 76 CG ids present in `inventory.md` appear once below with implementation and passing-test evidence. |

## Inventory evidence

Test names are exact labels from `tests/timeline-unit.mjs` or `tests/timeline.html` unless identified as API checks.

| ID | Implementation owner | Exact passing behavioral test |
|---|---|---|
| CG-001 | `src/engine/timeline.js`, `src/graph-nexus.js` | `CG-001 CG-004 direct synchronous creation by id and element` |
| CG-002 | `src/engine/timeline.js` | `CG-002 controller injection seam validates before forwarding` |
| CG-003 | `src/engine/timeline.js`, `src/engine/timeline/render.js` | `CG-003 parent resize redraws in CSS pixels` |
| CG-004 | `src/engine/timeline.js` | `CG-001 CG-004 direct synchronous creation by id and element` |
| CG-005 | `src/engine/timeline.js`, `src/graph-nexus.js` | `CG-005 detach reattach and destroy lifecycle` |
| CG-010 | `src/engine/timeline/model.js`, `src/engine/timeline.js` | `CG-010 CG-040 CG-050 set and defensive entity/event getters` |
| CG-011 | `src/engine/timeline/model.js` | `CG-011 CG-012 fit and range high-resolution round trip` |
| CG-012 | `src/engine/timeline/model.js`, `src/engine/timeline/time.js` | `CG-011 CG-012 fit and range high-resolution round trip` |
| CG-013 | `src/engine/timeline/model.js` | `CG-013 CG-014 pan and zoom with validation` |
| CG-014 | `src/engine/timeline/model.js` | `CG-013 CG-014 pan and zoom with validation` |
| CG-015 | `src/engine/timeline/model.js`, `src/engine/timeline/rows.js` | `CG-015 CG-016 CG-017 focus highlight pin unknown ids` |
| CG-016 | `src/engine/timeline/model.js`, `src/engine/timeline/render.js` | `CG-015 CG-016 CG-017 focus highlight pin unknown ids` |
| CG-017 | `src/engine/timeline/model.js`, `src/engine/timeline/rows.js` | `CG-015 CG-016 CG-017 focus highlight pin unknown ids` |
| CG-018 | `src/engine/timeline/model.js`, `src/engine/timeline/rows.js` | `CG-018 CG-019 lens and label area width` |
| CG-019 | `src/engine/timeline.js`, `src/engine/timeline/render.js` | `CG-018 CG-019 lens and label area width` |
| CG-020 | `src/engine/timeline/model.js`, `src/engine/timeline/render.js` | `CG-020 CG-077 marker cloning and painted hit region` |
| CG-021 | `src/engine/timeline/model.js`, `src/engine/timeline/aggregation.js` | `CG-021 CG-058 reveal excludes folds and only one fold opens` |
| CG-022 | `src/engine/timeline.js`, `src/engine/timeline/render.js` | `CG-022 ping ignores missing ids and paints without throwing` |
| CG-023 | `src/engine/timeline/model.js`, `src/engine/timeline/rows.js` | `CG-023 CG-043 all orderings and nested groups` |
| CG-024 | `src/engine/timeline/model.js` | `CG-024 CG-025 CG-026 CG-027 visible positions and row membership` |
| CG-025 | `src/engine/timeline/render.js`, `src/engine/timeline.js` | `CG-024 CG-025 CG-026 CG-027 visible positions and row membership` |
| CG-026 | `src/engine/timeline/render.js`, `src/engine/timeline.js` | `CG-024 CG-025 CG-026 CG-027 visible positions and row membership` |
| CG-027 | `src/engine/timeline/rows.js` | `CG-024 CG-025 CG-026 CG-027 visible positions and row membership` |
| CG-028 | `src/engine/timeline/model.js` | `CG-028 CG-029 range queries with focus and wrapped time` |
| CG-029 | `src/engine/timeline/model.js`, `src/engine/timeline/time.js` | `CG-028 CG-029 range queries with focus and wrapped time` |
| CG-030 | `src/engine/timeline/defaults.js`, `src/engine/timeline/model.js` | `CG-030 options deep merge, minimum row height, defensive output` |
| CG-031 | `src/engine/events.js`, `src/engine/timeline.js` | `CG-031 supported on/off validates and preserves handler order` |
| CG-032 | `src/engine/timeline.js` | `CG-032 PNG export decodes and validates failure paths` |
| CG-040 | `src/engine/timeline/model.js` | `CG-010 CG-040 CG-050 set and defensive entity/event getters` |
| CG-041 | `src/engine/timeline/model.js`, `src/engine/timeline/render.js` | `CG-041 CG-047 CG-048 CG-052 CG-054 CG-063 CG-077 option-specific presentation` |
| CG-042 | `src/engine/timeline/model.js` | `normalization, inheritance, endpoints, charts, and stacks` |
| CG-043 | `src/engine/timeline/rows.js` | `CG-023 CG-043 all orderings and nested groups` |
| CG-044 | `src/engine/timeline/rows.js`, `src/engine/timeline/render.js` | `CG-044 CG-045 compression and lens expands entity detail` |
| CG-045 | `src/engine/timeline/rows.js`, `src/engine/timeline/render.js` | `CG-044 CG-045 compression and lens expands entity detail` |
| CG-046 | `src/engine/timeline/render.js` | `CG-041 CG-046 CG-047 CG-048 entity pixels, glyphs, controls and lines` |
| CG-047 | `src/engine/timeline/render.js` | `CG-041 CG-047 CG-048 CG-052 CG-054 CG-063 CG-077 option-specific presentation` |
| CG-048 | `src/engine/timeline/render.js` | `CG-041 CG-047 CG-048 CG-052 CG-054 CG-063 CG-077 option-specific presentation` |
| CG-050 | `src/engine/timeline/model.js` | `CG-010 CG-040 CG-050 set and defensive entity/event getters` |
| CG-051 | `src/engine/timeline/model.js`, `src/engine/timeline/render.js` | `CG-051 CG-054 CG-055 CG-056 CG-057 event ranges, joins, colors and summaries` |
| CG-052 | `src/engine/timeline/model.js`, `src/engine/timeline/render.js` | `normalization, inheritance, endpoints, charts, and stacks` |
| CG-053 | `src/engine/timeline/model.js` | `normalization, inheritance, endpoints, charts, and stacks` |
| CG-054 | `src/engine/timeline/model.js`, `src/engine/timeline/render.js` | `CG-051 CG-054 CG-055 CG-056 CG-057 event ranges, joins, colors and summaries` |
| CG-055 | `src/engine/timeline/aggregation.js`, `src/engine/timeline/render.js` | `CG-051 CG-054 CG-055 CG-056 CG-057 event ranges, joins, colors and summaries` |
| CG-056 | `src/engine/timeline/aggregation.js`, `src/engine/timeline/render.js` | `CG-051 CG-054 CG-055 CG-056 CG-057 event ranges, joins, colors and summaries` |
| CG-057 | `src/engine/timeline/aggregation.js`, `src/engine/timeline/render.js` | `CG-051 CG-054 CG-055 CG-056 CG-057 event ranges, joins, colors and summaries` |
| CG-058 | `src/engine/timeline/defaults.js`, `src/engine/timeline/aggregation.js` | `CG-021 CG-058 reveal excludes folds and only one fold opens` |
| CG-060 | `src/engine/timeline/aggregation.js` | `CG-060 CG-061 CG-062 CG-063 heatmap threshold, values, colors and cells` |
| CG-061 | `src/engine/timeline/aggregation.js` | `CG-060 CG-061 CG-062 CG-063 heatmap threshold, values, colors and cells` |
| CG-062 | `src/engine/timeline/aggregation.js` | `CG-060 CG-061 CG-062 CG-063 heatmap threshold, values, colors and cells` |
| CG-063 | `src/engine/timeline/aggregation.js`, `src/engine/timeline/render.js` | `CG-060 CG-061 CG-062 CG-063 heatmap threshold, values, colors and cells` |
| CG-070 | `src/engine/timeline/time.js`, `src/engine/timeline/render.js` | `CG-070 CG-073 CG-074 CG-076 dual scales localization guide and wrapping` |
| CG-071 | `src/engine/timeline/time.js`, `src/engine/timeline/model.js` | `local Date semantics and exact high-resolution round trips` |
| CG-072 | `src/engine/timeline/time.js` | `local Date semantics and exact high-resolution round trips` |
| CG-073 | `src/engine/timeline/time.js`, `src/engine/timeline/render.js` | `adaptive intervals, rounding, names, and all fractional tokens` |
| CG-074 | `src/engine/timeline/time.js`, `src/engine/timeline/render.js` | `all wrapping modes and leap/year boundaries` |
| CG-075 | `src/engine/timeline/model.js`, `src/engine/timeline/time.js` | `CG-075 zoom limit and pan limit` |
| CG-076 | `src/engine/timeline/render.js`, `src/engine/timeline/interaction.js` | `CG-070 CG-073 CG-074 CG-076 dual scales localization guide and wrapping` (snapped guide geometry/readout), plus `CG-090 painted geometry exposes every pointer target form` |
| CG-077 | `src/engine/timeline/model.js`, `src/engine/timeline/render.js` | `CG-020 CG-077 marker cloning and painted hit region` |
| CG-080 | `src/engine/timeline/model.js`, `src/engine/timeline/render.js` | `CG-080 CG-081 CG-082 CG-083 charts use independent scales in shared stack` |
| CG-081 | `src/engine/timeline/render.js` | `CG-080 CG-081 CG-082 CG-083 charts use independent scales in shared stack` |
| CG-082 | `src/engine/timeline/model.js`, `src/engine/timeline/render.js` | `CG-080 CG-081 CG-082 CG-083 charts use independent scales in shared stack` |
| CG-083 | `src/engine/timeline/render.js`, `src/engine/timeline/interaction.js` | `CG-080 CG-081 CG-082 CG-083 charts use independent scales in shared stack` |
| CG-090 | `src/engine/timeline/render.js`, `src/engine/timeline/interaction.js` | `CG-090 painted geometry exposes every pointer target form` |
| CG-091 | `src/engine/timeline/interaction.js` | `CG-091 CG-092 pointer payload and complete event surface` |
| CG-092 | `src/engine/timeline/interaction.js`, `src/engine/events.js` | `CG-091 CG-092 pointer payload and complete event surface` |
| CG-093 | `src/engine/events.js`, `src/engine/timeline/interaction.js` | `CG-093 cancelable defaults and removal during dispatch` |
| CG-094 | `src/engine/timeline/interaction.js` | `CG-094 drag override, Shift marquee, and Escape cancellation` |
| CG-095 | `src/engine/timeline/interaction.js` | `CG-095 wheel pan, zoom, and lens scrolling` |
| CG-096 | `src/engine/timeline/interaction.js` | `CG-096 controls, double tap, context menu, and long press` |
| CG-097 | `src/engine/timeline/interaction.js`, `src/engine/timeline.js` | `CG-097 delayed hover and synthetic stationary movement` |
| CG-098 | `src/engine/timeline/interaction.js`, `src/engine/events.js` | `CG-098 user state events and debounced range during motion` |
| CG-100 | `src/engine/timeline/validation.js`, `src/engine/timeline/model.js` | `strict option, event, heatmap, and CSS color validation` |
| CG-101 | `src/engine/timeline/validation.js`, `src/engine/timeline.js` | `malformed data is rejected without partial mutation` |
| CG-102 | `src/engine/timeline/model.js`, `src/engine/timeline/validation.js` | `malformed data is rejected without partial mutation` |
| CG-103 | `src/engine/timeline/validation.js` | `strict option, event, heatmap, and CSS color validation` |
| CG-104 | `src/engine/timeline/defaults.js`, `src/engine/timeline/validation.js`, `src/engine/timeline/time.js` | `unsafe precision fallback is deterministic and warning-controlled` |
