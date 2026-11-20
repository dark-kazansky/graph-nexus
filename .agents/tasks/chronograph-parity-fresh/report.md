# Fresh Chronograph vs Graph Nexus Timeline comparison

HEAD f102e56. `git diff HEAD` shows no change to `src/engine/timeline*`, `src/graph-nexus.d.ts` or `integrations/*`. The working tree has 414 unrelated deletions (`src/chart`, `src/combos`, `src/webgl`, many `tests/*`, `centrality/`) and docs HTML edits; none touch the Timeline files. Nothing was edited in this investigation. Probe scripts are in /tmp/pr (served via Playwright route interception, no server, no build).

## Summary answer

Graph Nexus contains nearly all of chronograph.js's public Timeline feature set: API surface, data model, events, state, rows and ordering, scales, charts, density, interaction, typings and docs. All checks I ran pass (details below). Three previously open visual items were re-verified live:

| Item | Status | Evidence |
|---|---|---|
| (1) Directed source arrowheads | **NOT fixed** | `render.js` ~L240 still draws arrows only for `item.role === 'to'`. The reference `Fs`/`Ds` draws arrowheads for both source and target roles (`chronograph.js` line 3, offsets 87,085-88,900; role enum at 88,467). |
| (2) Marker centering and truncation | **NOT fixed** | Live capture, 180px host, hidden scales: reference symbols and labels at y=19 and 161. Graph Nexus arcs at y=28 and 152, text at y=22 and 158 (`render.js` ~L402-421). The reference truncates a label to the next marker (it drew `""` for the first one). Graph Nexus drops the whole label (`return` on overlap). |
| (3) Ping/summary geometry | **Partial, still not proven** | Ping horizontal extents match within 1px (range 254 vs 255, group 304 vs 305, point 66 vs 67). Range and point heights match (49, 67). Grouped height differs (97 vs 73) and the vertical offset differs (see layout row below). `tests/timeline-parity.html` L77 still only asserts shape, not equality of bounds. |

## Test results

- `node tests/timeline-unit.mjs`: all PASS.
- `npm test`: graph-engine, camera3d and layout3d pass.
- `tests/timeline.html` in Chromium: 29/29, no page errors.
- `tests/timeline-parity.html` in Chromium: 25/25, no page errors.
- `tests/api.html`: 104/104 (one 404 console error for a resource).
- `node tests/timeline-wrappers.mjs`: passes.
- `test:types` was not run because it needs a network npx download.

The 25 parity tests cannot detect items (1) to (3). Their directed-event, marker and ping checks are qualitative, as the earlier review said.

## Feature areas

| Area | Status | Evidence |
|---|---|---|
| G01 safe time span | present | Parity "G01 safe nanosecond midpoint boundaries" passes. |
| G02 lens scroll | present | Parity "G02 direct lens wheel" passes. |
| G03 target names | present | Parity G03/W01 passes. |
| G04 draw args | present | Parity draw-arity test passes (zero arguments). |
| G05 chart highlight and shared scale | present | Two parity tests pass. |
| G06 glyphs | present | Parity G06 passes. |
| G07 markers (model, wrapping, margins, no target) | partial | Parity passes, but see (2): anchors and collision differ. |
| G08 directed events | partial | Gradients and roles are tested. Source arrowheads missing, see (1). |
| G09 scale ticks and format | present | Two parity tests pass. |
| G10 heatmap and reveal transitions | present | Parity G10 and timeline.html G10 pass. |
| G11 row ordering and compression | present | Two parity tests (flat and nested) pass. |
| G12 resize polling | present | timeline.html G12 passes (two tests). |
| G13 lifecycle additions | additive | Passes. |
| G14 wrappers and markers | additive | `timeline-wrappers.mjs` passes. |
| G15 heatmap color typing | present | Type fixture exists (not rerun). |
| G16 defaults | present | Live `options()` diff, reference vs current, is empty. |
| G17 fit and void returns | present | Parity G17 passes. |
| G18 direct-setter events | present | Parity G18 passes. |
| G19 chart ids | present | Parity G05/G19 passes. |
| G20 to G22 typings, subpaths, docs | present | Wrapper test passes. Docs not rebuilt. |
| Ping geometry | partial | See (3). |
| Layout (new finding) | unverified deviation | Same data, hidden scales, 500x200 host, identical options. Reference rows are 24px tall at y=64 and y=112 (pitch 48). Graph Nexus rows are at y=24 and y=48 (pitch 24). Label column starts at x=23 in the reference and x=90 in Graph Nexus. The side-by-side screenshot also differs: Graph Nexus shows a "def…" header and glyph shapes, and range events as sloped lines where the reference draws bars with vertical joins. I did not trace the cause. It may be a probe artifact or a real default difference. |

## Remaining gaps

1. Paint source-role arrowheads for point, range and many-to-many events. Mirror the `Fs` source branch (chronograph.js 87,085-88,900).
2. Anchor marker symbols and labels at timeline edge ∓ (28px margin − 14px) to match y=19/161. Truncate labels to the next marker instead of dropping them.
3. Tighten the W01 tests. Compare reference and current bounds for ping and summary geometry, using row-relative coordinates. Investigate the grouped-ping height gap (97 vs 73) together with the layout difference.
4. Investigate the row pitch, offset, label column and range-event drawing differences. First rule out probe artifacts by running the existing parity host sizes.
5. Out of scope but present: `references/license_control.py` exists in the tree (not examined). The earlier review flagged it as unrelated.

Intentional omissions (hidden expiry, branding, channel behavior) and additive features (destroy, setContainer, CJS/UMD, wrappers) were not counted as gaps.
