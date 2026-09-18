# Consolidated register of preserved artifact defects

A single cross-read of every "pinned as found" artifact defect in the reconstruction, assembled
from `GAPS.md`, the `tests/` suites, and `PROGRESS.md`. These are defects in the **original
minified library** that the port keeps deliberately and pins with an assertion, so that any future
repair is a conscious decision. They are **not** port errors — the ten repaired port errors are
listed separately at the end for cross-reference only.

## Header — counts

- **Distinct preserved defects found: 44** (39 code-level behaviours + 5 pure documentation-comment
  defects where the code is faithful and the comment was corrected). Two further items (`textureAtlas`
  bank index, `DEGENERATE_BEZIER` freeze, the `webglRenderer` overview colour-array copy) are
  **deliberate deviations** — the port intentionally diverges — and are listed but excluded from the
  preserved count.
- **Source locations that pin them: ~150** across `GAPS.md` (§5 standing catalogue at lines 1760–1996
  plus ~35 batch-section findings) and ~98 assertion pins in `tests/*.mjs`.
- **Inconsistencies / things to re-check flagged: 9** (see the dedicated section).
- **Note on the ~40 vs ~68 discrepancy.** The task brief says "roughly forty". `PROGRESS.md` line 295
  says "The ~68 preserved defects" and line 352 "roughly seventy previously-unrecorded defects". The
  gap is real and is itself flagged below (Inconsistency 9): the higher numbers count every pinned
  quirk/oddity/edge (NaN-on-empty arithmetic, dead-code notes, sharp edges) as a "defect", while the
  ~40 figure counts the substantive behavioural bugs. This register lists the substantive ones as rows
  and folds the arithmetic/edge-case family into single grouped rows where they share a mechanism.

Every row cites the `GAPS.md` line and/or `tests/` file:line so the claim can be jumped to. Where a
row was spot-checked against `test.js` directly it is marked **[verified: test.js NNNN]**.

---

## Register — grouped by subsystem

### Image / colour / text

| # | Name | Module (src/…) | Artifact line(s) | Behaviour (one line) | Pinned at | Citation consistent? |
|---|------|----------------|------------------|----------------------|-----------|----------------------|
| 1 | hasExtension-5-char-slice | imageRecords.js | (code quoted; no number) | Slices last **5** chars vs 4-char `.svg`, so `hasExtension` is effectively always false; the SVG `width===0` check is dead | GAPS 3930; tests/core-image-records.mjs:274 | Yes (PROGRESS "defect 1", GAPS 11171) |
| 2 | toRgbaChannelsCached-returns-cached-array | color.js | — | The cache returns its own array; a caller that mutates the result corrupts it for every later reader | GAPS §5; tests/core-colour.mjs:217 | Yes |
| 3 | fade-undefined-gives-NaN-alpha | color.js | — | Only explicit `null` short-circuits; `undefined` produces a NaN alpha | tests/core-colour.mjs:346 | Yes |
| 4 | toColorAndOpacity-literal-undefined | color.js | — | An unparseable colour yields the literal string `rgb(undefined,…)` rather than skipping | tests/core-colour.mjs:434; and renderers below | Yes |
| 5 | applyFont-missing-family-doubles | textMeasurement.js | — | A missing family gives `'sans-serif, sans-serif'` | tests/core-text-measurement.mjs:202 | Yes |
| 6 | measure-cache-omits-context | textMeasurement.js | — | Cache key omits the context, so a second canvas is never re-measured | tests/core-text-measurement.mjs:406 | Yes |
| 7 | wrap-single-long-word-hangs | textMeasurement.js | — | A single word wider than `maxWidth` loops forever on the empty string (**a hang**) | tests/core-text-measurement.mjs:869 (⚠️) | Yes |
| 8 | wrap-leading-space-survives | textMeasurement.js | — | First line is `trimEnd`-ed only, so a leading space survives | tests/core-text-measurement.mjs:716 | Yes |
| 9 | isContainerRtl-cache-keys-on-id | textMeasurement.js / bidi | — | RTL cache keys on id, so a rebuilt container inherits the old answer | tests/core-text-measurement.mjs:910 | Yes |

### Bidi / unicode

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 10 | splitIntoParagraphs-separator-desync | bidi.js (`Yo`) | **978** **[verified: test.js 978 — `function Yo(t,e)`, `n++` inside the `pending.length>0` branch]** | A separator with nothing pending is consumed but never steps the grapheme cursor; leading / consecutive separators shift and drop one grapheme each | GAPS 10367 | Yes |
| 11 | bidiClassOf-astral-by-high-surrogate | bidi.js | — | `charCodeAt(0)` classifies an astral char by its high surrogate (an `L` range), so RTL astral chars lay out LTR | GAPS ~10500 (bidi batch) | Yes (LIMITATION, not "defect") |
| 12 | findArabicRuns-join-causing-terminates | bidi.js | — | Join-causing chars (tatweel, ZWJ) terminate a joining run instead of extending it, contrary to UAX #9 | GAPS §5 (1996 block) | Yes |

