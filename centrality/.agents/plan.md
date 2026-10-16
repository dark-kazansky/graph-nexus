# Implementation Plan — Fix Centrality demo render bugs

Worktree root (ALL paths absolute, under here):
`/Users/dark_kazansky/Working-Space/dk/Graph Nexus/.worktrees/fix-centrality-render`

Scope: only the SCAFFOLD renderer `src/keylines-entry.js`, and if needed the demo glue
`centrality/centrality.js` / `centrality/centrality.css`. Do NOT touch `centrality/enron-data.js`,
the `src/graph-analysis/` modules, or the `chart.graph()` analysis facade in `keylines-entry.js`.

## Exploration findings (ground truth)

- The files to fix (`src/keylines-entry.js` and the whole `centrality/` folder) are **untracked in the
  main repo and absent from this worktree** (the worktree is checked out at the same commit, which never
  had them committed). They must be copied in before anything can run. The committed analysis/chart code
  (`src/graph-analysis/`, `src/chart/callbackAdapter.js`, `src/chart/coreUtils.js`) is already present.
- `node_modules/` is absent from the worktree; `.gitignore` ignores `node_modules/` and `.kirograph/`.
  Playwright 1.64.1 and `serve` are available via `npx` from the main repo; running `npx` from the
  worktree downloads on demand.
- Dataset: 504 items, 156 nodes. Each node's label `t` IS a plain string (e.g. `t: 'Phillip Allen'`),
  each link has `d.count`.
- Serving: must serve the **worktree root** over HTTP so `centrality/centrality.js`'s `../src/keylines-entry.js`
  import resolves: `npx --yes serve . -l 5050` (read stdout for the actual port if 5050 is busy). Page:
  `<base>/centrality/`. `file://` will not load ES modules.
- `render()` already fills the canvas with `chartOptions.backColour || chartOptions.backgroundColour || '#2d383f'`
  (dark) and labels with `ctx.fillText(String(node.t), ...)`. So in the *static source* the label is a
  string and the main background is dark — both bugs were seen in a REAL browser screenshot, so each item
  below includes mandatory runtime verification; do not declare a bug absent from reading code alone.
- Mini-chart CSS: `#miniContainer { background: #fff }` and `#minikl { height: 220px }` with no explicit
  canvas background — a prime suspect for the white rectangle behind a cluster.
- The demo's `selection-change` handler pushes the main chart's **live node objects** into the mini-chart
  (`chart.each` → `miniChartItems.push(node)` → `miniChart.load`), mutating `node.x/node.y` and deleting
  `node.ha0` on the shared objects. `indexItems` only shallow-copies (`{...item}`), so the two charts can
  share nested references.
- Unit tests are `node tests/*.mjs` (see `npm test`); there is no existing Playwright harness, so UI
  verification is a Playwright script the coder adds under `centrality/.agents/` (keep it out of `src/`
  and out of commits unless asked).

## Plan

