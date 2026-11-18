# Chronograph parity validation evidence

## Iteration 2 independent-review fixes

The independent review in `2026-11-19-000958-review.md` reported nine findings. Direct inspection and live probes confirmed all nine. This iteration fixed each finding and expanded the evidence instead of relaxing comparisons.

| Command | Result |
|---|---|
| Reference Playwright probes for fit spans/shapes, scale defaults and numeric private scale information, calendar/token implementation slices, nested hierarchy order, and ping rendering | **PASS**. Established the exact 90%-central fit adjustment, numeric `resolution`/`zeroTime`/wrapping shape, Monday week anchor, `f`/`t` tokens, reversed nested `groupBy` hierarchy, and painted ping-bound behavior before implementation. |
| `node tests/timeline-unit.mjs` | **PASS**, 20/20. Exact 1106 ms sparse fit width, one-time minimum, calendar day/week boundaries, `f`/`t` formatting, nested ten-entity weighted order, marker margins, and range/group ping bounds passed. |
| `npm run test:wrappers` | **PASS**. Controlled React, Vue, and Angular runtime mounts verified initial markers before ready, marker clearing updates, and destroy cleanup. |
| `npm run build && npm test && node tests/timeline-unit.mjs && npm run test:types && npm run test:wrappers` | **PASS**. CJS/UMD built; graph-engine/camera3d/layout3d passed; Timeline units passed 20/20; TypeScript and mounted wrapper checks passed. |
| `BASE_URL=http://localhost:5050 npm run test:api && BASE_URL=http://localhost:5050 npm run test:timeline && BASE_URL=http://localhost:5050 npm run test:timeline:parity` | First consolidated run: API **104/104 PASS**, Timeline **29/30** because P01 still expected the superseded string/private-origin representation, so parity did not run. The stale assertion was corrected, not skipped. |
| `BASE_URL=http://localhost:5050 npm run test:timeline && BASE_URL=http://localhost:5050 npm run test:api && BASE_URL=http://localhost:5050 npm run test:timeline:parity` | **PASS**. Timeline 30/30; API 104/104; expanded direct-reference parity 25/25. |
| `sh "API Document/tools/build.sh" && npm pack --dry-run` | **PASS**. Docs rebuilt 5 pages; 97 pages had 0 broken references; 110 members had 0 drift. Package dry-run listed 621 files with bundles and wrapper declarations. |
| Scoped `git diff --check`, historical artifact diff, and SHA-256 checks | **PASS**. No whitespace errors; historical workflow paths have no commit changes; `chronograph.js` remains `2fa55de5…73e06`; the immutable report remains `0f94256c…bafd`. |

The 25 live comparisons now include exact fit endpoints at 200, 320, and 800 px for point, range, and interior-point datasets; asymmetric per-chart nearest-x selection; hidden-scale marker label/icon bounds; nested weighted hierarchy order with repeated edges and ten entities; week-anchor and localized fraction/meridiem formats; exact private scale-info outputs for every wrapping mode plus negative origins; and fixed-time range/group ping pixel bounds. After the final negative-origin correction, the consolidated non-browser gate and API 104/104, Timeline 30/30, direct parity 25/25, and package dry run all passed again.

## Iteration 1 cross-feature integration recheck

Run on 2026-11-19 from `/Users/dark_kazansky/Working-Space/Graph Nexus` at `e1fd81f`:

| Command | Result |
|---|---|
| `npm run build && npm test && node tests/timeline-unit.mjs && npm run test:types && npm run test:wrappers` | **PASS**. CJS/UMD built; graph-engine, camera3d, and layout3d passed; Timeline units passed 20/20; TypeScript and wrapper/package checks passed. |
| `npx serve . -l 5050` followed by `lsof -nP -iTCP:5050 -sTCP:LISTEN && BASE_URL=http://localhost:5050 npm run test:api && BASE_URL=http://localhost:5050 npm run test:timeline && BASE_URL=http://localhost:5050 npm run test:timeline:parity` | **PASS**. API 104/104; broad Timeline 30/30; direct-reference parity 20/20. The server was then stopped cleanly with `kill 4189 && while kill -0 4189 2>/dev/null; do sleep 0.1; done`. |
| `sh "API Document/tools/build.sh" && npm pack --dry-run` | **PASS**. Documentation rebuilt 5 pages, checked 97 pages with 0 broken references, and checked 110 documented members with 0 drift. Package dry-run listed 621 files, including CJS/UMD and React/Vue declarations. |
| `git status --short -- <parity paths>` | **PASS**. No tracked parity implementation, test, generated bundle, or generated documentation file changed during the recheck; listed untracked documentation/tool paths were present in the captured baseline. |
| `git diff --name-status d9656a5e656090ca7eb730baf98729d1f845a815..HEAD -- .agents/tasks/chronograph-parity-recheck .agents/tasks/wf_b7f56d4cab100496-chronograph-port` and SHA-256 checks | **PASS**. No historical artifact commit changes; `chronograph.js` remains `2fa55de5…73e06`, and the immutable gap report remains `0f94256c…bafd`. |