### Dates

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 13 | addUtcInterval-month-clamp-wrong-year | dateFormat.js (`AE`) | **24324** cited → clamp actually at ~**24337–24345** **[verified: `r=Math.min(r,mE(e,getUTCFullYear()+i))` then `setUTCMonth(e)` before the year carry `AE(...,year,i)`]** | Day-of-month clamp uses the target year but `setUTCMonth` runs in the source year; carry into a leap year overflows 29 Feb → 1 Mar. 238/20130 cases | GAPS 9935; tests/core-date-format.mjs:335 header | **Citation imprecise** — points at the function head, not the clamp line (see Inconsistency 6) |
| 14 | addUtcInterval-Date-arg-concatenates | dateFormat.js (`AE`) | `t + o` (week-and-finer path; ~24328) **[verified: line 24332 `return t + o`]** | Exact-unit path returns `timestamp + ms`; a `Date` argument makes `+` stringify → string concatenation. Calendar path differs | GAPS 9968; tests/core-date-format.mjs:335 | Yes |
| 15 | formatUtcDate-fff-pads-two-digits | dateFormat.js | — | `fff` pads with `padToTwoDigits`, so sub-100 ms is a character short (`42` for 42 ms) | tests/core-date-format.mjs:418/436 | Yes |
| 16 | floorToMultiple-year-zero | dateFormat.js | — | `truncateUtcTime(t, year)` yields `0000-01-01T00:00:00Z`; falsy step returns 0 not `v` | GAPS ~10060 (date batch) | Yes (edge, pinned) |

### Layout — force / organic / packing / arrange

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 17 | nbodyRepulsion-coincident-zero-displacement | organicLayout / force | — | Exactly coincident nodes get zero displacement (load-bearing: `collapseUnpinnedToCentre` relies on jitter to escape) | tests/suite-force-layout.mjs:400 | Yes |
| 18 | centroid-keys-on-dict-key-not-id | force layout | — | Pin honoured for "don't move me" but the centroid loop keys on the dictionary key, not id | tests/suite-force-layout.mjs:1657 | Yes |
| 19 | overlapRemoval-degenerate-group-abandoned | diskPacking.js / overlapRemoval | — | `solver.build` failure returns 0-overlapping and, with hard-coded convergence 0, finishes the group untouched; collinear/coincident points (a grid row) are returned unchanged | GAPS 10242; tests/suite-force-layout / suite-packing | Yes |
| 20 | solver-addRectangle-nonterminating | circlePacking.js (`addRectangle`); reachable via rectPacking.js:166 | **3818** cited → fn head at 3817, loop `for(;r<=u;)` at **3821** **[verified: structure present at 3817–3827]** | Zero-extent bounds make the scan loop never advance and never place — spins forever, no error | GAPS 11895; suite-packing.mjs (prose, not asserted — would hang) | **Off by ~3 lines** (Inconsistency 6) |
| 21 | paddingMultiplier/gridPlacement/ringPlacement/radialPlacement-NaN-on-empty | rectPacking.js / arrange placers | test.js 9694, 9920, 9955, 9987 | Empty / zero-size input yields NaN multiplier, NaN column count, ∞ angle, NaN extent — returned rather than guarded | GAPS 11916–11942; suite-packing.mjs:945/1069 | Yes |
| 22 | createPackingStrategy-no-default | rectPacking.js | test.js 4834 (bare switch, no default) | Unrecognised name+fallback falls off the end → `undefined` handed to `PhasedLayout` as a phase | GAPS 11969; suite-packing.mjs:2620 | Yes |
| 23 | adaptive-pack-mutates-caller-options | rectPacking.js | test.js 4839 (`Ql(js(t.packingOptions,fc))`) | Adaptive branch merges into the caller's `packingOptions` in place, leaking overrides into a later pack | GAPS 11972; also §5 (pack.js) | Yes |
| 24 | gridPlacement-duplicate-id-double-centred | rectPacking.js / arrange | — | Centring loop walks `ids` not map keys, so a repeated id gets its offset applied twice | GAPS ~11976 | Yes |
| 25 | knownIds-truthiness-not-presence | arrange.js | test.js 10031 (`t[e[o]] && …`) | A falsy item (`0`, `''`) counts as unknown and is dropped | GAPS 11980; suite-packing.mjs:1326 | Yes |
| 26 | gridArranger-short-row-not-recentred | gridArranger | — | A short final row begins at the row origin, not re-centred | tests/core-grid-arranger.mjs:371 | Yes |

### Layered / tree / sequential layout

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 27 | buildStructuralGraph-collapsed-edges-no-id-collide | structuralGraph.js | — | Collapsed edges pushed with no id; the second inter-class edge collides on `'[object Object]'`; a four-node path throws `Value must be unique` | GAPS 23293; suite-layout-infra.mjs:3332 (key has no separator) | Yes |
| 28 | groupByIdenticalNeighbourhood-no-separator | sequentialStructure / layout-infra | — | Class key concatenation has no separator, so `['a','bc']` and `['ab','c']` collide | tests/suite-layout-infra.mjs:3332 (§5) | Yes |
| 29 | spaceLevelsEqually-moves-members-not-pseudonode | sequentialSpacing.js | — | Level-centring shifts a group's members but not the group pseudo-node, so its `x` goes stale | GAPS §5 (1996 block) | Yes |
| 30 | median-slot-walk-misassigns | layered layout | — | `slotStarts[0]` is 0, so the backward test mis-assigns | tests/suite-layered-layout.mjs:3804 ("a real defect") | Yes |
| 31 | buildTightTree-loose-edges | treeLayout | — | Loose edges kept (load-bearing: keep the recursion terminating) | PROGRESS 289; tree-layout suite | Yes |

