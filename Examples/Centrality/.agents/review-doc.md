# SCAFFOLD-renderer fixes for the Centrality demo: labels, layout, white rectangle

The change fixes two rendering bugs in the SCAFFOLD canvas renderer of the reconstructed KeyLines demo. Node labels now resolve to the real person name through a new `labelText()` helper instead of ever stringifying an object into `[object Object]`, and `runForceLayout` was retuned (radius-scaled edge length, jittered-grid seeding, capped edge attraction, a position clamp, origin recentre) so ~156 nodes spread into a readable, clickable graph that `zoom('fit')` frames in the viewport. A verification-only regression was also fixed: the demo's `selection-change` handler previously pushed the main chart's live node objects into the mini-chart, mutating `x/y/ha0` on the shared objects; it now pushes shallow copies. The coder recorded Playwright evidence (pixel samples, label reads, screenshot) rather than only reading code.

Watch for: the commit/verification root-cause narrative for Bug 1 is partly inaccurate — enron-data.js stores `t` as a plain string, not a label object — but the shipped fix is strictly more robust than the original and the empirical label reads pass (confirmed). The CSS still paints the mini-chart container white, which is correct because that rectangle lives in the right sidebar, not behind the main-chart cluster (confirmed).

**Verdict**: APPROVED

## High-level view

Bug 1 is fixed by `labelText()`, which returns `t` when it is a string, `t.t`/`t.text` when `t` is a label object, and `''` otherwise — it never coerces a bare object. The screenshot and the recorded reads of all 156 nodes show real names and no `[object Object]`. The commit claims enron-data.js rewrites `t` into an object; the data actually stores a string, so the original `String(node.t)` would also have produced a string. This makes the narrative wrong but the fix harmless and more defensive, and the empirical result is correct.

Bug 2a is fixed by a retuned Fruchterman-Reingold layout. Edge length `k` scales with node radius, seeding is a jittered grid, attraction is capped so a dense core cannot implode, and a bound clamp stops leaf nodes from drifting and collapsing the fit zoom. Recorded evidence: node bbox 718x718 in a 940x800 canvas, ~1415 node pixels, all nodes on-canvas. The screenshot confirms a spread, clickable graph; a few labels overlap in dense regions but that is not the clumped-blob bug and the readable-spread requirement is met.

Bug 2b required the main chart to stay dark `#2d383f` with no white rectangle behind a cluster. The fix is implicit: tuning 2a dispersed the overlapping white labels that formed the apparent rectangle. Corner pixels sample rgb(45,56,63) and the longest near-white run is 22px against an 80px threshold. The remaining white `#miniContainer` is the mini-chart panel in the sidebar, a legitimate separate element, not the main canvas.

Constraints hold: enron-data.js is byte-identical to the source, the `graph-analysis` modules and the `chart.graph()` facade are untouched, and the full public API surface is intact. The `?debug` accessor is guarded behind a query-param check and is a no-op in production.

<details>
<summary>Issues (2)</summary>

1. **Bug 1 root-cause narrative is inaccurate** — the commit and verification note say enron-data.js rewrites `t` into a `{t,fs,textWrap}` object, but the data stores `t` as a plain string. Non-blocking: the `labelText()` fix is more robust than the original and the empirical label reads pass; consider correcting the narrative so future maintainers do not chase a nonexistent transform.
2. **Selection halo not visible in the spot-checked screenshot** — the recorded `haloCount 3` relies on the debug accessor rather than visible pixels, and at fit zoom the 6px halo is not discernible in interaction-result.png. Non-blocking: the mini-chart is clearly populated and `selection()` returned the clicked id, so interaction is demonstrated; a visible-halo pixel assertion would make the evidence self-contained.

</details>

<details>
<summary>Details</summary>

### Bug 1: labelText resolves names without stringifying objects

`labelText(node)` returns `''` for null `t`, the string directly when `t` is a string, `t.t` or `t.text` when `t` is an object, and `String(t)` only for other primitives. `render()` skips drawing when the result is empty, so a bare object can never reach `fillText`.

The caveat is the root cause. A direct read of the shipped enron-data.js confirms it is byte-identical to the source and node entries carry string `t` (`t: 'Phillip Allen'`). No code in `keylines-entry.js` or `centrality.js` assigns an object to `.t`, so the verification note's claim that "enron-data.js rewrites each node's string `t` into a KeyLines label object `{t,fs,textWrap}`" does not match reality — in the real path `t` stays a string and the original `String(node.t)` already produced a name. The fix is defensive rather than load-bearing, which is acceptable, but a maintainer reading the narrative would chase a transform that does not exist. The behavioral requirement is met: recorded reads of all 156 nodes and the screenshot show real names and zero `[object Object]`.

### Bug 2a: retuned force layout spreads the graph