- [ ] 1. Materialize the missing demo + renderer files into the worktree from the main repo.
      Copy `/Users/dark_kazansky/Working-Space/dk/Graph Nexus/src/keylines-entry.js` to
      `<wt>/src/keylines-entry.js`, and the entire `/Users/dark_kazansky/Working-Space/dk/Graph Nexus/centrality/`
      directory (index.html, centrality.js, centrality.css, enron-data.js) to `<wt>/centrality/`
      (preserve the already-created `<wt>/centrality/.agents/` dir — merge, don't clobber it).
      Do NOT copy `node_modules`. (`<wt>` = `/Users/dark_kazansky/Working-Space/dk/Graph Nexus/.worktrees/fix-centrality-render`.)
      Files: `<wt>/src/keylines-entry.js`, `<wt>/centrality/index.html`, `<wt>/centrality/centrality.js`,
      `<wt>/centrality/centrality.css`, `<wt>/centrality/enron-data.js`
      Verify: from `<wt>`, `npx --yes serve . -l 5050` starts (note the actual port from stdout), then a
      Playwright script navigates to `<base>/centrality/`, waits for the `#klchart canvas` element, and
      saves a baseline screenshot to `<wt>/centrality/.agents/baseline.png` with zero page/console errors
      for the module imports. Confirm the baseline reproduces BOTH bugs (labels read `[object Object]`,
      nodes clumped with a white rectangle) before changing any renderer code.

- [ ] 2. Add a reusable Playwright verification script for the demo.
      Create a Node ESM script that: launches `serve .` from `<wt>` (or assumes it is running), opens
      `<base>/centrality/`, waits for first paint, and exposes a debug hook. To make assertions possible,
      have the script read the chart's node state: add a tiny, guarded debug accessor in the renderer only
      if needed (e.g. `window.__gnChart` set in `createScaffoldChart` behind a `?debug` query-param check),
      OR assert purely from screenshots + canvas pixel sampling. Prefer the debug hook: it lets the script
      read each node's rendered label text and world coordinates. Script also samples canvas pixels to
      detect large near-white regions in the MAIN chart area.
      Files: `<wt>/centrality/.agents/verify.mjs` (new); `<wt>/src/keylines-entry.js` (only if adding the
      `?debug` hook, which must be a no-op without the query param).
      Verify: `node <wt>/centrality/.agents/verify.mjs` runs end to end against the baseline and prints the
      two detectable failures (label text == `[object Object]` for sampled nodes; bounding box of node
      positions far smaller than the viewport / white-region detected). This script is the acceptance
      harness reused by items 3–5.

- [ ] 3. Fix Bug 1 — node labels render `[object Object]` instead of the person's name.
      Root cause to confirm at runtime: in the SCAFFOLD renderer the label is drawn with
      `ctx.fillText(String(node.t), ...)`. The data's `t` is a string, so if the browser shows
      `[object Object]` then `t` is being replaced by an object somewhere in the live-object flow — the
      prime suspect is the demo sharing live node objects with the mini-chart and the shallow `{...item}`
      copy in `indexItems`, or a label field that is an object (`{t: 'name'}`-style). Implement a robust
      label extractor in `render()` (and reuse it in hit-testing if labels matter there): resolve the
      display string from `node.t` when it is a string, else from `node.t.t` / `node.t.text` when `t` is an
      object, else fall back to empty string — never stringify a bare object. If runtime tracing shows the
      live-object sharing between main and mini charts corrupts `t`, additionally make `indexItems`
      (and the mini-chart load path) copy nodes defensively so the two charts never share the same label
      object. Keep the public API and existing click→highlight→mini-preview behaviour intact.
      Files: `<wt>/src/keylines-entry.js` (label extraction in `render`; `indexItems`/load copy only if the
      runtime trace proves sharing is the cause). If and only if the corruption originates in the demo glue
      pushing live objects, the minimal fix may instead live in `<wt>/centrality/centrality.js` — prefer the
      renderer-side guard first.
      Verify: re-run `node <wt>/centrality/.agents/verify.mjs`; sampled node labels now equal real names
      (e.g. `Phillip Allen`, `John Lavorato`) and none equal `[object Object]`. Save `after-labels.png`
      and eyeball names under nodes.

- [ ] 4. Fix Bug 2a — force layout clumps nodes into a central blob.
      Root cause: `runForceLayout` in `src/keylines-entry.js` uses `area = 900` so for n≈156,
      `k = 900/√n ≈ 72`; the seed radius, repulsion scale (`k²/dist`) and temperature are all too small
      relative to `DEFAULT_NODE_RADIUS = 25` (and node sizes up to `e*25 = 125`), so nodes collapse to the
      centre while a few escape. Tune the layout for legible spread: scale `area`/`k` with node radius and
      count (make `area` a multiple of `DEFAULT_NODE_RADIUS * √n` or raise it substantially), raise default
      `iterations` (e.g. ~300–500) with slower `cooling`, and improve initial seeding so the simulation
      starts well-spread (jittered grid or larger circle, avoid all-at-origin). After layout, `zoom('fit')`
      must frame all nodes in the viewport with visible separation and clickable sizes. Change only
      `runForceLayout` (and, if necessary, the iteration mapping in the `layout` method); keep its signature
      and the `layout`/`zoom('fit')` call sites working.
      Files: `<wt>/src/keylines-entry.js`
      Verify: re-run `node <wt>/centrality/.agents/verify.mjs` after `layout('organic')` + `zoom('fit')`:
      the node bounding box fills a large fraction of the canvas (e.g. width and height each ≥ ~60% of the
      viewport), nearest-neighbour node distances exceed one node diameter for the large majority of nodes,
      and no node sits off-canvas. Save `after-layout.png` and confirm a readable spread.

- [ ] 5. Fix Bug 2b — a white rectangle paints behind a cluster; main chart must stay dark `#2d383f`.
      Root cause to confirm at runtime: the renderer already fills each canvas dark, so the white area is
      most likely the mini-chart's `#miniContainer { background: #fff }` / un-backed `#minikl` canvas
      bleeding through where the mini canvas is transparent, or (if the main chart shows it) a stray fill /
      shared object from the mini-chart. Fixes, in order of preference: (a) set the mini-chart container and
      canvas backgrounds to the dark theme (`#miniContainer`/`#minikl` → `#2d383f`, or make `render()` always
      paint the full canvas rect with the resolved background every frame so no container shows through); and
      (b) if the white region is in the MAIN chart, trace the stray fill in `render()` (or a mini→main shared
      object) and remove it. Ensure the main chart keeps `#2d383f` and nodes remain visible on it.
      Files: `<wt>/centrality/centrality.css` (mini container/canvas background) and/or
      `<wt>/src/keylines-entry.js` (guarantee full-canvas background paint). Do not alter the dark default.
      Verify: re-run `node <wt>/centrality/.agents/verify.mjs`; canvas pixel sampling finds no large
      near-white region in the main chart area and the main background samples as `#2d383f`-dark. Save
      `after-background.png`.

- [ ] 6. Full regression + final visual verification; update the review gate.
      Confirm the fixes do not regress interaction or the committed library: run the renderer-adjacent unit
      suites that exist (`node tests/callback-adapter.mjs`, `node tests/core-utils.mjs`,
      `node tests/suite-graph-analysis.mjs`) from `<wt>` and confirm they pass. Then run the Playwright
      script's interaction check: click a node and assert selection highlight (halo via `ha0`), neighbour
      highlighting, and that the mini-chart loads the neighbourhood — none of which may regress. Capture a
      final `after-all.png` showing named, spread nodes on a dark background.
      Files: none (verification only) — plus the implement-and-review loop writes its verdict to
      `<wt>/centrality/.agents/review.json` with top-level `verdict` set to `APPROVED` to stop the loop.
      Verify: the three unit suites pass; `node <wt>/centrality/.agents/verify.mjs --full` reports all of:
      real-name labels, spread bounding box, no main-chart white region, dark `#2d383f` background, and a
      working click→highlight→mini-preview; final screenshot looks correct.

## Notes / assumptions

- The task premise says these files already exist in the worktree; they do not (they are untracked in
  main). Item 1 copies them in — this is the only safe way to give the coder the exact files described,
  and it does not touch the committed analysis code. If the loop prefers, item 1 can instead symlink, but
  copying is simpler and keeps edits isolated to the worktree.
- Bug 1 and Bug 2(b) cannot be fully localized from static source (source draws a string label and a dark
  background), so each is written as "confirm root cause at runtime, then apply the guard/fix" — both were
  observed in a real screenshot and must be reproduced in Playwright (item 1) before and verified after.
- Keep the public API intact: `KeyLines.create`, and per-chart `load`, `zoom`, `layout`, `on`, `selection`,
  `each`, `getItem`, `graph`, `setProperties`, `animateProperties`, `options`.