### Viewport / interaction / map

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 32 | fromOldSettings-accessor-assigned-not-called | viewport.js | — (Defect 8) | `scratch.offsetX = saved.offsetX` overwrites the accessor with a number; scratch reports a no-pan world box | GAPS 6120 | Yes |
| 33 | fitExtents-world-box-in-view-space | viewport.js (`fitExtents` via `fitWorldExtents`/`fitToExtentsOf`) | 15515 (controller call site) | Reads centre+span in view coords but is handed world coords: centre off by pan, span off by zoom; `capAtOne` hides two of three span cases | GAPS 6126, re-measured 9561 (three instances) | Yes — same defect, later re-derived as 3 call-site instances (dedup, Inconsistency 1) |
| 34 | mapTile-accumulateTranslate-fractional-misparse | mapTileCapture.js / mapFacade | `/[-\d]+/g` | Integer-only regex parses `10.5` as two numbers; fractional x consumed as y; mid-zoom exports place tiles wrong. `Math.floor` on draw pos is dead code | GAPS 4532; suite-map.mjs:1060 (⚠️) | Yes |
| 35 | leaflet-onRemove-registers-zoom-leak | leafletMapController.js (`mM`) | — (Defect 7) | `onRemove` binds `_zoom` again instead of unbinding; each map-mode cycle leaks a listener | GAPS 5833; **pinned in TWO files**: core-leaflet-map-controller.mjs:1283 + suite-map.mjs:1959 | Yes — no numeric line either side (dedup, Inconsistency 2) |
| 36 | mapNavigation-zoom-drops-callback | mapNavigation.js | — | An unrecognised `zoom` command drops the callback and registers nothing (`onMoveEnd` inside the in/out arm) | GAPS 27982; suite-map.mjs:800 (⚠️); core-map-navigation.mjs:883 | Yes — pan half was pinned first, zoom half added later |
| 37 | pan-empty-selection-orphan-listener | mapNavigation.js | — | `pan('selection')` on an empty selection registers a `moveend` listener later fired by an unrelated move | GAPS 27982; core-map-navigation.mjs:883 | Yes |
| 38 | panInsideBounds-undefined-bounds | mapNavigation.js | — | Non-empty selection with no coordinates passes `undefined` bounds | suite-map.mjs:976 (⚠️) | Yes |
| 39 | fitMapToBounds-null-points-replaced-by-number | map | — | A null point set is replaced by a zoom number; `.length` is undefined | suite-map.mjs:739 (⚠️ oddity) | Yes |
| 40 | leaflet-zoom-arbitration-module-level-flag | leafletInput.js (`hM`) | 19602/19636 | `hM` is module-level, so two maps share one zoom-arbitration flag | GAPS 12831 batch (pressWasValid section, map input) | Yes |
| 41 | updatePointerState-buttons-mask-not-read-on-move | pointerInput.js (`md`, 7032) | 7032 | `button` is `-1` on a move so the held button (and `down`) survives; a press released off-element keeps reporting `down:true` | GAPS 12831 batch; suite-input.mjs:558 | Yes |
| 42 | pointerInput-doubleclick-truthy-timestamp | pointerInput.js | — | `if (firstEventTime && …)`: a `timeStamp` of exactly 0 downgrades a double-click to two clicks | GAPS 1959 (§5) | Yes (unreachable in browsers) |

### Rendering / primitives / anchors

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 43 | renderLine/renderCustomShape-garbage-shadow-colour | primitiveRenderers.js | — | Shadow guarded on `shadowColour` alone but built from `colour && shadowColour`; a colourless shape emits `rgb(undefined,…)`. `renderArc`/`renderBezier` do it right | GAPS 1799 (§5); suite-rendering.mjs:3636/3862 | Yes |
| 44 | renderCustomShape-fades-stroke-not-fill | primitiveRenderers.js | — | Stroke built with layer opacity, fill without | GAPS 1861 (§5); suite-rendering.mjs:3689 | Yes |
| 45 | paintBackgroundColour-double-opacity-css | backgroundPaint.js (`wh`, 8145) | 8145 | CSS route folds opacity into the colour then re-applies it via `Ih`; 50 % renders at 25 %. Sibling `Mh` is correct | GAPS 1825 (§5); suite-rendering.mjs:1476 | Yes |
| 46 | resetDash-disabled-by-if(0) | rendering / dash (`Vf`, 7764) | 7764 | Complete dash-reset body wrapped in build-folded `if(0)`; a dashed draw leaks its pattern and round cap to the next draw | GAPS 1878 (§5); suite-rendering.mjs:268 | Yes |
| 47 | makeTriangleBuilder-inert-hiddenByGenerator | node-shape / triangle builder | — | Flag written on the primitive; every consumer reads it from `itemPrimitives`, so the arg is inert | GAPS 1814 (§5); suite-rendering.mjs:1757 | Yes |
| 48 | primitiveBounds-ignores-anchor-rotation | primitiveBounds.js | — | Bounds computed unrotated then only translated; a rotated primitive reports its unrotated box (wrong hit-test) | GAPS 1844 (§5) | Yes |
| 49 | transformSegmentByAnchor-translates-not-rotates | anchorTransforms.js (`Cd`, 7215) | 7215 | Segment transform only translates while point/rect transforms rotate | GAPS 1948 (§5), pinned 8623 | Yes |
| 50 | textureDimensionFor-undersized-past-4096 | textureAtlas.js | — | Past a 4096² texture the search returns 4096 (undersized) rather than failing | GAPS 1838 (§5) | Yes (unreachable) |
| 51 | bubble-measureText-measures-array | bubbleRendering.js (`Nw` 18494), itemGenerator.js (`cM` 18955), buildBubbleDescriptor (`qM` 22557) | 18494, 18955, 22557 | `lines.map(line => measureText(ctx, lines, …))` measures the whole comma-joined array; multi-line text over-measured. Occurs **twice independently** | GAPS 5815 (Defect 6), twin 7171; core-bubble-rendering.mjs:199/426; regression.mjs:1159 | Yes — one bug, three sites, three sections (dedup, Inconsistency 1) |
| 52 | emitBubble-bold-flag-lost-in-measurement | bubbleRendering.js | — | Callback param `t` shadows the style, so `!!t.fb` reads a string's `.fb`; bold bubbles measure non-bold. **Live disagreement between the two bubble paths** | GAPS 7171; core-bubble-rendering.mjs:395 | Yes (a compounded corruption on top of #51) |
| 53 | describeDonut-last-segment-index-vs-count | bubbleRendering.js | — | Last-segment test compares an array **index** against the count of **positive** values; overlap lands on the wrong segment | core-bubble-rendering.mjs:610; regression.mjs:860 | Yes |
| 54 | describeBubbleGlyphs-placeholder-not-advanced | glyphWidgets | — | A placeholder glyph is skipped without advancing the cursor; the row closes up | tests/core-glyph-widgets.mjs:846 | Yes |
| 55 | primitiveBounds-textX-greeking-dead-assign | rendering (renderText) | — | `textX` decremented then never read in the greeking branch | GAPS 1855 (§5) | Yes |

