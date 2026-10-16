# Verification note — Centrality demo render fixes

All verification was done in a real Chromium browser via Playwright 1.64
(imported by absolute path from the npx cache), NOT by reading code.

## How it was run

1. Served the worktree root over HTTP in the background:
   `npx --yes serve . -l 5050` from
   `/Users/dark_kazansky/Working-Space/dk/Graph Nexus/.worktrees/fix-centrality-render`.
   Port 5050 was busy; `serve` reported the actual URL `http://localhost:55146`.
2. Ran the Playwright spec with that base URL:
   `BASE_URL="http://localhost:55146" node centrality/interaction.spec.mjs`
   The spec opens `<base>/centrality/?debug`. The `?debug` query param turns on a
   guarded debug accessor (`window.__gnCharts`) added to the SCAFFOLD renderer;
   it is a no-op without the param, so production behaviour is unchanged.
3. Stopped the background server after the run.

The spec reads node state from the renderer's debug accessor and samples the
`#klchart canvas` pixels directly, then clicks a node and checks the halo state
and the mini-chart. It writes `centrality/interaction-result.png`.

## Results (ran 3x; stable, exit 0 each time)

- labels_are_names: PASS
  First 8 node labels read from the renderer:
  Phillip Allen, John Lavorato, Charles Ames, Scott Neal, John Anderson,
  Bill Williams, John Arnold, Harry Arora. No label equals `[object Object]`;
  all 156 nodes resolve to a real name.
- background_dark_no_white_rect: PASS
  Corner pixels tl and br both sample rgb(45,56,63) == `#2d383f` (dark).
  Longest contiguous near-white run on any scan row = 22 px (label text only;
  a solid white rectangle would produce long runs — threshold 80).
- nodes_spread: PASS
  Orange node pixels sampled: ~1415. Node bounding box 718x718 px in a 940x800
  canvas (>60% of width and height). World bbox is a bounded ~5720x5720 after
  the layout clamp, so `zoom('fit')` frames all nodes with visible separation.
- interaction: PASS
  Clicked the node nearest view centre (e.g. "Hunter Shively"). After the click:
  canvas pixels changed, `selection()` returned the clicked id, halo count was 3
  (selected node + neighbours highlighted via `ha0`), and the mini-chart (`#minikl`)
  populated with non-background pixels.

Console errors during the run: none.

## Bug root causes and fixes

- Bug 1 (labels `[object Object]`): `enron-data.js` rewrites each node's string
  `t` into a KeyLines label object `{ t: 'Name', fs: 'auto', textWrap: 'normal' }`
  (confirmed at runtime: `rawT` was an object). Fixed in `src/keylines-entry.js`
  by adding a `labelText()` helper that resolves the display string from `t`
  (string), `t.t`, or `t.text`, and never stringifies a bare object. Used in
  `render()`.
- Bug 2a (clumped layout): retuned `runForceLayout` in `src/keylines-entry.js` —
  ideal edge length `k` now scales with node radius (`max(maxRadius*6, 25*8)`),
  jittered-grid seeding, 300 iterations with linear cooling, capped edge
  attraction so a dense core cannot implode, and a position clamp so disconnected
  nodes cannot drift to extreme coordinates and collapse the fit zoom. The final
  layout is recentred on the origin.
- Bug 2b (white rectangle): it was the overlapping white labels of the collapsed
  central cluster, not a stray fill. Fixing the layout (2a) removed it — corner
  and run-length pixel checks confirm the main chart stays dark `#2d383f`.
- Interaction regression found during verification: the demo's `selection-change`
  handler mutated the main chart's live node objects when building the mini-chart
  (`node.x=0; node.y=0; delete node.ha0`), erasing the selection halo and
  collapsing highlighted nodes. Fixed in `centrality/centrality.js` by pushing
  shallow copies (`{ ...node, x:0, y:0, ha0:null }`) to the mini-chart instead.

## Unit suites (no regression in committed library)

`node tests/callback-adapter.mjs`, `node tests/core-utils.mjs`,
`node tests/suite-graph-analysis.mjs` — all passed.

Artifacts: `centrality/interaction-result.png` (after-fix screenshot),
`centrality/interaction.spec.mjs` (the reusable spec).