No cross-FEAT seam failed, so this iteration made no product or test change and created no commit. The full G01–G22/P01/W01 accounting below remains current. Independent semantic review remains the next workflow gate.

## Validation run

All commands ran from `/Users/dark_kazansky/Working-Space/Graph Nexus`.

| Command | Result |
|---|---|
| `npm run build && npm test && node tests/timeline-unit.mjs && npm run test:types && npm run test:wrappers` | **PASS**. CJS and UMD built; graph-engine/camera3d/layout3d passed; Timeline unit checks passed 20/20; TypeScript 5.7.3 passed; wrapper marker/package declarations passed. |
| `if lsof -ti tcp:5050 >/dev/null 2>&1; then exit 23; fi; npx serve . -l 5050 >/dev/null 2>&1 & echo $!` | **PASS**. Started the repository server on port 5050. |
| `lsof -nP -iTCP:5050 -sTCP:LISTEN` | **PASS**. Node PID 13557 was listening on `*:5050`. |
| `BASE_URL=http://localhost:5050 npm run test:api && BASE_URL=http://localhost:5050 npm run test:timeline && BASE_URL=http://localhost:5050 npm run test:timeline:parity` | **PASS**. API 104/104; broad Timeline 30/30; direct-reference parity 20/20. |
| `kill 13557 && while kill -0 13557 2>/dev/null; do sleep 0.1; done` | **PASS**. Static server stopped. |
| `sh "API Document/tools/build.sh" && npm pack --dry-run` | **PASS**. Docs rebuilt 5 pages; 97 pages had 0 broken references; 110 documented members had 0 drift. Package dry-run produced 621 files and included React/Vue declarations, CJS, and UMD. |

## Behavioral evidence

The 20 direct-reference browser comparisons import `chronograph.js` only in the test fixture and compare it side by side with the current source. They cover live defaults; padded and one-time fit; void navigation returns; positive/negative safe-span boundaries; draw arity; duplicate handlers; direct and automatic state events; marker-independent resolution; facade/private shape; topology/compression; lens scrolling; touch/background payloads; omitted glyphs; shared chart scale, point identity, and nearest-point behavior; wrapped markers; directed gradients; calendar scales; density/reveal transitions; summary geometry; icon fallback; label truncation/collision; and ping easing.

Equivalent deterministic unit/Canvas probes cover exact midpoint boundaries, fit widths, calendar token output, row ordering, fold timing, scale-aligned heatmap cells, transition alphas, directed endpoint commands, markers, target geometry, chart identities, and shared scales. The broad browser suite separately covers user wheel events, resize observer/fallback behavior, DPR/CSS geometry, PNG export, detach/reattach, destroy guards, and the pending export race. API, type, wrapper, docs, and package checks cover integration surfaces.

No parity result relies only on a CG-labelled test. The row-level mapping is in `parity-matrix.md`.

## Baseline and artifact preservation

Baseline: branch `main`, commit `d9656a5e656090ca7eb730baf98729d1f845a815`, with pre-existing tracked/staged/untracked changes recorded in `baseline.json` and its snapshots.

Commands and results:

- `git log --oneline d9656a5e656090ca7eb730baf98729d1f845a815..HEAD` showed only the four feature commits: `8e92858`, `5df54a9`, `9c4c4f8`, and `6e001fa` before this validation commit.
- A normalized path comparison of `git status --porcelain=v1 -z --untracked-files=all` against `git-status.txt` plus `untracked-paths.txt`, excluding the 55 paths committed by the four feature commits and this task directory, reported **0 unexpected current-vs-baseline paths**.
- `git diff --name-status d9656a5e656090ca7eb730baf98729d1f845a815..HEAD -- .agents/tasks/chronograph-parity-recheck .agents/tasks/wf_b7f56d4cab100496-chronograph-port` returned no paths.
- Historical paths retained their captured status: the prior workflow still has its pre-existing modified `verdict.json` and pre-existing untracked files; the parity recheck remains untracked.
- `chronograph.js` SHA-256: `2fa55de5b295e03369cbea1111a08f80a52052be9e8546bf824605fb52173e06`.
- Immutable report SHA-256: `0f94256c0839200be9bf225532bd8bb7e5fdaa58460961170c0c5ebad277bafd`.

Two preliminary status comparisons reported false positives because one used collapsed untracked directories and one compared the split baseline snapshots without normalizing quoted paths. The final NUL-delimited path comparison corrected both representation issues and found zero unexpected paths.

## Convergence result

No test/evidence seam required a product or test change in FEAT-005. All required checks passed, all G01–G22 rows have focused direct-reference or equivalent evidence, P01 remains exact reference behavior, and W01 has itemized behavioral evidence. Independent semantic review remains a separate workflow review gate; this evidence does not substitute for that review.