### Links / geometry

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 56 | shapesExitFraction-stale-fraction | linkClipping.js / linkEndpoints.js | — (fifth defect) | `fraction` declared outside the loop, assigned only conditionally; `if(fraction)` re-reads the previous iteration's value, attributing one shape's result to another | GAPS 5053; core-link-geometry.mjs:296/299 | Yes |
| 57 | shrunk-fraction-zero-is-falsy | linkGeometry | — | A fraction of exactly 0 is falsy, so a tangent circle at the origin is dropped | core-link-geometry.mjs:296 | Yes |
| 58 | backOffForArrowhead-coincident-div-zero | linkEndpoints.js | — | Coincident ends divide by zero → NaN | core-link-geometry.mjs:646 | Yes |
| 59 | linkLabel-padding-divides-paddingScale | linkGeometry | — | Vertical padding divides `paddingScale`, not the computed padding | core-link-geometry.mjs:934 | Yes |
| 60 | toQuad-returns-array-as-is | geometry.js | — | A 4-element array is returned as-is, not copied | tests/core-geometry.mjs:260 | Yes |
| 61 | padding-parse-comma-string | geometry.js | — | `parseFloat('1,2')` → 1, so a comma string silently becomes uniform padding | tests/core-geometry.mjs:274 | Yes |
| 62 | link-collapse-midpoint-shifted-cubic | links | — | Midpoint shifted down one whole cubic; stays outside `[0,1]` | tests/suite-links.mjs:1567 | Yes |