`runForceLayout` now derives ideal edge length `k = max(maxRadius*6, 25*8)` from the largest node radius, seeds nodes on a jittered grid spanning `cols*k`, runs ~300 iterations with linear cooling, caps edge attraction at `k*2` so a densely connected core cannot overwhelm pairwise repulsion, caps repulsion distance so far pairs stop dragging the graph apart, clamps every node to `±span*1.1`, and recentres on the origin so `fit` frames symmetrically. The clamp is the key defense against the previous failure mode where a few escaped nodes blew up the world bounds and collapsed `zoom('fit')` to a dot.

Recorded evidence shows node bbox 718x718 in a 940x800 canvas (>60% each axis), ~1415 node pixels, world bbox bounded ~5720x5720, no node off-canvas. The screenshot corroborates: orange nodes spread across the full main area with visible separation and clickable sizes. A handful of labels overlap in the densest clusters, but that is label crowding at fit zoom, not the clumped-blob defect, and the task asked only for a readable, clickable, viewport-fitting spread — met.

### Bug 2b: dark background preserved, no white rectangle on the main chart

`render()` fills the full canvas with the resolved `backColour || backgroundColour || '#2d383f'` every frame, so the main chart is uniformly dark. The verification samples both corners at rgb(45,56,63) = `#2d383f` and reports the longest contiguous near-white run as 22px against an 80px threshold — a solid rectangle would blow past that. The screenshot confirms a uniformly dark main canvas.

`centrality.css` still sets `#miniContainer { background: #fff }`. That is correct, not a miss: the mini-chart lives in the 340px right sidebar, visibly separate from the main chart, and the screenshot shows it as the intended neighbourhood preview panel. The "rectangle behind a cluster" the task describes was on the main chart and was the overlapping white labels of the collapsed cluster, dispersed by the 2a fix.

### Interaction regression fix and preserved behavior

The `selection-change` handler in `centrality.js` builds the mini-chart items with `{ ...node, x: 0, y: 0, ha0: null }`, copying before mutating. Previously the live main-chart node objects were pushed and reset in place, erasing the selection halo and collapsing highlighted nodes to the origin. Because `indexItems` only shallow-copies on load, the two charts could otherwise share references; the shallow copy at push time is the right boundary. Click-to-select, neighbour highlight via `ha0`, and the mini-chart preview are all preserved — the screenshot shows a populated mini-chart neighbourhood (Scott Neal, Louise Kitchen, Hunter Shively, John Lavorato, Geoff Storey, Christopher Gaskill) and the recorded run reports `selection()` returning the clicked id with halo count 3. The one gap is that the halo is not visibly distinguishable in the main-chart screenshot at fit zoom, so that assertion rests on the debug accessor rather than pixels; the mini-chart population independently demonstrates the interaction path works.

### Scope and API intactness

enron-data.js is byte-identical to the source (verified by diff), so it was not modified. Changes are confined to `src/keylines-entry.js` and `centrality/centrality.js` (plus the verification harness under `centrality/.agents/`); `centrality.css` was not functionally changed for the fix. The `graph-analysis` modules and the `createGraphFacade` / `chart.graph()` analysis facade are untouched. The full public API — `KeyLines.create`, `load`, `zoom`, `layout`, `on`, `selection`, `each`, `getItem`, `graph`, `setProperties`, `animateProperties`, `options` — is present. The `?debug` accessor registering `window.__gnCharts` is behind a `window.location.search` check and does nothing without the query param, so production behavior is unchanged.

### Test coverage

Covered by the recorded run: label text for all 156 nodes, corner/run-length background sampling, node-spread bbox, and a click-driven interaction check (selection id, halo count, mini-chart populated), run 3x stable with no console errors; three unit suites (callback-adapter, core-utils, suite-graph-analysis) pass. Not independently self-evident from the screenshot: the main-chart selection halo (relies on the debug accessor). No assertion exercises `animateProperties`/centrality resizing paths, but those are outside the two bugs under review.

</details>

<details>
<summary>File map</summary>

- `src/keylines-entry.js` — added `labelText()` and used it in `render()`; retuned `runForceLayout`; added guarded `?debug` accessor.
- `centrality/centrality.js` — `selection-change` handler pushes shallow copies to the mini-chart instead of live node objects.
- `centrality/centrality.css` — unchanged for the fix (mini-chart container intentionally stays white).
- `centrality/enron-data.js` — byte-identical to source; not modified.
- `centrality/interaction.spec.mjs`, `centrality/.agents/verification.md`, `centrality/.agents/plan.md`, `centrality/interaction-result.png` — verification harness, recorded evidence, plan, screenshot.
- `centrality/index.html` — demo page (new).

Full diff: `git -C <worktree> diff main`.

</details>