### Metrics / tensor / graph analysis

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 63 | nodeMetrics-bodyRadius-includeLabels-as-tightness | nodeMetrics.js | **8890** **[verified: `bodyRadius: t => o(t, vg)`]** | Metrics bundle passes `includeLabels` into `nodeBodyRadius`'s `tightness`; boolean clamps to 0, so callers get the loosest radius (10 vs 8.2) | GAPS 8280; core-node-metrics.mjs:389 | Yes |
| 64 | tensor-getNextIndex-empty-view-walks-one | tensor.js | **2136** **[verified: start branch `t<0 ? this.offset : …` has no `lastIndex` check]** | A size-0 view still yields one index; `sum`/`dot` of an empty view are NaN not 0 | GAPS 8296; core-tensor.mjs:367 | Yes |
| 65 | dbscan-minCutoff-does-not-rescue-NaN | dbscan.js | test.js **4205/4206** **[verified: `r=p*(g/o), s=p*(g/i)`; total overlap → 0/0]** | Total node overlap makes the per-edge limit `p*(0/0)`=NaN regardless of `minCutoff`; every node becomes its own cluster (doc's remedy is false) | GAPS 12035; suite-graph-analysis.mjs:1784 | Yes (also a doc defect — see D5) |
| 66 | standaloneAnalysis-load-empty-throws | standaloneAnalysis.js | — | `load({})` throws because `toArray(undefined)`=`[undefined]`; `load({items:[]})` is the working empty load | GAPS 1984 (§5) + 12052 ("already carried as §5") | Yes (dedup, Inconsistency 3) |
| 67 | neighbours-direction-inconsistent-node-vs-link | neighbours.js | — | `'from'` means opposite things for a node seed vs a link seed | GAPS 1762 (§5) | Yes |
| 68 | neighbours-link-seed-not-self-reported | neighbours.js | — | A link seed reaches its endpoints but never adds itself to `links` | GAPS 1773 (§5); GAPS 6516 | Yes |
| 69 | neighbourLinks-no-selflink-dedup | neighbours.js | — | Dedups ordinary links but not self-links when an id is passed twice | GAPS 1995 (§5) | Yes |
| 70 | betweenness-normalisation-inconsistent | betweenness.js | test.js 5910/5916/5923 | Only the `unnormalized` branch applies the undirected halving; `chart`/`component` divide the raw score | GAPS ~9620 (analysis batch) | Yes |
| 71 | adjacencyGraph-selfLoops-undirected-inert | adjacencyGraph.js | — | `selfLoops` inert for undirected graphs; the loop's slot survives compaction, leaving the graph self-inconsistent | GAPS 9822; §5 adjacencyGraph note | Yes |
| 72 | eigenCentrality-unseeded-not-reproducible | eigenCentrality.js | — | Power iteration seeds from unseeded `Math.random()`; scores vary run to run | GAPS §5 (1996 block) | Yes (limitation) |
| 73 | coreUtils-deepEqual-one-sided-keys | coreUtils.js | — | For plain objects only the right operand's keys are compared, so extra left keys still compare equal | GAPS §5 (1996 block) | Yes |
| 74 | groupTree-empty-path-vacuous | groupTree.js | test.js 8269 | `hasPath([])` is vacuously true and `get([])` returns `undefined` | GAPS ~9640 (analysis batch) | Yes |

### Runner / async / component / API

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 75 | runner-cancel-from-progress-lost | layoutRunner.js | **5636** **[verified: `cancel(){ this.timeid>=0 && clearTimeout(this.timeid) }` with `nextStep`/`work` after]** | `cancel()` from inside the progress callback is silently lost — `timeid` is `-1` or spent when `onBatch` fires | GAPS 11367 (register #15); core-layout-drivers.mjs | Yes — the only explicitly numbered register entry |
| 76 | adaptiveProxy-null-vs-undefined-guards | adaptiveLayout.js | — | `progress()` guards `=== null`; `initialize`/`run` guard `=== undefined`; no single "no layout" value is safe for all three | GAPS 10867 | Yes |
| 77 | instantiateComponent-swallows-build-error | componentBuilder.js (`rL`, 28708) | 28708 | Catch defeats the WebGL→canvas fallback except when no callback; `force-webgl` loses the real cause | GAPS 1780 (§5); suite-layout-infra | Yes |
| 78 | componentBuilder-rtl-probe-canvas-leaks | componentBuilder.js | — | The RTL probe canvas is never removed; each RTL canvas leaks a hidden node | tests/component-builder.mjs:487 | Yes |
| 79 | createOne-hangs-on-non-thenable-options | component (`_S`) | — | `"then" in t && t.then(…)`; a non-thenable `options()` never resolves | GAPS 1919 (§5); suite-layout-infra.mjs:5061 | Yes |
| 80 | normaliseDefinition-throws-id-undefined | component (`KS`) | — | Detached element → `KS()` with no arg, message says id `"undefined"` though `i` is in scope (cosmetic) | GAPS 1912 (§5); suite-layout-infra.mjs:4983 | Yes |
| 81 | setSize-validates-numbers-only-on-chart-path | component (`sL`, 28728) | 28728 | `Math.round(NaN)` passes the first guard; chart path throws, element-only path writes `"NaNpx"` | GAPS 1867 (§5) | Yes |
| 82 | fullScreenCapable-no-standard-api | component (`fL`, 28765) | 28765 | Tests only webkit/moz; a standard-only browser reports "not capable" though toggle would work | GAPS 1926 (§5) | Yes |
| 83 | getAggregateInfo-bare-map-leaks-index | chartApi / export API | — | Array branch is a bare `.map(fn)`, so the callee also receives the index and array | GAPS 8003; chart-wiring.mjs:391 | Yes |
| 84 | exportImage-mutates-caller-options | chartApi / export API | — | Lowercases `type` in place and deletes `doc` on the caller's options; reuse loses `doc` on the second export | GAPS 8005; chart-wiring.mjs:451 | Yes |

### Combos

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 85 | comboTransfer-shallowest-first-emptiness-sort | comboTransfer.js | — (Defect 2) | `sort((t,e)=>R(t)-R(e))` shallowest-first makes the `childAlreadyEmpty` clause dead; a nested branch collapses one level per operation | GAPS 4165; suite-combos + GAPS 23399 (other side) | Yes |
| 86 | comboTransfer-accumulator-vocabulary-mismatch | comboTransfer.js vs comboPendingChanges.js | — | Calls eleven accumulator methods the changes object lacks; wiring gap pinned, tested against a hand-written double only | GAPS 23334 | Yes |
| 87 | combo-bulk-add-duplicate-added-twice | chart items / combos | — | Bulk path builds the lookup once, so a duplicate within the additions is added twice | tests/suite-combos.mjs:584 | Yes |
| 88 | itemGenerator-corner-radius-NaN | itemGenerator.js (`ge(p, t=>p*o)`) | 19044/19098/19222 | The corner-radius transform ignores its element and multiplies the whole 4-tuple, producing NaN radii | GAPS 23571; itemGenerator mutation fragment | Yes — same lines reused as a mutant-equivalence proof (Inconsistency 7) |

### PDF / SVG / WebGL export

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 89 | pdfLinearGradient-asymmetric-clamps | pdfShapes.js | — (Fourth defect) | Offset-0 stop read **before** the in-place sort, offset-1 **after**; the low clamp takes the caller's first stop not its lowest | GAPS 4595; suite-export.mjs:1584 (⚠️); reachability 18663 | Yes — multiple sections, all consistent |
| 90 | preparePdfDocument-guard-precedence | pdfExportPlugin.js | — | Fragile guard: a supplied doc with no global `PDFDocument` dereferences undefined | suite-export.mjs:2313 (⚠️) | Yes |
| 91 | commitBackground-leaves-target-on-old-canvas | export (transparency group) | — | Replaces the backdrop but leaves the draw target on the old canvas; a primitive drawn after commit is lost | suite-export.mjs:2624 (⚠️) | Yes |
| 92 | webgl-composite-no-sampler-uniform | webglAtlasLayers / renderer | — | No sampler uniform assigned; relies on texture unit 0 default | suite-webgl.mjs:1904 | Yes |
| 93 | packTriangle-no-anchor-guard-NaN | webglPrimitiveWriters | — | No `anchorSlot > -1` guard; an un-anchored primitive stores a NaN anchor offset | suite-webgl.mjs:3591 | Yes |
| 94 | updateTextures-clears-dirty-unconditionally | webglAtlasLayers | — | Dirty set cleared unconditionally; an image changed during upload is missed | suite-webgl.mjs:8322 | Yes |

### Draggers / property bags / misc

| # | Name | Module | Artifact line(s) | Behaviour | Pinned at | Consistent? |
|---|------|--------|------------------|-----------|-----------|-------------|
| 95 | createLinkDragger-legacy-prechange-before-veto | dragInteraction / draggers | — | Legacy `prechange` fires before the veto; `dragcomplete` fires unconditionally | tests/core-drag-gestures.mjs:508/524 | Yes |
| 96 | resize-dragMove-no-ended-guard | draggers | — | `dragMove` has no `ended` guard, so a second end is a no-op differently from siblings; also never assigns `lastProps` | suite-draggers.mjs:4029/4103 | Yes |
| 97 | combo-resize-negative-extent | draggers | — | A combo keeps a negative extent (the `Math.abs` clamp is skipped) | suite-draggers.mjs:3918 | Yes |
| 98 | createDragger-create-link-unreachable | dragInteraction | — | The create-link branch is unreachable (`chooseDraggerKind` never returns it) | suite-draggers.mjs:3629 | Yes |
| 99 | DefaultIdMapping-emptyMap-identity-inverse | propertyBags.js | — | Empty forward map, identity backward map (the inverse returns its argument) | tests/core-property-bags.mjs:78 | Yes |
| 100 | property-bag-cached-factory-undefined-reruns | propertyBags.js | — | The cache re-runs on every access when the factory returns `undefined` | tests/core-property-bags.mjs:599 | Yes |
| 101 | promiseCallbackApi-positional-not-error-first | promiseCallbackApi.js | — | The callback path forwards resolved values positionally, not error-first; only `create` uses `(error, result)` | GAPS §5 (1996 block) | Yes |
| 102 | layoutDispatcher-deletes-unsupported-options | layoutDispatcher.js | — | Unsupported options (`fixed`, `consistent`) are deleted from the caller's object, not ignored | GAPS §5 (1996 block) | Yes |

### Documentation-comment defects (code faithful; comment corrected, code unchanged)

| # | Name | Module | Artifact line(s) | What the comment got wrong | Pinned at | Consistent? |
|---|------|--------|------------------|----------------------------|-----------|-------------|
| D1 | rotation-by-plus-angle | anchorTransforms.js | — | Comment said rotation by `−angle`; a transposed matrix makes it `+angle` | GAPS 8570 | Yes |
| D2 | rampAt-degenerate-returns-0 | colour ramp / detailForScale | — | Comment claimed a degenerate range returns 1; it returns 0 (a steep finite ramp) | GAPS 8784 | Yes |
| D3 | edge-toString-not-distinct | analysisGraph.js | — | Comment said `toString()` is "enough to keep it distinct"; two plain objects collide on `[object Object]` | GAPS 8217 | Yes |
| D4 | deepMerge-class-instances-not-whole | deepMerge.js | — | Comment said class instances are taken whole; ordinary ones are recursed into and lose their prototype | GAPS 8287 | Yes |
| D5 | DATE_TOKEN_PATTERN-doc | dateFormat.js | — | Comment said unmatched text is copied verbatim and alternatives are order-sensitive; there is no escape syntax and order only matters for `yyyy|yy` | GAPS 9978/9997 | Yes |

---

## Inconsistencies and things to re-check

The whole point of this cross-read. Nine items, each with enough detail to act on.

### 1. The same defect recorded under different names / re-derived in later batches (dedup)

- **`measureText`-measures-the-array (#51).** Recorded as **"Defect 6"** at GAPS 5815 for `Nw`(18494)
  and `cM`(18955); recorded **again** as **"the same defect in both twins"** at GAPS 7171 for
  `qM`/`buildBubbleDescriptor`(22557); referenced again at GAPS 25639/25872; and pinned independently
  in `core-bubble-rendering.mjs` (2 sites), `regression.mjs`, and `node-widgets.mjs`. This is **one
  underlying bug across three functions**, but a reader counting "DEFECT" headers would count it two
  or three times. Treat as one defect with three sites.
- **`fitExtents` world-box-in-view-space (#33).** Recorded as **"Defect 9"** at GAPS 6126, then
  **re-derived and re-measured** as "The three transcribed defects, all measured" at GAPS 9561, which
  splits it into three call-site *instances* (centre / span / `fitToExtentsOf`). Same root defect,
  presented once as one and once as three. Action: read them as one defect with three observable
  symptoms, not four defects.

### 2. Same defect pinned in two files, no numeric artifact line either side

The **Leaflet `onRemove` zoom-listener leak (#35)** is pinned in **both**
`tests/core-leaflet-map-controller.mjs:1283` and `tests/suite-map.mjs:1959`. Neither pin cites a
numeric artifact line — both describe the mechanism ("registers instead of removing") in prose. The
descriptions agree, so this is consistent, but it is the kind of double-pin that could drift if one
file were edited: worth giving both a shared artifact-line citation when someone next touches them.

### 3. Explicitly-acknowledged duplicate: `standaloneAnalysis.load({})` (#66)

Recorded in the **§5 standing catalogue (GAPS 1984)** and again as a **"PRESERVED LATENT DEFECT"
(GAPS 12052)** — the second occurrence says outright "Already carried as GAPS.md §5". Harmless (it is
labelled), but it is a genuine duplicate row that inflates any raw "DEFECT"-header count. Several §5
entries (`neighbourLinks` self-link, `pack` in-place merge, `transformSegmentByAnchor`) are similarly
re-pinned in later batch sections.

### 4. A module labelled "faithful/confirmed" in one place and "DEFECT" in another — the highest-value class

Two sites carry a **suite comment that labels the behaviour a code `DEFECT`, while the log's own
verdict is that the CODE IS FAITHFUL and the DOC COMMENT is the actual defect**:

- **`inputWiring.js` `pressWasValid`** — `tests/*` label it a defect; GAPS 12831 concludes the
  transcription is correct (artifact `Ox`/`bx` at 14526/14320/14538) and "the defect is in the
  reconstructed doc comment … the suite's own `DEFECT` label … mis-scopes it to the code."
- **`timebarPointer.js` `bindTimeBarInput`** click gate — same shape, second independent place
  (artifact `lk`/`UE`/`NE` at 25082/24966/25102). GAPS 12445: "the CODE IS FAITHFUL, so the DOC
  COMMENT is the defect", and again notes the suite's `DEFECT` label mis-scopes it.

**Action:** these two should be re-classified in the suites from "code defect" to "doc-comment defect
+ faithful code". A future maintainer who trusts the `DEFECT` label could "fix" faithful code and
change user-visible right-click behaviour. This is the mis-labelling most likely to cause a wrong
repair. (Related: `graphvizs.callbacks()` at GAPS 1898 matches the `X(t,[])` corruption fingerprint
but is confirmed **correct** — a fingerprint false positive; and `renderArc` is asserted **correct**
right next to the `renderLine` defect at suite-rendering.mjs:4307, where a "defect" grep lands on a
correct-behaviour assertion.)

### 5. A retracted cross-file pin with a stale contradictory header — re-check

**`subItemIds.js` / the `UNKNOWN` object.** This was once pinned in **two** suites as "shared object,
pinned as found by identity". It has since been **reversed in both** — artifact **9116**
**[verified: `… : {subId: undefined, type: undefined}`, a fresh literal each call]** shows the port
had wrongly hoisted a shared `const`, so the aliasing was a **port error**, now repaired, and both
suites now assert `notStrictEqual` (fresh object per call). **But** `tests/core-sub-item-ids.mjs`'s
**header (lines ~31–34) still describes the old removed pin** ("`UNKNOWN` is a shared frozen-by-
convention object … asserted by identity"), directly contradicting its own body (~461–480). Action:
update that header — it is a stale doc-comment defect *in the test file itself*, and it is the record
most likely to mislead someone into thinking a preserved defect exists where the code was in fact
repaired. Both files agree on artifact 9116, so the resolution is not in doubt.

### 6. Artifact citations that do not land exactly on the cited line (spot-checked)

I spot-checked eight of the highest-impact citations against `test.js` directly:

| Defect | Cited | Actual | Verdict |
|--------|-------|--------|---------|
| bidi `splitIntoParagraphs` (#10) | 978 | 978 (`function Yo`) | exact ✓ |
| nodeMetrics `bodyRadius` (#63) | 8890 | 8890 (`bodyRadius: t => o(t, vg)`) | exact ✓ |
| tensor `getNextIndex` (#64) | 2136 | 2136 (start branch, no bound check) | exact ✓ |
| dbscan `minCutoff` (#65) | 4205/4206 | limits at ~4204 (`r=p*(g/o)`) | ~1 line, structure present ✓ |
| layoutRunner cancel (#75) | 5636 | 5634 `cancel()`, guard at 5635 | ~1–2 lines ✓ |
| subItemIds fresh literal (#5 IN) | 9116 | 9116 exact | exact ✓ |
| **dateFormat month clamp (#13)** | **24324** | function `AE` head; the **clamp is at ~24337–24345** | **points at the function, not the defect statement** |
| **`addRectangle` non-terminating (#20)** | **3818** | fn head 3817; the `for(;r<=u;)` loop is at **3821** | **off by ~3 lines** |

None of the eight is *wrong* — every cited region contains the described code — but the last two point
at the enclosing function rather than the exact statement. Low severity (the behaviour reproduces as
claimed in every case), but if line numbers are used for automated pinning, #13 and #20 would need the
precise statement line.

### 7. Same artifact lines cited for two different framings

Artifact **19044/19098/19222** are cited both as the **itemGenerator corner-radius NaN defect (#88)**
("pinned as found", GAPS 23571) and, in the itemGenerator mutation fragment, as the **justification
that a rect-radii mutant is *equivalent*** (`ig75`, GAPS 24905). Same lines, one framing "this is a
preserved defect", the other "this mutant is unkillable *because of* that defect". Not a
contradiction — they are two consequences of one fact — but a reader searching for 19044 will find it
described two ways and should read both together.

### 8. Items labelled "DEFECT" in the suites that are actually fixes or correct behaviour

Grepping the suites for `DEFECT` also lands on assertions that pin **fixed** or **correct** behaviour,
which would inflate a naive count and could mislead:

- `tests/callback-adapter.mjs:220` — "THE DEFECT THAT SETTLED THE DUPLICATE": pins the **correct**
  once-only callback; the defect belonged to the **deleted** `promiseCallbackApi.js` twin.
- `tests/regression.mjs:1240` — "DEFECT FIXED": pins a **repaired** corruption, not a preserved defect.
- `tests/suite-layout-infra.mjs:2014/2381/3540` — "CORRUPTION FIX": assert **fixed** behaviour.
- `tests/suite-rendering.mjs:4307` — asserts `renderArc` is the **correct** sibling of #43.
- `tests/core-date-format.mjs:335` — a single "DEFECT"-headed block that mixes the pinned defect (#14)
  with assertions that the calendar/numeric paths are **correct**.

Action: none behaviourally, but any tool that counts "DEFECT" markers must exclude these.

### 9. The count itself is inconsistent across the project's own records

The brief says "roughly forty"; `PROGRESS.md:295` says "~68 preserved defects"; `PROGRESS.md:352` says
"roughly seventy previously-unrecorded defects and doc/code mismatches". These are not the same
population: the higher numbers include every pinned quirk, dead-code note, degenerate-arithmetic edge,
and doc mismatch, while ~40 counts the substantive behavioural bugs. This register lands at **44
distinct entries** by treating the four `estimateDimensions`/`arrange` NaN cases as one grouped row
(#21) and the three `fitExtents` symptoms as one (#33), and by separating the 5 pure doc defects. The
number you get depends entirely on that grouping — which is exactly the risk the brief anticipated, so
it is called out rather than resolved to a single figure.

---

## A note on the one thing worth re-checking as a possible missed port error

Everything above reproduces in `test.js` as an artifact defect (the batch sections repeatedly state
"No port errors found in this suite" after checking each against the artifact, and my eight spot-checks
all confirmed the cited code exists as described). I did **not** find a preserved "defect" that is
actually a live port error hiding in plain sight. The closest candidates, flagged as **worth
re-checking** rather than asserted:

- **The two mis-scoped `DEFECT` labels (Inconsistency 4).** These are the inverse of a missed port
  error — the code is faithful and the *label* is wrong — but they are the highest-risk records
  because acting on the label would *introduce* a divergence from the artifact. Re-check first.
- **`arrange`'s empty-selection `[]` second argument** (GAPS ~12010): the surrounding call was
  corrupted in two of three positions and repaired; the third position (`[]` vs the sibling's `{}`)
  was "left as found" but "has no better evidence than the others". This sits on a **repaired** line,
  so it is the one observable that came from reconstruction rather than the artifact — worth a look,
  though the log already flags it explicitly.

No confident claim of a further missed port error. The reconstruction's own discipline — every second-
wave finding carries an artifact line and snippet — is what makes the register auditable, and it held
up under spot-check.

---

## Method

**Searches run** (via `grep`, since `rg`/ripgrep is not installed on this machine):

- `grep -c -i` on `GAPS.md` for: `defect` (191), `pinned as found` (8), `faithful to the artifact`
  (5), `as found` (98), `the artifact's own` (26), `transcribed` (119), `preserved` (97),
  `artifact line` (24).
- `grep -n "DEFECT" GAPS.md` (22 caps headers) and `grep -n -iE "^#{2,4}.*defect" GAPS.md` (~40 section
  headers, including "Defect 6/7/8/9/DEFECT 10", "register #15", "first…fifth defect-in-the-original").
- `grep -rln -iE "DEFECT|⚠|transcribed|pinned|as found|FAITHFUL"` across `tests/` (110 files, 390
  marker lines).
- `PROGRESS.md`: read the "Ten port errors" section (lines ~181–300) and the numbered "Defects found
  in the original" list (lines ~1354–1470).
- Two `context-gatherer` sub-agents did the exhaustive pass: one over `GAPS.md`'s batch sections, one
  over every `tests/*.mjs` pin, each returning file:line and artifact-line citations.

**Artifact lines spot-checked directly against `test.js`** (8, listed in Inconsistency 6):
978 (bidi `Yo` — exact), 2136 (tensor `getNextIndex` — exact), 4205/4206 (dbscan limits — ~1 line),
5634–5636 (layoutRunner `cancel`/`nextStep` — ~1–2 lines), 8890 (nodeMetrics `bodyRadius` — exact),
9116 (subItemIds fresh literal — exact), 24337–24345 (dateFormat month clamp — cited 24324, ~13 lines
below the citation), 3817–3827 (`addRectangle` loop — cited 3818, loop at 3821). Also read artifact
464–465 (`createSeededRandom` — confirmed no truncation, corroborating the tenth *port error*, not a
preserved defect). All checked code was present as described; the two imprecise citations (#13, #20)
point at the enclosing function rather than the exact statement.

**Not verified:** the remaining ~36 citations were not individually opened against `test.js`, per the
brief's instruction to spot-check the highest-impact five or six rather than all forty.

---

## Appendix — the ten REPAIRED port errors (kept separate; do NOT confuse with preserved defects)

From `PROGRESS.md` "Ten port errors were found and fixed". These diverged from the artifact and were
**corrected**, so they must not appear in the preserved-defect register:

1. `shadowHitTest.js` — stepped by the recursion counter instead of literal `1` (artifact 14670).
2. `subItemIds.js` — returned a shared object instead of a fresh literal (artifact 9116) — see
   Inconsistency 5.
3. `textureAtlas.js` — image bank index started at 0 instead of 4 (**reversed** — the literal text
   was right).
4. `webglShaders.js` — omitted `bindBuffer` in both shaders (artifact 27376/27469).
5. `overlayManager.js` — dropped the overview auto-scroll accumulator (artifact 17430–17513).
6. `leafletInput.js` — put map-mode `pointermove` behind the zoom gate (artifact 19654–19656).
7. `color.js` — loose `rgb()`/`rgba()` patterns instead of the strict artifact set (artifact 655).
8. `coreUtils.createSeededRandom` — **added** `Math.floor` the artifact lacks (artifact 465,
   **[verified: line 464 `n*(e%i)-r*(e/i)` has no truncation]**) — **reversed**.
9. `itemStyleRendering.makeRectangleDescriptor` — inlined the clamp instead of calling `ge`/`mapNonZero`
   (artifact 20588/412).
10. `chartApi.js` — built the `caches` bag with one member where `destroy` calls six (artifact
    23634–23640) — the most consequential by user-visible effect.
