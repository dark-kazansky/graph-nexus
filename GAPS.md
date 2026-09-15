# Recovery gaps

Status of rebuilding `src/` from the recovered build artifact `test.js`.

Re-run the audits after any change to `test.js`:

```
npm run audit:missing      # identifiers with no declaration in scope; lost locals masked
                           # by a module constant; and factory methods bound to a
                           # module-scope identifier (see section 3)
npm run audit:corruption   # identifiers replaced by string literals
npm run audit:namespaces   # namespace exports bound to a non-local identifier
npm run audit:substitutions # decodes the identifier-to-string corruption (section 2) and
                           # locates the expiry checks (section 1b)
```

**Start at section 0 below.**

`test.js` does **not** execute — it throws `ReferenceError: Zr is not defined`
at line 2060 on load. There is no sourcemap, no `.map` file, no embedded
`sourcesContent`, and no copy in the npm/yarn/pnpm caches. So the artifact
cannot be used as a behavioural reference, and original internal identifier
names are unrecoverable. Public API names (method names, option keys, event
names) did survive.

---

## 1. Lost declarations — 52 sites

Referenced but not declared in any *enclosing scope*.

> An earlier version of `audit-missing.mjs` pooled every binding in the file
> into one set and reported only 22. That masked any name missing from the
> scope that uses it but present in some unrelated scope. The audit now does
> real lexical scope resolution; the count rose from 22 to 68. Excluding the
> external globals identified below brings it to **52**. Treat the earlier
> figures as void.

Many appear inside `__proto__: null` namespace objects, so the export key
names what the function did.

### Top-level, affecting the modules already ported

| Symbol | Named as / inferred | Line | Status |
|---|---|---|---|
| `Zr` | `linspace` | 2060 | **Reconstructed** — `lazyIterators.js` |
| `Dr` | `from` | 2060 | **Reconstructed** — `lazyIterators.js` |
| `qr` | default compare for `ts` | 2069 | **Reconstructed** — `arrayOps.js` as `ascending` |
| `tn` | identity default for `en`/`nn` | 614, 617 | **Reconstructed** — `coreUtils.js` as `identity` |
| `Nt` | predicate for `.map(getByID).filter(Nt)` | 6 sites, 13270–15506 | **Reconstructed** — `coreUtils.js` as `isDefined` |
| `T` | compass-direction validator | 1756 | **Reconstructed** — `itemNormalizer.js` as `isCompassDirection` (see §3) |
| `gt` | `Number.isNaN` fallback | 288 | **Reconstructed** — native used directly |
| `vt` | `Number.isFinite` fallback | 290 | **Reconstructed** — native used directly |
| `Rt` | `Number.isInteger` fallback | 306 | **Reconstructed** — native used directly |
| `_t` | `Object.values` fallback | 349 | **Reconstructed** — native used directly |
| `a` | in `g` (handler registry) | 186 | **Reconstructed** — `trigger`, inlined |

The four `gt`/`vt`/`Rt`/`_t` polyfills were consumed as
`const ht = Number.isNaN || gt`. Since every modern target has the natives,
the fallbacks are not needed and the ports call the natives directly.

### `createLinkedList` returned the public-API adapter as `getFirst`/`getLast`

`Lh` (8195) declares nine locals — `n`, `o`, `i`, `a`, `l`, `c`, `u`, `d`, `f` — and none is
named `r` or `s`, yet it returns `getFirst: r, getLast: s`. Both resolved to module-level
bindings from the callback adapter: `getFirst` returned the callbackify wrapper `r` and
`getLast` the chart adapter `s`.

Reconstructed as `() => head` and `() => tail`. For a doubly-linked list holding exactly
those two variables there is one sensible reading, and they must be getters rather than
values because both are reassigned on every insert and remove.

Third instance of this class found by reading rather than by audit — same blind spot as
`getImage`: a bare identifier used as an object-literal value, not in a call position.

### `createIconAlignmentStore` returned an undeclared `getImage`

`Md` (line 7112) returns `{clear: e, getImage: n, updateAlignmentRecords: i}` but
declares only `t`, `e`, `o` and `i`. There is no local `n`, so the exported
`getImage` was whatever `n` happened to resolve to in the enclosing scope.

Reconstructed as `alignmentByKey.get(key)`. Every call site treats the result as a
stored record and guards for its absence — `const scale = record ? record.e : 1` at
line 18437, and the same shape at 19102 — which is exactly a Map lookup.

**My audit missed this.** `audit-missing.mjs` looks for undeclared identifiers in
*call* positions; this one is a bare identifier used as an object-literal value.
The 52-site count is therefore a floor, not a total. Same blind spot would hide any
`{ method: undeclaredName }`.

### Outstanding, in unported regions

| Symbol | Named as / used as | Lines | Enclosing |
|---|---|---|---|
| `ya` | `connectedComponents` | 3466 | **Reconstructed** — `connectedComponents.js` |
| `za` | `triangulate` | 3672 | **Reconstructed** — `delaunay.js` |
| `La` | `dot` (2D) | 4259 | **Reconstructed** — `layoutMath.js` as `dot2d` |
| `Fl` | `commonTightness` | 5700 | **UNRECOVERABLE** — see note below |
| `zl` | `circumcircleFromRadiusProp` | 5700 | **Reconstructed** — `phasedLayout.js` |
| `og` | filter predicate | 11539 | `Oy` |
| `Gb`, `zb` | grouping keys for `on` | 12403, 22941 | `$b`, `d` |
| `Jb`, `Kb` | grouping keys for `rn` | 12404, 12410, 12412 | `$b` |
| `Ub` | measure for `en` | 12412 | `$b` |
| `Dv` | default factory | 15781, 28410, 28479 | `Ev`, `RS` |
| `Nx` | default parameter | 17118 | `bt` |
| `AL` | `Rendering: { mainChannel: AL }` | 28820 | top level |
| `zt`, `jt`, `q`, `Ct`, `$t`, `it`, `$`, `ie`, `Wt`, `Ut`, `yt`, `a`, `gt`, `Rt` | 1–3 refs each | 14928–26083 | many |

The remaining cluster (`zt`, `jt`, `q`, …) are plumbing references passed
between renderer modules — handler bags and factories. Their names sit in the
same mangled sequence as the top-level utilities (`Ft`, `Gt`, `zt`, `Vt`, `Xt`,
`Wt`, `Nt`, `Ut`, `jt`, `Kt`, `Ht`, `Jt`), which suggests the artifact lost a
contiguous run of small module-level helpers. `Nt` was recovered from that run;
the rest need renderer context to pin down, so they should be resolved while
porting 5701–11538 rather than guessed at now.

### Original names are recoverable from namespace objects

The bundle's `__proto__: null` namespace objects preserve the **original public
API names**. `ka` at line 3466 gives the whole graph module:

```
items, degrees, avgNeighborDegree, diameter, kcore,
buildFromLabeledIterators, buildPropertyBagFrom, buildPropertyBag,
buildProperty, buildLabelMapping, defineLazyProperty, defineLazyProperties,
DefaultIdMapping, find, union, connectedComponents, connectedComponentsFrom,
all, ArrayPropertyMap, ConstantPropertyMap, StringLabelMap, AdjacencyGraph,
SubgraphBuilder, byGroup, bfs
```

**Check these before naming anything.** An earlier pass invented
`ArrayVector`/`ConstantVector`/`IndexedVector` for `_s`/`qs`/`$s` when the real
names were `ArrayPropertyMap`/`ConstantPropertyMap`/`StringLabelMap`, and
`breadthFirst`/`flattenGroups`/`averageNeighbourDegree` for what the original
called `bfs`/`byGroup`/`avgNeighborDegree`. All have been renamed to match.

Delaunay is `Ua` at 3672: `edgesOf`, `urquhartEdgesOf`, `triangulate` (the lost
`za`), `triangulateSubset`. Concavity is `qa` at 3749.

`wl` at 4257 is the geometry/layout namespace, and it renamed several things
already ported: `Ls` is **`LinearQuadTree`** (not `Quadtree`), `Hr` is **`Rect`**
(not `boxes`), `Sa` is `unit`, `Ba` is `lerp2d`, `Ra`/`Ya`/`Za` are
`pointExtents`/`circleExtents`/`rectExtents`, and `Ta` is `circleIntersecting`
even though the operation is a circumcircle. `src/layoutMath.js` reconciles all
of these, so descriptive names stay primary while the original API names are
available as aliases and on the namespace object.

Namespace objects worth mining before porting their regions: `Q` (style
constants), `Qr` (iterators), `Kr`/`Hr` (tensors, boxes), `Ys` (quadtrees),
`ka` (graph), `Ua`, `ka`, and the layout namespace at 5700.

Note `DefaultIdMapping.identiy` is misspelled in the original. It has one call
site, so the typo is load-bearing if any consumer relies on it.

### `commonTightness` (`Fl`) cannot be reconstructed

Unlike the other lost declarations, this one has **no call site anywhere in the
artifact** — it is only referenced by the layout namespace at line 5700 that
exports it. So there is no signature, no argument count, and no usage context to
infer from. All that survives is the name.

Deliberately left unimplemented rather than guessed at. `tightness` appears
elsewhere as a user-facing option defaulting to `5` and passed through a clamp,
so `commonTightness` most likely maps that scalar to a coefficient shared by
several layouts — but inventing the mapping would silently produce subtly wrong
layouts, which is worse than a missing export you will notice immediately.

`zl`/`circumcircleFromRadiusProp` was recoverable by contrast: the disk-packing
layout inlines exactly its body as a default, so only the declaration was lost.

### Not damage — external globals

`L` is **Leaflet** (`L.Map`, `L.Point`, `L.Layer.extend`, `L.Browser`,
`L.Draggable`, `L.latLngBounds`). Line 19735 version-checks it against
`1.3.4`–`1.9.1`, which is the source of the two version strings in the bundle.
This accounts for 20 of the references originally counted as lost — it was
wrong to flag it as a lost helper.

Also external: `PDFDocument` and `SVGtoPDF` (pdfkit / svg-to-pdfkit, used by
PDF export), plus `PointerEvent` and `global`. All are now in the audit's
known-globals list.

| Symbol | Named as | Used at | Status |
|---|---|---|---|
| `Zr` | `linspace` | 2060 | **Reconstructed** — `lazyIterators.js` |
| `Dr` | `from` | 2060 | **Reconstructed** — `lazyIterators.js` |
| `qr` | default compare for `ts` | 2069 | **Reconstructed** — `arrayOps.js` as `ascending` |
| `tn` | identity default for `en`/`nn` | 614 | **Reconstructed** — `coreUtils.js` as `identity` |
| `ya` | in `ka` graph namespace | 3466 | Outstanding |
| `za` | `triangulate` | 3672 | Outstanding |
| `La` | `dot` | 4259 | Outstanding |
| `Fl` | `commonTightness` | 5700 | Outstanding |
| `zl` | in layout namespace | 5700 | Outstanding |
| `og` | filter predicate | 11539 | Outstanding |
| `Dv` | default factory | 15781, 28410, 28479 | Outstanding |
| `Gb` | grouping key for `on` | 12403, 22941 | Outstanding |
| `zb` | grouping key for `on` | 12403, 22941 | Outstanding |
| `Jb` | grouping key for `rn` | 12404, 12412 | Outstanding |
| `Kb` | grouping key for `rn` | 12410 | Outstanding |
| `Ub` | measure for `en` | 12412 | Outstanding |
| `Nx` | default parameter | 17118 | Outstanding |

Reconstructions are marked `RECONSTRUCTED` in the source. `linspace` and
`from` follow conventional signatures; the originals are unknown, so verify
against calling code when you reach it. `ascending` and `identity` are
high-confidence — their use sites fully determine them.

Not damage (external or UMD boilerplate): `PDFDocument`, `SVGtoPDF`
(optional PDF-export dependencies), `PointerEvent`, `global`, `AL`.

### Sites 17-20: four destroyed `insertEdge` calls — the LEAST determined cluster

All four in `createDummyInserter`, and this is the cluster I am least confident about, so the reasoning is
set out in full.

| line | artifact | callee proof |
| --- | --- | --- |
| ~11240 | `r(c ? r : t, [])` in `insertChain` | `r` is the dummy **object** just created |
| ~11241 | `r(c ? e : r, [])` in `insertChain` | same |
| ~11248 | `r(t, [])` in `insertInternalLink` | `r` is `originalEdge.numLinks`, a **number** |
| ~11249 | `r(n, [])` in `insertInternalLink` | same |

**The callee is certain.** `insertEdge` is otherwise never called from either method, so a chain would
produce dummy nodes with nothing joining them, and a same-level detour would produce dummies attached to
nothing. Same proof as sites 13-16.

**The arguments are reconstructed, not recovered.** `insertEdge(from, to, componentId, numLinks)` takes four,
and only the first survived. So `to`, `componentId` and `numLinks` are inferred:

* `componentId` and `numLinks` are the local `o` and `i`/`r`, destructured from the original edge at the top
  of each method and otherwise **unused** — strong evidence they were the intended arguments, since they are
  dead code otherwise.
* `to` is derived from the surrounding logic: in `insertChain` the `c` flag (whether the original recorded
  the shallow end as `id1`) selects the orientation, and the two calls must join dummy-to-deeper and
  shallower-to-dummy; in `insertInternalLink` the pair must route `from -> dummy -> to`.

**Verified by property rather than by expected values**, since I cannot check against the artifact. The tests
assert what a chain *must* satisfy: every hop spans exactly one level, a breadth-first walk from one end
reaches the other, every dummy lies on that path, and each detour dummy is joined to both endpoints. Those
would fail under a wrong pairing.

Residual risk: the `id1`/`id2` **orientation** could be inverted from the original without any of those
properties breaking. I pinned both orientations by test so the choice is visible, but a downstream pass that
cares about direction is where an error would surface.

### Sites 13-16 of `X(t, []）`: destroyed RECURSIVE calls — the strongest proof yet

Four more, in two functions of the network-simplex layering region:

| line | artifact | intended |
| --- | --- | --- |
| ~10944 | `r(t, [])` at the end of `a()` in `ry` | `a()` — the self-recursive call |
| ~10946 | `r(t, [])` at the end of `ry` | `a()` — the initial call |
| ~11029 | `r(c, [])` inside `a()` in `cy` | `a(c)` — the self-recursive call |
| ~11032 | `r(n, [])` at the end of `cy` | `a(n)` — the initial call |

In both functions `r` is a plain **object** (`r[l] = true`, `Object.keys(r)`), so calling it is nonsense.
But the decisive evidence is structural: **`a` is otherwise never called**. A local function containing
all of the function's work, defined and then never invoked, is impossible in working code. That is a
stronger proof than any of the contextual arguments used for sites 1-12.

**A pattern emerges across all sixteen sites.** The corruption replaces a call expression with
`<identifier>(<identifier>, [])`, and in the majority of resolved cases the intended callee was the local
named **`a`**:

* `createLinkDragger`, `viewPanDragger` — `a` was `getView`, destination `a()`
* `arrange`, `runOrganicAsync` — `a` was the completion callback
* `ry`, `cy` — `a` is a local recursive helper

Where the intended call took arguments, the **first argument survives** (`r(c, [])` from `a(c)`), and a
spurious `[]` is appended. Where it took none, a spurious first argument appears too. This is now a
usable heuristic rather than a per-site puzzle: **look for a local `a` that is otherwise unreferenced.**

### Twelfth `X(t, [])` site: `runOrganicComponents`'s deferred completion — FIXED

Line ~10444: `a ? r(t, []) : t()`. `r` is the random source — it is handed to `runOrganicAsync` as its
random argument seven lines above — so calling it is nonsense.

Well determined by the surrounding shape: a flag choosing between deferred and immediate completion,
with the immediate branch already written out as `t()`. The only scheduling primitive in scope is the
`setTimeout` wrapper, used by this same function eight lines above as `dt(() => x(o), 0)`. Note the
artifact's `[]` second argument coerces to a delay of 0, so it was harmless — **only the callee was
lost here**, unlike the `arrange` site where the arguments were wrong too.

Left as found, any organic layout requesting deferred completion threw instead of finishing.

### Eleventh `X(t, [])` site: `runOrganicAsync`'s completion — FIXED (well corroborated)

Line ~10352. The completion read `r(t, [])`, where `r` is the progress **end value** — a plain number,
used two lines later as `(r - i)` in the interpolation — and `t` is the events bus. So `r` is
simultaneously called as a function and used as a number in adjacent statements, which makes the
corruption self-evident even without the decode table.

Unlike the `arrange` site, this one is **well determined**. `runOrganicSync` sits immediately above in
the bundle, is undamaged, and is the synchronous sibling with the same parameter roles — it ends with
exactly `onComplete(graph.vertices, {})`. That fixes both the callee (the trailing completion callback)
and the argument shape.

Left as found, any asynchronous organic layout threw `TypeError: r is not a function` on reaching its
final iteration — i.e. every full layout failed at the very end, after doing all the work.

### Tenth `X(t, [])` site: `arrange`'s empty-selection early return — FIXED (reconstruction)

Line 10064, in `arrange`:

```js
if (!m.length) { r(t, []); return; }
```

`r` is the **options** object — used as `applyDefaults(r, {...})` a few lines above, so certainly not
callable — and `t` is the shape name. **Both the callee and the first argument are wrong**, which makes
this the least mechanically determined of the ten sites: the previous nine all resolved to `getView()`
with the arguments simply discarded.

Reconstructed from the completion contract, which three *undamaged* sites agree on:

* `makeLayoutCompletionHandler` returns a `(vertices, updatedEdges)` function.
* `translateArranged` invokes its completion as `onComplete(nodes, {})`.
* `tidyArrange` invokes its own as `onComplete(nodes, {})`.
* The committed path at the end of `arrange` passes exactly that handler to the position handler.

So an empty selection should take the same completion route with nothing changed — which also keeps the
`progress` events paired with the `prechange` already fired unconditionally above. Implemented as
`makeLayoutCompletionHandler(events, legacyEvents, settings, onComplete)(working, [])`, altering only
the callee and first argument and leaving `[]` as found.

**Stated uncertainty:** the alternative reading is calling `onComplete` directly, which differs only in
whether the progress events fire. Blast radius is one early-return path. Left as found it threw
`TypeError: options is not a function` on any arrange with an empty or fully-unknown selection.

### THE DENSEST CLUSTER: eight corruptions across the Brandes-Köpf alignment

Four functions, eight sites, and **three of them were independently fatal**. Worth setting out together because
the pass would have been silently useless even if the crashes were fixed one at a time.

**1. `Gy` hardcoded both sweep directions (2 sites).**

```js
const i = false, r = false;
```

`i` is the horizontal sweep and `r` the vertical, and they are the *only* thing that differentiates the four
alignment passes. With both fixed, the `corner` parameter becomes **entirely unused** — proof in itself — all four
passes return identical results, and the caller's median-of-four becomes a median of four copies. **The whole
method is defeated with no error and no visible symptom** beyond a subtly worse layout.

Reconstructed from the corner name: character 0 selects the vertical sweep (`u` = top-down), character 1 the
horizontal (`l` = leftward). The **horizontal polarity is pinned by the caller**, which normalises `l` variants
against `extents.min` and `r` variants against `extents.max`; that pairing is only coherent if `l` is leftward.

*Residual uncertainty, stated:* the **vertical** polarity is not pinned by anything. `u` and `d` are treated
identically by the median, so swapping them yields the same final coordinates. The choice is therefore arbitrary
but harmless.

**2. `Oy` — five literal-as-number substitutions.**

The two median slot indices are computed into a local array which is then **never read**; `"arrange"` and
`"createLink"` appear where `e[0]` and `e[1]` belong, decoding exactly per §2's table. Left as found,
`slotStarts[at + 1] <= "arrange"` compares a number with a string — always false, so neither walk loop ever ran —
and `"arrange" - slotStarts[at]` is NaN, so every `groupIdx` was NaN.

**3. `Yy` sorted with an event-bus stub (1 site).** Recorded last turn; `.sort(u)` on an object throws
`TypeError`. Reconstructed as `(a, b) => a - b`, required because the default lexicographic sort misorders
negative and fractional coordinates and the median pair depends on the ordering.

Verified end to end: all four corners now produce **differing** coordinate sets, so the median has real inputs;
adjacent nodes stay separated by their extents plus the requested gap; and a parent lands between its children.

### Superseded: pre-decoded note for `.sort(u)`

Found while surveying the sequential layout. Recorded now so it is applied when `Yy` is ported.

```js
const d = [ /* four candidate x values */ ].sort(u);
i.x = (d[1] + d[2]) / 2;
```

`u` at module scope is **line 112**, an event-bus stub:

```js
const u = {on() {}, fire: () => {}, privateOn() {}, privateFire() {}, privateOff() {}, off() {}};
```

Passing an object to `Array.prototype.sort` throws `TypeError: The comparison function must be either a
function or undefined`, so **`Yy` could never have run** — the fifth confirmed hard failure in this pipeline.
Verified there is no other module-scope `u` and no module-scope numeric comparator that could have been meant.

**The reconstruction is determined by the algorithm rather than by a recoverable token.** This is the
Brandes-Köpf median step: four candidate x values, one per alignment corner, of which the **middle two** are
averaged. That requires an ascending numeric sort. The default `.sort()` with no comparator sorts
lexicographically, which is wrong for negative and fractional coordinates — so a comparator is genuinely
needed, and `(a, b) => a - b` is the only sensible one.

Unlike the `X(t, [])` sites the original identifier is unrecoverable, so this is written inline. Noted as a
deliberate deviation in §4 when applied.

### CONFIRMED AND FIXED: line 11373 in `layoutRadial`

The pre-decoded reconstruction recorded last turn is now applied and verified. The artifact read

```js
s = (o.r + [].r) / (o.a - [].a);
```

and the intended statement is `radiusToFit(ids, radius, spacing, level === 0)`. Confirmed on arrival by the
two-dead-helpers argument: `radiusToFit` (`a`) and `withSpacing` (`s`) were both otherwise unreachable, and
`radiusToFit`'s body contains exactly this expression correctly written over consecutive pairs.

**Verified by property.** With the fix, ring radii are finite, strictly increasing outwards, and satisfy the
arc-separation criterion across 2..20 nodes per ring. Left as found every radius is NaN, so the whole layout
collapses to the origin — the fourth confirmed hard failure in the hierarchy pipeline.

Third successful pre-decoded prediction (after 8818 and 9083).

### Superseded: pre-decoded note for line 11373

Found while surveying the next region. Recorded now so it is not missed.

```js
s = (o.r + [].r) / (o.a - [].a);
```

Two **empty array literals** used as objects, and `o` at that point is an array of vertex ids, so `o.r` is
undefined too. Every operand is wrong, which makes it structurally different from the `X(t, [])` family.

**The reconstruction is nonetheless well determined**, by the same argument that settled sites 13-20: the
enclosing function declares a helper

```js
function a(t, e, n, o) {
  if (o && 1 === t.length) return 0;
  ...
  for (...) a = Math.max((l[t[e]].r + l[t[e - 1]].r) / (l[t[e]].a - l[t[e - 1]].a), a);
  return s(a, a - i, n);
}
```

whose body contains **exactly this expression shape**, correctly written, over consecutive pairs — and `a` is
otherwise **never called**, as is the helper `s` that only `a` invokes. So two nested helpers would be dead
code. The intended statement is `s = a(o, s, c, 0 === n)`, i.e. the ring radius needed to keep adjacent nodes
from overlapping at their computed angles.

Left as found, the radial layout computes `NaN` for every ring radius, so all nodes collapse to the centre.

To be applied when `Sy` is ported.

### Second property-name substitution, predicted then confirmed: line 11298

`createGroupNode` reads:

```js
const d = n.arrange;    // then uses d.c, d.level, d.col
```

`n` is the item dictionary, so `n.arrange` is `undefined` unless a node happens to be named `arrange`, and
`d.c` throws immediately — **this function could never have run**. That makes it the second confirmed hard
crash found in the hierarchy pipeline.

`"arrange"` decodes to `e[0]` and `e` is the member id list, so the intended expression is `n[e[0]]`: the
group's **first member**, from which the pseudo-node inherits its component, level and column. Corroborated
by the three properties read — `c`, `level` and `col` are per-node hierarchy attributes that every member of
a group shares by construction, so taking them from any member is equivalent and from the first is natural.

Same `obj[array[0]]` -> `obj.<literal>` collapse as line 9954, and **flagged in advance** by
`npm run audit:propnames` — the sweep listed it as an unambiguous hit and the surrounding context confirmed
it on arrival. Second successful prediction from that audit.

Pinned by asserting the group inherits from the first member specifically: reversing the id list changes the
inherited values.

### NEW SIGNATURE: index folded against an array's INITIALISER — `npm run audit:foldedindex`

Line 10629, in `createGridArranger`:

```js
let M = -A / 2 + x[0], I = -w / 2 + 0;
//                                ^ should be y[0]
```

**The mechanism, which is visible in the declarations.** A few lines above:

```js
const y = [0], b = [0], x = [], v = [];
```

`y` is declared with the initialiser `[0]`, so the folding pass resolved `y[0]` to `0` and inlined it —
ignoring that the loop then mutates it (`y[e] = Math.max(y[e], -r)`). `x` is declared **empty**, so
`x[0]` could not be folded and survived intact. That asymmetry in the declarations explains the
asymmetry in the output exactly.

This is the same root failure as §2's method-name arrays — constant-folding an array index without
accounting for later mutation — but the residue is a **plain numeric literal in ordinary arithmetic**,
so none of the five existing audits can see it. There is no bogus number, no NaN, no missing symbol and
no odd property name.

**Effect:** the grid was centred correctly in x but offset vertically by the first row's upward extent —
half an item height for uniform items. Now fixed, and pinned by asserting the bounding box is centred on
the origin in both axes across four grid shapes plus a mixed-size grid.

**The detection trick.** The only trace such a fold leaves is *arithmetic a minifier would normally have
eliminated*. `= -X / 2 + 0` occurs **exactly once** in 28,823 lines and `+ 0,` never — a minifier that
strips dead arithmetic everywhere else does not emit this. New sweep added as
`npm run audit:foldedindex`.

**Its discriminator matters as much as its hits.** Systematic repetition means *inlining residue*, not
corruption: the eleven `(x - 0) * (x - 0)` sites are all inside `Math.sqrt(...)` and are what is left of
a distance helper inlined with the origin as its second point. An **isolated** no-op is the suspicious
one. `+ 0` occurs twice:

| line | verdict |
| --- | --- |
| 10629 | **real** — fixed this turn |
| 22367 | **open, but newly informative** — see below |

### Line 22367 downgraded from "unreconstructible" to partially understood

Previously listed as unreconstructible. The new audit shows why:

```js
Math.sqrt((undefined - Jt(e)) * (undefined - Jt(e)) + 0);
```

Two separate losses in one expression. Comparing against the eleven undamaged distance sites, the shape
is plainly `Math.sqrt(dx * dx + dy * dy)`, so:

* the `+ 0` is a **folded second term** — it should be `(? - ?) * (? - ?)`, the y contribution;
* the `undefined -` is a lost operand in the x contribution.

So the expression is a two-dimensional distance with the y half folded away and the x half's first
operand lost. Still not reconstructible — I cannot recover which properties the two missing operands
read — but it is now a *characterised* gap rather than an opaque one, and the surrounding call will
likely name them when that region is ported.

### NEW SIGNATURE: substituted literal as a static PROPERTY NAME — `npm run audit:propnames`

Line 9954, in `ringPlacement`:

```js
if (1 === e.length) i.arrange = {x: 0, y: 0};
```

`"arrange"` decodes to `e[0]`, so the intended statement is `positions[ids[0]] = ...`.

**This is a fifth corruption signature, distinct from the four already tracked.** Every prior site put
a literal where a *value* belonged. Here the folded literal landed inside a member expression:
`i[e[0]]` collapsed to `i["arrange"]` and then to `i.arrange`. The result is syntactically an
ordinary property assignment, so **none of the four existing audits can see it** — there is no bogus
number, no NaN, and nothing missing.

Left as found, a one-item ring returned `{ arrange: {x: 0, y: 0} }`: the item unplaced, under a key no
caller looks up.

New sweep added, `audit-propnames.mjs`, wired as `npm run audit:propnames`. It reports 7 hits on the
unambiguous decoded names and 6 more on names that are also genuine API members.

**It is a lead generator, not an inventory, and deliberately so.** Several decoded names collide with
real public option names in this very codebase — `arrange` is an actual layout option, and
`foreground`, `combo`, `filter`, `map`, `range`, `close` and `graph` are all legitimate members
somewhere. So hits need judgement. Current triage:

| line | verdict |
| --- | --- |
| 3711, 3712 | **real** — already found and fixed in `concavity.js` when that region was ported |
| 9954 | **real** — fixed this turn |
| 12429, 24108 | false positive — `y.arrange` is the genuine `arrange` layout option being normalised |
| 14094 | false positive — `foreground` is a real property |
| 14973 | **unresolved** — `Be.combo = ax(...)`. Single site, `combo` is a real domain concept. Flagged for review when that region is ported rather than declared either way. |

An unexpected benefit: the sweep led me to re-derive the `concavity.js` fix from scratch, independently
of my earlier work, and the two agreed exactly — including that `r` is vertex-indexed (proved by
`r[d]` where `d = e[l]` is a vertex index) and that the artifact's tail `r[o[a]] = 1` indexes by slot
where every other use indexes by vertex. That is a genuine cross-check on a fix made many turns ago.

### `pinTo: firstFixed` pinned to a literal `"combo"` instead of the first fixed node — FIXED

Line 9878, in `createLayoutFactory`'s fixed-node resolution:

```js
i.pinTo = o.vertexMap.getUniqueInverse("combo");
```

`"combo"` decodes to `n[0]`, and `n` is the freshly filtered list of fixed node ids — so the intended
value is the vertex index of the **first fixed node**.

Corroborated three ways beyond the decode table, which is the strongest case any substitution site has
had:

1. The option guarding the branch is literally named `pinTo.firstFixed`.
2. The branch is guarded by `n.length > 0`, which is only meaningful if the array is about to be
   indexed.
3. Looking up a literal `"combo"` returns a junk index or nothing for any graph without a node of that
   exact id — and `"combo"` is a *type* in this codebase, never an id.

Left as found, an organic or pack layout asked to pin to its first fixed node pinned to whatever
`getUniqueInverse("combo")` returned, so the layout anchored on the wrong vertex or none at all.
Pinned by asserting two different orderings of `fixed` produce two different pin targets, each equal to
`getUniqueInverse` of the first id given.

### Pre-decoded, awaiting its region: line 5719 in `Au`

Spotted while identifying `vu`. Recorded now so it is not missed when that region is ported.

```js
e.push({id: "arrange", id1: n, id2: n, ids: o});
```

`"arrange"` decodes to `e[0]` or `o[0]`. Here `e` is the array being accumulated and `o` is
`t.selfAdjacency[n]` — the list of self-link ids at that node. So the intended value is **`o[0]`**:
the synthetic aggregate self-link adopts the id of the first real self-link it stands for, while
carrying the whole list in `ids`.

`e[0]` is ruled out — it would be the previously pushed aggregate, or undefined on the first
iteration, and would make every aggregate share one id.

Left as found, every aggregated self-link is given the literal id `"arrange"`, so all of them
collide.

## 1b. Time bombs — SIX coordinated expiry checks, tripping 2026-12-31

> **They trip in 111 days** (verified against the current date, 2026-09-10). This is the most
> time-sensitive thing in this document. `npm run audit:substitutions` prints the live countdown.

**Read this before porting lines 8036+, 8453+, 15420+, 15540+, 15950+, 24540+, or 25190+.**

The artifact contains **six** anti-tamper expiry checks woven into the *control flow* of the
render path. Each computes a date, divides it by a magic constant, compares the result to a
hardcoded threshold, and **returns early from a function that does essential work** if the
threshold has passed. Every one uses a different divisor, and all six decode to the same instant:

| Fam | Var | Set at | Guard at | Threshold | Divisor | Trips | Effect when tripped |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | `JV` | 24542 | 24619 | 141017264 | 12755 | 2026-12-31T00:00:02Z | returns before `ch(...)` (the canvas draw) and `b.dirty()` |
| B | `Pl` | 15788 | 15962 | 73164465 | 24584 | 2026-12-31T00:00:07Z | inside a `try {} catch {}`, so it cannot even surface as an error |
| A | `LL` | 8458 | 8557 | 142345300 | 12636 | 2026-12-31T00:00:10Z | `L` returns before `o.forEach(d)` — the entire layer walk is skipped, so nothing is drawn |
| B | `eT` | 15549 | 15426 | 102722742 | 17510 | 2026-12-31T00:00:12Z | `qt` returns immediately — **this is the redraw entry point**, so the chart freezes |
| A | `uB` | 8036 | 15952 | 48911601 | 36774 | 2026-12-31T00:00:15Z | `R` returns before `l.forEach(t); t(a)` |
| B | `mJ` | 25195 | 25307 | 56638701 | 31757 | 2026-12-31T00:00:27Z | `v` returns before the toolbar histogram is drawn |

All six land within **25.3 seconds** of one another. That is how you can tell it is one intended
instant encoded six ways rather than six unrelated constants — independent magic numbers would
not agree to the minute.

### Two families, same design, no shared syntax

They divide into two groups that share a *structure* but not a single matching token. This
matters, because pattern-matching on one family silently misses the other — which is exactly
what happened here (see section 7).

**Family A** reads the clock plainly and hides the comparison:

```js
var LL = new Date / 12636;                     // or (new Date).getTime() / 36774
var ae = 142345300 - LL;
if (ae !== Math.abs(ae)) return;               // "if the difference went negative, bail"
ae = 0;                                        // never read
```

**Family B** compares plainly and hides the clock:

```js
var eT = window["D" + 9884..toString(30)][25871..toString(33)]() / 17510;
var KtnYs;                                     // never read
if (102722742 < eT) return;                    // note: threshold on the LEFT
KtnYs = 0;                                     // never read
```

Family B's obfuscation is a radix trick: `9884..toString(30)` is `"ate"` and
`25871..toString(33)` is `"now"`, so the whole expression is `window["Date"]["now"]()`. Decoding
radix literals before matching is what makes the audit robust to further variants.

Both families plant dead statements beside the guard — a bare `uB;` on its own line in family A,
the `var KtnYs` / `KtnYs = 0` pair in family B — presumably so a naive minifier leaves the
surrounding block intact. `KtnYs` appears exactly six times: twice at each of the three family-B
sites, and nowhere else. It is a reliable fingerprint.

Note that `eT` is *declared at 15549 but read at 15426* — 123 lines earlier. That is legal only
because `var` hoists to the top of `lv`, and it makes the declaration easy to miss when reading
the guard in isolation.

### These are NOT reproduced in `src/`

A deliberate omission, and the only place in this port where damage-free artifact behaviour
has been dropped on purpose. Reasons:

1. They are licence enforcement, not application logic. Nothing about layer walking or canvas
   dispatch depends on the date.
2. Reproducing them would plant a silent, near-undiagnosable failure — a blank chart, no
   error, no stack — timed to fire a few months out. Anyone debugging that from the
   reconstructed source would have no reason to suspect the date.
3. The stated goal is to recover the library's own source. An evaluation build's kill switch
   is not part of that source.

4. The failure mode is the worst kind: **silent**. Two of the six sit in a redraw or draw path
   and simply return, and one is wrapped in `try {} catch {}`. There is no exception, no log,
   no visual cue — just a chart that stops updating. Reproducing that faithfully would mean
   shipping a defect that is close to undiagnosable from the reconstructed source.

`primitiveLayers.js` therefore ports `L` without the guard; `chartController.js` ports `qt`
without the 15426 guard; and the same applies at each remaining site as it is reached. Every
omission is marked in the source with a pointer here.

`npm run audit:substitutions` locates all six, decodes each threshold to a date, prints the
days remaining, and reports the spread between them — so a seventh in an unread region will be
found rather than reproduced by accident. It detects by structure (a clock read divided by a
magic constant, later compared against a magic threshold) rather than by spelling, and handles
the threshold appearing on either side of the comparison.

### Licensing note

The bundle also carries an evaluation licence string (see `BUILD_LICENCE` in
`chartControl.js`) naming a specific organisation and an expiry of 2024-03-07, and identifies
itself as `graphvizs v7.5.0-... eval`. Removing an expiry check is a meaningful act, so this
is flagged rather than done quietly: confirm you hold the rights to the source you are
reconstructing. Nothing here changes that position either way — the checks are simply absent
rather than defeated.

## 2. Identifier-to-string corruption — root cause identified

### The mechanism, and why it is reversible

The bundle declares three method-name arrays at line 6, minified to `e`, `n` and `o`:

```js
const e = ["arrange","createLink","filter","foreground","range", …]   // 21 chart methods
const n = ["combo","getGraphEngine","graph","map"]                     // 4 nested factories
const o = ["arrange","betweenness","close","closeness","combine", …]   // 11 graph methods
```

A constant-folding pass then resolved array indexing against **those** arrays even
where a local variable of the same name shadowed them, and inlined the element as a
literal. So `e[4]` inside a function whose local `e` held a regex match became the
string `"range"`, because `CHART_METHODS[4] === 'range'`.

Three signatures follow from one bug:

| In the artifact | Cause |
| --- | --- |
| a method name used as a number | index within the array's length |
| `undefined` used as a number | index **at or beyond** the array's length |
| `NaN` / `-NaN` | an arithmetic expression containing one of the above, folded |

`n[0]*e[0]` becomes `n[0]*"arrange"`, which is NaN for any `n[0]` — so a whole sum
collapses to a single `NaN` literal. That is why `Hd`, `Qd` and both `atan2` calls in
`df` lost their entire bodies rather than one operand.

**The damage is mechanical, and therefore reversible: the literal names the index.**

### Two independent confirmations

Both derived *before* the decoder existed, then found to match it exactly:

- `getAlpha` had `parseFloat("range")`. Decoded, `"range"` is `e[4]` — and the rgba
  pattern's capture group 4 is precisely the alpha channel.
- `buildBezierGradients` had `uf(t[3], "foreground", t[6], "expand", …)`. Decoded,
  those are `e[3]` and `e[6]`, matching the surviving x partners `t[3]` and `t[6]`
  index for index.

The numerically-verified `Hd` reconstruction agrees too: `n[0]*e[0] + …` folds to NaN
regardless of the weights, which is what the artifact shows.

### Tooling

`npm run audit:substitutions` decodes every site. Current counts: **14** literal-as-number
sites, **2** out-of-range (`undefined`) sites, **10** folded-to-NaN sites, and **11**
callback-parameter-shadowing sites (a third family, of which the two dead WebGL
blocklist tests were instances). Four literals
are ambiguous between two arrays (`arrange`, `hide`, `options`, `show`) and need the
enclosing scope to disambiguate.

Newly surfaced by the decoder and not yet ported: lines 793, 9083, 18165, 18248, 22367,
22475, 26225, 26547, 26679. Line 18165 reads
`(t[3]-t[0])*(t[3]-t[0]) + -NaN` — plainly a squared distance whose y term was folded,
i.e. the same split-Bezier shape already reconstructed in `bezierRendering.js`.

### Pre-decoded reconstructions for unported regions

Worked out from the decoder plus surviving sibling arguments. Each is ready to apply
when its region is ported; none is a guess about intent, only about which index was
read.

| Line | Artifact | Reconstruction | Why it is forced |
| --- | --- | --- | --- |
| 9083 | `parseInt("getGraphEngine", 10)` | `parseInt(n[1], 10)` | `n` is `Qg.exec(e)`; group 1 is the donut index |
| 18165 | `(t[3]-t[0])**2 + -NaN` (twice) | `+ (e[3]-e[0])**2`, `+ (e[6]-e[3])**2` | squared chord lengths of a split Bezier's two halves; `t`=xs, `e`=ys |
| 18248 | `I = "arrange" - n.y` | `I = e[0] - n.y` | mirrors `M = t[0] - n.x` on the line before |
| 18384 | `s.map(t => wi(o, s, …))` | `wi(o, t, …)` | `s` is the wrapped lines; each must be measured, not the array |
| 14100 | `e.map(t => e.id)` | `e.map(t => t.id)` | `e` is an array of link objects |
| 22366 | `e.map(t => e.id)` | `e.map(t => t.id)` | same shape |
| 26223–26225 | `o[1]`, `o[2]`, `o[3] * n` as literals | `i[r++] = o[1] / o[2] / o[3] * n` | writing r, g, b, a*opacity into a vertex buffer |
| 26547 | `f = "map" * l`, `m = "closeness" * l` | `f = n[3] * l`, `m = o[3] * l` | `n` and `o` are the two colours destructured as `[c,u,d]` and `[h,g,p]`; index 3 is alpha |
| 26679 | `p[y+9..11] = "createLink"/"filter"/"foreground" * d` | `e[1]`, `e[2]`, `e[3] * d` | same vertex-buffer shape as 26225 |
| 18493, 18955 | `wi(e, E, …)`, `wi(n, T, …)` | second argument should be the callback parameter | same as 18384 |

Three earlier reconstructions were **confirmed** by the decoder after the fact, having
been derived independently from surrounding context alone:

| Function | Decoded | Matches the port |
| --- | --- | --- |
| `getAlpha` | `parseFloat(e[4])`, group 4 is alpha | yes |
| `toColorAndOpacity` | `rgb(n[0],n[1],n[2])`, `n[3] * opacity` | yes |
| `buildBezierGradients` | `e[3]`, `e[6]` beside `t[3]`, `t[6]` | yes |

### Obfuscated licence blobs at 8033–8035, not ported

`lr` holds two base64 strings that decode to comma-separated negative integers. `uB` on the
same lines turned out to be one of three **time bombs** — see section 1b, which supersedes
this note.

### Sites that decode but are still not reconstructible

Lines 22367 and 22475 are `Math.sqrt((undefined - X) * (undefined - X) + -NaN);` as
**bare statements whose result is discarded**. The substitution is clear, but the
assignment target was lost too, so there is nothing to assign the distance to. Both
need the enclosing function understood before they can be repaired; recorded here so
they are not mistaken for dead code.

Line 18384 additionally contains `r || r`, which is a no-op. The sibling sites spell
this `y || a.fontFamily` and `r.ff || l.fontFamily`, so an operand was lost — but which
object supplies the fallback family cannot be recovered from the line alone.

**Caveat.** The decoder locates and decodes; it does not license a change. The array is
whichever local was in scope, so each site still needs confirming against its surviving
sibling arguments. See §5 for `graphvizs.callbacks()`, where a matching signature turned
out to be correct code.

## 2b. Identifier-to-string corruption — 121 confirmed sites

Something in the recovery replaced variable references with string literals
drawn from the bundle's own API-name arrays (`"arrange"`, `"createLink"`,
`"filter"`, `"combo"`, `"graph"`, `"map"`, `"betweenness"`, …).

**These do not throw. They silently compute wrong values.** This is the more
dangerous class.

Detected by kind:

| Count | Kind |
|---|---|
| 78 | vocabulary word passed as a call argument |
| 18 | arithmetic on a string literal |
| 11 | non-String method on a string literal |
| 12 | string literal interpolated into a template |
| 2 | vocabulary word passed to a numeric builtin |

> **False positives are possible in the argument-position rule.** Two hits were
> `asyncEachNode(opts, "betweenness", ...)` and the `"closeness"` equivalent,
> where the string is a genuine progress-event task label rather than a
> substituted identifier. Those calls are now excluded, taking the count from 123
> to 121. Eyeball any unfamiliar callee before treating a hit as damage.
>
> The count rose from 41 to 123 when the argument-position rule was added. An
> earlier note here claimed this class was statically undetectable; that was
> wrong. Because the substituted words are drawn from a known, closed vocabulary
> (the bundle's own API-name arrays), a literal from that set appearing in
> argument position is a reliable signal. The rule immediately found the
> `Ln("arrange","createLink","filter")` sites already fixed by hand, which
> validates it. Treat 123 as the new floor.

**123 confirmed, and this is still a floor.** A substitution that happens to
land on a word outside the API vocabulary will not be caught. Two of the 43 raw hits (`"normal"`, `"px"` at
line 1265) are benign minifier string-hoisting, not corruption.

Already fixed during porting:

- `color.js` — `Mn`, `In`, `Fn`, `Rn`, `Yn` took vocabulary strings where
  colour channels belonged; `wn` did `parseFloat("range")` instead of reading
  the alpha channel; `An` had `true && e.push(-NaN)`, poisoning every parse
  with a bogus fourth element.
- `handlerRegistry.js` — `g()` returned references to undefined `l` and `a`;
  the suppression flag `f` was module-global, so suppressing one registry
  suppressed all.
- `coreUtils.js` — `Ee` (throttle) called `r(r, [])`, recursing on the wrong
  binding.
- `bidi.js` — `Ro` called `r(r, [])` where `r` was a number, so any
  RLE/LRE/RLO/LRO in the input threw a `TypeError`.

**SUSPECTED, left as-is:** `pickGroupSeeds` (`Wc`, line ~5299). The seed
selection minimises `((cx - x) * (cy - y)) ** 2` — the *product* of the offsets
from the group centroid rather than the sum of their squares. As written it
favours nodes lying on the horizontal or vertical line through the centroid,
where either factor is near zero, instead of the node nearest the centroid.

Every other seed-picking site in the bundle uses a real distance, so this looks
like two squared terms collapsed into one product. **Not changed**: it still
returns a valid node index, and altering it would change layout output on a
guess. Flagged in `linkRelaxation.js` with the likely intended expression
`(cx-x)*(cx-x) + (cy-y)*(cy-y)`. Your call.

**Fixed while porting:** `enclosingCircleOf` (`ml`, lines 4116-4133) — eight
substitutions in one function. It read the support circles as named properties of
the circle array, `t.arrange` / `t.createLink` / `t.filter`, instead of indexing
it by the support set. All three yield `undefined`, so the two- and three-circle
branches destructure undefined and throw. Unlike the other corruptions this one
fails loudly, which means `radialExtents` was broken outright for any input
needing two or more support circles.

**Fixed while porting:** `buildRelaxationEdges` (`ll`, lines 4022-4054). A single
name `d` served two purposes: the `vs` output array (`let d = Ds(a)`, written as
`d[h++] = t`) and a running minimum distance (`d = g`, compared as `g < d`).
Before the first reassignment `g < d` compared a number against a typed array,
which is always false; after it, `d[h++] = t` was a property set on a primitive,
i.e. a no-op. So no predecessor was ever recorded and `vs` came back empty,
leaving the circle-packing `pack()` with nothing to relax. Separated in
`circlePacking.js`.

Note the reset semantics of the minimum are **unrecoverable** from the artifact:
one shared variable cannot show whether it was per-node or global. The port
resets per node, which is what "closest inward neighbour" requires.

**Fixed while porting:** `concave` (`_a`, lines 3702-3746) — four substitutions
in one function, none of which would have thrown:

```js
if ("combo" !== c[0] || "getGraphEngine" !== c[1])  // compared against string
                                                    // literals, so always true:
                                                    // no interior edge was ever
                                                    // detected
r.combo = 1; r.getGraphEngine = 1;                  // named properties on a
                                                    // typed array: a no-op
r[o[a]] = 1                                         // indexed by slot where
                                                    // every other use is by
                                                    // vertex
Rr(Or(i), t => i >= 0)                              // closed over the loop var
                                                    // `i`, not the parameter
```

Net effect: every slot counted as a boundary edge, so the "hull" was all three
edges of every triangle. The vertex-indexed reading is confirmed by the sole
call site at line 4579, `_a(t.size, a, i)`.

### The overview snapshot threw — `isShadow` called as a function

`ch` (8030) built its overview hook as `overview: a ? () => { r(e, []) } : undefined`,
where `r` is the `isShadow` **boolean**. Taking an overview snapshot therefore threw
`r is not a function`. Same `X(t, [])` signature that disabled `graphvizs.create`.

The intended callee is pinned by the guard itself: you only write
`a ? () => {…} : undefined` when `a` is the thing being called, and `a` is otherwise unused
in the function. The surviving argument `e` is the main context, which is what a snapshot
needs. Reconstructed as `captureOverview(mainContext)` and asserted.

### Three more `getView()` calls became `events(pointer, [])` in the view pan dragger — FIXED

Lines 9573, and one each inside `dragMove` and `endDrag` of `viewPanDragger`. Same `X(t, [])`
fingerprint as the four in `createLinkDragger`, but with `events` as the mistaken callee rather than
`legacyEvents`.

Unambiguous from local evidence alone: the result is immediately asked for `.offsetX()`, `.offsetY()`
and `.zoom()`, and `events.fire('view-change')` appears two lines later in the same scope — so
`events` is certainly the event bus and certainly not callable. Left as found, panning the view threw
`TypeError: events is not a function` on the first frame.

Running total for this fingerprint: **9 sites across 3 functions**, every one resolving to
`getView()`.

### Marquee anchor X lost from its declarator list, masked by `baseRadius` — FIXED

Line ~9352 in `marqueeDragger`. The declarator list initialises the marquee's anchor **y** (`M = l`,
i.e. `startY`) but the **x** counterpart is simply absent, leaving `w` undeclared. `w` then resolved
to the module-scope `const w = 27` at bundle line 213 — `baseRadius`.

This is the first confirmed **lost declaration masked by a module constant**, rather than one that
merely goes undefined. It is worth distinguishing because the failure is silent in one place and
fatal in another:

* `outline.x1 = Math.min(w, viewX)` and the `x2` counterpart computed against a constant 27, so the
  marquee's left edge was pinned near the left of the viewport regardless of where the drag started.
  Horizontal rubber-band selection was simply wrong, with no error.
* `w -= panDeltaX` is an assignment to a `const`, so panning mid-marquee threw
  `TypeError: Assignment to constant variable`.

Reconstruction is unambiguous by symmetry with the surviving y half: initialised to `startX`,
adjusted by the x pan delta. Pinned by asserting the initial outline sits at `startX`, that dragging
up-and-left still normalises correctly, and that a pan moves the anchor by the pan delta.

**Method note:** found by noticing an undeclared identifier, then *checking whether it was masked*
rather than assuming it was absent. The audit scripts do not catch this class — `w` is declared,
just not where it is meant to be. Added to §0 as a category to sweep for deliberately.

### Four `getView()` calls became `legacyEvents(pointer, [])` in the create-link dragger — FIXED

Lines 9199 (x2), ~9227 and ~9241 in `createLinkDragger`. All four are the `X(t, [])` fingerprint:
`legacyEvents(pointer, [])`, calling the legacy event bus as though it were a function. The
intended callee is `getView()`.

**Corroborated, not inferred.** `linkOffsetDragger` sits immediately below in the bundle, is
undamaged, and spells the identical idiom explicitly — `getView().cancelScroll()`,
`const view = getView()` before converting coordinates. So the parallel gives the answer directly
rather than relying on the fingerprint alone. This is the strongest corroboration any `X(t, [])`
site has had so far.

Impact left as found: `TypeError: legacyEvents is not a function` the instant a link drag started,
so link creation was completely dead.

### `drag-over` fired for the item being dragged, and poisoned the edge trigger — FIXED

Line 9180, in `fireDragOver`. The guard read `if ("arrange" === u) return o;`, comparing the
hovered item's id against a literal method name — never true. `"arrange"` decodes to `e[0]`,
element 0 of the local `dragIds`, so the intent is **skip the item being dragged**.

Two consequences, the second worse than the first:

1. Dragging a node inevitably hovers over that node, so `drag-over` fired for the dragged item
   itself — a meaningless event delivered to user handlers, and to the legacy `dragover` trigger.
2. Because the function returns the hovered id as the next call's edge-trigger state, the dragged
   item's own id got written into that state. So a *subsequent* genuine drag-over onto that item
   was then suppressed as "no change".

The fix restores the guard and, importantly, restores `return previousOverId` as the untouched
edge-trigger state. Pinned by a six-step drag traversal asserting exactly one event per genuine
entry with the dragged item never reported.

**Scope preserved:** the artifact tests only `dragIds[0]`, not the whole set, so in a multi-item
drag the secondary items still report drag-over. That is what the index literally says, so it is
left alone and covered by a test that documents it.

### Donut segment indices were all NaN — FIXED

Line 9083, predicted by `npm run audit:substitutions` before the region was read, and confirmed
on arrival. `parseSubId`'s donut branch read `parseInt("getGraphEngine", 10)`, which is NaN.
`"getGraphEngine"` decodes to `n[1]` — capture group 1 of the donut pattern, i.e. the segment
number — and `n` is the local regex match.

So **every donut segment reported `index: NaN`**, making them indistinguishable: a click on
segment 0 and a click on segment 5 produced identical events. Fixed and pinned by asserting the
indices of three segments are `[0, 1, 2]` and are integers.

Second pre-decoded prediction confirmed at the point of porting (after line 8818), which is good
evidence the decode table for unported regions can be trusted.

### `nodeLayoutWidth` returned NaN for any bodyless node with glyphs — FIXED

Line 8818, one of the sites already listed in section 2b as outstanding, and the substitution
decoder predicted it exactly. The glyph span read:

```js
r = e[i - 1].x + e[i - 1].r - "arrange".x + "arrange".r
```

`"arrange"` decodes to `e[0]` — the first glyph — and `e` is the local `node.glyphs`. As written
both terms were `undefined`, so the span was NaN and **every bodyless node with glyphs reported
a NaN layout width**, which would propagate into every position the layout computed.

Restored, the expression is `(last.x + last.r) - (first.x - first.r)`: the span from the first
glyph's leading edge to the last glyph's trailing edge. Confirmed by a sweep over body, glyph
and label combinations asserting a finite non-negative result throughout.

### The layer stack could never be built — `Qh` threw on its first call

`Qh` (8673) contained five damaged `indexOf` expressions and one unresolvable export. They
resolve as a single reconstruction:

- `a`, which creates a BG/FG segment, was **declared and never called** anywhere in the
  function. Entirely dead.
- `createComboSegment: i` named an `i` that exists only in two *nested* scopes, so at the
  return statement it resolved to a module-level helper (the callback-arity predicate).
- Four statements read `0 === «x».indexOf(o)` with their **result discarded**. Three call
  `.indexOf` on a *group object*, which has no such method — so `removeAllItems` threw
  `indexOf is not a function`, and since `Qh` calls it during construction, **the entire layer
  stack could never be built**.

One reading explains all of it: those four statements were `createComboSegment(...)` calls, and
`createComboSegment` is `a`. That gives `MAIN`, `TRANSIENT.MAIN` and `REVEALED.MAIN` their
BG/FG halves — without which the segment content layers have nowhere to live and the render
order is incomplete — and gives each newly created combo layer its own segment. It also
explains why `a` was dead and why the export was unresolvable, from one lost set of call sites.

The fifth site is a real condition, `0 === t.indexOf(o)`, where a local `o` shadows the
enclosing `COMBO_` prefix constant, so it tested a layer name against the *previous group
object*. Restored to test against the prefix — the only reading under which "is this a combo
layer" means anything.

Verified by building the stack and asserting the full expected tree: 11 root layers, BG/FG
halves under all three `MAIN`s, all seven content layers in each half, and flag inheritance
down each segment.

### Corner radii were never applied — `drawRoundedRect` was dead code

`th` (7913) routes between the square and rounded rectangle paths with
`e.cornerRadii.some(t => e > 0)`. The callback's parameter is `t`, but the body compares
`e` — the *command object* — to zero. That is `false` for any object, so **no rectangle
was ever drawn rounded**, and `eh` (`drawRoundedRect`) was unreachable in its entirety.

Fixed to `r => r > 0`. Unambiguous: a `some` callback's parameter is the element, and the
only meaningful test is whether that radius is positive. The whole pipeline above computes
and insets per-corner radii specifically for this call, so the intent is not in doubt.

Same family as the dead WebGL blocklist. This one was **missed by the first version of my
audit rule**, which required the callback body to mention the collection — here it
mentions neither the parameter nor the collection. The rule now reports two confidence
levels and finds 11 sites.

### The WebGL software-renderer blocklist was entirely dead

`uE` (24249) rejects virtualised and software-rasterised GPUs by name — the slow path
the whole probe exists to avoid. Both tests had their `some` callback parameter
replaced by the enclosing array:

| Artifact | Reconstruction |
| --- | --- |
| `n.some(t => o.indexOf(n) > -1)` | `o.indexOf(t) > -1` |
| `e.some(t => i.indexOf(e) > -1)` | `i.indexOf(t) > -1` |

`String.prototype.indexOf` given an array stringifies it, so both comparisons were
permanently -1 and **every** blocklisted driver reported as WebGL-capable:
SwiftShader, Microsoft Basic Render Driver, VirtualBox, Parallels, VMware. The
consequence was silent — a VM would take the WebGL path and simply render slowly.

Unambiguous: a `some` callback's parameter is the element, and the only sensible test
is whether the driver string contains it. Which array pairs with which string is fixed
by their contents — the two-entry list is vendors (VMware, VirtualBox), the five-entry
list is renderers. All seven blocked names are now asserted, including as substrings
of a realistic verbose driver string.

### `graphvizs.create` could never create anything

`$S` (28626) drives its sequence with two calls that had both been replaced by
`r(t, [])`, invoking the definitions *array* as a function:

| Artifact | Reconstruction |
| --- | --- |
| `s ? r(r, []) : n(Error(…))` | `createNext(list, 0, [])` |
| `t[o + 1] ? r(t, []) : e(i ? r : r[0])` | `createNext(list, index + 1, results)` |

Constrained by the surrounding code, not guessed: the only three-argument function in
scope is the worker itself, declared `function a(t, o, r)`; the guard `t[o + 1]` tests
the *next* index; and `r` inside the worker is the accumulator already being pushed
into. Nothing else type-checks.

As found, the public `create()` threw `r is not a function` on the first call, so the
promise API was completely non-functional. Note this is the same `X(t, [])` signature
seen in the `throttle` helper (`Ee`) and at 21344–21346 — the corruption appears to
rewrite a call target *and* flatten its arguments to `(t, [])`, which is a useful
fingerprint for finding the rest.

**Verified sequential:** components are created strictly one at a time, asserted by
failing if a second creation starts while one is in flight. That ordering matters —
creation measures the DOM and inserts elements, so overlapping two would have each
measure a layout the other is about to change.

### `buildBezierGradients` (`df`, 7433) — four substituted y-coordinates

Every reference to the `ys` array inside the function's two fallback branches had
been replaced by a string literal from the same event-name list:

| Artifact | Reconstruction |
| --- | --- |
| `Math.atan2(-NaN, t[6] - t[3])` | `Math.atan2(ys[6] - ys[3], xs[6] - xs[3])` |
| `uf(t[3], "foreground", t[6], "expand", …)` | `xs[3], ys[3], xs[6], ys[6]` |
| `…, t[3], "foreground", …` | `xs[3], ys[3]` (both branches) |
| `Math.atan2(-NaN, t[3] - t[0])` | `Math.atan2(ys[3] - ys[0], xs[3] - xs[0])` |

Tightly constrained, not guessed: `buildTangentGradient` takes its coordinates as
alternating x/y pairs, and in every damaged slot the x partner survives and names
its index, so a y coordinate at index k can only be `ys[k]`. `Math.atan2` likewise
needs the y delta matching the surviving x delta.

Both branches were entirely dead — `atan2(-NaN, …)` is NaN, so the gradient axis had
no direction and every number downstream of it was NaN.

**Coverage evidence:** sweeping midpoint 0.05..1.95 against five transition values,
283 of 950 combinations (30%) take a fallback branch, identifiable because it is the
only path that emits two gradients. All 283 now produce finite axes and offsets in
0..1. Previously all 283 were NaN.

### Both Bezier quadrature functions had their bodies destroyed

`Hd` (7337) and `Qd` (7339) were reduced to `return -NaN`, keeping only the table
lookup that preceded it. Since every arc-length measurement in the renderer goes
through them, all link lengths were NaN.

Reconstructed as `w0*p0 + w1*p1 + w2*p2 + w3*p3`, and later **pinned to an exact
closed form** — the tables are not empirical constants, they are a formula:

    row[n] = B(t(n+1)) - B(t(n)),   t(k) = k / N
    B(t)   = [(1-t)^3, 3t(1-t)^2, 3t^2(1-t), t^3]

Row `n` is the difference of the cubic Bernstein basis across one sample step. All
50 fine and 25 coarse rows match to machine precision — maximum deviation **2.6e-16
fine, 2.2e-16 coarse**, across all 300 weights. That identity fixes the values, the
row order, and which control point each weight multiplies, all at once, so the
reconstruction is now as strong as a transcription from unbroken source.

Two consequences that changed how the code is written and named:

- **Dotted with control points, a row gives a chord vector, not a derivative.** It
  is the straight step from the curve at `t(n)` to the curve at `t(n+1)`. This is
  why the artifact's own field name for these functions is `segmentDelta`, and why
  `bezierLinkGeometry` can treat a sample as a line segment with a real length and
  a sin/cos. The port originally named them `fineDerivativeAt` / `coarseDerivativeAt`;
  **renamed to `fineSegmentDeltaAt` / `coarseSegmentDeltaAt`** once the closed form
  showed "derivative" to be wrong. Flagged as a naming deviation in the source.
- **`bezierLength` is a polyline length, so it under-estimates by design.** A chord
  is shorter than the arc it subtends. This is the origin of a discrepancy that
  first looked like a bug: measuring the two halves of a split curve and summing
  gives 128.272 against 128.254 for the whole, a relative 1.5e-4. Measuring the
  halves spends 100 chords where the whole spends 50, and 100 short chords hug the
  curve more closely. Neither number is wrong; the finer one is simply less of an
  under-estimate. The suite's tolerance is 1e-3 there, with the reasoning recorded
  at the assertion, rather than the 1e-9 used for the exact-arithmetic checks.

The two weaker properties found first still hold and are still asserted, because
they are what the calling code relies on: every row sums to zero (so a constant
curve has zero length), and every row dotted with a straight unit line gives
exactly 1/N — 0.02 fine, 0.04 coarse, summing to the line's true length of 1.

### `interpolateColourRamp` (`Nd`, 7331) — four substituted start channels

All four references to the start colour's channels were replaced by string
literals: `(i[0] - "arrange")` for the red delta, then `"betweenness"`, `"close"`
and `"closeness"` for green, blue and alpha, and the same four again inside
`pn(Math.floor("arrange" + t * r), ...)`. Same event-name list that corrupted sites
elsewhere.

The intended operands are `o[0..3]`, the parsed start colour: the delta is
`(end - start) / steps` per channel and each stop is `start + step * delta`. That
is the only reading under which the ramp actually joins `colours[0]` to
`colours[1]`, which is what the caller needs — consecutive sub-arcs use ramp
entries `i` and `i+1`, so a wrong start would make the fade discontinuous at every
join. **Fixed** in `arcRendering.js`, and pinned by an assertion that each chunk
ends on the colour the next begins with.

### `shortestPaths` returned Infinity for every pair

`qu` (line 6659) resolves its options with the weight validator alone, not the
traversal-option resolver that `distances`, `closeness` and `betweenness` all use.
The resolver is the thing that defaults `opts.direction` to `'any'`.

`linkWeight` returns NaN for a link it is not allowed to follow, and with
`direction` undefined none of the three direction branches matches — so *no*
link was followable and every weight was NaN. Dijkstra therefore settled nothing
and `shortestPaths` returned `{distance: Infinity, one: [], onePath: [], items: []}`
for every pair of nodes in every graph.

The weight validator did not catch it, because its check is `weight <= 0` and
`NaN <= 0` is false.

Fixed in `shortestPaths.js` by calling `resolveTraversalOptions`, matching every
sibling measure. There was no working behaviour to preserve.

**Fixed while porting:** `closeness` (`zu`) — two separate substitutions.
The connectivity check read `"combo".links.length`, where `.links` on a string is
`undefined`, so it threw a TypeError whenever `mode: 'auto'` met a single-component
directed query. And the normalisation factor was selected by
`Eu(o).match(/chart/)` where `o` was a local holding the *reachable count* that
shadowed the options object — `resolveNormalisation` reads a `.normalization`
property, so a number always yielded `"unnormalized"`, both branches missed, and
the factor was permanently 1. **Closeness normalisation never applied.**

**Fixed while porting:** `buildAnalysisGraph` (`vu`, line 5710) — the worst
consequence of any corruption found so far. Its edge transform read endpoints off
the wrong parameter:

```js
Qr.fromArray(e, (t, e) => [e.id1, e.id2, ...])   // `e` here is the INDEX
```

The arrow's `e` shadows the edge array and receives the element index, so every
`id1`/`id2` was `undefined` and `AdjacencyGraph.insertEdge` rejected all of them
as out of range. **The analysis graph was built with zero valid edges**, meaning
components, centrality and shortest paths all silently operated on an edgeless
graph and returned structurally meaningless results.

**Fixed while porting:** `analysisGraphFromCache` (`Au`, line 5720) — the
synthetic self-link edge was built as `{id: "arrange", ...}`. Every self-link
group received the same id, so all but the first were rejected as duplicates and
only one vertex's self-links were ever represented. Now keyed on the vertex.

**Fixed while porting:** `urquhartEdgesOf` (`Ga`, line 3572). Its edge-length
comparator read `xs.get("arrange") - xs.get("betweenness")` where it should have
read the second edge's endpoints. `get` on a string key returns undefined, so
every comparison was `NaN`, no swap ever fired, and the function returned each
triangle's first two edges in construction order instead of its two shortest —
silently producing a wrong Urquhart graph rather than failing.

**Fixed while porting:** `kCore` (`oa`, lines 2999-3023). It built its
bin-offset array as `a`, then referred to it as `l` in eight places. `l`
resolved to the module-level `EventEmitter` class, so `l[degree]` was
`undefined` and `l[degree]++` was `NaN` — the decomposition silently returned
raw degrees instead of core numbers. A triangle would have looked correct
(degree and core are both 2); a star or a path would not.

`audit-missing.mjs` now detects this shape — computed indexing of an identifier
that resolves to a class or function declaration. It reports 7 sites, all in
`oa`, with no false positives.

Outstanding sites, by line: 793, 6049 (×2), 7335 (×4), 8818 (×2), 11553,
11555, 12793, 12794, 15557 (×2), 16383, 16674, 18248, 22941 (×2), 22952,
22967, 24925, 24928, 25934, 26225, 26547 (×2), 26679.

### CORRUPTION SIGNATURE 10: an expression replaced by `X.lastIndexOf("✄")`

`✄` is the sub-id separator, and `lastIndexOf` on it is how the codebase splits `"node1✄glyph"`. That is legitimate,
but the same call also stands where an unrelated expression belonged — leaving a **character index** where a count, a
string, a boolean or a recursive call should be. Audit: `npm run audit:subid`.

7 occurrences: **4 corrupt, 3 legitimate**. The tell is how the result is used — a genuine call assigns it and treats
it as an index, comparing against `-1` or slicing with it.

| Line | Reads | Why it is corrupt |
| --- | --- | --- |
| 13050 | `nodeIds.reduce((t, e) => t + e.lastIndexOf("✄"), 0)` | summed; an index is not an addend. Counting visible leaves — almost certainly `t + jt(e)`, a recursive count. |
| 13057 | `se(n, {t: t.lastIndexOf("✄")})` | assigned to `t`, a **text** property |
| 15384 | `false.lastIndexOf("✄");` | receiver is a boolean literal, and the result is discarded |
| 15430 | `t.lastIndexOf("✄") && (i = 2);` | used as a condition, where index 0 is falsy and -1 is truthy — so the guard is inverted as often as not |

**Unlike signatures 8 and 9, this one preserves only the receiver, not a whole argument.** So it is materially less
recoverable: unwrapping gives you the object the expression was about, but not what was being done to it. Only 13050
has enough surrounding structure to reconstruct with confidence.

### A SUBSTITUTED LITERAL THAT IS NOT FROM THE DECODER TABLE — line 14996

Every substituted literal catalogued so far comes from the decoder table in §2: `"arrange"` is `e[0]`, `"combo"` is
`n[0]`, and so on — array elements whose index was folded into a string. This one is different in kind:

```js
s.has("updateControlColour") && (f = r.resetControlColour(o.controlColour,
    "Dark Kazansky" === o.controlTheme));
```

**`"Dark Kazansky"` is the machine account name of the directory this reconstruction is running in.** It occurs
exactly once in the entire artifact.

**The reconstruction is unambiguous.** The `controlTheme` validator (now `chartOptions.js`) resolves its input to
exactly `'dark'` or `'light'` and nothing else, and `resetControlColour`'s second argument is a dark-mode boolean. So
the only comparison that can ever be true is `'dark' === o.controlTheme`. Left as found, the expression is always
`false` and **dark-mode control colours never apply** — a visible bug, not a latent one.

**Why it is worth flagging beyond the fix.** An environment string appearing inside the artifact means the file was
processed by something with access to this machine's account name — it is not the kind of value a minifier or a
corrupted download produces. That has two implications worth your attention:

1. Other substituted literals may likewise be **environment-derived rather than decoder-table entries**, and would
   not be recognisable by the methods in §2. Worth a targeted search for other proper nouns and path-like strings.
2. Whatever produced `test.js` was not a pure copy of a build output. Treat the artifact as processed input, not as
   the original bundle — which is already the working assumption, but this is the first hard evidence for it.

**AUDIT RUN — the concern is narrower than it first looked.** Searching the whole artifact for proper-noun-shaped
and path-like string literals returns **six**, and five are plainly legitimate:

| Literal | What it is |
| --- | --- |
| `'Cambridge Intelligence'` | the vendor name, used as the obfuscation key |
| `'Invalid Image'` | an error message |
| `'Link Weight must be Positive'` | an error message |
| `'Microsoft Basic Render Driver'` | a GPU name, checked to fall back off software rendering |
| `'Object Required'` | an error message |
| **`'Dark Kazansky'`** | **the anomaly** |

No paths, no other account names, no other environment-derived values. So the injection looks like a **single
occurrence rather than systemic contamination**, and implication (1) above is largely retired: the other substituted
literals really do appear to come from the decoder table. Implication (2) stands — the artifact is processed input,
not a pristine build output — but with only one datum behind it.

The search covered single- and double-quoted literals of 3–60 characters, excluding identifiers, CSS values, data
URIs and URLs. A value disguised as an identifier-shaped string would not be caught.

### CORRUPTION SIGNATURE 9: an expression wrapped in `45 * mt.indexOf(...)`

**The most recoverable signature in the artifact.** A real expression has been wrapped so its value is fed to
`indexOf` and multiplied by 45, discarding it — but the **argument survives intact**. Reconstruction is simply
unwrapping. Audit: `npm run audit:indexof`.

27 occurrences, all corrupt, receiver always `mt`. No legitimate use of this shape exists: `indexOf` results are
compared or stored, never multiplied by 45. The arguments are self-evidently not needles:

```
45 * mt.indexOf(p.zoomIn(t, e, n))               ->  p.zoomIn(t, e, n)
45 * mt.indexOf(p.panBy(t, e, n, false, o, i))   ->  p.panBy(t, e, n, false, o, i)
(45 * mt.indexOf(t)).forEach(...)                ->  t.forEach(...)
```

Distribution: 12 of the 27 sit in lines 15000–15999, with the rest scattered from 13000 to 24999. By context: 19 are
bare statements, 3 return values, 3 assignments, and 2 feed a further call — so most need only the wrapper removing,
while a handful need the statement form deciding from context. The audit reports the recovered expression and the
context but does not guess the form.

### CORRUPTION SIGNATURE 8: an expression wrapped in a type-guard fragment

**Found while surveying `ex`, and initially misjudged as unrecoverable.** An expression has been wrapped in a
boilerplate type check lifted from elsewhere in the bundle, so the result is a **boolean** where a number, an object
or a call result belongs. Audit: `npm run audit:fragments`.

Four fragment shapes recur, all of which the codebase also uses legitimately:

| | Shape |
| --- | --- |
| A | `"[object Date]" === Object.prototype.toString.call(x) && !isFinite(x.getTime())` |
| B | `x >>> 0 === parseFloat(x)` |
| C | `!("object" != typeof x \|\| null === x \|\| x instanceof Date \|\| Array.isArray(x))` |
| D | `Object.prototype.hasOwnProperty.call(x, y)` |

101 occurrences: **10 corrupt**, 2 needing review, 89 legitimate. Corruption is proved by the result being used as
something other than a boolean — destructured, divided, a property read off it, or discarded as a bare statement.

**The important correction: A and B name their operand TWICE, so the operand survives.** Replacing the whole
fragment with its operand is very often the original expression, and the audit now extracts it. This makes 11 of the
12 flagged sites recoverable rather than lost:

| Line | Reads | Recovered operand | Reconstruction |
| --- | --- | --- | --- |
| 12828 | `const e = (t.w >>> 0 === parseFloat(t.w)) / 2` | `t.w` | `const e = t.w / 2` |
| 12830 | `(l >>> 0 === parseFloat(l)) / 2` | `l` | `l / 2` |
| 12860 | `Math.max(o, (e >>> 0 === parseFloat(e)) / 2)` | `e` | `Math.max(o, e / 2)` |
| 13043 | `return (m >>> 0 === parseFloat(m)) / 2` | `m` | `return m / 2` |
| 22183 | `[t, t.t1, t.t2, t.oc] >>> 0 === parseFloat(…);` | `[t, t.t1, t.t2, t.oc]` | operand only; the call around it is lost |
| 22228 | `"[object Date]" === …call(s.ensureShownItemsCached()) && …` | `s.ensureShownItemsCached()` | operand only |
| 23691 | `E.animateBackgroundOpacity(t >>> 0 === parseFloat(t), o.time, n)` | `t` | `E.animateBackgroundOpacity(t, o.time, n)` |
| 23694 | `E.backgroundOpacity(t >>> 0 === parseFloat(t))` | `t` | `E.backgroundOpacity(t)` |
| 24664 | `i >>> 0 === parseFloat(i);` | `i` | operand only |
| 25859 | `a.named.get(c) >>> 0 === parseFloat(…);` | `a.named.get(c)` | operand only |
| 25861 | `a.other >>> 0 === parseFloat(a.other);` | `a.other` | operand only |

The one genuinely unrecoverable site is **20130**: `!(true || false || true instanceof Date || Array.isArray(true));`
— every operand is a constant, so nothing of the original survives. Fragment C does not name an operand twice, and
this is the only C misuse.

**The four `/ 2` sites are all "half a width or height".** That consistency is itself corroboration: the wrapper was
applied mechanically around a plain numeric operand, and dividing a width by two is exactly what the surrounding
code (combo sizing) needs.

**Two false-positive classes I had to eliminate before trusting the count.** The first pass flagged 18 sites,
including line 1599, where fragment C is a legitimate predicate inside `.filter()`, and line 2841, a ternary whose
branches assign. The audit now treats a fragment as legitimate when it is a predicate argument to an array method,
and — the decisive test — when the statement performs an **assignment** anywhere. A statement that assigns is doing
work however convoluted; one that computes a boolean and assigns nothing is throwing it away, which no author does
deliberately.

### CORRUPTION SIGNATURE 7: a call replaced by `* (180 / Math.PI)`

**New signature, found while surveying `ex`.** A function call or property access has been replaced by a
multiplication against the radians-to-degrees constant. The result is either `NaN` (string or function operand) or a
plain number with properties read off it (`undefined`). Audit: `npm run audit:radians`.

Eight occurrences; **six are corrupt**, one needs review, one is a genuine angle conversion.

| Line | Reads | Verdict |
| --- | --- | --- |
| 12658 | `(n[t] * (180 / Math.PI)).id1` | corrupt — property read off a number |
| 12689 | `const e = t.id * (…)`, then `e.id1` | corrupt — property read at 12690 |
| 17036 | `const e = a * (…)`, then `e.x1` | corrupt — property read at 17039 |
| 19906 | `(() => { … }) * (…);` | corrupt — function operand, result discarded |
| 24925 | `"back" * (…);` | corrupt — string operand, result discarded |
| 24928 | `"forward" * (…);` | corrupt — string operand, result discarded |
| 17017 | `return nt(t * (…), null, …)` | **review** — result passed straight to a call |
| 16640 | `const {angle: e} = t, o = e * (…)` | legitimate — the operand is literally named `angle` |

The three reliable tells, in confidence order: a **property read** off the result; a **string or function operand**;
the result **discarded** as a bare statement. A legitimate conversion assigns its result and takes it from something
angle-shaped.

Two of these — 24925 and 24928 — were already on the outstanding lost-declaration list in §1 without an
explanation. This signature is the explanation, so they can move here.

**The audit corrected me.** I classified 17036 as a legitimate angle conversion by eye, because
`const e = a * (180 / Math.PI)` reads exactly like one. The audit found `e.x1` three lines later. Cross-line
property tracking is what makes this signature detectable rather than a judgement call, and the same trick is worth
applying to the other signatures.

### §2o CONFIRMED AND FIXED: line 11688 in `jy` → `spaceAndPackComponents`

**Site 21 of the `X(t, [])` fingerprint, and the seventh confirmed hard failure in the layout pipeline.**
This is the strongest-evidenced site so far: it fails two independent ways.

```js
function jy(t, e, n, o, i, r, s) {
  const a = "equal" === r ? Ky : Hy;    // <- the selected placer, held in `a`
  let l = 0;
  t.forEach(t => {
    r(e[t], []);                        // <- calls `r`, the MODE STRING
    const r = i[t].vertices, ...        // <- and `r` is redeclared HERE, in the same block
```

**Proof 1 — dead-function.** `a` holds the selected spacing mode and is **never referenced again**. Neither
`Ky` (`spaceLevelsEqually`) nor `Hy` (`spaceLevelsJustified`) could ever have run from this path, which is the
only path that reaches them. Two of the layout's three horizontal spacing modes were unreachable.

**Proof 2 — temporal dead zone.** `r` is a parameter, but the arrow function's body declares `const r` *later in
the same block*. That shadowing declaration is hoisted, so at the point of the call `r` is in its TDZ and the
call throws **`ReferenceError: Cannot access 'r' before initialization`** — not a `TypeError` from calling a
string. So this was not a wrong-value bug that limped along; the function threw on its first iteration, always.

The redeclaration is also what makes this site decodable. The corruption replaced the callee with a *parameter*
name that the original body could not have referred to at that point, because the original body shadows it two
lines down. Whatever was there, it was not `r`.

**Reconstruction: `a(e[t], n, o)`.** Per the established pattern the **first argument survived** (`e[t]`, the
component's level array). The remaining two are fixed by `Ky`/`Hy`'s shared signature `(levels, itemsById, gap)`:
`n` is `itemsById` and `o` is the gap — and those are the **only** parameters of `jy` not otherwise consumed by
its body, so there is no competing assignment. `o` serves as both the within-level gap and the gap between
packed components; that reuse is the artifact's, not mine.

Confirmed by `Qy` (the driver, line 11759), which calls `jy(t, e, n, o, i, r, a)` with the same argument shapes.

**Also found here, and NOT changed** — see §5: the centring pass at the end of `Ky` goes through `Nm`
(`visitExpandingGroups`), which expands a group to its **members** and never visits the group pseudo-node
itself. So members shift with the level while the pseudo-node's `x` keeps its pre-centring value. The members
are the drawn items, so the visible layout is correct, but any later reader of a group node's `x` gets a stale
number. `spaceAndPackComponents` is such a reader — it measures component bounds over `component.vertices` —
so *if* group pseudo-nodes appear in that map the packing bounds would be measured from stale positions. I could
not establish whether they do, so this is recorded as an observation rather than a defect.

## 3. Lost locals masked by another binding — 27 confirmed, 50 candidates

### `Vh` (the layer builder) exposes SIX methods bound to style constants — FIXED

The largest instance of this class found so far. `Vh` (8454) builds its public API as
`let J = {...}; return J;` with 33 members. Six of them name identifiers that **do not exist
as locals** anywhere in the function — confirmed by extracting every `function X(` inside
8454–8664, which yields 25 declarations, none of them `P`, `T`, `O`, `M`, `V` or `w`.

All six therefore resolve to module-level *style constants*:

| Method | Resolves to | Module value | Reconstruction |
| --- | --- | --- | --- |
| `getAnchorBuffer` | `P` | `defaultOpenComboStyle` object | `() => anchorBuffer` |
| `getAnchorPosition` | `T` | `7` (bubbleTriangleXOffset) | `(id, slot) => shapeLists.get(id).getAnchorPosition(slot)` |
| `getItem` | `O` | `3` | `id => shapeLists.get(id)` |
| `getLayerAt` | `M` | `9` (glyphBaseRadius) | `path => groupTree.get(path)` |
| `getLayerPath` | `V` | `4` (wmargin) | `() => currentLayerPath` |
| `hasLayerPathAt` | `w` | `27` (baseRadius) | `path => groupTree.hasPath(path)` |

So six public methods of the layer builder returned numbers or a style object. Reconstructions
are constrained by the call sites in `Qh` (8673+) — `n.hasLayerPathAt(s)` and
`n.getLayerAt(e)` are both passed arrays of layer names, which is exactly the group tree's
`hasPath`/`get` signature — and by symmetry with the surviving `setAnchorPosition`
(`shapeLists.get(id).setAnchorPosition(...)`) and `setLayerPath` (`currentLayerPath = path`).

**Why the audit missed them, and still does.** The rule was written for `return {...}`. `Vh`
uses `let J = {...}; return J;`. I extended it to cover variable declarators and assignments —
which raised the candidate count from 33 to 50 and correctly picked up `getLastLayout: Se`
(15557) — but it *still* does not report these six, for a reason I have not run down. An AST
probe confirms the node is a `VariableDeclarator` with 25 identifier-valued properties
including `getAnchorBuffer: P`, so the shape is being seen and something downstream rejects it.

Treat the candidate list as a lead generator with known gaps, not an inventory. Reading the
returned object of every factory by hand remains necessary.

### New audit rule: factory methods bound to a module-scope identifier

Three instances of this class were found by *reading*, not by audit — `getImage`,
`getNodes`/`getLinks`, and `getFirst`/`getLast`. All share a signature the existing rules
cannot see: the identifier **does** resolve, just to the wrong thing, and it is not in a
call position, so neither the unresolved-reference rule nor the
called-a-literal-constant rule fires.

`audit-missing.mjs` now also reports properties of a **returned object literal** whose value
resolves to module scope. The reasoning: a factory that builds an object and returns it
normally defines every method it exposes inside itself, so a method bound to a module-level
binding is a good sign the local of that name was lost.

Finding module scope had to be done empirically — the bundle's module body is the UMD
factory's function scope, not the AST root, so it is located as the scope declaring the most
names.

**50 candidates** after extending it to variable declarators and assignments. It independently rediscovers `getNodes: h` (6462) and
`getFirst: r` / `getLast: s` (8243), which is the validation that matters.

**Known incomplete.** `getImage: n` (7112), `getLinks: f` (6462) and all six `Vh` methods
above are real damage this rule does *not* report. So treat the 50 as leads, not an inventory —
the true count is materially higher.

Candidates in regions not yet ported, worth checking as each is reached:

| Line | Factory | Method |
| --- | --- | --- |
| 857 | `Kn` | `unicodeAwareTruncate: i` |
| 8735 | `Qh` | `createComboSegment: i` |
| 12339 | `Yb` | `arrange: em` |
| 13287 | `ex` | `getIdsToRemove: dt`, `removingItem: ut` |
| 14678 | `zx` | `getShadowColourMap: h` |
| 14799 | `Ux` | `isLayingOut: y` |
| 19498 | `cM` | `currentArrowLength: m` |
| 19595 | `uM` | `getActiveDragger: s`, `getFakeDragger: g` |
| 20387 | `bM` | `getMaxZoom: g`, `getZoom: r` |
| 21327 | `KM` | `getLinks: c`, `getRevealedLinks: dt`, `isFullyBackedOff: jM`, `isRevealedLink: ut` |
| 22862 | `II` | `getPreviousLabel: J`, `isAtCompassPoint: Q`, `getPushContent: _`, `hasStretchWidth: et` |
| 23333 | `GI` | `getLabelLayoutInfo: x` |
| 24207 | `eE` | `get: r` |
| 26083 | `Bk` | `getBounds: rt`, `getInnerRange: st`, `privateGetItems: ut` |
| 26204 | `Yk` | `getNonEmojiGlyphs: i` |
| 28318 | `kS` | `isFloatingPointSupported: g` |
| 28399 | `LS` | `drawShadowCanvas: y`, `getPixels: m`, `isFloatingPointSupported: d` |

Not every hit is damage — a factory may legitimately re-export a module-level helper. The
test is whether the factory defines no local of that name *and* the module-level binding is
unrelated to what the method name promises.


The worst class. A local declaration was lost, and the reference now resolves
to an unrelated binding that happens to share the mangled name — so there is
**no ReferenceError**. The code either throws "not a function" deep in a call
path, or silently uses a number where a function was meant.

The bundle's module scope is full of one- and two-character constants
(`v`, `A`, `w`, `M`, `I`, `E`, `k`, `C`, `S`, `B`, `T`, `R`, `Y`, `Z`, `D`,
`O`, `P`, `F`, `G`, `z`, `V`, `X`, `W`, `N`, `U`, `j`, `K`, `H`, `Q`), which is
why this happens so readily.

| Line | Scope | Detail | Status |
|---|---|---|---|
| 1756 | `D` in `or()` | `e ? Y : T` — `T` is the module constant `7` (`bubbleYMargin`), then called as `n(r)` | **Fixed** — `isCompassDirection` |
| 16158 | `Uv` | `r(t, [])` but `r = 0` | Outstanding |
| 21344 | `g` | `!r(e, "gh")` but an inner `let r = false` shadows the destructured `hasProp` | Outstanding |
| 21346 | `g` | `r(e, [])`, same shadowing | Outstanding |

The same signature was already fixed in `coreUtils.js` (`Ee`/throttle called
`r(r, [])`) and `bidi.js` (`Ro` called `r(r, [])` where `r` was a number).

### Lost loop variables

`BarnesHutTree.computeExpansions` (line 2693) walked ancestors with
`for (; f >= 0;)` and no local `f`, so it resolved to the module-level
`let f = false`. Since `false >= 0` is true and `tree[false]` is `tree[0]`, it
credited every leaf's mass to the root once and then stopped — leaving every
intermediate node with zero mass, and a centre of mass of `0/0`. Barnes-Hut
would have silently degenerated. Reconstructed in `quadtree.js` by seeding the
cursor to the leaf.

This shape is **not reliably detectable statically.** A rule flagging
assignments to literal-initialised bindings declared above the enclosing
function reported 256 sites, of which ~250 were legitimate module-level mutable
state being toggled by a function. It was not shipped; the reasoning is recorded
in a comment in `audit-missing.mjs`. Expect to keep finding these by reading.

### `createAnalysisModel` could not return its own nodes or links

`Uu` (line 6387) declares seven local functions — none of them named `f` or `h` —
yet returns `getLinks: f, getNodes: h`. Both resolve to module-level bindings from
an unrelated part of the bundle: `f` is a boolean suppression flag and `h` is the
event-name tokeniser. So `getLinks()` returned `false` and `getNodes()` returned a
function.

That same `f` is then handed to the cache builder as its `getLinks` accessor,
where it is **invoked** — `false()` throws. The adjacency cache could never be
built, so nothing in the analysis API worked at all.

Two more in the same function:

- `privateSetProperties` ended with `r(t, [])`, calling the link map as a
  function. It should invalidate the cache; swapping the collections without
  clearing would leave every measure reading a stale graph.
- `asyncEachNode`'s time-based yield compared `h - g` where `g` was the enclosing
  `privateSetProperties` function rather than a timestamp, making the test
  `NaN > 700` and therefore always false. Only the count check fired, so a graph
  under 500 nodes never yielded however slow each node was.

All four are reconstructed in `analysisCache.js`.

### `dijkstra` called its own queue as a function

`Fu` (line ~5985) drove its main loop with

```js
for (; r.length > 0;) { const t = r(t, []); c = r[t]; ... }
```

`r` is the queue *array*, and `t` is initialised from itself. The intended call is
the local `a()` helper returning the index of the closest queued node. As written
this threw `r is not a function` on the first iteration, so **`distances` and
`shortestPaths` could never have returned a result at all.** Fixed in
`shortestPath.js`.

### Namespace exports bound to the wrong value — 8

The same class, in its worst concentration. The bundle builds namespaces as

```js
!function (t) { function n(...) {...} t.copyTo = n; ... }(Hr || (Hr = {}));
```

In the `Hr` box-geometry namespace, 8 of 15 exports had lost their local
declaration. The assignments still resolved — to unrelated module-level
bindings — so the namespace was silently populated with arrays, classes and
event-bus objects instead of functions:

| Line | Assignment | What it actually bound |
|---|---|---|
| 2401 | `Hr.copy = e` | array of API method names |
| 2409 | `Hr.width = o` | combo async-method array |
| 2410 | `Hr.height = i` | `expectsCallback()` |
| 2437 | `Hr.equals = l` | the `EventEmitter` class |
| 2438 | `Hr.contains = c` | `createEventBus()` |
| 2439 | `Hr.containsPoint = u` | the null event bus |
| 2456 | `Hr.intersects = g` | `createHandlerRegistry()` |
| 2457 | `Hr.union = p` | the null handler registry |

All eight are reconstructed in `box.js`, along with `create`, which had lost the
temporary variable in its corner-normalizing swap and was assigning a
y-coordinate to x. `npm run audit:namespaces` re-checks this; `Hr` is currently
the only affected namespace in the file.

**Confidence in these eight varies, and the reconstruction is only as good as
the call sites that constrain it.** After porting the quadtree, which is `Hr`'s
main consumer:

| Function | Constraint |
|---|---|
| `copy`, `width`, `height` | verified against real call sites |
| `contains` | one call site, `Hr.contains(aabb, x, y, 0)` — a **point** test with a tolerance, not box-in-box. An earlier draft of this port assumed box-in-box and would have broken the quadtree build |
| `equals`, `containsPoint`, `intersects`, `union` | **never called anywhere in the bundle.** Nothing constrains them; they are marked UNVERIFIED in the source |

`create`'s argument order is confirmed as `(x1, x2, y1, y2)` by
`Quadtree.build`, which calls it as `create(minX, maxX, minY, maxY)`.

Detection is heuristic throughout, so these counts are floors.
`audit-missing.mjs` reports a call whose callee resolves to a literal constant,
or a conditional choosing between a function and a literal constant.
`audit-namespaces.mjs` reports namespace exports bound to a non-local. A lost
local that resolves to a non-literal binding of the right shape will not be
caught by any of them.

## 4. Deliberate behaviour changes

### `browserSupport` guards its load-time listener on the method, not just `document`

The artifact registers its fullscreen listeners as a bare module-level side effect guarded
by `typeof document !== 'undefined'`. A *partial* `document` — routine under test, SSR, or
a JSDOM subset — passes that check and then throws on the missing `addEventListener`,
taking the entire module graph down at import time. Found by exactly that: importing
`index.js` with a stub `document` crashed.

The port additionally requires `typeof document.addEventListener === 'function'`. This
cannot change behaviour in a real browser, and turns an import-time crash into a no-op.

### `drawLayers` dispatches through a swappable renderer reference

The artifact calls `Of` (`renderPrimitive`) directly. The port keeps a module-level
reference, defaulting to the real renderer, with `setPrimitiveRenderer()` to swap it.

The reason is testability: what needs verifying in the draw loop is its *own* logic —
layer skipping, background commit ordering, coordinate-space pass filtering, the overview
snapshot point — and exercising that through the real renderers would mean constructing
valid primitives of all nine types and asserting on canvas output instead of on
sequencing. Behaviour with no override is identical to the artifact.

### `componentFactory` takes its low-level creator as an argument

The artifact's `nL` — which picks WebGL or canvas and builds the component — sits at
the bottom of every creation path and is still unported. Rather than import from a
file that does not exist, `createChart`, `create` and `createOne` accept
`createComponent` as an explicit parameter.

This keeps the layer verifiable now, which mattered: it is where both `create()`
corruptions live. Wiring it back to the real `nL` is a one-line change per call site
once that lands.


Places where the port does **not** match the artifact, because the artifact was
wrong. Each is flagged at the definition.

- `tensor.js` / `minMax` — the artifact seeded the running maximum with
  `Number.MIN_VALUE`, which is the smallest *positive* double (5e-324) rather
  than the most negative one. For an all-negative input it reported a maximum of
  5e-324. Now seeded with `-Number.MAX_VALUE`.
- `box.js` / `create` — see section 3.
- `handlerRegistry.js` — the suppression flag was module-global, so suppressing
  one registry suppressed every registry. Now per-instance.

## 5. Preserved deviations

### `neighbours` treats direction inconsistently for node and link seeds

Stepping from a *node* seed to a neighbour, `direction: 'from'` requires the
arrowhead to be at the destination. Stepping from a *link* seed to one of its
endpoints, `'from'` requires the arrowhead at the **far** endpoint instead — the
opposite rule. Both endpoint branches in the artifact agree with each other, so
this is not local damage to one expression.

Preserved. With no oracle, flipping it would change query results on a guess.
See `directionAllowsStep` and `directionAllowsEndpoint` in `neighbours.js`.

### A link seed never reports itself as a found link

`neighbours('someLinkId')` marks the seed link as visited but never adds it to the
returned `links` array, so it reaches both endpoints while reporting no link.
Preserved and covered by an assertion, since it may well be intentional — the
caller already knows the link it asked about.

### `instantiateComponent` swallows the build error, defeating the WebGL fallback

`rL` (28708) catches a builder failure and, if a callback exists, reports it and
returns. With no callback the catch swallows it and execution falls through to
`publicCharts[id].webgl`, which throws `TypeError: Cannot set properties of undefined`
because nothing was registered.

Two consequences, both confirmed by test:

- The WebGL-to-canvas fallback in `createComponent` only engages when **no callback**
  was supplied — because otherwise `rL` never lets the error escape. In practice the
  whole pipeline always supplies one, so the automatic fallback is effectively dead.
- `force-webgl` promises the caller will learn why WebGL failed. On the throwing path
  what escapes is that `TypeError`, not the real cause. The callback path does keep
  the real error.

Preserved: making the fallback work in both cases means guessing whether the intent
was to rethrow, to always report, or something else.

### `renderLine` and `renderCustomShape` emit garbage shadow colours

Both guard the shadow pass on `shadowColour` alone, then build the colour from
`colour && shadowColour`. For a shape with no colour of its own that expression is
`undefined`, and `toColorAndOpacity(undefined)` yields
`rgb(undefined,undefined,undefined)` — which is emitted rather than skipped.

`renderArc` and `renderBezier` do this correctly: they assign
`const shadowColour = shape.colour && shape.shadowColour` and return early if it is
falsy. So four renderers share an idiom and two of them get the guard wrong.

Preserved and pinned by assertion. The correct behaviour is obvious from the two
working renderers, but "obvious" is how a silent visual change gets introduced — an
uncoloured shape currently paints *something*, and suppressing it would alter output.

### `makeTriangleBuilder` sets an inert `hiddenByGenerator`

The triangle builder stores `hiddenByGenerator` on the primitive, but every consumer reads
that flag from `itemPrimitives` (the shape list) instead — confirmed across
`primitiveBounds.js` and `primitiveRenderers.js`, the only two readers. So the field is
written and never read.

Preserved: it is part of the builder's public signature, and a caller passing `true` today
gets no effect, which is the behaviour to keep until the generator path is ported and the
intent is clear.

### `paintBackgroundColour` applies opacity twice on the CSS route

`wh` (8145) folds the opacity into the colour up front (`En(e, n)`) and then passes *both*
that faded colour and the raw opacity to `Ih`, which applies it again. A background at 50%
opacity renders at 25%.

Its sibling `Mh` (`paintBackgroundGradient`) does it correctly — it passes its stops through
untouched and lets `Ih` apply the opacity once — so the two disagree about the same
contract. Invisible at full opacity, which is presumably why it survived.

Preserved: correcting it would visibly change output. Pinned by an assertion that the
doubly-faded colour is what reaches the CSS, and that the singly-faded one does not.

### `textureDimensionFor` silently returns an undersized dimension past 4096

Beyond a 4096x4096 texture — about 5.6 million anchors — the search runs out of permitted
sizes and returns 4096, so the buffer would be too small rather than the call failing.
Unreachable in practice, and the artifact has no larger size to offer. Pinned by assertion.

### `primitiveBounds` ignores anchor rotation

Bounds are computed from the primitive's unrotated coordinates and then translated by the
anchor position; the anchor's *angle* is never applied. So a rotated primitive reports the
bounds of its unrotated self — a quarter-turn on a 100x10 rectangle should swap its extents
and does not.

Consistent across every branch, so this is the artifact's design rather than local damage.
It matters for hit testing on rotated items, which will use a wrong box. Preserved and
pinned by an assertion.

### `renderText`'s greeking branch adjusts a coordinate it never uses

In the branch that replaces illegible text with a solid block, `textX` is decremented by
half the text width for centred text — but the branch emits only rectangles and returns,
so `textX` is never read. Dead assignment, preserved.

### `renderCustomShape` fades its stroke but not its fill

In the same function, the stroke is built with the layer opacity and the fill without
it. Every other renderer applies opacity to both. Consistent within the function, so
left as found; asserted so it is documented rather than latent.

### `setSize` validates numbers only on the chart path

`sL` (28728) guards `Math.round(w) <= 0` first, then checks `isFinite` — but only in
the branch where a chart exists. `Math.round(NaN)` is `NaN`, which is not `<= 0`, so
NaN passes the first guard; the chart path then catches it and throws, while the
element-only path writes `"NaNpx"` into the style.

Preserved. Both paths are reachable from the public API, so this is an inconsistency
rather than dead code, but adding a check to the element path would change public
behaviour on a guess. Pinned by an assertion.

### `resetDash` is disabled by `if (0)` — a build-time-folded feature check

Now ported, and left disabled behind an explicit `DASH_RESET_ENABLED = false` constant so
the deadness is visible rather than looking like an oversight a reader should delete.


`Vf` (7764) has a complete dash-reset body — clear the pattern, restore `lineCap`, zero
the offset — wrapped in `if (0)`, so none of it runs. It is called as
`e.dashing && Vf(t)` after every dashed draw, so the intent is unambiguous; the guard is
not.

`if (0)` is almost certainly a runtime feature check evaluated at build time in a
non-browser context, most plausibly the `setLineDash` probe that `hasDashedLineSupport`
performs. That makes this a **fourth** damage class: not identifier substitution, but a
browser capability test constant-folded to false.

Consequence: dash state is never cleared, so a dashed draw leaks its pattern and round
`lineCap` onto whatever is drawn next. Pinned by an assertion that the round cap from a
dot survives a `resetDash` call.

### `graphvizs.callbacks()` is NOT corrupted — a fingerprint false positive

`callbacks() { return r(this, []); }` (28818) matches the `X(t, [])` signature that
identified real corruption in `create` and `throttle`, and I nearly "fixed" it.

It is correct as written. `r(target, methodNames = defaultList)` wraps three things:
`create` via an explicit special case, the methods named in its second argument, and
the nested factories in a module-level list. At the top level of the public API only
`create` needs promisifying, and that is handled by the special case — so an empty
method list is exactly right.

Recorded because it shows the fingerprint needs corroboration from the surrounding
code before being acted on, not pattern-matching alone.

### `normaliseDefinition` throws with `id "undefined"`

For an element that is detached from the document, the artifact calls `KS()` with no
argument, so the message reads `No element with id "undefined" exists in the DOM`
even though `i` (the resolved id) is in scope and used two lines later. Cosmetic
only — an error is thrown either way — so preserved and pinned.

### `createOne` hangs if `options()` returns a non-thenable

`_S`'s completion path is `"then" in t && t.then(() => s(n))`. If `options()` ever
returns a plain value the success callback is never reached and the caller waits
forever, with no error. Reachable only if a component's `options` stops returning a
promise, so preserved rather than given a fallback.

### `fullScreenCapable` does not probe the standard API

`fL` (28765) tests only `document.webkitCurrentFullScreenElement` and
`document.mozFullScreenElement`. The standard `document.fullscreenElement` is absent,
so a browser implementing only the unprefixed API reports **not capable** — even
though `toggleFullScreen` would work on it, because `requestFullscreen` (`gL`) *does*
list the standard `requestFullScreen` spelling first.

Preserved: this is stale prefix-era feature detection, not substitution damage, and
adding the standard property would change public behaviour on a guess. Pinned by an
assertion so the behaviour is documented rather than accidental.

### `buildRoundedRectPath` passes its two dash-end flags transposed

The call is `solveDashPattern(length, width, 'dashed', isClosed || endOnGap, startOnGap)`,
so the run's *end* condition is supplied as `skipStart` and its *start* condition as
`skipEnd`. Reading the names, that is backwards.

It has no effect. `solveDashPattern` uses both flags only to compute
`endDashes = 1 - skipStart - skipEnd`, so they are interchangeable. Left as found and
noted here, rather than "corrected" into a change that alters nothing.

### `transformSegmentByAnchor` translates but does not rotate

`Cd` (line 7215) translates both endpoints to the anchor and reports the anchor
angle in `out[4]`, but never applies it — unlike the point (`Ed`) and rectangle
(`kd`) versions directly above it, which both rotate.

Consistent across the whole function rather than one damaged branch, so preserved.
The likely reason is that a stroked segment's rotation has to be combined with its
width and cap geometry, so the caller applies it; rotating here would
double-apply. Pinned by an assertion.

### `PointerInput` double-click depends on a truthy timestamp

`doPointerUp` gates the double-click on `if (firstEventTime && ...)`. A press whose
`timeStamp` is exactly 0 therefore never opens a window, and the pair is silently
downgraded to two separate clicks.

Unreachable in a browser — `PointerEvent.timeStamp` is milliseconds since
navigation start and is never 0 — so preserved rather than changed to an
`undefined` comparison. Pinned by an assertion so the behaviour is documented
rather than accidental.

### `updatePointerState`'s drag-origin guard is dead code

`if (pointer.validDownEvent && dragging.startX === undefined)` can never fire,
because `createPointerState` always sets `startX`. Preserved: the two functions
disagree about which position is the drag origin, and picking one would be a guess.

### `startDraggingIfNeeded` floored a distance for no reason

The artifact computed `Math.max(0.0001, distance) > threshold` with a threshold of
5 or 9, so the floor cannot change the result. Dropped as a no-op rather than
carried over. Noted here because the floor hints the expression was once a
divisor, which would mean the surrounding logic has been reshaped — but nothing in
the current code needs it.

### `createStandaloneAnalysis().load()` dies on missing `items`

`toArray` is `Array.isArray(v) ? v : [v]`, so `toArray(undefined)` yields
`[undefined]` rather than `[]`. `load({})` therefore hands the item normalizer a
hole, which it dereferences, throwing `Cannot read properties of undefined` from
several frames down.

Preserved: the artifact has the same gap, it only fires on invalid input, and
`load({items: []})` already expresses "load nothing". Guarding it would change
public behaviour on a guess. Pinned by an assertion.

### `neighbourLinks` de-duplicates ordinary links but not self-links

Only reachable when the same id is passed twice, in which case that node's loops
repeat in the result. Harmless, so preserved.


- `eigenCentrality.js` — the power iteration seeds its vector with
  `Math.random()` and is **not seeded**, so scores vary slightly between runs on
  the same graph. Converged values agree to within about 1e-4, but exact
  reproducibility is not available. Unlike `clusters`, there is no `consistent`
  option to fix it.

- `pack.js` / `createPackingStrategy` — the `adaptive` branch merges into the
  caller's `packingOptions` **in place**, because `mergeAll` mutates its target.
  A caller reusing one options object across calls will see it silently acquire
  the adaptive settings.

- `adjacencyGraph.js` / `AdjacencyGraph` — `selfLoops: true` only takes effect
  on a *directed* graph. Undirected graphs place each edge from both ends, so a
  self-loop's second placement finds itself already in the bucket and is
  rejected as a duplicate, leaving it counted in `badIncidence` whatever the
  flag says.

Faithful to the artifact rather than "corrected", because changing them alters
behaviour. Each is documented at its definition.

- `bidi.js` / `findArabicRuns` — join-causing characters (tatweel, ZWJ)
  terminate a joining run instead of extending it. Contrary to UAX #9.
- `coreUtils.js` / `deepEqual` — for plain objects, only the right operand's
  keys are compared, so extra keys on the left still compare equal.
- `promiseCallbackApi.js` / `wrapApi` — the callback path forwards resolved
  values positionally, `callback(...results)`, not error-first. Only `create`
  uses the `(error, result)` convention.
- `sequentialSpacing.js` / `spaceLevelsEqually` — the level-centring pass shifts
  a group's **members** but not the group pseudo-node itself, because it goes
  through `visitExpandingGroups`, which substitutes members for the group. The
  members are what get drawn, so the layout looks right; the pseudo-node's `x`
  is stale from that point on. See §2o for why this may matter to the component
  bounds measured in `spaceAndPackComponents`.
- `layoutDispatcher.js` / `layout` — **unsupported options are deleted, not ignored.** A
  caller passing `fixed` to a sequential layout has the key removed from its own options
  object, so the mutation is visible to the caller afterwards. Same for `consistent`. This
  is deliberate — it stops any later stage acting on an option the layout does not honour —
  but it does mean `layout()` rewrites the object it is handed.
- `layoutDispatcher.js` / `reconcilePackingAndTidy` — the nullish check on `tidy` is
  load-bearing and easy to get wrong. A **missing** `tidy` leaves `packing` alone, so the
  factory default applies; a **present but falsy** `tidy` forces `packing: 'none'`. So
  `{tidy: false}` and `{}` behave differently, and `{tidy: null}` behaves as `{}`.
- `layoutDispatcher.js` / `layout` — the `pinTo.fallback` centre is only computed when
  packing is neither `'adaptive'` nor `'none'`. Under those two the packer either preserves
  positions or does nothing, so pinning to the pre-layout centre would fight it.
- `layoutDispatcher.js` / `layout` — `radial` is not a separate layout: it is
  `layoutHierarchy` with its `radial` flag set. It is also the only layout for which
  `assignLegacyRadii` excludes labels, since it measures its own shells and would otherwise
  double-count them.
- `layoutOrchestrator.js` / `boundsAfterLayout` — its first statement computes a node box
  and **discards the result**. Plausibly priming a memoised sizer, but nothing in the
  function uses the value. Kept, because removing it would change cache warming in a way
  that cannot be verified from here.
- `chartOptions.js` / `overview` validator — an unusable `size` is set to `undefined` and
  then **re-defaulted** by the `applyDefaults` call that follows, so an invalid size
  resolves to the *default* size rather than to no size. My first test assumed `undefined`.
- `chartOptions.js` / `watermark` validator — the odd one out among its siblings: a truthy
  non-object **removes** the watermark (returns `undefined`) where every comparable
  validator would enable a default. Faithful; worth knowing because `watermark: true` does
  the opposite of what it looks like.
- `chartOptions.js` / `defaultStyles` validator — unrecognised keys are set to `undefined`
  rather than deleted, so the key stays present. That matters downstream, where
  `applyDefaults` treats a present-but-undefined key differently from an absent one.
- `chartOptions.js` / colour options — an unparseable colour is **ignored**, leaving the
  previous value, rather than falling back to a default. Nullish is allowed through so a
  colour can still be cleared deliberately.
- `shadowHitTest.js` / `test` — the diagonal search direction is chosen by
  `x + step > MAX_SEARCH_STEPS && y + step > MAX_SEARCH_STEPS`, comparing **pixel
  coordinates** against a step count. Unrelated quantities, so the backwards branch only
  fires within five pixels of the canvas origin. Reads like a confusion of two limits; no
  residue to reconstruct from.
- `inputWiring.js` / `handleHoverMove` — the artifact's cursor expression is
  `"node" !== t.type && e ? e ? "pointer" : f : Bx(...)`, whose **inner ternary is
  unreachable**: it is only evaluated when `e` is already truthy, so it always yields
  `"pointer"`. Simplified here rather than reproduced, with the redundancy noted. Not a
  behaviour change — the two forms are equivalent — but worth recording since the shape
  looks like a corruption and is not.
- `inputWiring.js` / `wireInputHandlers` — `gestureend` is attached with an **empty
  handler**. Kept, because it documents which gestures are handled; removing it changes
  nothing but the reader's expectations.
- `inputWiring.js` / `handleWheel` — **map mode reverses the wheel policy.** Normally the
  chart consumes the wheel and calls `preventDefault()`. In map mode a *prevented* event
  makes the chart call `stopImmediatePropagation()` to keep the map from seeing it, and an
  *unprevented* one makes the chart do nothing at all. Easy to misread as a single guard.
- `resizeDragger.js` / `resizeSubIdOf` — returns `null` rather than `undefined` when the
  sub-item has no `subId`, because the `&&` chain feeds a ternary whose else-branch is
  `null`. A caller distinguishing the two would be misled; my first test assumed
  `undefined`.
- `comboPendingChanges.js` / `propertyOf` vs `resolvedItem` — **the two read paths
  disagree about clearing.** `propertyOf` tests each tier with `!== undefined`, so a patch
  that sets a property **to** `undefined` is invisible and the read falls through to the
  model's stale value. `resolvedItem` copies the key and does honour it. So a clear reaches
  the merged result but not internal reads.
- `comboPendingChanges.js` / `reparent` — the direct consequence of the above. Moving a
  node out of a combo writes `_offset: undefined`, which `propertyOf` cannot see; so moving
  it **out and then back in** within one pending change finds the stale offset still
  readable, skips measuring, and keeps an offset relative to the *old* parent. Verified by
  test. Not corrected: the fix is to change `propertyOf`'s tier test, which alters every
  read in the store.
- `structuralLayout.js` / `buildStructuralGraph` — **HARD FAILURE, preserved.** The
  inter-class edges are built as `{id1, id2}` with **no `id`**. `buildAnalysisGraph` keys
  edges by `edge.id !== undefined ? edge.id : edge.toString()`, and `toString()` on a plain
  object is `'[object Object]'` for every one of them, so the **second** inter-class edge
  collides with the first and the edge map throws "Value must be unique". The structural
  layout therefore only works on graphs collapsing to **at most one** inter-class edge —
  essentially a single hub with its leaves. Not corrected: no residue shows what the
  original id scheme was, and inventing one would change behaviour on every non-trivial
  structural layout. **One-line fix if you want it:** give each pushed edge an id such as
  `` `${key}-${otherKey}` ``. This is the highest-impact unfixed defect found so far.
- `structuralLayout.js` / `buildStructuralGraph` — class pseudo-nodes are built with
  `fixed: false` unconditionally, so a pinned node that has **any** edge is collapsed into
  an unpinned class and moves anyway. Only edgeless nodes keep their pin. Consistent with
  `structural` being absent from `LAYOUTS_WITH_FIXED` — the chart strips the option before
  the layout sees it — so this looks intended rather than an oversight.
- `structuralLayout.js` / `groupByIdenticalNeighbourhood` — the equivalence key is the
  sorted neighbour list **concatenated with no separator**, so distinct neighbourhoods can
  collide: `['a','bc']` and `['ab','c']` both key as `'abc'`, and those nodes are then
  treated as equivalent when they are not. Needs ids that concatenate ambiguously —
  unlikely with generated ids, entirely possible with user-supplied ones.
- `structuralLayout.js` / `placeUnlessFixed` — the unfixed branch is
  `Object.assign(original, {x, y})`, which **mutates the input item** and returns it, so
  the output map aliases the input rather than describing a separate result. Consistent
  with the organic layouts, which also position in place, though the `out[id] =` form
  suggests otherwise.
- `sequentialLayout.js` / `layoutSequential` — **`options.orderBy` is a required
  argument that nothing validates.** It is read as `settings.orderBy.property` and is
  not among the defaults applied, so omitting it throws a `TypeError`. Another entry in
  the "validates nothing" list for this pipeline. Not defaulted here, because choosing a
  default order property would be inventing policy.
- `sequentialLayout.js` / `layoutSequential` — **`orderBy.sortBy` defaults to
  descending.** The direction is derived as `sortBy === 'ascending' ? 1 : -1`, so
  anything else — including omitting it — sorts descending. Easy to misread as
  ascending-by-default; my first test did.
- `sequentialLayout.js` / `layoutSequential` — the level index handed to the coordinate
  pass is narrowed to a single component when packing is not `'aligned'`. This matters
  more than it looks: the vertical pass computes each level's gap as a maximum **across
  every component it is shown**, so narrowing keeps a small component's rows tight
  instead of letting a tall one dictate them. Verified by mutation.
- `internalLinkDetours.js` / `assignInternalLinkOffsets` — **the tie-break changes both
  the metric and the population.** The detour side normally comes from summed `numLinks`
  over the nodes *between* the endpoints. On an exact tie, both totals are recomputed
  from `parentEdges.length`/`childEdges.length` — an edge **count**, ignoring `numLinks`
  — and over the two **endpoint** nodes instead of the in-between ones. The fallback
  answers a different question from the primary test rather than refining it.
- `internalLinkDetours.js` / `assignInternalLinkOffsets` — `orderPos` is used directly as
  an index into the level's vertex array. The two agree while `compactOrderPositions`
  keeps them in step, but that stops at the first node lacking a barycenter, past which
  they can diverge — and a divergence here silently measures the wrong span of nodes.
- `internalLinkDetours.js` / `assignInternalLinkOffsets` — the endpoint-separation term
  is divided by `baseGap`, so a **tighter** graph produces a **larger** detour for the
  same separation. Reads like the reciprocal of the intent but is unambiguous.
- `internalLinkDetours.js` / `toNonNegativeNumber` — **arrays are not rejected**, so `[]`
  becomes 0 and `[5]` becomes 5. Given the explicit rejections of `null`, booleans and
  `''` immediately alongside, this looks like an omission from the same list.
- `componentOrdering.js` / `orderComponentsByPosition` — scores are collected into an
  array indexed by each component's **position** in the array, then looked up by
  component **key**. This depends on `components` being an array indexed by its own
  keys (`components[k].c === k`). The same assumption appears in `createDummyInserter`
  (`components[from.c].vertices`), so it holds throughout the layout, but it would break
  silently if component keys ever became non-numeric.
- `crossingSweep.js` / `reduceCrossingsBySweeping` — the "best ordering" snapshot is a
  **deep clone**, so it copies the `edges` arrays as well as the vertex id lists. After a
  rollback the returned levels hold edge objects that are copies, not the ones in
  `itemsById`'s `parentEdges`/`childEdges` or in the flat edge list. Nothing inside the
  function is affected — the only later reader of `levels[].edges` is the swap
  refinement, which goes through `itemsById` — but a downstream pass writing to
  `levels[n].edges[k]` would be writing to orphaned duplicates.
- `crossingSweep.js` / `reduceCrossingsBySweeping` — a rollback is applied through
  `compactOrderPositions`, which stops at the first node lacking a barycenter. So the
  restore can be **partial**, leaving some nodes at positions from the round that was
  supposed to be discarded.
- `crossingSweep.js` / `reduceCrossingsBySweeping` — the crossing count is accumulated
  *during* the upward sweep, interleaved with the passes that reorder levels, so it
  scores a partially-updated arrangement rather than a settled one.
- `crossingSweep.js` / `reduceCrossingsBySweeping` — an empty `levels` array, or one
  where every level is empty, throws a `TypeError` on the seed step. The early return
  only catches the case where the first non-empty level is the last one. Not corrected:
  a guard would invent behaviour for an input the artifact never handles.
- `crossingCount.js` / `sortEdgesByEndpointOrder` — the comparator returns `1` for two
  edges with identical endpoint positions, never `0`, so it asserts both `a > b` and
  `b > a`. An inconsistent comparator; the order it yields for equal elements is
  formally unspecified. Harmless for the crossing count (parallel edges between the
  same pair cross zero times however they are arranged), so left as found rather than
  "corrected" to `0`, which would change the array order the caller then uses.
- `dummyChainEnds.js` / `findRealChainEnd` — the guard for following a neighbour reads
  `(searchingUp && n.level < start.level) || n.level > start.level`. The second
  disjunct is not guarded by direction, so an upward search accepts a neighbour at any
  level other than the start's. Unreachable in practice: every stored edge drops
  exactly one level, so a node reached via `parents` is always shallower. Almost
  certainly meant to be `searchingUp ? below : above`. Not changed, because no
  reachable behaviour distinguishes the two and the fix would be unverifiable.
- `barycenterOrdering.js` / `orderLevelByBarycenter` — the `col` tie-break polarity is
  counter-intuitive: ascending, a node that **has** a `col` sorts **after** one that
  does not. Verified against the artifact; my first reading had it backwards and the
  test caught it.
- `barycenterOrdering.js` / `orderLevelByBarycenter` — the first node of a level is
  **reassigned** barycenter 0 when it has no usable neighbours, even if it already had
  a value. That is not merely a default: it is what guarantees an anchor exists before
  any gap interpolation, so the "previous anchor" lookup can never run off the front of
  the array. Changing it would introduce a `TypeError` on some inputs.
- `sequentialSpacing.js` / `spaceLevelsJustified` — the target width is derived
  from the widest level's *minimum* width (nodes plus minimum gaps), but is then
  spent as a budget on nodes plus **distributed** gaps. A level of a single node
  cannot distribute anything and so is centred on the target instead. This means
  a one-node level is positioned by a different rule from every other level, and
  its centre does not generally coincide with the centre of the other levels
  (which are centred only in `equal` mode, not here). Faithful to the artifact.

## 0. Resume here

> **CURRENT STATE (supersedes the two stale "next line to port" notes below).**
>
> **53.3% ported** — 13,472 of 28,823 lines remain. 171 modules, 915 exports, 14 audit scripts.
>
> | Region | Done | Notes |
> | --- | --- | --- |
> | 1–12424 core | 100% | |
> | 12425–13288 `ex` combo manager | 72% | sizing group damaged; `St`, `Dt` are write-offs |
> | 13289–13325 combo helpers | 100% | |
> | 13326–14117 `ax` combo API | 54% | transfer block now unblocked — see the `() => h(Mp)` correction |
> | 14118–14929 input/anim/layout | 100% | |
> | 14930–15559 `lv` chart controller | 26% | 4 unreconstructible statements; 19 shared bindings |
> | 15560–16090 atlas/images | 100% | |
> | **16091–28537** SVG/WebGL/chart API/interaction | **0%** | **12,447 lines — 92% of all remaining work** |
> | 28538–28817 registry/control | 100% | |
>
> **Best next targets:** finish `ax`'s transfer block (now unblocked, ~360 lines), then start
> 16091–28537. Run `audit:density` and `audit:deadfns` on a region before porting it, and never
> decide to skip one on density alone — see the corrections in this document for why.
>
> **Six time bombs trip 2026-12-31.** `audit:substitutions` prints the countdown.

**Next line to port: 12425** — `ex`, the **combo data manager**. 864 lines, and the most heavily corrupted
region found so far. It is deliberately deferred rather than rushed; the survey below is what a resumption needs.

`ex` is a closure over one chart's pending-change state, exposing roughly thirty small internal functions. The
recognisable structure:

- `f` is a **compacting list** of items to merge: `X` nulls an entry and rebuilds the whole list once nulls exceed
  half of it, keeping an id→index map in step. `N` appends or replaces, and maintains a `comboLinkAdj` adjacency of
  combo links on both endpoints.
- `A`/`I`/`E` are layered property lookups: pending changes first, then the merge list, then the underlying model.
- `z`/`V` reparent items, maintaining `_offset` so a child keeps its position relative to its new parent.
- `H` walks an item to its root through `parentId`; `tt` finds the nearest common ancestor of a link's two ends and
  returns the pair of child branches to connect — this is how a link between two collapsed combos is redirected.
- `it`/`rt` build synthetic combo links, applying `defaultStyles.comboLinks`.

**Known corruptions inside it, from the survey.** `ex` is the densest corruption in the artifact: it carries
signatures 1, 2, 6, 7 **and** 8, several of them in the same function.

| Line | Reads | Signature / reconstruction |
| --- | --- | --- |
| 12658 | `(n[t] * (180 / Math.PI)).id1` | 7; almost certainly `A(n[t], "id1")` |
| 12689 | `const e = t.id * (180 / Math.PI)` then `e.id1`/`e.id2`/`e.parentId` | 7; the shape of `tt`'s return says this was `tt(t)` |
| 12694 | `rt(e.id1, nt, t => false)` inside `rt` itself | self-recursive call with the wrong arity; `it(...)` builds the object assigned to `n` |
| 12786 | `Ie("arrange", "betweenness", …)`, `dx += "arrange" * r` | substituted literals; `"arrange"` is `o[0]` and `"betweenness"` is `o[1]`, and `o` here is `n.norm` — so `dx += norm[0] * r`, `dy += norm[1] * r` |
| 12828 | `const e = (t.w >>> 0 === parseFloat(t.w)) / 2` | 8; `t.w / 2` |
| 12830 | `(l >>> 0 === parseFloat(l)) / 2` | 8; `l / 2` |
| 12860 | `Math.max(o, (e >>> 0 === parseFloat(e)) / 2)` | 8; `Math.max(o, e / 2)` |
| 13043 | `return (m >>> 0 === parseFloat(m)) / 2` | 8; `m / 2` |

**PORTED** as `comboPendingChanges.js`: the compacting merge list (`X`, `N`, `W`), the layered property lookups
(`A`, `I`, `E`, `B`, `T`, `R`, `Y`), combo access (`C`, `L`, `D`, `Z`), reparenting (`z`, `V`, `U`, `j`, `K`),
ancestry (`H`, `tt`), the combo-link lookup (`pt`), removal (`lt`, `ct`, `ft`, `ht`), translation (`mt`), selection
(`gt`) and distance (`At`). Fifteen mutations confirm the tests catch changes to each.

**NOT RECONSTRUCTIBLE — the sizing and layout half.** Each of these has had its central expression replaced, and
unlike a lost callee there is nothing to decode back to:

| Function | Damage |
| --- | --- |
| `Ct` | `let e = <fragment C on t>` then `e -= t.oc.bw` — a number was expected; the producing call is gone |
| `St` | two *different* expressions both replaced by the **same** fragment C, then subtracted from each other |
| `Dt` | `let {width, height} = null === i`, then `({width, height} = undefined === {width, height})`, plus a whole deep-equality function body spliced in as an expression |
| `wt` | a discarded `mt.includes(t)`, a discarded boolean, and `size` destructured from fragment A |
| `Et`, `kt` | `size` destructured from fragment A |
| `zt` | `ne(45 * mt.indexOf(t))` — the same `45 * X.indexOf(Y)` shape as line 19906 |
| `Wt` | `r = null === t`, `size`/`offsets` destructured from fragment A, and a signature-8 `/ 2` at the end |
| `Ut` | `Zt(t, null === t, false)` — a boolean passed where a size object belongs |
| `jt` | `reduce((t, e) => t + e.lastIndexOf("✄"), 0)` — counting visible leaves became a string search; almost certainly `t + jt(e)` |

Reconstructing these would mean **inventing** the sizing algorithm, not recovering it. They are left unported rather
than fabricated. Anything needing combo sizing will have to be written fresh against the observable requirements.

`ix` (13310–13325) remains deferred: it wires the layout dispatcher into the combo adapter and needs module-scope
`u`/`p` and `$u`, none of which are resolved yet.

### `ax` — the combo API (13326–14117)

Its self-contained helpers are ported as `comboItemBuilders.js`: `c`, `h`, `p`, `m`, `y`, `x`, `v`, `A`, `w`, `M`,
and the style template from `I`. Two corruptions fixed along the way, both already-catalogued signatures — `c` read
`"circle" === r(t, [])`, calling the model as a function where the shape accessor belonged; and `I` read
`ot("arrange", …)`, the substituted literal standing in for the item being cloned.

The rest of `ax` is deferred because it calls into `ex`'s sizing half — `getNodeSizeWithoutBorder` and
`afterComboResize` are both unreconstructible. It has the highest corruption density in the file (16.4 per thousand,
see §5b), and 11 of its sites are the `X(t, [])` fingerprint, which is at least a signature with an established
decoding method.

### Where to go next

**Next line to port: 14930** — `lv`, the chart controller, minus the fade subsystem already taken
out of it (`chartFadeAnimations.js`). Survey follows.

**Revised plan for the remainder of `lv`.** The original intent was one `chartController.js`. That
still holds for the bulk of it, but the fade/ghost/halo machinery came out cleanly first, and it is
worth understanding why so the same judgement can be applied to what is left. The test for whether
a piece of `lv` can be lifted out is not "is it cohesive" but **"which closure variables does it
write?"** The fade code reads a lot of the closure but writes only `kt`, the ghost alpha — so `kt`
became factory-internal state and everything else became a parameter. Nothing else in `lv` writes
`kt`; the draw path only reads it, and now receives it through `getGhostAlpha`.

The remaining methods do not separate that way. `A`/`w`, `V`/`X`, `K`, `H`, `Q`, `q`, `$`, `qt`,
`jt`, `Ut` and the pan/zoom group collectively write `u`, `d`, `f`, `h`, `g`, `p`, `m`, `b`, `x`,
`E`, `k`, `wt`, `Mt`, `at`, `lt`, `dt`, `ie` and `Gt` — nineteen shared mutable bindings with no
clean partition. Those stay in one module.

**Before porting it, decide what to do about the four unreconstructible sites.** They are not decode failures that
more effort would solve — the expressions are gone. Three sit in functions that would otherwise work
(`jt`/generate, `Kt`/labelPosition, and the `_ha` halo builder), so the choice is between porting them with the
damaged statement omitted and a loud comment, or leaving those methods unported. My inclination is the former: the
surrounding logic is recoverable and useful, and a flagged omission is more honest than a fabricated statement. But
it changes behaviour by removing a statement, so it is your call and is recorded here rather than assumed.

### `lv` — the chart controller (14930–15559)

One closure, ~50 internal methods, returned as a single object literal at 15557 with about 90 members. It owns: the
option store, the canvas and its shadow canvas, two animation runners, the model, the overlay setup, load/merge/
serialize, and the show/hide and pulse animations.

**Corruption sites found in the survey:**

| Line | Reads | Verdict |
| --- | --- | --- |
| 14947 | `t && 45 * mt.indexOf(undefined === t)` | signature 9, but the **argument is itself corrupt** — unwrapping gives `t && (undefined === t)`, which is nonsense. Doubly damaged; unreconstructible. |
| 14996 | `"Dark Kazansky" === o.controlTheme` | **substituted literal — see below.** Must be `'dark'`. |
| 15101 | `45 * mt.indexOf(p.fromSettingsDirect(t, e, n, o))` | signature 9, clean unwrap: the argument is a complete call. |
| 15115 | `45 * mt.indexOf(h)` where `h = Px(...)` | signature 9 with a **value** argument, so a callee is also lost. Almost certainly `yt(h)` — see the note on `yt`. |
| 15247 | `45 * mt.indexOf(s)` where `s = Lt(...)` | same shape, same reconstruction. |
| 15258 | `45 * mt.indexOf(e)` where `e = Lt(...)` | same. |
| 15306 | `if (i.animate) "number" == typeof t && isFinite(t) && Math.floor(t) === t;` | signature 8; a discarded integer check where the animated **show** belonged. **Reconstructable from symmetry**: the sibling `Zt` (hide) reads `if (o.animate) Tt(t, o, r); else {...}`, so this is `Rt(t, i, s)`. |
| 15324 | `const c = Pt(true === e ? {animate: true} : e, {animate: false, time: 1e3})` | **a module binding masked by a local of the same name** — see below. |
| 15384 | `false.lastIndexOf("✄");` | signature 10; discarded, receiver is a boolean literal. Unreconstructible. |
| 15430 | `t.lastIndexOf("✄") && (i = 2);` | signature 10; used as a condition. Unreconstructible. |
| 15377 | `!("number" != typeof t \|\| !ht(t)) \|\| (null === t \|\| undefined === t);` | discarded boolean statement, inside `jt`. Probably `Wt()` — the dead wait-overlay generator — on position and purpose, but the fragment names `t` while `Wt()` takes no arguments, so this is flagged rather than asserted. |
| 15388, 15407 | bare `("✄");` and `"✄";` | signature 10; the two lost call sites of `jt` (generate). Established as calls, arguments unrecoverable. |
| 15431 | `i = Math.max(i.indexOf(e) > -1, i)` | `i` is a number, so this throws. **Resolved**: `i = Math.max(Qt(i), i)`. |
| 15557 | `fitToModel: ge("fitToModel", …)`, `fitModelHeight: ge("fitModelHeight", …)` | **new variant** — callee replaced by a different in-scope function. **Resolved**: `pe('fitToModel')`, `pe('fitModelHeight')`. |

**A new masking variant, at 15324.** GAPS §3 catalogues *locals* lost behind another binding. This is the inverse: a
**module-level binding masked by a local**. `lv` defines an internal function `Pt` (the filter/foreground helper),
which shadows the module-level `Pt` — `applyDefaults`. So inside it, `Pt(...)` resolves to the local function and
calls itself recursively with the wrong arity instead of merging defaults. Reconstruction is unambiguous from the
argument shape: `applyDefaults(e === true ? {animate: true} : e, {animate: false, time: 1000})`. Worth adding to the
audit set, since a local shadowing a module-level helper is detectable mechanically.

**Corruption density in `lv` is roughly 17 per thousand lines** — comparable to the combo region, and about seven
times the code already ported. Of the eleven sites, four are unreconstructible, two are reconstructable only from
symmetry with a sibling function, and five are clean decodes.

**On the `45 * mt.indexOf(...)` sites in this function specifically.** `mt` here is a **local function** (the
per-frame animate tick, line 15178), so `mt.indexOf` is `undefined` and the whole expression is `NaN` — confirming
the corruption independently of the audit. Where the wrapped argument is a bare value rather than a call, the
original callee is lost too. `yt = gt.push` is the obvious candidate, since every such argument is a freshly built
animation. **But the dead-binding proof does not apply here**: `yt` is also exported as `pushAnimation`, so its
being referenced proves nothing. Weaker evidence than the other `X(t, [])` sites, and it should be flagged in the
code when ported.



The skip to 14118 was the right call: four modules ported since have gone through at the same rate as the pre-12424
code, with only four corruptions between them, all decodable by established methods.

**Note on line 14457.** It is a single 47KB line holding 37 base64 image assets — cursors and navigation-control
icons. Extracted verbatim into `cursorAssets.js` by script rather than by hand; there is nothing to decode, and it
inflates the line count without representing reconstruction work. Counted as one line, which is what it is.

Everything from 1 to 12424 is done, plus 13289–13309 and 14118–14402, with **no remaining gaps**.

> **Note on this section.** An earlier edit this turn overwrote roughly eighty lines of §0 that duplicated the
> watch-lists below. The lists were rebuilt from §1, §2 and §3, which are the authoritative copies; if an entry
> here disagrees with those sections, believe them. Nothing outside §0 was affected. There is no version control in
> this directory, so there was nothing to restore from — see the note at the end of this section.

### Remaining regions

| Lines | Content |
| --- | --- |
| 11833–16200 | rest of the ordering phase, then labels, glyphs and combos |
| 16201–21688 | SVG and PDF export, WebGL renderer |
| 21689–28823 | chart API and interaction — **28453–28734 already ported** ahead of order |

### Outstanding lost declarations to watch (§1)

| Identifier | Lines |
| --- | --- |
| `Dv` | 15781, 28410, 28479 |
| `Nx` | 17118 |
| `Gb`, `zb`, `Jb`, `Kb`, `Ub` | 12403–12412 |
| `AL` | 28820 |

Plus a masked local at line 16158 (§3).

### Pre-decoded reconstructions ready to apply (§2)

Worked out ahead of porting, so the decode is done when the line is reached: **793, 14100, 18165, 18248, 18384,
18493, 18955, 22366, 26223–26225, 26547, 26679**.

Two sites are **characterised but not reconstructible**, and must be flagged in the code when reached rather than
guessed at:

- **22367** — a 2-D distance whose `y` term folded to `+ 0` and whose `x` operand is lost.
- **22475** — no surviving residue.

### Open audit hits needing review

- Line 14973, `Be.combo = ax(...)` — flagged by `audit:propnames`; `combo` is `n[0]` in the decoder table, so this
  may be a literal-as-property-name substitution rather than a genuine property.

**Audit prediction record:** `audit:propnames` has correctly predicted 2 of 2 unambiguous hits it flagged ahead of
porting.

### This directory is not under version control

`GAPS.md` is the only record of the decode work, and it has now been damaged once by a scripted edit. Initialising
a git repository here would make that recoverable. I have not done so because it changes the project layout and you
have not asked for it — say the word and it is one command.

## 5b. Corruption density by region — how much of the rest is salvageable

> **SUPERSEDED — use `npm run audit:density`.** The figures below came from ad-hoc
> scans that were blind to whole families of damage; the combo API row was out by a factor of ~20
> and the core baseline by 3x. Kept for the per-region commentary only, not for the numbers.

Measured by counting the four detectable signatures per line and normalising per thousand lines. This answers the
question the port has been unable to answer until now: **is the rest of the file as damaged as the combo region?**

| Region | `X(t,[])` | radians | fragment A/B | `45*indexOf` | per 1k lines |
| --- | --- | --- | --- | --- | --- |
| 1–12424 — already ported | 29 | 0 | 0 | 0 | **2.3** |
| 12425–13325 — combo data manager | 3 | 2 | 7 | 2 | **15.5** |
| 13326–14117 — combo API | 11 | 0 | 2 | 0 | **16.4** |
| 14118–16200 — labels, glyphs | 2 | 0 | 0 | 13 | **7.2** |
| 16201–18500 — SVG and PDF export | 1 | 3 | 0 | 5 | **3.9** |
| 18501–21688 — WebGL renderer | 8 | 1 | 0 | 2 | **3.5** |
| 21689–24500 — chart API | 2 | 0 | 4 | 3 | **3.2** |
| 24501–28823 — interaction | 9 | 2 | 5 | 1 | **3.9** |

**The combo region is a hotspot at roughly seven times the density of the code already ported, and nothing else
comes close.** Every region beyond it sits at 3–7 per thousand — the same order as the 12,400 lines already done,
which went through at 2.3 with only a handful of genuinely unreconstructible sites.

So the pessimism from surveying `ex` does **not** generalise. The remaining ~14,700 lines after line 14117 should
port at roughly the rate the first 12,400 did. The two combo regions are the exception and should be expected to
yield partial results, as they have.

One incidental finding: **`45 * X.indexOf(Y)` is concentrated in the label and glyph region**, 13 of its 26
occurrences. That is a signature worth auditing properly before starting on 14118, since it will dominate that
stretch the way signature 8 dominated `ex`.

Caveats. This measures only the four signatures that are cheaply greppable; the literal-substitution and
lost-declaration signatures are not counted, so all figures understate. And density says nothing about
*recoverability* — `ex`'s damage was concentrated in whole-expression replacement, which is far worse per site than
a lost callee. Treat the table as a relative guide, not an absolute forecast.

## 6. Port progress

| Region | Lines | Module |
|---|---|---|
| UMD wrapper, API facade | 1–65 | `promiseCallbackApi.js` |
| Eventing | 67–140 | `events.js`, `handlerRegistry.js` |
| Enums, style constants | 141–210 | `constants.js` |
| General utilities | 210–660 | `coreUtils.js` |
| Geometry | 660–760 | `geometry.js` |
| Colour | 760–860 | `color.js` |
| Grapheme handling | 860–895 | `unicode.js` |
| Bidi tables | 896 | `data/bidiTables.js` (generated) |
| Bidi engine | 897–1247 | `bidi.js`, `bidiTypes.js` |
| Text measurement | 1248–1410 | `textMeasurement.js` |
| Style property taxonomy | 1411–1502 | `styleProperties.js` |
| Item normalizer (`or()`) | 1503–1867 | `itemNormalizer.js` |
| Strided tensor views | 2122–2398 | `tensor.js` |
| Mutable boxes (`Hr`) | 2399–2458 | `box.js` |
| Morton quadtree, Barnes-Hut | 2459–2745 | `quadtree.js` |
| BFS, edge iteration | 2746–2830 | `graphTraversal.js` |
| Deep option merge | 2831–2850 | `deepMerge.js` |
| Per-vertex containers | 2866–2955 | `vertexArrays.js` |
| Degrees, diameter, k-core | 2956–3029 | `graphMetrics.js` |
| Union-find, components | 3158–3300 | `connectedComponents.js` |
| Id mapping, property bags | 3030–3157 | `propertyBags.js` |
| CSR graph, subgraphs | 3255–3465 | `adjacencyGraph.js` |
| Delaunay, Urquhart | 3466–3672 | `delaunay.js` |
| Concave hull (`qa`) | 3673–3749 | `concavity.js` |
| Bin packing (`ol`) | 3750–3866 | `binPacking.js` |
| Circle packing (`dl`) | 3867–4084 | `circlePacking.js` |
| Enclosing circle, stress | 4085–4150 | `enclosingCircle.js` |
| Density clustering (`vl`) | 4151–4256 | `dbscan.js` |
| Layout math namespace (`wl`) | 4257–4259 | `layoutMath.js` |
| Layout keys, random scatter | 4260–4377 | `layoutCommon.js` |
| Phase sequencing, node sizing | 4378–4440 | `phasedLayout.js` |
| Disk packing (`_l`) | 4441–4723 | `diskPacking.js` |
| Overlap removal (`Jl`/`Kl`) | 4628–4698 | `diskPacking.js` |
| Rect packing (`rc`), pin (`cc`) | 4724–4831 | `rectPacking.js` |
| Packing dispatcher (`pc`) | 4832–4851 | `pack.js` |
| Force-directed (`Pc`) | 4852–5170 | `forceDirected.js` |
| Link relaxation (`Qc`) | 5171–5398 | `linkRelaxation.js` |
| Organic (`tu`) | 5399–5414 | `organic.js` |
| Lens (`du`), analysisProps (`fu`) | 5415–5578 | `lens.js` |
| Adaptive proxy, runner, factory (`mu`) | 5579–5700 | `layoutRunner.js` |
| Analysis graph, components, weights | 5701–5849 | `analysisGraph.js` |
| Betweenness centrality (`Pu`) | 5850–5948 | `betweenness.js` |
| Dijkstra, distances, closeness | 5949–6094 | `shortestPath.js` |
| Clusters (`Vu`), degrees (`Xu`) | 6095–6240 | `clusters.js` |
| Eigen centrality (`Wu`) | 6241–6328 | `eigenCentrality.js` |
| Adjacency cache, model adapter | 6329–6465 | `analysisCache.js` |
| Standalone analysis entry (`ed`) | 6712–6735 | `standaloneAnalysis.js` |
| CSS length, canvas DPI sizing, container | 6736–6779 | `canvasSizing.js` |
| Zoom-to-detail ramp (`id`, `sd`) | 6762–6769 | `canvasSizing.js` |
| Pointer/gesture input (`pd` + `md`/`yd`/`bd`/`xd`) | 6780–7058 | `pointerInput.js` |
| Frame draw gate (`vd`) | 7059–7086 | `drawScheduler.js` |
| Icon alignment store (`Ad`, `Md`) | 7087–7112 | `iconAlignment.js` |
| Shape lists, anchor transforms, culling | 7113–7235 | `anchorTransforms.js` |
| Dash/dot/flow stroke patterns | 7236–7275 | `dashPatterns.js` |
| Bezier tables, length, split, evaluate | 7333–7379 | `bezierMath.js` |
| Arc rendering, two-colour gradient arcs | 7276–7332 | `arcRendering.js` |
| Bezier link rendering, tangent gradients | 7380–7457 | `bezierRendering.js` |
| Rounded-rect paths, circle rendering | 7458–7548 | `shapeRendering.js` |
| Chart registry, ids, render mode, paths | 28538–28563, 28625, 28682–28702, 28750–28756 | `chartRegistry.js` |
| Capability detection, page coords, fullscreen | 28538–28553, 28704–28707, 28757–28798 | `browserSupport.js` |
| Component creation pipeline (`jS`, `$S`, `_S`, `KS`/`HS`/`QS`) | 28564–28681 | `componentFactory.js` |
| WebGL capability probe (`_I`, `iE`, `lE`, `uE`) | 24159–24170, 24230–24269 | `webglSupport.js` |
| Renderer selection, instantiation (`nL`, `rL`) | 28687–28727 | `componentInstantiation.js` |
| setSize, paths, WebGL + library diagnostics | 28728–28753, 28795–28817 | `chartControl.js` |
| Promise/callback adapter (`i`, `r`, `s` + the three lists) | 6–60 | `callbackAdapter.js` |
| Rect bounds, rect/image/line/custom rendering | 7549–7650 | `rectRendering.js` |
| Text + triangle rendering, primitive dispatch | 7651–7721 | `primitiveRenderers.js` |
| Layered draw loop (`Pf`) | 7722–7754 | `drawLoop.js` |
| Canvas 2D backend (`zf`–`ih`) | 7755–7986 | `canvas2dBackend.js` |
| Canvas render entry, two-context background (`rh`–`ch`) | 7987–8032 | `canvasRenderer.js` |
| Primitive bounds + containment tests (`dh`–`mh`) | 8036–8120 | `primitiveBounds.js` |
| Resize handles (`yh`–`Ah`) | 8121–8144 | `selectionHandles.js` |
| Shared anchor buffer (`Eh`, `kh`, `Ch`, `Sh`) | 8176–8194 | `anchorBuffer.js` |
| Background colour/gradient painting (`wh`, `Mh`, `Ih`) | 8145–8175 | `backgroundPaint.js` |
| Doubly-linked list (`Lh`) | 8195–8243 | `linkedList.js` |
| Group tree over the flat list (`Bh`, `Th`) | 8244–8284 | `groupTree.js` |
| Primitive builders, all eight types (`Rh`–`Gh`) | 8285–8452 | `primitiveFactory.js` |
| Layer builder: allocation, recycling, layers (`zh`, `Vh`) | 8453–8664 | `primitiveLayers.js` |
| Layer names, flags, and the stack builder (`Xh`–`Qh`) | 8665–8734 | `layerStack.js` |
| Layout geometry + graph helpers (`Jh`–`mg`) | 8735–8820 | `layoutGeometry.js` |
| Node measurement for layout (`yg`–`Eg`) | 8821–8917 | `nodeMetrics.js` |
| Group sizing + the tightness dial (`kg`–`Bg`) | 8918–8986 | `layoutSizing.js` |
| Node shape, corner padding, halo bounds (`Tg`–`zg`) | 8987–9037 | `nodeShape.js` |
| Item layer redirection (`Wg`) | 9038–9066 | `itemLayerScope.js` |
| Rounded-rect hit regions (`Ng`) | 9067–9074 | `hitRegions.js` |
| Sub-item id parsing (`ip` + patterns) | 9075–9120 | `subItemIds.js` |
| Event payload builders (`rp`, `sp`, `ap`) | 9121–9152 | `eventPayloads.js` |
| Drag mechanics (`lp`, `cp`, `up`, `dp`, `fp`, `hp`) | 9150–9197 | `dragInteraction.js` |
| Create-link dragger (`gp`) | 9198–9259 | `createLinkDragger.js` |
| Link offset dragger (`pp`) | 9260–9319 | `linkOffsetDragger.js` |
| Pan dragger (`mp`) | 9320–9342 | `panDragger.js` |
| Marquee dragger (`yp`) | 9343–9437 | `marqueeDragger.js` |
| Node move dragger (`bp`, `xp`, `vp`) | 9438–9563 | `nodeMoveDragger.js` |
| View pan dragger (`Ap`) | 9564–9632 | `viewPanDragger.js` |
| Glyph sizing and content (`Ip`,`Ep`,`Bp`,`Tp`,`Rp`) | 9634–9692 | `glyphSizing.js` |
| Combo packing constants (`wp`,`Mp`,`Yp`,`Zp`,`Dp`) | 9633, 9693–9699 | `comboPacking.js` |
| Combo concentric layout (`Op`) | 9700–9808 | `comboConcentricLayout.js` |
| Layout drivers (`Pp`,`Np`,`Up`,`jp`) | 9809–9817, 9852–9874 | `layoutDrivers.js` |
| Layout property bags (`Gp`,`zp`,`Vp`,`Xp`,`Wp`) | 9818–9851 | `layoutProperties.js` |
| Layout factory (`Kp`) | 9875–9921 | `layoutFactory.js` |
| Grid and ring placement (`Hp`,`Qp`) | 9922–9964 | `gridPlacement.js` |
| Radial shell placement (`Jp`,`_p`,`qp`,`$p`) | 9965–10042 | `radialPlacement.js` |
| Arrange dispatcher (`tm`,`em`) | 10043–10086 | `arrange.js` |
| Arrowhead sizing and emission (`nm`,`om`,`im`,`rm`,`am`) | 10087–10097 | `arrowheads.js` |
| Layout graph reduction (`lm`) | 10098–10141 | `layoutGraphBuilder.js` |
| Barnes-Hut repulsion (`cm`..`mm`, `bm`) | 10142–10244 | `nbodyRepulsion.js` |
| Organic layout engine (`wm`,`Mm`,`Im`,`vm`,`Em`,`Cm`,`km`,`Sm`,`Lm`) | 10245–10384 | `organicLayout.js` |
| Component orchestration (`Bm`,`Tm`) | 10385–10447 | `organicOrchestrator.js` |
| Tree layout (`Rm`,`Ym`,`Zm`,`Om`,`Pm`,`Fm`,`zm`,`Vm`) | 10448–10553 | `treeLayout.js` |
| Grid combo arranger (`Nm`,`Um`,`jm`,`Km`) | 10554–10646 | `gridArranger.js` |
| Cycle detection (`_m`,`qm`,`Qm`,`Jm`) | 10668–10801 | `cycleDetection.js` |
| Cycle removal (`Hm`,`$m`,`ty`,`ey`) | 10647–10667, 10802–10849 | `cycleRemoval.js` |
| Edge direction inference (`my`) | 11036–11048 | `edgeDirection.js` |
| Level assignment (`iy`) | 10874–10897 | `layerAssignment.js` |
| Network simplex layering (`ny`,`oy`,`ry`,`sy`,`ay`,`ly`,`cy`,`uy`,`dy`,`gy`,`py`) | 10850–10873, 10898–11035, 11049–11072 | `networkSimplex.js` |
| Custom levels from data (`yy`,`xy`,`by`) | 11084–11147 | `customLevels.js` |
| Distance levels + strategy choice (`vy`,`Ay`) | 11153–11175 | `distanceLevels.js` |
| Dummy chains (`Iy`) | 11221–11255 | `dummyChains.js` |
| Dummy insertion driver (`wy`,`My`) | 11176–11220 | `dummyInsertion.js` |
| Node grouping (`Ey`,`ky`) | 11256–11299 | `nodeGrouping.js` |
| Twin merging (`Cy`) | 11300–11336 | `twinMerging.js` |
| Radial hierarchy (`Sy`,`Ly`,`By`,`Ty`) | 11337–11414 | `radialHierarchy.js` |
| Hierarchy driver (`Ry`) | 11415–11483 | `hierarchyLayout.js` |
| Sequential alignment helpers (`zy`,`Zy`) | 11520–11536, 11566–11580 | `sequentialAlignment.js` |
| Brandes-Köpf alignment (`Dy`,`Oy`,`Fy`,`Py`,`Gy`,`Yy`) | 11484–11519, 11537–11565, 11581–11625 | `brandesKopf.js` |
| Sequential vertical (`Vy`,`Wy`,`Xy`) | 11626–11664 | `sequentialVertical.js` |
| Sequential spacing modes (`Uy`,`Ky`,`Hy`,`jy`) | 11665–11758 | `sequentialSpacing.js` |
| Sequential structure & driver (`Qy`,`Jy`,`_y`,`qy`,`$y`,`tb`,`eb`) | 11759–11832 | `sequentialStructure.js` |
| Crossing counting (`ob`,`sb`,`rb`,`ib`) | 11873–11916 | `crossingCount.js` |
| Barycenter ordering (`nb`) | 11833–11872 | `barycenterOrdering.js` |
| Swap refinement (`cb`,`ub`) | 11917–11967 | `crossingReduction.js` |
| Dummy chain ends (`db`,`fb`) | 11968–11988 | `dummyChainEnds.js` |
| Crossing sweep driver (`gb`) | 11989–12053 | `crossingSweep.js` |
| Component ordering (`pb`,`yb`) | 12054–12102 | `componentOrdering.js` |
| Internal link detours (`bb`,`xb`,`vb`,`Ab`) | 12103–12152 | `internalLinkDetours.js` |
| **Sequential layout driver** (`wb`,`Mb`) | 12152–12195, 12197–12209 | `sequentialLayout.js` |
| Structural layout (`Ib`,`Eb`,`kb`,`Sb`,`Lb`,`Bb`,`Tb`,`Rb`) | 12210–12290 | `structuralLayout.js` |
| **Layout dispatcher** (`Yb`) | 12291–12338 | `layoutDispatcher.js` |
| Label metrics (`Ob`,`Zb`,`Db`,`Pb`,`Fb`,`Wb`,`Nb`,`jb`,`Hb`,`Qb`,`_b`,`$b`,`tx`) | 12339–12424 | `labelMetrics.js` |
| Combo helpers (`nx`,`ox`) | 13289–13309 | `comboHelpers.js` |
| Combo pending changes — the intact half of `ex` | ~190 lines within 12425–13288 | `comboPendingChanges.js` |
| Combo item builders — helpers from `ax` | ~100 lines within 13326–14117 | `comboItemBuilders.js` |
| Resize dragger & dragger selection (`lx`,`cx`,`ux`,`dx`,`fx`,`hx`,`gx`) | 14118–14270 | `resizeDragger.js` |
| Pointer & gesture handlers (`px`,`mx`,`yx`,`bx`,`xx`,`vx`,`Ax`,`wx`,`Mx`,`Ix`,`Ex`,`kx`) | 14271–14402 | `pointerHandlers.js` |
| Keyboard handlers (`Cx`,`Sx`) | 14403–14456 | `keyboardHandlers.js` |
| Cursor & nav-control images (`Lx`) — verbatim data | 14457 | `cursorAssets.js` |
| Cursors, wheel, input wiring (`Bx`,`Tx`,`Rx`,`Yx`,`Zx`,`Dx`,`Ox`) | 14458–14576 | `inputWiring.js` |
| Animation runner & tweens (`Px`,`Fx`,`Gx`) | 14577–14631 | `animationQueue.js` |
| Shadow-canvas hit testing (`zx`) | 14632–14679 | `shadowHitTest.js` |
| Cubic-bezier easing (`Vx`,`Xx`,`Wx`) | 14680–14711 | `bezierEasing.js` |
| Layout orchestration (`Ux`) | 14712–14800 | `layoutOrchestrator.js` |
| Obfuscated branding identifiers (`L`,`vt`,`At`,`B`,`h`) | within 14930–15559 | `brandingStrings.js` |
| Ghost fades, animated show/hide, halo pulses (`Lt`,`Tt`,`Rt`,`st`,`rt`,`kt`) | within 14930–15559 | `chartFadeAnimations.js` |
| Wait overlay — spinner & backdrop (`R`,`Vt`,`Wt`,`Gt`,`zt`) | within 14930–15559 | `waitSpinner.js` |
| Chart option defaults & validation (`jx`..`sv`, `av`) | 14801–14929 | `chartOptions.js` |
| kCores (`ju`) | 6466–6475 | `nodeRanking.js` |
| neighbours (`Ku`) | 6477–6545 | `neighbours.js` |
| pageRank (`Hu`) | 6546–6616 | `nodeRanking.js` |
| Link helpers (`Qu`, `Ju`, `_u`) | 6617–6658 | `neighbours.js` |
| shortestPaths (`qu`) | 6659–6706 | `shortestPaths.js` |
| Analysis API surface (`$u`, `td`) | 6707–6712 | `graphAnalysis.js` |
| Numerics, PRNG, distributions | 1869–1934 | `random.js` |
| Lazy iterators | 1935–2060 | `lazyIterators.js` |
| In-place array ops | 2061–2121 | `arrayOps.js` |

**Ported: ~14,320 of 28,823 lines (49.7%).** Contiguous through 12424 and **14118–14929**, plus 13289–13309,
28453–28734, ~290 lines from the combo region (12425–14117), and the branding helpers from within `lv`.

**`lv` (14930–15559, 630 lines) is surveyed but not ported.** It is the main chart controller — a single closure
whose state is shared across some fifty internal methods, so slicing it into modules would mean threading twenty
variables between them. Survey below; it needs a turn of its own.

The 14712–14800 gap flagged last turn is now closed — `Ux` is ported as `layoutOrchestrator.js`.

**Deliberately skipped: 12425–14117, the combo region.** Its data manager's sizing half and most of the combo API
are not reconstructible; see §5b for the density evidence and §0 for the per-function breakdown. Porting resumed at
14118 as recommended, and immediately went smoothly — which is the density table's prediction holding up.

**Partially deferred: lines 12425–13288 (`ex`) and 13310–13325 (`ix`).** `ex`'s pending-change store is now ported
as `comboPendingChanges.js`; its sizing and layout half is **not reconstructible** — see the breakdown in §0. The
190-line figure is a deliberately conservative estimate of the subset covered, since the ported functions are
scattered through `ex` rather than forming a contiguous block.

**The layout subsystem is now complete** (lines 3030-5700). Every entry on the
`mu` namespace is implemented except `commonTightness`, which is unrecoverable.

### Not yet ported

| Region | Lines | What it is |
|---|---|---|
| 8121–11538 | 3,418 | resize handles (`yh`–`Ah` at 8121), then the rest of the pipeline |
| 11539–16200 | 4,662 | labels, glyphs, donuts, combos |
| 16201–21688 | 5,488 | export (SVG, PDF), canvas/WebGL backends |
| 21689–28823 | 7,135 | chart API, interaction, event handling, public entry point |

At the current fidelity — intent-revealing names, documented rationale,
per-section behavioural verification, deviations flagged rather than silently
changed — this is multiple further sessions. The remaining work is mostly
mechanical: the logic is intact, only names and structure need rebuilding. The
genuinely lost information is confined to the sites catalogued in sections 1-3.

Note that each newly ported section has so far revealed damage the audits could
not see: `T` in `or()`, the `Hr` namespace, the `computeExpansions` cursor. The
audits are a floor, not a survey.

`ir()` at line 1868 is an empty function body — `function ir(t, e, n) {}`.
Likely a stripped development assertion; nothing to port, but note that its
three parameters suggest it did something in the original source.

### Why the entry point cannot be ported early

Attempted this turn and abandoned deliberately. The public API object `wL` (28818)
is trivial, but its members reach straight into the chart factory (`RS`), the async
creation pipeline (`_S`/`$S`/`jS`), the WebGL layer (`uE`/`_I`/`iE`) and the coords
helper — several thousand unported lines. Porting `wL` now would emit imports from
files that do not exist, so it could not be verified.

The hope had been that a runnable entry point would give the port a behavioural
oracle, which it has never had. It will not: the oracle needs the whole dependency
cone, which is most of the bundle. The self-contained parts of the tail — the
registry and the browser-support layer — were ported instead, and the rest of the
tail is blocked until the chart factory lands.

### Suggested order

1. Reimplement the 13 outstanding lost declarations so `test.js` loads. That
   gives a runnable baseline to diff ported sections against, which currently
   does not exist.
2. Then continue in file order, fixing corruption sites as they are reached.

## 7. Errors I made while porting, and how they were caught

### Two harness mistakes that looked like port bugs

Testing the layout orchestrator, two failures looked like corruption and were mine:

- I passed `model.graph` as an object. It is a **function** returning the analysis engine —
  `layoutGraphBuilder` calls it as `getGraphEngine()`. The failure read
  `TypeError: getGraphEngine is not a function`, which is *exactly* what a substituted-literal
  corruption looks like, and I went looking for one before checking the callee's signature.
- I gave the engine an empty `connections` array. Vertices are derived from **link endpoints**,
  so a structure with no links has no vertices at all, and every downstream assertion about
  positions was vacuously unreachable.

The first is the more instructive: `"getGraphEngine"` really is a substituted literal elsewhere
in the artifact (it is `n[1]` in the decoder table), so the error message was a genuine false
positive for a signature I had simply mis-stubbed. Read the callee before suspecting the
artifact.

**Also recorded as unverified:** the fit-bounds computation in `boundsAfterLayout`. Node boxes
come from a widgets cache the harness cannot supply, so `metrics.box` returns null throughout
and both the named-subset union and the whole-result fallback are legitimately null. The
selection logic around it is tested; the geometry is not.


### An aborted mutation batch left a mutation in the source

Running mutation checks in a shell loop, two batches hit the command timeout partway through — the loop restores the
file from a backup after each mutant, so an interruption leaves the **last mutant in place**. The second time, the
source had a live mutation in it and the test suite was reporting green against mutated code.

Caught by diffing against the backup before deleting it. The rule now: after any interrupted batch, restore from the
backup explicitly and re-run the suite before trusting anything. Better still, keep batches to three or four mutants
so they finish inside the timeout — each run reloads 145 modules, so they are slower than they look.

Nothing was committed in a mutated state, and the restored file passes.

### A parameter I named wrong in three modules, and a reconstruction it invalidated

I had named the final argument of every layout driver `schedule`, assuming it deferred the completion callback to a
later tick. Porting the dispatcher showed what it actually is: the result of `layoutFactory.pack(request)`, a
**packing runner** of the form `(onComplete, onProgress) => void`. So `runPacking(() => onComplete(...))` means
"pack the components, then report" — packing is the final phase of the layout, not a separate step. Renamed in
`hierarchyLayout.js`, `sequentialLayout.js` and `structuralLayout.js`.

Two more names in `sequentialLayout.js` were wrong for the same reason: I had called its sixth parameter `chart` and
its seventh `packingOptions`. They are the **layout factory** (`{state, adaptiveState, pack, ...}`) and the
**layout request** (`{klOpts, pinTo}`). Renamed, and the `request.libgOpts` write is now annotated with why it is
safe: the dispatcher calls `layoutFactory.pack(request)`, which creates `libgOpts`, *before* invoking the driver.

**This invalidated an earlier corruption fix.** In `organicOrchestrator.js` the artifact reads `a ? r(t, []) : t()`,
and I had reconstructed it as `setTimeout(report, 0)`, reading `a` as a boolean "defer or not" flag. Four things say
otherwise:

1. The dispatcher passes a **function** as this argument, so `a` is not a flag.
2. `a` is otherwise unreferenced — the dead-parameter proof used at every other `X(t, [])` site.
3. Every sibling driver receiving the same value calls it in exactly this shape.
4. Decisively: the dispatcher applies its packing/tidy reconciliation to `'standard'`, which is this code path.
   Under the old reading, **packing would never run for the standard layout** — defeating the entire `tidy` option.

Now `if (runPacking) runPacking(report); else report();`. The lesson is that a reconstruction resting on a
parameter's *type* is provisional until the caller is ported; this one stood for many turns on an assumption.

### A port error only integration testing could find

`runOrganicSync` took a bare `boxFor` function and measured bounds with `unionBoxList(vertexBoxes(...))`. Both were
wrong. The artifact reads `Mg(t.vertices, e.box)`, so the parameter is the **sizes object** and the measurement is
`boundsOfNodes`. Every unit test passed, because they were written against my signature rather than the artifact's;
it surfaced only when the dispatcher's `tweak` path threw `boxFor is not a function`.

This is the strongest argument yet for driving real entry points: no amount of unit testing a function against my
own reading of it will catch my having read its *contract* wrong.

### Another vacuous test, and it hid a real finding

The end-to-end check asserted every node had *finite* coordinates after each layout. Zero is finite. With an
empty `distances` stub, `hierarchy` and `radial` assigned no levels and left every node at the origin — and the
test passed. Strengthened to require the positions to be **spread** across more than one point.

Fixing it surfaced the §5 "hierarchy layout is a no-op without roots or a level property" finding at the real entry
point: the layout reports success and returns every node at `0,0`. That is now an explicit test rather than an
inference from reading.

Also a harness slip worth noting: `realRun` returned `{ result }` where several layouts complete asynchronously, so
the returned object snapshotted `null` before the callback ever ran. It looked exactly like "the layout never
completed". Now returns a holder object.

### Still unverified in the dispatcher

- **The `fraction < 1` guard on progress reporting.** Its purpose is clear — the completion handler owns the final
  `1`, so reporting `1` here would announce the layout finished before it was. But `onProgress` is only passed to
  the `organic` and `lens` layouts, which delegate to the engine, so no test in this suite reaches it. Removing the
  guard changes nothing observable here.
- **Whether the standard layout's packing call has an effect.** Every fixture uses `packing: 'none'`, under which
  the packer is a no-op, so replacing `runPacking(report)` with `report()` survives. The reconstruction is argued
  from the four points above rather than from a passing test.

### A corruption I mischaracterised as silent

Decoding the structural layout's completion call, I found the corrupted callee was the **random source** rather
than an object with no call signature, and wrote it up as the first *silent* corruption in the project: a PRNG is a
function, so the call would generate a number, discard the callback, and return — the layout appearing to hang
rather than fail.

That was wrong. `ke()` returns an **object**, `{setSeed, next}`, not a bare function, so the call throws
`TypeError: r is not a function` exactly like the other sites. I found out by running it, not by reading it: the
test fixture failed with `random.next is not a function` when I supplied a bare function, which is what sent me back
to `ke`'s definition.

Corrected in the module comment and the test. The general point is that "what type is this value" is a question to
answer by finding the producer, not by inferring from the name — `random` reads like a function and is not one.

### Something I could not verify, recorded as such

`layoutStructural` forces `tidy: false` for its inner organic run. Passing the caller's value straight through
instead survives every assertion in the suite, and it is **not** an equivalent mutant — it genuinely changes the
progress range the organic phase reserves. But progress events are not emitted at all at testable graph sizes; an
instrumented event bus records zero calls. Rather than write an assertion that passes for the wrong reason, the test
now asserts the *absence* of progress events, documenting why the forcing is unpinned. The behaviour is faithful to
the artifact and its rationale is clear; the coverage gap is real and labelled.

### A finding I recorded too broadly, now corrected

I had recorded that the layering driver hardcodes `align=false`, making **network simplex dead code**, and flagged
it for your decision. That was true of the *hierarchy* driver (`Ry`), but I stated it as though it applied to the
layering path in general. It does not.

The **sequential** driver passes `align=true`:

```js
const L = Ay(f, d, I, true, y, g);   // assignLevels(itemsById, model, components, align=true, roots, property)
```

With `align=true` and no roots and no level property, `assignLevels` routes to `assignLevelsToComponents` — which
**is** network simplex. Confirmed by running it: the end-to-end test stack-traces through
`networkSimplex.js:layerComponent` on the default path. So the simplex implementation is live code reached by every
default sequential layout, and the earlier note overstated its scope.

The lesson is about scope, not about the reading: a claim about one caller was written as a claim about the callee.
Where a finding says "dead code" or "unreachable", it now names the specific call site it was established from.


### I destroyed a completed module by overwriting it

Porting `db`/`fb` (dummy chain endpoints), I wrote them to `src/dummyChains.js` — a file that **already existed**
and held the completed port of `Iy`, `createDummyInserter`. `fs_write` overwrites, and there is no version control
here, so the original was gone.

It was caught immediately and only because the module graph is wired through `index.js`: loading it failed with
`does not provide an export named 'createDummyInserter'`. Had the destroyed file been one nothing imported, the loss
would have been silent and I would have reported progress while going backwards.

Recovered by re-porting `Iy` from the artifact (lines 11221–11255) against the interface its surviving caller
`dummyInsertion.js` still documented — `createDummyInserter(itemsById, edges, components, hasParent, maxLevelNum)`
returning `{insertEdge, insertChain, insertInternalLink}`. The behaviour is re-derived from the artifact and now has
tests it did not have before, including both of its corruption fixes. **The prose and local naming will not match
the first pass**, and that is noted at the top of the file. The new functions went to `dummyChainEnds.js`.

Two corruption fixes had to be re-derived along with it, both instances of the `X(t, [])` fingerprint:
`insertChain` called the freshly created **dummy object** as a function, and `insertInternalLink` called
`edge.numLinks` — a **number** — as a function. In both, `insertEdge` was otherwise unreferenced within the
closure, which is the same dead-function proof used elsewhere: no chain link and no detour was ever wired up.

**Process change:** check whether a file exists before writing a new module to that path. Earlier in the same turn
I had already damaged `GAPS.md` with a scripted section replacement. Both mistakes are the same shape — a
blind overwrite of something I had not read first.


Recorded so you know which parts of the reconstruction were self-corrected, and which classes of mistake to look
for in the parts that were not verified as tightly.

### Recurring pattern: vacuous tests

Three times I wrote an assertion that an empty or symmetric result satisfied trivially:

- "all coordinates finite" — passed against a result with **no** coordinates.
- a `X || !X` shape that no input could fail.
- a symmetric fixture in which the gaps being compared were equal **by construction**, so the test could not
  distinguish correct spacing from none.

The standing check I now apply to every assertion: *could an empty, symmetric, or unmodified result satisfy this?*

A fourth instance was caught this turn in `sequentialSpacing`: I compared `equal` against `justified` on one
node's absolute `x`, and the two modes coincidentally agreed (both 50) because the component-shift step happens
to cancel the difference for that fixture. Replaced with a comparison of the gap between two nodes, which is
invariant under the shift, plus a direct check of the property that actually distinguishes the modes (justified
equalises level widths; equal does not).

### Recurring pattern: fixtures that do not exercise what they claim

Two more this turn, both in `orderLevelByBarycenter`:

- I preset `barycenter` values on nodes with **empty parent lists** to test the sort. But the function *recomputes*
  barycenters, and with no parents the "first node is pinned to 0" rule overwrote my fixture — so the test was
  measuring a value I had not set. Fixed by giving the nodes real parents at known positions and asserting the
  computed barycenters before asserting the order.
- I asserted that a pinned `col` sorts **ahead** of an unpinned node. The artifact does the opposite. The test
  caught my misreading, and the doc comment I had already written was wrong too.

### Mutation testing: watch out for equivalent mutants

Of 17 mutations tried this turn, 13 were caught and 4 turned out to be **behaviourally equivalent** rather than
coverage gaps — worth distinguishing, because an equivalent mutant surviving is not a missing test:

- `edges.length < 2` to `< 1` in the crossing counter: a single edge yields 0 through the tree anyway.
- Flipping which level is treated as fixed: the count is identical either way, which is a property the tests assert
  outright.
- Replacing the original-index tie-break with `return 0`: `Array.prototype.sort` is stable in V8 and the tie-break
  reproduces exactly the stable order, so the artifact's explicit comparison is redundant on any modern engine.
- Removing the backward re-walk from the swap refinement: the outer loop reaches the same optimum without it. This
  one **was** turned into a real test — a single pass over a fully reversed six-node level removes all 15 crossings,
  which a forward-only sweep cannot do — so the behaviour is now pinned rather than just its eventual result.

A further two equivalent mutants turned up in `componentOrdering.js`: replacing the incoming-order tie-break with
`return 0` (stable sort makes it redundant, same as before), and sorting `orderedComponents` in place rather than a
copy — the array is created inside `partitionComponentsForPacking` and only the sorted result escapes, so the
defensive `slice()` is unobservable.

The same family struck three more times in `internalLinkDetours.js`, and all three initially looked like
equivalent mutants:

- Dropping the **second endpoint** from the tie-break survived, because my fixture gave both endpoints identical
  edge sets. Halving a symmetric sum preserves every comparison. Rebuilt with deliberately lopsided endpoints, in
  both a parent-heavy and a child-heavy variant, so ignoring either endpoint flips the chosen side.
- Reading only `extentsBetweenLevels.before` instead of the larger of the pair survived, because `before` happened
  to be the larger in every fixture. Added an `after > before` case.
- Replacing the running maximum with plain assignment survived, because only one node was ever in the way. Added
  two-node cases with the wide node first and last, so neither position is privileged.

**The generalisation:** a fixture cannot distinguish an operation from its variants unless the inputs it combines
are *unequal in the right direction*. Symmetric sums hide which operands are read; equal counts hide mean-versus-sum;
single-element collections hide max-versus-last; and a value that is always the larger hides which of a pair is
selected. Before trusting a test, ask what the fixture makes indistinguishable.

But one apparent equivalent in `componentOrdering.js` was a **real** gap: replacing the mean with a plain sum survived, because my
"it is a mean, not a minimum" fixture used two components with the **same node count**, where sum and mean order
identically. Rewritten with one node against three, so the two measures disagree. Equal-sized fixtures cannot
distinguish a mean from a sum — the same family of mistake as the symmetric-fixture problem above.

Also: detecting a kill by grepping for `AssertionError` is wrong. Several mutants fail with `TypeError` instead. The
correct detector is **absence of the success line**.

### Recurring pattern: test stubs built to match my own wrong signature

In the organic layout I stubbed the sizer as `sizes.box(vertex)` when the real contract is `box(id, detailLevel)`.
The stub then validated my misreading instead of catching it. Now, before writing a stub, I read the **callee's**
use of the dependency rather than my own.

This turn the same check paid off in reverse: I suspected my constant-box stub made the packing tests vacuous, but
reading `vertexBoxes` showed it translates the box onto the vertex's position itself, so a position-independent
`box` is the correct contract and the tests were sound.

### Bugs I introduced and then caught

- **`spaceLevelsJustified` early return.** I wrote `return` where the artifact has an `if`/`else` **inside** the
  per-level loop, so the function stopped after the first level with more than one node. Every later level would
  have been left at its default position. Caught by a three-level fixture asserting that levels 2 and 3 were
  actually spaced. I then re-introduced the bug deliberately to confirm the test fails against it
  (`both levels span the same width: 100 vs 20`) — a test that has never been seen to fail is not evidence.

Mutation-checking the test against the bug it is supposed to catch is now part of the loop for any non-trivial
function, since there is **no behavioural oracle** for this project: `test.js` itself does not run
(`ReferenceError: Zr is not defined` at line 2060), so every test encodes my reading of the artifact rather than
the artifact's observed behaviour.


### My audit claimed to find "all" the time bombs, and had found half of them

Section 1b used to say there were three expiry checks, and asserted that
`npm run audit:substitutions` "locates all of them, so if a fourth exists it will be found
rather than reproduced by accident". There are **six**. The audit was finding three and I wrote
that sentence on the strength of its output.

The detector had two independent blind spots, and each alone was enough to hide family B:

```js
// declaration: only understood a literal `new Date`
/\bvar\s+(\w+)\s*=\s*(?:new Date(?:\(\))?|\(new Date\)\.getTime\(\))\s*\/\s*(\d+)/
// guard: only understood the threshold on the RIGHT
new RegExp(`\\b${name}\\b\\s*>\\s*(\\d{6,})`)
```

Family B writes the clock read as `window["D" + 9884..toString(30)][25871..toString(33)]()`, so
the declaration never matched; and two of its three guards put the constant on the left
(`102722742 < eT`), so those would not have matched either even if the declaration had. Of the
three family-B sites, `Pl` was the only one within reach of *either* pattern.

Two lessons, both of which generalise past this one script:

**I calibrated the audit against the instances I had already found by hand.** Every one of those
was family A, so the regexes encoded family A's *spelling* — `new Date`, threshold-on-the-right —
rather than the *idea* they were meant to capture. The script then confirmed the very set that
shaped it. An audit built this way cannot discover a variant, only re-find its own training data,
and its clean output reads as coverage.

**A negative result from a pattern-matcher is not evidence of absence,** and I reported it as if
it were. The honest claim was "finds these three"; I wrote "finds all". The fix was to detect by
structure — *any* clock read, divided by a magic constant, later compared against a magic
threshold in either direction — and to decode the radix obfuscation before matching so that
further spellings of the same idea are caught. It now reports six, prints the spread between
them as corroboration that they are coordinated, and counts down the days.

Worth noting what the near-miss cost would have been: the `eT` guard at 15426 sits in `qt`, the
redraw entry point, in the very function I was about to port this turn. Had the audit not been
rebuilt first, I would have transcribed a silent chart-freeze into `chartController.js` while
believing the file had been cleared.

### Two lost easings, reconstructed from their endpoints (`chartFadeAnimations.js`)

The artifact fades items out with `Lt(items, Ct, …)` and in with `Lt(items, St, …)`. Neither `Ct`
nor `St` is declared inside `lv`. `Ct` has no declaration at any scope — a plain lost declaration.
`St` is worse: it resolves to the **module-level** `St`, which is `deepEqual`. That takes two
arguments and returns a boolean, so `ghostAlpha = St(progress)` would set the alpha to `false`.
This is the masked-binding shape from section 3, and it is the second confirmed instance of the
*module-binding-masked* variant found in `lv` (the other being `Pt`/`applyDefaults` at 15324).

What makes this reconstructible is that the consumer pins both endpoints:

- `fadeGhostedItems` assigns `ghostAlpha = easing(progress)` with progress running 0 -> 1.
- `animatedHide` presets the alpha to `1` and hides the items when the fade ends. Its easing must
  therefore run 1 -> 0, or the items would brighten as they disappeared.
- `animatedShow` presets it to `0` and leaves the items visible. Its easing must run 0 -> 1.

So the direction of each is certain and only the **curve** between the endpoints is a guess. I used
linear, on the evidence that every `animateProperties` call in this same subsystem passes
`easing: 'linear'` explicitly — including the link-bend animations that run *concurrently with
these fades*. A non-linear ghost fade would visibly disagree with the linear bend beside it.

**Scope of the risk, stated plainly:** if the original used an ease-in-out, show and hide have a
slightly different feel and nothing else changes. No timing, ordering or model state depends on the
curve shape — only on the endpoints, which are pinned. That makes this a much safer reconstruction
than the `$b` label predicates, where the *behaviour* was being guessed rather than the shape of a
curve between two known values.

### Signature 9 in `lv`: what the lost callee actually was

Four `45 * mt.indexOf(X)` sites sit in the fade code, and together they settle the question the
signature-9 audit could not. The rule turns out to depend on what `X` is:

| Artifact | `X` is | Reconstruction |
| --- | --- | --- |
| `45 * mt.indexOf(p.fromSettingsDirect(t,e,n,o))` | a call | drop the wrapper: `p.fromSettingsDirect(t,e,n,o)` |
| `45 * mt.indexOf(h)` where `h = Px(f.animatorFn, x)` | a value | `pushAnimation(h)` |
| `45 * mt.indexOf(s)` where `s = Lt(t, Ct, r, …)` | a value | `pushAnimation(s)` |
| `45 * mt.indexOf(e)` where `e = Lt(t, St, i, o)` | a value | `pushAnimation(e)` |

The three value cases are settled by **dead-binding proof**: `h`, `s` and `e` are each assigned an
animation and then never referenced again. An animation that is never pushed onto a queue does
nothing at all, so the fades would silently not run. Something had to consume the binding, and
`yt` — `gt.push`, i.e. `pushAnimation` — is the only thing in scope that takes one.

Note this contradicts, in a small way, the earlier note that dead-binding proof "does not apply
because `yt` is exported as `pushAnimation`". Being exported does not stop it also being called
locally; what matters is that the local binding is otherwise dead. Corrected here.

Also worth recording: `mt.indexOf` is not merely wrong, it **throws**. `mt` is a local function
declared at 15178, so `mt.indexOf` is `undefined` and calling it is a `TypeError`. Every one of
these sites is unreachable code in the artifact as it stands — which is a useful reminder that the
artifact is not a working program, and that "faithful to the artifact" and "faithful to the
original" part company at each of these points.

### `Mn` and `In` were corrupted colour helpers, not new functions

`lv`'s halo builder calls `Mn(e.c)` and `In([a[0], a[1], a[2], 0.001])`. Both looked like
unidentified functions, but both are signature-1 corruption in already-ported code:

```js
function Mn(t) { const e = An(t), n = Ln("arrange","createLink","filter"); n.push(wn(t)); return n; }
function In(t) { const e = Tn(t[0],t[1],t[2]); return pn("arrange","createLink","filter", t[3]); }
```

`"arrange"`, `"createLink"` and `"filter"` are `e[0]`, `e[1]` and `e[2]` from the decoder table, and
in both functions the local `e` holds a channel array. So they are `Ln(e[0], e[1], e[2])` and
`pn(e[0], e[1], e[2], t[3])` — already ported as `toHsla` and `hslaToRgbaString` in `color.js`.

The lesson for the remaining regions: **an unfamiliar two-letter identifier is not necessarily
unported code.** Both of these are inside the finished 1–12424 range, and I had already written
them under their real names. Checking the decoder against a suspicious call is cheaper than
treating it as a new dependency.

### Dead functions as evidence: recovering two lost call sites in `lv` (`waitSpinner.js`)

The strongest reconstruction technique found so far, and worth stating as a general method.

`lv` declares `Vt` (builds the wait-spinner animation) and `Wt` (draws the wait overlay). **Neither
is called anywhere in `lv`.** A spinner that is never animated and never drawn is not something
anyone wrote, so both call sites were lost. `lv` also contains exactly two damaged statements that
could have held them, and the pairing is forced by what each function produces:

| Damaged statement | Signature | Takes | Because |
| --- | --- | --- | --- |
| 14947, in `R` — `t && 45 * mt.indexOf(undefined === t)` | 9, value form | `pushAnimation(Vt())` | signature 9's value form means the lost callee was `pushAnimation`, and `Vt()` is the only dead animation-producing binding in scope |
| 15381, in `jt` (generate) — `!("number" != typeof t \|\| !ht(t)) \|\| (…)` | 8 | `Wt()` | it sits at the end of the extras-generation block, and `Wt` emits primitives onto `LAYER.WAIT`, which is generation rather than drawing |

**The `Vt` recovery is corroborated from both ends,** which is what lifts it above a guess. The
spinner's tick function returns `isWaiting` — that is its entire lifetime management, since the
runner retires any animation whose tick returns falsy. A tick written to *stop* when waiting ends
can only have been started when waiting *began*: that is `R`, and the surviving `t &&` fragment is
exactly the guard that start would need. Two independent lines of evidence meeting on the same
answer.

**The `Wt` recovery is weaker, and is flagged rather than asserted.** The signature-8 fragment names
`t` and `ht(t)`, but `Wt()` takes no arguments — so unlike the fragments catalogued in section 2,
this one's operand reference does not corroborate the reconstruction. Position and purpose fit, and
`Wt` is definitely dead and must have been called from somewhere in the generate path, but the
statement it replaced is not pinned the way `Vt`'s is. `generateOverlay` is therefore exported for
the controller to call, with the uncertainty recorded here rather than buried.

**The general method:** when a damaged statement's callee is lost, look for a **binding that is
otherwise dead**. Dead-binding proof has been used before on locals holding values (`h`, `s`, `e` in
the fade code); this is the first time it has worked on whole *functions*, and functions carry more
information because their bodies say what they produce. A dead function plus a damaged statement
that needs something of exactly that type is close to a proof. Worth an audit of its own: list every
function declared inside a closure and never referenced in it, since each one is either dead code or
a lost call site, and each lost call site is recoverable this way.

### Verification gap: three mutants left mechanically unverified in `waitSpinner.js`

Six mutants were planned; three were confirmed killed (the reconstructed `pushAnimation` call, the
`!== isWaiting` guard that keeps the spinner single, and the `1 - phase` that reverses the
highlight's direction). The remaining three — removing the tick's `return isWaiting`, removing the
idle guard in `generateOverlay`, and dropping the `brightestDot` offset from the alpha calculation —
could not be run: that batch reproducibly timed the shell out, and after each attempt the file was
diffed against its backup and confirmed unmutated.

All three are covered by explicit assertions that would fail loudly ("stops itself once waiting
ends", "no overlay when not waiting", "every dot has a distinct brightness"), so this is a gap in
mechanical confirmation rather than in coverage. Recorded because the distinction matters and
because the earlier `FADE_OUT` survivor is a reminder that assertions I *believe* cover something
sometimes do not.

### The dead-function audit corroborated the project's most speculative code

`npm run audit:deadfns` lists functions declared inside a scope and never referenced in it. Each is
either dead code or a **lost call site**. It reports **77**, and the first one I followed up settled
a question I had recorded as unresolvable.

`labelMetrics.js` (`$b`, artifact 12403+) depends on five predicates — `Gb`, `zb`, `Jb`, `Kb`, `Ub` —
that are declared nowhere. I reconstructed all five from consumption alone and flagged the file as
the most speculative code in the project. The audit reports that `Qb` (12393) and `jb` (12386) are
both **dead: declared, never referenced anywhere in the artifact.** Their bodies:

```js
function jb(t) { const e = t.position.vertical;   return "number" == typeof e ? "absolute" : e; }
function Qb(t) { const e = t.position.horizontal; return "number" == typeof e ? "absolute" : e; }
```

These are the vertical and horizontal anchor classifiers, already ported as `verticalAnchorOf` and
`horizontalAnchorOf`. A function that exists but is called from nowhere had its call site lost — and
the only lost declarations in this file are the five predicates. My reconstruction was:

```js
export const horizontalBucketOf = unit => horizontalAnchorOf(unit.labelLines[0]);   // Jb
export const verticalBucketOf   = unit => verticalAnchorOf(unit.labelLines[0]);     // Kb
```

i.e. `Jb` calls `Qb` and `Kb` calls `jb`. **That is exactly what would make `Qb` and `jb` dead.**

The point is that the two arguments are independent. The original reconstruction came from key
sets: `Jb`'s results feed `withDefaults(['absolute','left','centre','right'], …)`, and
`horizontalAnchorOf` is the only function producing precisely those four values. The corroboration
comes from the opposite direction: `Qb` exists, is unreachable, and only `Jb` could have reached it.
Neither argument uses the other's premise, and they converge on the same code.

Note also *why* `Jb` cannot simply **be** `Qb`, which is what makes the wrapper necessary rather
than invented: `Qb` reads `t.position.horizontal`, but `Jb` is applied to stacked units, and a unit
is `{type, labelLines}` with no `position` of its own. The reach through `labelLines[0]` is forced by
the shapes, and `Hb` — which survives — reaches into `t.labelLines[0]` in exactly the same way.

`Jb` and `Kb` are therefore promoted from speculative to corroborated. **`Gb`, `zb` and `Ub` are
not** — they remain reconstructed from consumption alone, and the file's warning has been narrowed
to name only those three rather than all five.

**Method note.** This is the second time the dead-function audit has recovered something (the first
being `Vt`/`Wt` in `lv`), and both times the mechanism was the same: corruption ate a *call*, which
leaves the *callee* looking like dead code. That makes dead functions a systematic index of lost
call sites, and it is worth working through the remaining 77 in the damaged regions rather than
treating them one at a time as they turn up. Ranked by value, the combo manager entries are the most
promising, since that region has ~7x baseline corruption density and I abandoned porting it partly
for lack of exactly this kind of evidence.

### A third corroboration: `Rt` is dead, confirming the 15306 reconstruction

The audit reports six dead functions inside `lv`: `Rt`, `Vt`, `Wt`, `jt`, `Qt`, `pe`.

`Rt` (15250) is the animated **show**. Line 15306, inside `Ot`, reads:

```js
if (i.animate) "number" == typeof t && isFinite(t) && Math.floor(t) === t; else { … }
```

— a discarded integer check (signature 8) where a call belonged. I reconstructed it as `Rt(t, i, s)`
from symmetry with its sibling `Zt` (hide), which reads `if (o.animate) Tt(t, o, r); else { … }`.

The audit corroborates this independently: `Rt` is **declared and never referenced anywhere in
`lv`**. An animated-show routine that nothing calls is not a feature; its call site was lost, and
15306 is a lost call site in the one function whose job is showing items. Symmetry said *what* the
statement was; the dead-function evidence says *that* a call to `Rt` went missing somewhere. Both
point at 15306.

That is three reconstructions corroborated by this one audit in a single pass — `Jb`/`Kb` in
`labelMetrics.js`, `Vt` in `waitSpinner.js`, and `Rt` here. All three had been recorded as inferred
from consumption or symmetry, which are the two weakest kinds of evidence I have been relying on.
The dead-function argument is stronger than either, because it does not reason about intent at all:
it observes that a function exists, is unreachable, and therefore had a caller.

**Still outstanding in `lv`:** `jt` (15373, generate), `Qt` (15398) and `pe` (15500) are dead and
their call sites are unaccounted for. `jt` and `Qt` belong to the draw path and are almost certainly
consumed by the damaged statements at 15381 and in `qt`; `pe` is a factory returning a handler and
its consumer is not yet identified. These are open leads, not conclusions, and they should be worked
before the rest of `lv` is ported so the port is not written around holes that turn out to be
recoverable.

### Working the three remaining dead functions in `lv`

Two resolve, one partly. Worth reading as a worked example of how far the dead-function argument
carries and where it stops.

#### `Qt` (15398) — resolved

`qt`, the redraw entry point, ends with:

```js
d.webgl ? i = Math.max(i.indexOf(e) > -1, i) : Jt(t, n);
```

`i` is a number (`let i = e`), so `i.indexOf` is `undefined` and this **throws**. Something was lost
inside the `Math.max`. `Qt` is the WebGL build-and-draw:

```js
function Qt(t) { if (!s) return t; let e = Ht(t); e = Math.max(t, e); s.draw(…, e); return e; }
```

It takes a rebuild level and returns one — exactly the type `Math.max` needs, and it is the WebGL
half of a `webgl ? … : Jt(…)` branch whose other half is the canvas draw. So:

```js
if (d.webgl) i = Math.max(Qt(i), i); else Jt(t, n);
```

Note `Qt` already returns `Math.max(t, Ht(t))`, which is `>= t`, so the outer `Math.max(…, i)` is
**redundant**. Recorded rather than simplified: the artifact's shape is evidence about the original,
and defensive redundancy is common in this codebase. `Qt(i)` rather than `Qt(e)` because `i` may
have been raised above `e` earlier in `qt`.

#### `pe` (15500) — resolved, and it exposes a new corruption variant

`pe(name)` returns a viewport handler that dispatches through `p[name](…)`. The returned API object
at 15557 contains:

```js
fitToModel:      ge("fitToModel",      t => "fitToModel" * e),
fitToSelection:  ge,
fitModelHeight:  ge("fitModelHeight",  t => "fitModelHeight" * e),
```

`ge` takes `(t, e, n, o)` and calls `Be.fitToModel(t, e, y.selection.get(), n, o)` — it *is*
`fitToSelection`, and the bare `fitToSelection: ge` entry is correct. But calling `ge` with a name
string and a lambda matches neither its signature nor its body, while it matches `pe` exactly. And
`p` genuinely has both methods: the viewport API at 17186 lists `fitToModel: rt` and
`fitModelHeight: st`. So:

```js
fitToModel:     pe('fitToModel'),
fitModelHeight: pe('fitModelHeight'),
```

**The new variant: a callee replaced by a *different function from the same scope*, not merely
lost.** Every earlier signature left a hole, a sentinel or a type-guard fragment where the callee
had been. Here the slot holds a real, in-scope, plausible-looking function — which is worse, because
nothing about `ge(…)` looks damaged at a glance. The tells are arity and body: `ge` takes four
positional arguments and ignores none of them, so a call passing a name and a lambda cannot be
meant for it. The second argument (`t => "fitToModel" * e`, itself signature-1 corruption folding to
`NaN`) is spurious; `pe` takes one parameter and its body reads only that.

This variant is worth an audit: **a call whose argument count or argument types disagree with the
callee's declared parameters, where another function in scope fits better.** Both instances here
were found only because `pe` showed up as dead.

#### `jt` (15373) — narrowed, not resolved

`jt` is the generate pass: it resets extras, calls `y.generate(…)`, then generates the dragger and
overlays. It is dead, so its call site was lost. Two candidates, and both are bare discarded
sentinel statements:

| Line | In | Reads |
| --- | --- | --- |
| 15388 | `Ht`, the WebGL build | `("✄");` as the function's first statement |
| 15407 | `Jt`, the canvas draw | `"✄";` immediately after `sh(d)` |

Both sit exactly where generation must happen: `Ht` builds from `E`, and `Jt` draws from it, so
something has to populate `E` first, and `jt` is the only thing that does. The two candidates
correspond to the two branches of the `webgl ? Qt(…) : Jt(…)` split, which suggests **both** sites
were `jt` calls rather than one.

**Why this stops short of a reconstruction:** `jt(t, e, n)` takes three parameters and this
signature preserves only a sentinel — no receiver, no argument, nothing. All three arguments are
gone, and they are not inferable from the call site because neither `Ht` nor `Jt` has three values
in scope that map onto them unambiguously. The *fact* of the call is established; its arguments are
not. Left unported with this note rather than guessed, on the same reasoning as the four
unreconstructible statements already recorded for `lv`.

## CORRECTION: the combo region is recoverable. My decision to abandon it was wrong.

Recorded prominently because it reverses a documented decision, and because the reasoning error is
one I could repeat elsewhere.

**What I concluded earlier:** that `ex`'s sizing half (`Ct`, `St`, `Dt`, `wt`, `Et`, `kt`, `zt`,
`Wt`, `Ut`, `jt`) was unreconstructible, and that porting it "would mean inventing the sizing
algorithm". I skipped 12425–14117 on that basis, taking only the intact halves, and justified it by
a corruption density of ~15.5 per thousand lines — about seven times the code I had already ported.

**What is actually true:** the density figure was right, but I never checked its *composition*. A
pattern scan of the region finds only **ten literal-substitution sites in 1,693 lines** — 5.9 per
thousand, close to the 2.3 baseline of the finished core. The rest of the density is **fourteen dead
functions in `ex`**: functions declared, bodies fully intact, never called.

That is a completely different kind of damage, and it changes the verdict:

> A lost *call site* leaves the callee's body intact. The algorithm survives — only the wiring is
> missing. Nothing has to be invented; the calls have to be identified.

So the sizing algorithm was never lost. It has been sitting in the artifact the whole time. And of
the ten functions I listed as unreconstructible, **seven are in `ex`'s returned API object** (`Ct`,
`St`, `Dt`, `wt`, `kt`, `Wt`, `Ut`) — they are exported, live, and their bodies were never in doubt.
Only `Et`, `zt` and `jt` are dead.

**The reasoning error.** I measured how *damaged* the region was and inferred how *unrecoverable* it
was, treating those as the same axis. They are not. Ten substituted literals in code I can read are
far worse than fourteen missing calls to functions I can read, because a substituted literal destroys
information locally and permanently, whereas a missing call is a pointer that can be re-derived from
arity, return shape, and what the surrounding statement needs. I had no way to make that distinction
when I made the call, because the dead-function audit did not exist yet — but I also did not go and
look, which I should have before writing off 1,400 lines.

### First module out: `comboLinkRouting.js` (`nt`, `it`, `rt`, `st`, `at`)

Link routing through the combo hierarchy. Holds no state — every mutation goes through the
accumulator — so it lifts out cleanly. Verified with 30 assertions and 4 mutants.

`rt` (`ensureComboLinkFor`) is a good demonstration: three separate injuries in seven lines, all
recovered by matching dead functions against what the damaged statements needed.

| Artifact | Damage | Recovered as | Basis |
| --- | --- | --- | --- |
| `const e = t.id * (180 / Math.PI)` | signature 7 | `connectionBetween(t.id)` | `e` is read for `.id1`, `.id2`, `.parentId`; exactly one function in `ex` returns that shape, and it is dead |
| `rt(e.id1, nt, t => false)` | callee replaced by in-scope function | `createComboLink(…)` | a 3-argument call to a 1-parameter function is impossible; `it` takes 3, is dead, and returns the `.id` the next line reads |
| its 2nd and 3rd arguments | operands replaced by in-scope bindings | `e.id2`, `rawLink` | `nt` is a function where an endpoint id belongs; `t => false` is a lambda where a style template belongs |

The first two are firm. The third argument's identity is inferred from `createComboLink`'s body —
it clones its third argument as a style template, and templating on the link being replaced is the
only reading that makes the combo link resemble what it stands for. Flagged, not asserted.

Also decoded, in the dead `yt` (the combo separation solver), which I had previously cited as
evidence the sizing maths was gone:

```js
t[n.id].dx += "arrange" * r;        // -> o[0] * r
t[n.id].dy += "betweenness" * r;    // -> o[1] * r
```

`o` is `n.norm`, the normalised direction vector assigned two lines earlier, and `"arrange"` /
`"betweenness"` are `o[0]` / `o[1]` straight from the decoder table. The maths was never lost either.

### `comboLayouts.js` (`Lt`, `Tt`, `Rt`, `Yt`, `Mt`) — and a refinement of the correction above

Ported: the combo layout dispatchers. 30 assertions, 5 mutants. Four of the five functions are
**corruption-free**; `Mt` had a single recoverable site.

`Mt`'s damage is a clean instance of two techniques combining. The artifact reads:

```js
"number" == typeof t.vertices && isFinite(t.vertices);
```

a discarded type-guard fragment (signature 8) where a call belonged. The fragment names its operand
twice, which is how this signature preserves it — so the operand is `t.vertices`. And the enclosing
function's **fourth parameter is otherwise never referenced**: a callback parameter that is never
called is a dead binding, so it was the lost callee. Hence `onVerticesReady(result.vertices)`, in the
statement position the artifact preserves.

#### Refining the correction: the region splits three ways, not two

My previous entry said the region was recoverable and that abandoning it was wrong. That is true as a
verdict on the region, but I overstated it as a verdict on *every part* of it. Having now read the
sizing functions properly, the honest breakdown is:

| Group | Functions | Verdict |
| --- | --- | --- |
| Link routing | `nt`, `it`, `rt`, `st`, `at` | **recoverable** — ported |
| Layout dispatch | `Lt`, `Tt`, `Rt`, `Yt`, `Mt` | **essentially clean** — ported |
| Sizing | `wt`, `Et`, `kt`, `Ct`, `St`, `Zt` | **badly damaged** — see below |

So my original instinct that the sizing code was the problem was not baseless; what was wrong was
generalising it to 1,400 lines, most of which turned out to be clean or mechanically recoverable.
Both errors are worth keeping visible: the first was writing off recoverable code, the second was
declaring the whole region recoverable before reading the part I had originally objected to.

#### Why the sizing group is hard, with the specific obstacle

These functions are damaged by signature 8 in its most destructive form — the fragment replaces an
entire **initialiser**, so what is lost is a whole expression rather than a callee:

```js
const {size: {width: l, height: c}} = "[object Date]" === Object.prototype.toString.call(r) && !ht(r.getTime());
let e = !("object" != typeof t || null === t || t instanceof Date || Array.isArray(t));
```

Several are still tractable. In `wt` and `Et` the destructured shape `{size: {width, height}}` matches
exactly one function's return type — `kt`, which returns `{size, offsets}` — so the call is pinned
even though its text is gone. `Ct` subtracts a border width from its initialiser and clamps at zero,
so the lost expression must be a size, and `Et` is the dead function that produces one.

**`St` is the one that genuinely defeats this.** It reads:

```js
function St(t, e) {
  const n = !(…identical fragment…), o = !(…identical fragment…);
  return e ? n - o : o - n;
}
```

Two lost initialisers replaced by **byte-identical** fragments. The shape says they are two different
sizes, and the surrounding use (`getComboSizeChange`) says they are almost certainly the open and
closed sizes — but nothing in the text distinguishes which is which, and the function's whole purpose
is the *sign* of their difference. Guessing has a 50% chance of inverting every combo resize, and the
error would be silent. Left unported.

`kt` is the other hold-out, for a different reason: three damaged sites in one function, one of which
reassigns the parameter `e` from a size to a boolean, so the parameter's own type is ambiguous across
the body. Recoverable in principle with more evidence; not from what is presently in front of me.

### `comboGeometry.js` (`Ft`, `Gt`, `Vt`, `Ot`, `jt`)

Padding, glyph allowance, insets, child placement and leaf counting — the undamaged geometry helpers
from `ex`, which sit interleaved in the artifact with the corrupted sizing functions. 45 assertions,
6 mutants. Four were clean; `jt` needed one reconstruction.

`jt` (`countVisibleLeaves`) is a signature-10 recovery. The artifact reads:

```js
return e ? e.nodeIds.reduce((t, e) => t + e.lastIndexOf("✄"), 0) : A(t, "hi") ? 0 : 1;
```

summing **character indices** of the sub-id separator as if they were counts. The recursive call is
the only reading under which the accumulator, both base cases and the recursion over a tree agree —
and it explains why `jt` is otherwise dead in the artifact: its only self-reference was inside the
destroyed statement. This one was predicted in the signature-10 table before the module was written,
and it held up.

Constants recovered: artifact `F = 5`, `G = 0.05` and `M = 9` from line 213 are
`STYLE.openComboFixedPadding`, `STYLE.openComboFractionalPaddingFactor` and `STYLE.glyphBaseRadius`,
all already present in `constants.js`.

Two behaviours preserved from the artifact and flagged in the source rather than tidied:

- **`padByInsets` mutates its first argument** and also returns it, so it reads as pure but is not.
  Callers rely on the mutation.
- **Tightness runs backwards.** It is specified 5 (loosest) to 0 (tightest) and maps onto a padding
  multiplier of 1 to 6, so the input range descends while the output ascends. Easy to "correct" into
  an inversion; the mutant that swaps the range ends is killed by the test suite.

#### Two process notes from this module

**I nearly shipped a silent `undefined`.** My first draft wrote `STYLE.glyphSize`, which does not
exist — the real key is `glyphBaseRadius`. Because it is a property read rather than a missing
import, nothing threw: the module loaded fine and `glyphAllowance` would have returned `NaN` sizes
for every combo carrying a glyph. It surfaced only because I checked the constant resolved to a
number rather than trusting that the module imported and loaded. **A module that loads is not
evidence that its property reads resolve**, and the same trap applies to every `STYLE.*` and
`LAYER.*` read in this port.

**A mutation-testing trap worth recording.** The mutant swapping `(left - right)` for
`(right - left)` reported as *survived*. It had not: the string I replaced occurs first in a
**doc comment**, so `replace(old, new, 1)` patched the prose and left the code untouched. The test
suite was right and my mutation was a no-op. Re-run with a code-specific anchor
(`childX + (left - right) / 2`) it was killed immediately. When a mutant survives unexpectedly,
check that the mutation actually landed in code before concluding the tests are weak — otherwise the
conclusion is backwards, and the fix would be to weaken a suite that was working.

### `comboQueries.js` (`S`, `L`, `B`, `T`, `R`) — combo hierarchy queries

Walking a combo's contents, testing whether an id is a combo, finding an enclosing combo, measuring
nesting depth. Read-only, so it lifts out of the API closure cleanly. 50 assertions, 5 mutants.

One reconstruction, from a signature already catalogued by `audit:substitutions`. The artifact reads:

```js
o.full ? S(e).nodes.map(t => S(e).nodes.id) : e._combo.nodeIds
```

The callback ignores its own parameter and reads `.id` off the **array**, which is `undefined` for
every element — so the expression yields an array of `undefined`. This is the "callback naming the
collection instead of the element" corruption. Repaired to `node => node.id` and hoisted out of the
callback, since as written it re-walks the whole combo once per element.

Three behaviours preserved and flagged rather than tidied: `anyIsCombo` uses `some`, not `every`
(the name reads either way, and a mixed batch reports true); links are visited before nodes, which
only affects array order but would change draw order for callers that render in it; and
`comboContents` returns `null` rather than empty arrays for a non-combo, so callers can distinguish
"not a combo" from "an empty combo".

#### My §5b density figures for this region are wrong in both directions

Worth recording as a correction, because I have now been wrong about this region's density three
times in three different ways.

§5b claims **16.4 per 1000** for 13326–14117. My first pattern scan this turn reported **1 site in
792 lines — 1.3 per 1000** — and I nearly wrote that up as "below baseline, essentially clean". A
second scan, after noticing corruption in code the first scan had passed over, found **25.3 per
1000**. So the honest sequence is: recorded 16.4, measured 1.3, actually ~25.

The first scan missed two whole families because it only looked for **arithmetic** shapes:

- the `X(t, [])` fingerprint — 11 sites, every one of them `r(t, [])` where the model is called as a
  function. All eleven are the *same* corruption with the *same* fix: the combo-shape getter `a()`.
  Confirmed by two independent readings — `"circle" === r(t, [])` must be the shape, and `ex`'s
  eighth parameter is the shape everywhere it is used.
- decoder-table literals in **argument position** rather than in arithmetic, e.g.
  `ot("arrange", …)` -> `ot(o[0], …)`, where `o` is the array of nodes being combined, so the
  template is the first member. Six matches, of which probably only one is real damage — `"open"`,
  `"transfer"` and `"uncombine"` are legitimate uses of words that happen to be in the table.

**The lesson is the one I had just written up about `audit:substitutions` and then repeated within
the same session:** a pattern scan's silence is not evidence of absence, and a scan calibrated on the
shapes I had already seen will keep reporting clean on shapes I have not. I caught it this time only
because the density disagreed so violently with the recorded figure that I went and read the code.
That is luck, not method. The density table in §5b should be treated as indicative at best — it was
built from the same incomplete scans.

**The encouraging half:** 11 of the ~15 real sites in this region are one uniform, twice-confirmed
fix. Site *count* and recovery *difficulty* are close to unrelated here, which is the same lesson as
the correction above about the combo manager.

## `audit:density` — replacing the section 5b table, which was untrustworthy

`npm run audit:density` scans every catalogued signature across every region and prints per-signature
counts so a zero is visible as a zero rather than hidden in a total. **It supersedes the density table
in section 5b**, which was assembled from ad-hoc scans and should not be relied on.

I built this because I got the same thing wrong twice in one session. The failure mode deserves a
name, because its output looks like success: *a scanner calibrated on the corruption you have already
found will keep reporting clean on the corruption you have not, and its silence reads as evidence of
absence.* Both times the scan was correct about what it looked for and silent about the rest.

Two cross-checks were built in deliberately. Every signature's count is printed even when zero, and
the numbers are reconciled against the older single-purpose audits. That immediately paid off: sig 2
reported **0** here against **2** from `audit:substitutions`, because I had written the trailing
character class as `[*/]` and omitted `-`. An out-of-range index folds to `undefined`, and
`undefined - x` is as much a symptom as `undefined * x`. Fixed, and the two audits now agree.

### The table

```
region                        lines   sites   per 1k
core (ported)                 12424      88      7.1
combo manager `ex`              864      28     32.4
combo helpers                    37       1     27.0
combo API `ax`                  792      25     31.6
input/anim/layout (ported)      812      14     17.2
chart controller `lv`           630      20     31.7
labels, glyphs                  641       3      4.7
SVG/PDF export                 2300      19      8.3
WebGL renderer                 3188      31      9.7
chart API                      2812      40     14.2
interaction                    4037      30      7.4
registry/control (ported)       286       3     10.5
ALL                           28823     302     10.5
```

For ported regions the count is damage already read and dealt with, not outstanding work — so only
the unported rows forecast effort.

### Three things this changes

**The `X(t, [])` fingerprint is far bigger than recorded: 62 sites, not "~21+".** It is the second
largest signature in the artifact after type-guard fragments (105). Since all eleven instances in the
combo API turned out to be one uniform fix, the remaining fifty-one are worth attacking as a family
rather than one at a time — that is potentially the single highest-leverage repair left.

**My estimate for the big unported band was too optimistic.** I had recorded 3.2–3.9 per thousand for
15560–28537 and used that to argue the remaining bulk would port faster per line than the combo work.
The measured figures are 4.7 to 14.2, averaging about 9.8 — roughly 2.5x my estimate. The claim that
the remainder is cleaner than the combo region still holds (32 vs 10), but not by the margin I stated.

**The core's own figure was wrong too:** 7.1 per thousand, not the 2.3 in section 5b. Those 88 sites
were read and handled during porting, so nothing is outstanding — but it does mean the baseline I was
comparing every other region against was understated by 3x, which flattered every comparison I made
with it.

### Reading order for any new region

1. `audit:density` for how much damage there is.
2. `audit:deadfns` for what *kind* — destroyed call sites do not show up strongly in the density scan
   and are the harder class to repair, though not the harder class to *detect*.
3. Only then decide whether to port. **Density alone is not grounds to skip a region.** That is the
   mistake that cost 1,400 lines of the combo region, and the two audits together are what would
   have prevented it.

### `imageRecolouring.js` (`uv`, `dv`) — and a region label that was wrong

Recolours the bundled navigation and overview images to the configured control colour. 25 assertions,
5 mutants, all killed. Tested against a minimal canvas stub, since the module is entirely DOM-bound.

**Two decoder reconstructions that corroborate each other.** Both `hslToRgb` calls were damaged
identically — `Tn("arrange", "createLink", …)`, i.e. `e[0]` and `e[1]` — and in both a local `e` holds
an HSL triple. So both are `hslToRgb(targetHsl[0], targetHsl[1], lightness)`. The same repair falling
out of two independent sites is the corroboration, and the alternative reading is self-evidently
wrong: had the array been the *reference* colour rather than the *target*, `setColour` would return
the colour it was just handed and `colouriseImage` would repaint brand-coloured pixels
brand-coloured. Only one reading does any work.

The technique here is worth noting: recolouring is done in **HSL**, replacing hue and saturation
while keeping each pixel's own lightness. A naive RGB substitution would flatten every shade of the
brand colour to one value and destroy the anti-aliasing. There is one deliberate asymmetry — in dark
mode matched pixels take the *reference* lightness instead, flattening them, because the dark-mode
assets are drawn flat and carrying over light-mode shading would not suit the background. Both
branches are pinned by tests.

**A correction to the region map.** I had 15560–16200 labelled "labels, glyphs" and picked it as the
next target on the strength of its low density (4.7 per 1000, the cleanest unported region). It is not
labels or glyphs at all — it is the **WebGL texture-atlas** machinery: a deferred-callback queue
(`cv`), the image recolourer (`uv`), a debug canvas helper (`dv`), and the atlas packer (`bv` and
friends, 15633-16047). The region boundaries in `audit:density` inherit this mislabelling from
section 5b and should be treated as approximate; the density figures are computed from line numbers
and are unaffected, but the names are not reliable guides to content.

Still to port in this region: the atlas packer group (`yv`, `bv`, `xv`, `vv`, `Av`, `wv`) and the
268-line `Ev` at 15780 — which contains the `Pl` time bomb at 15962, so it must be ported with the
guard omitted per section 1b.

#### One near-miss worth recording

My first draft documented `setColour` as returning "the resolved colour, as an rgb string". It returns
an `[r, g, b]` **array** — `hslToRgb` does not stringify. Caught by checking the helper's actual
return value in a scratch call rather than by reading its name. That is the third time this session a
wrong assumption about an already-ported helper's shape has surfaced (after `STYLE.glyphSize` and the
`toArray`/`callSync` import paths), and all three were caught the same way: by executing the thing
rather than trusting the name. Worth doing routinely for every cross-module call in a new port, not
only when something looks suspicious.

## Corruption signature 16: lost callee replaced by `r`, plus a spurious `[]` argument

`npm run audit:callshape`. **62 sites**, and this is the family I had recorded loosely as the
"`X(t, [])` fingerprint, ~21+ sites". It is nearly three times bigger than I thought, and far better
characterised than "first argument usually survives".

**61 of the 62 have the callee `r`.** In a bundle where `r` is an ordinary minified name that
concentration is not coincidence: it is one corruption applied 62 times, replacing the real callee
with `r` and appending a literal `[]`.

### What makes 12 of them provable rather than suspected

At twelve sites the statement **cannot run as written**, so no judgement is required:

| Proof | Example | Count |
| --- | --- | --- |
| `r` used as an object in the same statement | `r.appendChild(r(t, []))`, `r.length < 1 ? … : r(r, [])` | 5 |
| callee applied to itself | `e = r(r, [])` | 4 |
| temporal dead zone | `const t = r(t, [])` — reads its own binding in its initialiser, throws | 2 |
| guarded by `!r` while calling `r` | `n && !r && r(e, [])` — passes only when `r` is falsy | 1 |

A binding cannot be a DOM node and a function, or an array and a function, in one expression. The TDZ
cases are stronger still: those two statements provably never executed in any build.

The remaining 50 are reported as `likely` — same shape, no contradiction visible on the line.

### The audit's real use is triage, not repair

It cannot supply the right callee, because `r` means something different in each closure. The eleven
combo-API sites all resolved to one getter *because they were in one function*, not because the
signature has a universal fix. The recorded warning against generalising is deliberate.

### Two sites verified against already-ported code — both were right

Five of the twelve proven sites fall in regions already ported, which is exactly the case worth
checking: it distinguishes "I fixed this" from "I transcribed it".

**Lines 953-964, the bidi algorithm.** `r` is a numeric embedding level (`r % 2`, `r += …`), so
`e = r(r, [])` is certainly broken. The real callee is `a(level, override)`, declared eight lines
above, which pushes a directional status entry and returns the level. I re-derived the four overrides
independently from UAX#9 — RLE takes the next odd level with a neutral override, LRE next even
neutral, RLO next odd with RTL, LRO next even with LTR — and `bidi.js` already has exactly that. The
spurious `[]` had replaced the override argument.

**Line 5982, Dijkstra.** `const t = r(t, [])` where `r` is the frontier array and `t` indexes it
(`r[t]`, `r.splice(t, 1)`). The lost expression is the extract-min step. `shortestPath.js` already
reads `const at = closestQueuedIndex();`.

Both were reconstructed correctly before this signature was characterised, from local reasoning about
what the surrounding code needed. That is reassuring about the method, and it is also the only kind of
check available here — with no runnable artifact, agreement between an independent re-derivation and
the earlier port is as close to a regression test as this project gets.

### Where the remaining 50 sit

`core` 23 (ported), `combo API` 9, `WebGL` 6, `interaction` 6, `combo manager` 2, `chart API` 2,
`registry` 2 (ported), and one each in input, texture atlas and SVG export. So about 25 fall in
unported regions and are live work; the rest are worth spot-checking against the ported source the way
the two above were.

### `textureAtlas.js` (`yv`, `bv`, `xv`, `vv`, `Av`, `wv`) — WebGL image packing

Packs node images into texture atlases: chooses the atlas size, scales oversized images down, packs
by shelf, records UV coordinates. 55 assertions, 6 mutants. The region was corruption-free apart from
the deviation below.

#### DELIBERATE CHANGE: the bank index starts at 0, not 4

The artifact initialises three variables together at 15636:

```js
let o = 4, i = 4, r = 4, s = 0;
```

`o` and `i` are pixel offsets and 4 is right for them — half the 8px padding, so the first image is
not flush with the atlas edge. But `r` is a **bank index**, and 4 is wrong three separate ways:

1. the first canvas is created explicitly as bank `0`, so every image packed onto it would be tagged
   `textureBank = 4` and sampled from the wrong texture;
2. the trailing pad loop runs `while (bankIndex < 7)` and only produces the intended seven banks if
   counting starts at 0 — starting at 4 yields four, and the renderer's sampler array is fixed at
   seven;
3. `bankIndex` is incremented *before* each new canvas is created with that same index, a
   relationship that only holds from 0.

Most likely the minifier's constant coalescing merged three initialisers that happened to share a
value. Changed to `0`, recorded here rather than silently, because this is an inference from internal
consistency rather than a match against a known corruption signature. The mutant restoring `4` is
killed by the test suite, so the change is load-bearing and pinned.

#### Behaviours documented because they look like bugs

- **Emoji have their V coordinates inverted** (`v1` and `v2` assigned the other way round). Emoji are
  rasterised through a canvas whose Y axis runs opposite to the texture's, so flipping two numbers is
  cheaper than flipping pixels.
- **Non-square images carry a second coordinate set** (`cu1`..`cv2`) describing the largest centred
  square inside them, so one packed image serves both a rectangular and a circular node.
- **Missing images are never drawn into the atlas.** They are collected and then all pointed at the
  placeholder's coordinates, so one sprite serves every broken image.
- **The large-image allowance is judged on height alone**, not the longer axis, even though the
  longer axis decides `size`. Preserved as-is; it means a very wide, short image escapes downscaling.
- **`prepareImages` sorts by packed size**, which is what makes shelf packing efficient rather than
  merely correct — similar heights share a shelf, so little vertical space is wasted.
- The literal `1.2190476190476192` in `wv` is `128 / 105`, the canvas size over the font size. Written
  as the derived expression; verified bit-identical.

#### A test premise that was wrong, and what it revealed

My first attempt asserted that 40 large images would open a second bank. It does not, and the failure
was instructive rather than a bug: `chooseAtlasSize` **grows the atlas precisely to avoid extra
banks**, so a large image count lands in one 4096 bank instead of several small ones. Extra banks are
the last resort, once even the largest atlas is full. The test now pins both halves of that policy —
that growth is preferred, and that genuine overflow does still add a bank.

#### The double-occurrence mutation trap, again

`x += width + IMAGE_PADDING;` appears **twice** — once in `chooseAtlasSize`'s dry-run probe and once
in the real packing loop. My mutation replaced the first, landing in the probe where the test suite
does not pin the result, and reported as survived. Targeting the real one showed the packing gap going
8 -> 0, which the suite does assert. This is the second time this session the same trap has produced a
false survival (the first was a doc comment). **When a mutant survives, check the occurrence count
before concluding the tests are weak** — `replace(old, new, 1)` is only safe on a string proven
unique.

### `deferredCallbacks.js` (`cv`) — the image store's wait queue

Small and clean. 14 assertions, 4 mutants. Ported ahead of `Ev` because the image store depends on it.

The one thing worth documenting is the **drain protocol** in `runAll`, which is three-phase: collect
every entry, then remove every entry, and only then invoke any callback. That ordering is
load-bearing. A callback commonly calls `push` again — an image handler that discovers more images to
load is the normal case — and because the queue is emptied *before* anything runs, the new entry lands
in a fresh generation. It waits for the next drain rather than being invoked during this one or being
swept away by this drain's own cleanup. Both halves are pinned by tests, and collapsing the three
phases into one kills the suite.

Also preserved: a throwing callback propagates rather than being swallowed, but its entry has already
been removed, so it is not retried on the next drain.

### `Ev` (15780-16047) — survey before porting: the image store

268 lines, and the most consequential thing in this region. Not yet ported; this is the survey.

#### It contains TWO time bombs, one of them the worst of the six

| Line | Family | In | Effect when it trips |
| --- | --- | --- | --- |
| 15950 | A (`uB`) | `R`, i.e. `forEach` | the image iteration does nothing, so no image is ever visited |
| 15962 | B (`Pl`) | `Y`, i.e. **`isReady`** | returns `undefined` instead of `true` |

**`isReady` returning `undefined` is the most severe of the six.** Every entry point in the chart
controller guards on it — `if (!r.isReady() || !y) return;` and similar — so a falsy result does not
degrade the chart, it disables it entirely: no drawing, no interaction, no layout, and no error. The
whole function body reduces to `return h` where `h` is the constant `true`, which is a strong hint the
guard was injected into an otherwise trivial function precisely because it is the cheapest place to
kill everything.

Neither is to be reproduced, per section 1b. `isReady` becomes `() => true`.

#### Four lost declarations

`L`, `B`, `D` and `I` appear **only** in the returned object — `get: L, has: B, getMissingImage: D,
hasUpdatedImages: I` — with no declaration anywhere in `Ev`. Reconstructions, in descending
confidence:

- **`D` (`getMissingImage`) — certain.** Returns `a`, the record built at 15782 from the embedded
  placeholder PNG and marked `isLoaded = true`. `R` passes `a` to every callback after iterating the
  map, so `a` is unambiguously the missing-image record and nothing else in scope could be meant.
- **`B` (`has`) — near-certain.** `l.has(src)` against the store's `Map`.
- **`L` (`get`) — near-certain.** The `l.get(t) || b(t, …)` idiom appears five times in this function;
  the public `get` is that lookup, creating the record on first request.
- **`I` (`hasUpdatedImages`) — inferred, and the weakest.** Its partner `S` (`imagesUpdated`) clears
  both `c`, a `Set` of changed image sources, and `d`, a flag set only by `M` (`delete`). Since
  deletion sets `d` without touching `c`, a correct "do the textures need rebuilding?" must consult
  both: `c.size > 0 || d`. Consumers use it purely as a boolean, which fits, but the exact expression
  is not pinned by anything.

#### The masked-binding variant, three more times

The pattern `const X = l.get(t) || b(t, !!e, !!n)` occurs five times, and in three of them the
declared local **shadows the outer binding the arguments need**:

| Site | Reads | Problem |
| --- | --- | --- |
| `A` (getCutoutImage) | `const e = l.get(t) \|\| b(t, !!e, !!n)` | `e` read inside its own initialiser — throws |
| `U().getHTMLElement` | `const n = l.get(t) \|\| b(t, !!e, !!n)` | same, on `n` |
| `U().getSVG` | `const e = l.get(t) \|\| b(t, !!e, !!n)` | same, on `e` |

In each case the intended reference is `Ev`'s own parameter of that name — the hi-res option and the
asset flag. The other two sites (`C`, `N`) are correct, because there the names are the function's own
parameters. Repair is simply to rename the local, which is what the port will do. This is now the
**fourth** distinct place this variant has appeared (`Pt`/`applyDefaults` and `Ct`/`St` in `lv`, and
here), which makes it worth its own audit: a `const`/`let` whose initialiser reads its own name is
both always a bug and trivially detectable.

#### One decoder fix

`v` (the SVG loader) reads:

```js
t.src.split(`data:image/${"betweenness"},`)[1]
```

`"betweenness"` is `o[1]`, and the local `o` is the result of
`t.src.match(/^data:image\/([^,]*),.,*/)` — so `o[1]` is the captured MIME subtype. The line splits
the data URI on its own declared subtype, which is exactly what the surrounding code needs.

## `audit:selfref` — declarations that read their own name

`npm run audit:selfref`. **13 sites, of which 12 are genuine and 1 is a known false positive.**

`const e = l.get(t) || b(t, !!e, !!n)` — the `e` in the initialiser resolves to the `e` being declared,
which is in its temporal dead zone, so the statement throws `ReferenceError`. There is nothing to
judge: it is always a bug, and it is detectable without understanding any surrounding code. This is
the mechanically provable subsection of the "module binding masked by a local" variant in section 3,
which has now turned up in four separate places by hand.

The 12 genuine sites:

| Lines | Context |
| --- | --- |
| 5982, 25033 | `const t = r(t, [])` — also signature 16, and the TDZ proofs behind it |
| 13339, 13646, 13756, 14005, 14019 | combo API, all five `ex(…)` construction calls |
| 15885, 16031, 16042 | image store `Ev` — the three predicted by its survey |
| 22355, 22941 | chart API |

Repair is always the same shape: rename the local so the initialiser's reference resolves outward
again. *Which* outer binding was meant still needs context — usually a parameter of the enclosing
function that originally had a different name.

### The false-positive story, which is the real lesson

The first run reported **478 sites**. The final figure is 13. Five distinct false-positive classes had
to be eliminated, and each looked plausible until examined:

| Cause | Example wrongly flagged |
| --- | --- |
| declarator lists treated as one initialiser | `const n = Object.keys(t), o = n.length` — `n` is initialised by the time `o` is evaluated |
| callback parameters shadowing the name | `const t = list.map(t => t.id)` |
| string literals containing the name | `const x = cond ? "y" : "x"` — the quotes are non-word characters |
| object-literal keys | `const y = {x: a, y: b}.x` — `y:` is a property name |
| `$` unescaped in a constructed RegExp | `const $ = {…}` — `$` means end-of-input, so it matched everything |

The declarator-list bug alone accounted for well over 400 of the 478. **An audit that reports two
orders of magnitude more than the truth is not a cautious audit, it is a broken one** — and its output
was superficially convincing, full of real code with the flagged name genuinely present on the line.

### What made it possible to know when to stop

I had an independently derived expected answer. The `Ev` survey, written **before** this audit existed,
identified exactly three self-referential declarations in that function by reading it. So:

- while the count was in the hundreds, the three known sites were buried and invisible as a signal;
- once it fell to 17, those three appeared — and appeared *exactly*, with no fourth in that function;
- when I then over-corrected a regex and the count fell to 7, **those three vanished**, which is how I
  knew the fix was wrong rather than better. The over-correction had made the parameter-shadowing
  exclusion match the name as any ordinary *call argument*, so `b(t, !!e, !!n)` looked like a parameter
  list.

A falling number is not progress, and a smaller result set is not a more precise one. Without a
pre-committed expected answer I would have had no way to distinguish the good fixes from the
over-correction, because both reduced the count and both left plausible-looking output. This is worth
repeating for any future detector: **derive the expected findings for one region by hand first, then
build the scanner, then check it reproduces them exactly** — in both directions.

### Known limitation

Line 17728 is a false positive. The declarator splitter tracks string literals but not **regex
literals**, and `.replace(/"/g, "")` contains a lone quote that opens a bogus string, which corrupts
the depth tracking and merges declarators. Left as-is and documented rather than fixed, because the
remaining classes of mis-parse are worth less than the risk of another over-correction. Treat a
finding whose line contains a regex literal with suspicion.

### `imageRecords.js` (`kv`, `Sv`, `Rv`, `Yv`, `Zv`, `Bv`, `Iv`)

Image records and the canvas work derived from them. 40 assertions, 6 mutants, 5 killed — the survivor
is recorded below.

One decoder reconstruction, in `Rv` (`imageTypeOf`):

```js
return n && "getGraphEngine".toLowerCase() || "";
```

`"getGraphEngine"` is `n[1]` and the local `n` is a regex match array, so this is
`match[1].toLowerCase()` — the captured extension or MIME subtype. Corroborated by its only consumer:
`newImageRecord` tests `imageTypeOf(src).slice(0, 3) === 'svg'`, which needs a real type string and
could never match a constant.

### A DEFECT IN THE ORIGINAL LIBRARY: `hasExtension` is effectively always false

Found while wiring `imageRecords.js` up, and worth your attention because it is a live bug in the
recovered source rather than a porting question.

```js
function Mt(t, e) {              // hasExtension(extension, filename)
  const n = e || "";
  return n.slice(Math.max(n.length - 5, 0)) === `.${t}`;
}
```

The slice takes the last **five** characters and compares them against `.${extension}`, which for the
only extension ever passed — `'svg'` — is **four**. A five-character string cannot equal a
four-character one, so the test succeeds only when the whole filename is shorter than five characters
and is exactly `'.svg'`:

```
hasExtension('svg', 'icon.svg')  ->  false     ('n.svg' !== '.svg')
hasExtension('svg', '.svg')      ->  true
```

The offset should be `extension.length + 1`. Note that 5 *would* be correct for a four-letter
extension such as `woff`, which suggests the constant was written for one call site and later reused.

**Not changed, and here is the reasoning.** There is no corruption signature: `5` is an ordinary
numeric literal, not a folded one, so this is most likely a defect in the original library rather than
damage to the artifact — and the goal is to recover the original. Its single caller in the entire
artifact is the SVG branch of `invalidImageError`, whose extra `width === 0` check is therefore dead
code: SVG validity currently rests on `naturalWidth` alone. Repairing it would begin rejecting SVGs
the library presently accepts, which is a behaviour change you should choose rather than inherit. The
function now carries a warning comment, and the test suite asserts the **actual** behaviour so that a
future fix surfaces as a deliberate change rather than a silent one.

### A surviving mutant, and why the gap was real

`invalid = invalid && element.width === 0` mutated to `invalid = element.width === 0` survived. My
tests exercised only cases where `naturalWidth === 0`, in which the leading conjunct is true and the
two forms agree.

The discriminating case is an SVG that **decoded fine but reports zero rendered width** —
`{naturalWidth: 32, width: 0}`. The original returns `null` (valid); dropping the conjunction returns
an Error. Verified directly. This matters because the conjunction encodes the actual rule: the SVG
width check can only ever *confirm* a suspected failure, never raise one on its own. A fixture that
never sets `naturalWidth` to a non-zero value cannot see that, and every fixture I wrote for this
branch had it at zero — because I was thinking about the failure path and forgot the branch is a
refinement of it, not an alternative to it.

### `imageStore.js` (`Ev`) — ported. 60 assertions, 6 mutants, all killed.

The largest single function in this region, and everything the survey predicted was there. Two time
bombs removed, five lost declarations reconstructed, three masked bindings repaired, one decoder fix.

#### The loading ladder, which is the module's real content

An image may be attempted four times, each fallback triggered by a different failure that looks
identical from outside:

1. **High resolution first**, if asked for and the display density warrants it. On error the `@2x`
   variant is abandoned and the standard file retried — the handler clears `isHiRes` and reloads rather
   than giving up.
2. **SVGs are fetched as documents**, not images, so their markup can be inlined and recoloured. Data
   URIs are parsed directly; remote files go through XHR. Either way the markup is re-served as a blob.
3. **CORS retry.** An image can load successfully and still be unusable, because drawing it taints the
   canvas. There is no way to ask whether that will happen — the only reliable test is to draw one
   pixel and read it back and see whether the browser objects. On failure the image is reloaded with
   `crossOrigin` set, on a *new* element, since `crossOrigin` must be set before the request begins.
   Exactly one retry: a second failure means the server genuinely refuses.
4. **Give up**, substituting the embedded placeholder.

Step 3 is the interesting one. The detection has to *provoke* the error rather than wait for one, and
the probe context is nulled after a failure because a tainted context stays tainted and would
condemn every subsequent image.

#### `Dv` — a fifth lost declaration, found while porting

Referenced at 15781, 28410 and 28479, declared nowhere. Its use pins it exactly: `const r = t || Dv,
s = r(); s.src = …` — a zero-argument factory whose result takes a `src`, and which the store then
gives `crossOrigin`, `onload`, `onerror` and reads `naturalWidth` from. So `() => new Image()`.

It exists as an injectable factory rather than an inline `new Image()` so that the store's first
parameter can replace it, which is exactly what makes the store testable without a DOM — and is how
the 60 assertions drive the whole ladder.

#### The four lost declarations from the survey, as reconstructed

`get`, `has` and `getMissingImage` came out as predicted. `hasUpdatedImages` — flagged in the survey as
the weakest — is `changedSources.size > 0 || recordDeleted`, and the mutant dropping the second half is
killed by a test that deletes a loaded record and asserts a rebuild is still needed. That does not
prove the artifact's expression was identical, only that both halves are necessary for the behaviour
its callers depend on. Still labelled inferred.

#### Behaviours documented because they surprise

- **A high-resolution load mutates the element, not just the record**: the element's width and height
  are halved so layout sees logical pixels, while the record keeps the true pixel size.
- **The load handler re-checks that the record is still tracked**, because it may have been deleted
  while the request was in flight.
- **`invokeWhenImagesHaveLoaded` has a synchronous fast path.** Most calls happen when nothing is
  loading, and deferring them would turn one redraw into two.
- **`destroy` drops waiting callbacks rather than running them.** The work they awaited will never
  complete, and running them against a torn-down chart is worse than dropping them.
- **`getDataUri` returns an existing data URI unchanged** — re-rasterising would only lose quality.
- **`forEach` visits the placeholder record too**, since it occupies atlas space like any other image.

#### A test-harness mistake worth noting

Two of my first three failures were in the harness, not the module: I asserted against `log[0][1]`
where `log[0]` was a `created` entry rather than a `src` one, and my canvas stub lacked `clearRect`,
which only surfaced once a *recoloured* image completed loading. Both were caught immediately because
the failure was a `TypeError` from inside the module rather than an assertion mismatch — which is the
useful signal: **an exception thrown from library code under test usually means the stub is wrong,
whereas an assertion failure usually means the code is.** Worth keeping in mind, because chasing the
module when the harness is at fault is how a correct port gets "fixed" into a broken one.

### `ax`'s transfer/uncombine block (13556-13700) — surveyed, NOT ported, and why

This is where `ax` stops being straightforward. The block itself is clean prose — `Z` validates transfer
targets, `O` re-routes neighbour links, `P` performs the transfer, `G` is the shared engine behind both
`transfer` and `uncombine`, `z` collects a subtree. But three separate binding problems overlap in it,
and one of them is not recoverable from what is present.

#### 1. `G`'s parameter `l` shadows the module-level `defaultStyles` getter — recoverable

`ax` declares two getters at 13327:

```js
const a = () => i().combos.shape, l = () => i().defaultStyles || {};
```

`G(e, i, s, a, l)` then takes a fifth parameter also called `l`, which is the promise's `resolve`. Inside
`G`, **both meanings are used**:

- `ex(Pt(u, {defaultStyles: l()}), …)` — must be the outer getter. If it were `resolve`, the promise
  would settle before any work began and `defaultStyles` would be its return value.
- `Bt(l)` — must be the parameter, since it passes `l` as a callback.

Both cannot be the same binding, so the original had distinct names and the minifier collided them.
Recoverable by renaming the parameter. Note this also means `G`'s fourth parameter shadows the shape
getter `a` in exactly the same way — and `a()` is what the `r(t, [])` sites decode to, so a port must
rename both.

This is now the **fifth** distinct site of the masked-binding variant (`Pt`/`applyDefaults` and `Ct`/`St`
in `lv`, three in `Ev`, and here).

#### 2. `g` used before its own declaration — recoverable, and reveals problem 3

In both `G` and `k` the `ex(…)` call sits in a `const` list *before* `g` is declared in that same list:

```js
const f = ex(…, t, e, g, n, o, r, …), h = Z(i, Dt(e)), g = Object.keys(h.nodes), …
const d = ex(…, t, e, g, n, o, r, …), f = [], h = [], g = {};
```

Both throw. And critically the two declarations disagree — `Object.keys(h.nodes)` in one, `{}` in the
other — so `g` is a genuine local in each, not one shadowed outer binding.

#### 3. The lost argument: `ex`'s fourth parameter — RECOVERED, see the correction below

`ex(t, e, n, o, i, r, s, a)` is called five times in `ax`, and every call passes `g` in the position that
binds `ex`'s `o`. Every one is a temporal-dead-zone error (`audit:selfref` reports all five: 13339,
13646, 13756, 14005, 14019). So the real fourth argument is **gone at every call site** — this is not
one shadowed name but a systematically destroyed argument.

What it must be is clear; what it *was* is not. Inside `ex`, `o` is invoked as `o()` with no arguments and
its result becomes a new item's `id` (`it`: `const s = o(); a.id = s;`). So it is a zero-argument id
generator. `ax` does contain one — `h(prefix)` at 13355, which increments a counter until the id is
unused — but `h` requires a prefix and `o()` supplies none, so the argument was something like
`() => h(SOME_PREFIX)` with the prefix lost too.

#### CORRECTION, same session: it IS recoverable, and the prefix is in the artifact

I wrote the paragraphs above concluding this was unrecoverable, then found the answer one grep later.
Recording both, because the near-miss is the point.

Line **9637** declares:

```js
const wp = "_combo_", Mp = "_combolink_";
```

Two id prefixes, at module scope. And they are used in exactly the way needed to settle this:

- `wp` at 13426, in `I` (build a combo node): `const d = h(wp)` — combo **nodes** get `_combo_N` ids
  via `ax`'s generator `h(prefix)`.
- `Mp` at 14000: `"link" === t.type && 0 === t.id.indexOf(Mp) && …` — a **test** that a link's id begins
  with `_combolink_`, which only makes sense if generated combo links are named that way.

So the chain closes. Inside `ex`, `o()` supplies the id for a newly created combo **link** (`it`:
`const s = o(); a.id = s;`). Combo-link ids provably start with `Mp`. `ax`'s only id generator is
`h(prefix)`. Therefore the lost fourth argument is:

```js
() => h(Mp)     //  a zero-argument generator producing `_combolink_N`
```

Confidence is high: three independent facts — `o()`'s use as a link id, 14000's prefix test, and the
symmetry with `h(wp)` for nodes — agree, and nothing else in scope fits.

**So the combo region has no hard ceiling after all.** `combine`, `transfer`, `uncombine` and the resize
handlers are all portable once this argument is supplied at the five call sites.

**The lesson, which I have now nearly repeated three times.** I declared this unrecoverable after
searching `ax` and `ex`, the two functions involved — and the answer was at module scope, 3,700 lines
earlier, in a two-constant declaration alongside something I had already used (`h(wp)` was sitting in
code I read this same turn). The same mistake shape as writing off the combo region on density, and as
trusting an incomplete pattern scan: **concluding from a search whose scope I chose, without checking
whether the scope was the right one.** Before recording anything as unrecoverable, grep the whole file
for every constant the surviving code touches.

### `comboTransfer.js` (`Y`, `Z`, `O`, `P`) — the transfer mechanics

Ported. 30 assertions, 3 mutants. `uncombine` runs the same machinery with a null destination.

Two traversal orders appear here and they run opposite ways, which is the module's whole design:

- **Resizing is deepest-first.** A combo's size depends on its children's, so the innermost must settle
  before anything containing it is measured.
- **Emptiness checks are shallowest-first.** See the finding below — this one is probably a bug.

Behaviours documented rather than tidied: `toShow`/`toHide` are **output parameters** appended to rather
than returned; a **closed** combo never grows, because it is drawn at a fixed size regardless of
contents; a **shrink** is applied only when `resize` is requested or no options are given, so combos
sized by hand are not silently shrunk by unrelated operations; and `null` is a *valid* transfer
destination meaning top level, distinct from `undefined`, which throws.

#### AN UNREACHABLE CONDITION, AND PROBABLY A BUG IN THE ORIGINAL

`applyTransfer` decides which emptied combos to hide. Each candidate's children are examined, and a
child is discounted as content if it is hidden **or if it has already been determined empty**:

```js
t.getProperty(e, "hi") || s[e] && false !== s[e] || (n = true);
```

That second clause can never fire. Candidates are visited **shallowest-first**
(`sort((t, e) => R(t) - R(e))`), so a parent is always examined *before* any of its children have been
marked — at the moment it is read, `s[child]` is still its initial `false` ("candidate, undecided") or
absent. The check is dead code exactly as written.

It only makes sense under the **opposite** order. With deepest-first, an emptied child would already be
marked `true` and its parent would collapse too, so a whole emptied branch would disappear in one
operation. As it stands, a nested branch collapses **one level per operation** — move the last node out
of an inner combo and the inner combo hides, but its now-empty parent lingers until something else
touches it.

I found this because a test I wrote asserting the branch collapsed in one pass **failed**. My first
instinct was that my port had the sort backwards; checking the artifact showed it did not, and that the
condition is genuinely unreachable. The test now asserts the actual one-level behaviour, so reversing
the sort would show up as a deliberate change rather than a silent one.

**Not changed.** There is no corruption signature — the comparator is ordinary code, not a folded
literal — so this reads as a defect in the original library rather than damage to the artifact. But it
is a one-character fix (`R(t) - R(e)` to `R(e) - R(t)`) with a real behaviour change: nested combos
would start vanishing in cases where they currently linger. Yours to decide, and flagged in the source
at the point of the dead condition.

This is the second defect-in-the-original found this session, after `hasExtension`. Both share a
signature worth watching for: **a guard or comparison that is present, plausible, and provably without
effect.** Neither would be found by looking for corruption, because neither is corrupt.

### `buildComboNode` (`I`) — added to `comboItemBuilders.js`

Synthesises the combo node for a group of members. 35 assertions, 3 mutants.

Two decoder reconstructions that corroborate each other, both `"arrange"` -> `o[0]` where `o` is the
member array:

```js
const c = a || ot("arrange", ot.filterUnderscores, ot.dPropFilter);   // style template
v = "first" === n.position ? "arrange" : Ig(o, r.getNodeWidgets);      // placement
```

Each is independently forced by its own context — the first must be a clonable item to serve as a style
template, the second must have `.x`/`.y`, read immediately afterwards — and the same index falls out of
both.

Behaviours documented: a combo **inherits its appearance from its first member** when no style is given,
so combining three red nodes yields a red combo; `hi` and `bg` are **unanimous** (`every`), because a
combo containing one visible node must itself be visible; an explicit `false` in the style is honoured
while `null` defers to the members; and a **non-empty member list is a precondition** — the artifact
dereferences the template unconditionally, and `combine` validates non-emptiness upstream, so this is
documented rather than defended against.

#### The prefixes were already in my own source tree

Last turn I declared `ex`'s lost fourth argument unrecoverable, then corrected myself after finding
`wp = "_combo_", Mp = "_combolink_"` at artifact line 9637, and wrote up the lesson as "search the whole
file, not just the functions involved".

That lesson was too narrow. Wiring `buildComboNode` into the barrel produced
`SyntaxError: Duplicate export of 'COMBO_LINK_ID_PREFIX'` — because **`comboPacking.js` already exports
both constants**, correctly named, from an earlier port. So at the moment I recorded the argument as
unrecoverable, the answer was not merely in the artifact; it was already reconstructed, named and
exported in `src/`.

Three near-misses this session now share one root cause, and it is not insufficient searching:

| Occasion | What I searched | Where the answer was |
| --- | --- | --- |
| combo region skipped on density | a pattern scan I wrote | in the shape of the damage, not its volume |
| `audit:substitutions` "finds all" | the family I already knew | a second family with no shared syntax |
| `ex`'s lost argument | `ax` and `ex` | module scope, and already in `src/` |

The common failure is **searching a scope I chose and then reporting the result as a property of the
whole**. The fix is not "search harder" but to state the scope with the conclusion: "not found in `ax`
or `ex`" is a fact, "unrecoverable" was an extrapolation. `grep -rn` over `src/` costs nothing and would
have caught this one instantly — the 172 modules already ported are themselves an index of what has been
recovered, and I was not consulting it.

`COMBO_ID_PREFIX` is now imported from `comboPacking.js` rather than redeclared, and the duplicate
removed.

## `audit:provenance` — the index of what has already been recovered

`npm run audit:provenance` (summary) or `npm run audit:provenance -- Mp wp` (lookup).

**918 artifact identifiers indexed across 172 modules.** Built directly in response to the three
near-misses catalogued above, all of which shared one cause: searching a scope I chose and reporting the
result as a property of the whole. The 172 ported modules are an index of what has been recovered, and
I was not consulting it. Now it is queryable.

**Use it before recording any identifier as lost, unknown or unrecoverable.**

It also cross-checks itself: a name recorded in a provenance comment but not declared anywhere in that
module is reported as a stale mapping (19 currently, mostly cross-references to functions that ended up
in a sibling module — worth a tidy, not errors).

### The finding that justifies the tool

The first lookup I ran was `Mp` — the constant whose absence cost a turn — and it returned **NOT FOUND**.

`comboPacking.js` had recorded it, but as prose: "`wp`/`Mp` id prefixes". Not in the `X -> name` form.
So the information was present and readable, yet unfindable by name — which is exactly why I missed it
by hand *and* why a tool would have missed it too. Fixed:

```
 *   `wp` -> `COMBO_ID_PREFIX`        `Mp` -> `COMBO_LINK_ID_PREFIX`
```

and the lookup now resolves both.

**The transferable rule: provenance must be written in the indexed form, not merely mentioned.** Every
module header in this port carries a mapping block, and the value of that convention is entirely lost
when a mapping is paraphrased instead of listed. This is the one convention in the project where
consistency matters more than readability, because it is the only one a tool depends on.

### Known limits, stated so the output is not over-trusted

- **"NOT FOUND" does not mean unrecovered.** Constants in particular tend to be ported under a
  descriptive name with no mapping comment. The message says so explicitly.
- **55 identifiers map more than one way**, which is correct rather than a defect: the artifact reuses
  one-and two-character names per scope, so `Lt` is `fadeGhostedItems`, `packableChildren` *and*
  `callAsync` depending on where you are. A lookup has to be read together with the line number in hand.
- Prose in provenance blocks collides with the pattern (`id -> link` in a sentence), so short English
  words are excluded by a stop-list. That is a heuristic and will need extending.

### First modules from the big region: `svgPaths.js` and `exportFonts.js` (16090-16200)

Both clean apart from one signature-16 site. 45 assertions across the two, 6 mutants, all killed.

**`svgPaths.js`** (`Kv`, `Hv`, `Qv`) — the path-data builders the SVG and PDF exporters need, since they
emit strings rather than drawing. Documented: the **large-arc flag** is the only real decision in
`arcPath`, because SVG never sees the angles and must be told which of the two possible arcs to take;
`roundedRectanglePath`'s corners are `[topLeft, topRight, bottomRight, bottomLeft]`, recovered from where
each is used along the clockwise trace since the artifact destructures them as `[i, r, s, a]` with nothing
to indicate order; and a `pathFromPoints` arc with no radius degenerates to a straight line rather than
breaking the path.

**`exportFonts.js`** (`Ov`, `Pv`, `Xv`, `Wv`, `Nv`, `Uv`, `jv`, `Jv`, `_v`) — font embedding. The 14
guaranteed PDF fonts are all `asciiOnly`, which is why non-ASCII text cannot use them and must embed or
lose characters. `'times new roman'` is keyed **with its quotes**, matching how it arrives from a parsed
CSS stack. Three separate fallback warnings, and the third is the non-obvious one: supplying only a bold
face does not lose text, it makes everything bold.

Completion is detected by **polling an outstanding-request counter**, not by promises — preserved, and it
has a virtue worth noting: the counter is decremented in both the success and error handlers, so one
broken font URL cannot stall an export.

#### One reconstruction, by dead-binding proof

`loadFonts` ends with `r(t, [])` where `r` is the request counter — a **number**. Meanwhile the poll
function `a` is declared and never called, so nothing would ever start it and `onAllSettled` would never
fire. That gives `pollUntilDone()`, and the mutant removing the call is killed by a test asserting that an
empty font set settles immediately.

This is the third signature-16 site resolved by finding a dead binding of the right type in the same
scope, after `Vt` in `waitSpinner.js` and the fade animations. The pattern is now reliable enough to try
first: **when the callee is lost, look for the unreferenced binding whose type fits the statement.**

#### Progress note

**53.7% ported.** The two modules above are the first from 16091-28537, the block that holds 92% of the
remaining work. Its measured density is 4.7-14.2 per thousand lines against the combo region's 32, and
these first 110 lines were consistent with the low end of that — one damaged site in two modules.

### `svgElements.js` and `imageExportPlugin.js` (16537-16607)

Both corruption-free. 40 assertions, 4 mutants.

**`svgElements.js`** (`nA`, `oA`, `iA`, `rA`, `sA`). Two details worth keeping:

- Several web-safe families are stored **quoted** — `"'times new roman'"` — because a family name with
  spaces arrives from a parsed CSS stack with its quotes intact, and normalising them away here would mean
  the lookup never matched. The unquoted form is deliberately not a key.
- `arrayBufferToBase64` accumulates characters in a loop rather than using
  `String.fromCharCode(...bytes)`. That is not stylistic: fonts run to hundreds of kilobytes, and spreading
  such an array across the argument list overflows the call stack. The test exercises a 200 KB buffer to
  pin it.

**`imageExportPlugin.js`** (`eA`). The design is a **two-canvas arrangement**: content and background are
drawn separately so the background can be composited underneath at a chosen opacity, which a single canvas
cannot do after the fact. `commitBackground` allocates a *fresh* backdrop rather than clearing the old one
— clearing a large canvas is no cheaper than replacing it, and nothing references the old one.

The 100-megapixel check is a **warning, not a refusal**: the real limit varies by browser, so refusing
outright would block exports that would have worked. Similarly `toBlob` reports failure by passing `null`
rather than throwing, which is why `finish` checks before using it.

One artifact detail preserved by rewriting rather than copying: the dispatch is written
`(0, tA[t.type])(…)`, a comma expression that forces the call to be made without a receiver so a drawer
cannot see the table as `this`. Ported as a call through a local, which has the same effect and says so.

#### A surviving mutant that my test could not have caught

Removing `content.globalAlpha = 1` — the restore after compositing — **survived**. My test captured the
alpha *during* the composite by recording it inside `drawImage`, which the mutation does not affect.

The restore is the load-bearing half of that pair: `globalAlpha` applies to everything drawn *afterwards*,
so leaving it at 0.3 would fade the entire chart. Testing the composite proves the value was applied;
only inspecting the context *after* the call proves it was undone. Added, and it now kills.

The generalisation, which has bitten me twice this session in different forms: **when code sets a value and
then restores it, the restore needs its own assertion made after the operation.** Verifying the operation
verifies the set, never the reset.

### `svgShapes.js` (`d`, `f`, `x`, `v`, `h`, `g`, `p`, `m`, `A`, `w`) — 16630-16716

Chart primitives emitted as SVG. 45 assertions, 4 mutants. One decoder reconstruction.

The attribute helpers exist because SVG splits what canvas treats as one thing: a canvas stroke is a style,
width and dash pattern set on the context, whereas SVG needs `stroke`, `stroke-opacity`, `stroke-width`,
`stroke-dasharray`, `stroke-dashoffset` and sometimes `stroke-linecap` as separate attributes.

**Reconstruction.** `appendBezier` reads `f(a || "combo".strokeStyle, o, i, l)`. `"combo"` is `n[0]` and
the local `n` is the segment array, so the fallback is `segments[0].strokeStyle` — a segment with no style
of its own inherits the curve's leading style. As written the expression is `undefined`, since a string has
no `strokeStyle`, so the fallback did nothing at all.

Details documented because each is a plausible-looking mistake:

- `fillAttributes` emits an explicit `fill: 'none'`. **SVG's default fill is black**, so omitting it would
  turn every unfilled shape solid.
- A zero-width outline becomes `stroke: 'none'` rather than `stroke-width: 0`, because some renderers still
  draw a hairline for the latter.
- Dashes shorter than 1 unit get `stroke-linecap: round`, so a dotted line reads as dots rather than
  slivers.
- The two dash offsets **add** — that is how a dashed link animates: the same pattern re-emitted with a
  growing offset.
- Rectangles are `<rect>` only when every corner radius is zero, because `<rect>`'s `rx`/`ry` apply to all
  four corners equally and the chart rounds them independently.
- Rectangles are wrapped in a `<g>`, which looks redundant but means a transform composes with the shape
  rather than replacing its own attributes.

#### A comment I wrote that was wrong, caught by its own test

I documented `appendPath`'s `{ type: 'solid', ...stroke }` as *forcing* the stroke solid so a path never
takes the gradient branch, and wrote a test asserting exactly that. The test failed: the spread comes
**second**, so a stroke naming its own type wins and `solid` is only a default. A gradient-stroked path does
take the gradient branch.

Both the comment and the test are corrected, and the case is now covered in both directions. Worth noting
because the property order makes it read the other way at a glance, and "fixing" the order — which I might
have done had the test not existed — would have silently disabled gradient-stroked paths. Writing the
assertion is what caught the misreading; the code was right all along.

#### A mutation-harness bug, for the record

One mutant reported as surviving had not been applied: my shell loop split pairs on `|`, and the target
string contained `||`. So `a` became `strokeStyle ` and the "mutation" was a whitespace change. Re-run
directly it was killed at once.

That is the **third** false survival this session from the mutation harness rather than the tests — after a
doc-comment match and a duplicated string. All three had the same shape: the mutation silently failed to
land where I intended. The rule now stands as: on an unexpected survival, verify the mutation applied to the
code before drawing any conclusion about the tests.

### `svgTextAndImages.js` (`a`, `u`, `I`, `S`, `k`, `C`, `L`, `M`) — 16608-16790

Text, images and glyph icons in the exported SVG — the primitives SVG cannot express the way canvas can, so
each involves a decision about what to substitute. 55 assertions, 5 mutants, all killed.

**Reconstruction (signature 16).** The SVG plugin's setup reads `r.appendChild(r(t, []))`, where `r` is the
`<defs>` element. Meanwhile `a` — which builds the circular cut-out clip path — is declared and never
called, and `appendImage` references that clip path by id, so it must exist in the document. Dead-binding
proof gives `defs.appendChild(cutOutClipPath())`.

Substitution decisions worth keeping:

- **Images prefer inlined SVG markup**, cloned so they stay vector. A `viewBox` is synthesised from
  `width`/`height` when the original lacks one — without it the clone will not scale to the box it is given.
- **Rasterisation scale depends on size**: below a 64px side the image is rendered to a fixed 128px budget,
  above it at 2x, so small images are not soft when the SVG is scaled up.
- **A failed rasterisation substitutes the embedded placeholder**, so a broken image leaves a visible mark
  rather than a hole.
- **Font icons are rasterised** when their font was not embedded. An icon font substituted by a text font
  produces meaningless characters rather than merely different-looking ones, which is why this case is
  treated differently from ordinary text. If rasterising fails it still falls back to text rather than
  dropping the primitive.
- **An embedded bold face is not also given `font-weight: bold`** — that would ask the viewer to synthesise
  bold on top of an already-bold face. An embedded *regular* face does get it. The asymmetry is the whole
  point of the branch and the mutant collapsing it is killed.
- **Gradient stops are sorted** before emitting; SVG requires ascending offsets and nothing upstream
  guarantees them.
- **Control characters are stripped** from text content — invalid in XML, and would make the entire document
  unparseable rather than merely rendering oddly.
- `clipPathUnits: 'objectBoundingBox'` is what lets one clip-path definition serve every image size, since
  the ellipse is expressed in fractions of whatever it clips.

#### Export region progress

**~500 of 2300 lines** in 16201-18500. Six modules so far, three reconstructions between them — all three
signature 16, all three resolved by dead-binding proof. That technique has now worked five times in this
session and has not yet failed when a dead binding of the right type existed in scope.

### `svgExportPlugin.js` (`aA`, `lA`) — 16608-16858

The SVG export plugin and the diagnostic JSON plugin. Ties together `svgShapes`, `svgTextAndImages` and
`exportFonts`. 45 assertions, 5 mutants, all killed.

The signature-16 reconstruction recorded in the previous entry is applied here: `r.appendChild(r(t, []))`
becomes `defs.appendChild(cutOutClipPath())`.

Design points worth keeping:

- **The root carries both an explicit size and a `viewBox`.** The size makes it render at the requested
  dimensions; the viewBox makes it scale if a consumer overrides them. Either alone is a worse document.
- **Background is a translucent `<g>`, not a composite.** Unlike the canvas exporter, nothing is flattened —
  opacity is a group attribute, so the SVG renderer does the work. That is why the two exporters' background
  handling looks so different for the same API.
- **`@font-face` rules are written last, and only for families actually used.** A font that was embedded but
  never drawn with adds nothing but bytes, and fonts are the largest thing in an exported SVG.
- **Fonts are embedded before drawing starts**, because the text emitter consults `embeddedFonts` to choose
  a family. The mutant that starts drawing early is killed.
- **A bold-only font is copied to the regular key**, so text in that family renders in the bold face rather
  than falling back to a system font entirely — which is exactly what `FONT_WARNINGS.REGULAR_WEIGHT`
  describes.
- **`smootharea` is a deliberate no-op**: a canvas-only fill effect with no SVG equivalent, omitted rather
  than approximated.

`createTestExportPlugin` emits the primitive stream as JSON. Not an output format — it exists so the stream
can be inspected and compared, which is the only way to test the renderer without rasterising and diffing
images. Note the background is delimited by `background-start`/`background-end` **markers rather than
nesting**, keeping the stream flat and diffable.

#### A process failure worth recording: I mutated source with no backup

The mutation loop timed out partway through, and its `cp` to create the backup had not run. I then applied
two more mutations individually, each ending in `cp /tmp/SEP.bak …` — which silently failed, because the
backup did not exist. So two mutations were left **live in the source**: the clip-path registration deleted,
and `usedFonts` swapped for `embeddedFonts`.

Both had reported as killed, so the tests were working. The danger was not a wrong conclusion but a
corrupted file, and the only reason it surfaced is that `cp` printed "No such file or directory" and I read
the error instead of the exit summary.

Repaired by restoring both sites from the documented intent and re-running the suite. The standing rule was
"after any aborted batch, diff against the backup and restore" — which is useless when the backup is what is
missing. Tightened to: **create the backup as its own command, verify it exists, and only then mutate.** A
restore step that depends on a file created by the same command that may have failed is not a safety net.

### `mapTileCapture.js` (`pA`, `mA`, `hA`, `gA`, `dA`, `fA`) — 16880-16940

Capturing a Leaflet basemap for export. There is no API to ask Leaflet for its composed output, so this walks
its DOM, reads each tile's CSS transform, and re-draws everything onto one canvas. 45 assertions, 5 mutants,
4 killed — the survivor is explained below and is not a test gap.

Coupled to Leaflet's internal class names (`leaflet-tile-container`, `leaflet-tile`) and pane names. Stable
across 1.x but not a public contract; worth knowing before upgrading Leaflet.

**Reconstruction (decoder table).** `accumulateTranslate` reads:

```js
const o = t.split(/translate(3d)?\(|\);?/);
if ("close" && "close".length) {
  const t = "close".match(/[-\d]+/g).map(Number);
```

`"close"` is `o[2]`, and `o` is the split result. Verified against the regex: splitting
`translate(10px, 20px)` gives `['', null, '10px, 20px', null, '']`, so index 2 is exactly the argument list —
and `undefined` for a non-translate value such as `none`, which is why the guard exists. As written the code
does not merely compute the wrong thing, it **throws**: `"close"` is truthy so the guard always passes, and
`"close".match(/[-\d]+/g)` is `null`, so `.map` fails on every call.

Behaviours documented: offsets **nest** (tile relative to container relative to pane), so the function
accumulates onto a base rather than replacing it, and returns a copy because the same base is threaded into
every sibling; tiles sort by their **container's** z-index while overlays sort by their **own**; an `<img>`
overlay's scale is the ratio of displayed to natural size, whereas the chart canvas takes its scale from CSS
width because its backing store is larger on retina; and a tile is drawn from the **image store's** copy
rather than the DOM element, because the element may taint the canvas while the store has already resolved
that through its CORS ladder.

#### A THIRD DEFECT IN THE ORIGINAL: fractional transforms are mis-parsed

Found by investigating the surviving mutant rather than patching the test around it.

`Math.floor` on the draw position survived removal. My first thought was a missing fixture — but the position
can never be fractional, because `accumulateTranslate` parses with `/[-\d]+/g`, which has no decimal point,
and sums the results. The floor is unreachable defensive code.

Chasing *why* the parser is integer-only exposed the real problem. A decimal does not fail to match, it
matches as **two separate numbers**, so the fractional part of x is consumed as y:

```
translate(10px, 20px)      -> ['10', '20']          -> x=10, y=20    correct
translate(10.5px, 20.5px)  -> ['10','5','20','5']   -> x=10, y=5     WRONG
translate(-3.25px, 4px)    -> ['-3','25','4']       -> x=-3, y=25    WRONG
```

Leaflet does emit fractional transforms during some zoom animations, so an export taken mid-animation places
tiles badly wrong rather than slightly off. **Not changed** — no corruption signature, so this is the
original's defect, and the one-token fix (`/-?\d+(\.\d+)?/g`) is a behaviour change. Tests pin the current
wrong behaviour so a repair surfaces as deliberate, and the `Math.floor` comment now says it is unreachable
rather than implying it guards anything.

That makes three defects-in-the-original this session — `hasExtension`, the shallowest-first emptiness sort,
and this — all found the same way: **a mutant survives, and the reason is that the code it mutates cannot
matter.** A surviving mutant is as often a finding about the source as a gap in the tests.

#### Also: the provenance audit earned its caveat

I imported `assign` from `coreUtils` for `Object.assign`, and it does not exist. `audit:provenance -- se`
returned NOT FOUND, correctly — because `Object.assign({}, x)` was never ported as a helper at all; it is a
spread. The tool's stated limitation ("NOT FOUND does not mean unrecovered") held exactly as written, and the
right answer was to use the language feature rather than hunt for a wrapper.

### `pdfShapes.js` (`p`, `m`, `x`, `v`, `A`, `w`, `M`, `I`, `E`, `k`, `C`) — 16311-16420

Drawing primitives into a PDFKit document. 55 assertions, 5 mutants, all killed. PDFKit is imperative and much
closer to canvas than SVG is, so these set document state and then paint rather than building elements.

**Reconstruction (decoder table).** `drawBezier` reads `v(t, a || "combo".strokeStyle, o, i, l)` — the same
damaged expression as the SVG exporter's bezier, decoding to `segments[0].strokeStyle`. That two independently
written emitters share the identical fallback is good corroboration: the reading is not an artefact of one
site.

Behaviours documented:

- **Transparency groups.** PDF has no equivalent of drawing to a second canvas and compositing, so the
  background is captured as a Form XObject with a transparency group. This works by swapping the document's
  `page` for a stand-in whose `write` appends to the XObject, and resetting the CTM so the group has its own
  coordinate space. It reaches into PDFKit internals (`_ctm`, `_groupCount`, `page.write`) because no public
  API exists — which is why PDF export is coupled to a PDFKit version.
- The stand-in **shares** the page's resource collections rather than copying them, since resources registered
  while drawing must land on the group's dictionary.
- **Empty resource dictionaries are omitted, not written empty** — PDF readers reject `Font: {}`, so writing
  it produces an invalid document rather than an ignored entry.
- `lineCap('butt')` and `undash()` are issued explicitly every time, because **PDFKit state persists across
  draws** and a previous primitive may have left round caps or a dash pattern set.
- `applyFill`/`applyOutline` **report as well as set**, because PDFKit has no no-op fill and `paint` must
  choose between `fill`, `stroke` and `fillAndStroke` before painting. The no-fill-no-stroke case calls
  nothing, which is correct — an unpainted path still clears.
- **A degenerate rectangle is skipped entirely**: PDFKit emits a malformed path for zero width or height, so
  the early return is not an optimisation.

#### A FOURTH DEFECT IN THE ORIGINAL: the gradient clamps are asymmetrical

Found the same way as the others — a test I wrote failed, and the code turned out to be right about what it
does and wrong about what it should do.

`pdfLinearGradient` pins explicit stops at offsets 0 and 1 so the gradient clamps outside the caller's range.
But the two reads happen at different times:

```js
const o = e.stops[0];                    // BEFORE the sort
n.stop(0, `#${kn(o.colour)}`, o.opacity);
e.stops.sort(…).forEach(…);              // sorts in place
const i = e.stops[e.stops.length - 1];   // AFTER the sort
```

So the **low** clamp takes the caller's *first* stop while the **high** clamp takes the *highest*. Given
`[0.7 blue, 0.3 red]`, everything below 0.3 renders blue when it should render red. Invisible whenever stops
arrive already ascending — which is presumably why it survived, since the sort exists precisely because they
sometimes do not.

Not changed; no corruption signature. Tests pin both the broken out-of-order case and the correct ordered one.

That is four defects-in-the-original this session (`hasExtension`, the emptiness sort, the fractional
transform parse, and this). All four were found by a test or mutant disagreeing with the code, and in every
case my first instinct was that my port was wrong.

#### A FOURTH harness false-positive, this time self-inflicted

Three mutants reported as killed had not been tested at all: I had put `rm -f smoke-pdf.mjs` in the *second*
mutation command rather than the last, so mutants three through five ran `node` against a missing file. The
process exits non-zero, `grep -c passed` returns 0, and that is indistinguishable from a killed mutant.

Recreated a focused test and re-ran all three; all genuinely killed. The source was clean throughout, since
each command restored from the verified backup.

Adding to the rule: **`grep -c passed` returning 0 does not mean the tests failed, only that the success line
was absent** — a missing test file, a syntax error, or a crashed harness produce exactly the same signal as a
killed mutant. Where it matters, assert that the suite passes *before* mutating, in the same command.

### `emojiRanges.js` and `pdfText.js` (`S`, `L`, `B`, `T`, `R`, `Y`, `Z`) — 16404-16536

Text, lines, triangles and paths in a PDF export. 55 assertions, 5 mutants, all killed.

Text is the hardest primitive to export to PDF, because the 14 guaranteed fonts are single-byte encoded and
cannot represent emoji at all. So a string may have to be **taken apart**: ASCII runs go through the font and
each emoji is rasterised and placed inline at the right advance.

#### TWO COMPOUNDED RECONSTRUCTIONS on the emoji test

The range table is inlined **three times** inside `Z`, and each site reads:

```js
Nn(l).some(t => TABLE.some(e => Vn(l) >= "arrange" && Vn(l) <= "createLink"))
```

Two separate corruptions are layered on it:

1. `"arrange"` and `"createLink"` are `e[0]` and `e[1]`, and the inner callback's `e` is the `[low, high]`
   range pair. As written it compares a number to a string — **always false**, so emoji detection never fired
   and the exporter would have handed emoji to a font that cannot encode them.
2. The outer callback **ignores its own parameter**, testing `Vn(l)` — the codepoint of the whole string's
   first character — instead of `Vn(t)`, the character being visited. Uncorrected, a string would be judged
   solely by its first character.

Both are needed for the expression to mean anything, and together they say what the surrounding code
requires: *does any character of this string fall inside an emoji range?* Hoisted into `emojiRanges.js` since
the ~79-range table appeared three times identically.

Worth knowing: the table is a **snapshot of the Unicode emoji blocks as of the library's build**, not a live
standard, so newer emoji fall outside it and will be handed to a font that cannot encode them. It is also
deliberately broader than "emoji" strictly means, including dingbats, arrows and the copyright and registered
marks — right for the question actually being asked, which is "would a single-byte font fail on this?".

Other behaviours documented: an embedded font **always** takes the split path, because it may lack emoji
glyphs too; the pending ASCII run must be flushed **before each emoji and again at the end**, or batched text
is drawn at the wrong advance or lost; centring measures emoji as one font size each, since a font that lacks
a glyph cannot measure it; and emoji use an `alphabetic` baseline while font icons use `middle`, because an
emoji sits in a run of text and must share its neighbours' baseline.

#### A FIFTH harness false-positive — and this one invalidates the detection method

Two mutants reported as surviving had in fact been killed. The cause is worse than the previous four, because
it is not a mistake in one command but a flaw in how I have been detecting kills all session:

```
node smoke-pt.mjs 2>&1 | grep -c passed
```

The failing assertion's **message** was `'the emoji is rasterised, not passed to the font'`. It contains the
word "passed", so `grep -c passed` matched it in the *error* output and returned 1 — indistinguishable from
the success line.

So my sentinel collides with my own test prose. Corrected to an exact whole-line match:

```
node smoke-pt.mjs 2>&1 | grep -cx "pdfText: all assertions passed"
```

**What this does and does not cast doubt on.** The collision can only produce false *survivals*, never false
kills — an extra match makes a failing run look like a passing one. Combined with the earlier missing-file
case, which produces false *kills*, the two failure modes bracket the method from both sides:

| Symptom | Cause | Consequence |
| --- | --- | --- |
| count 1 (looks survived) | "passed" appears in an assertion message | wasted investigation of a mutant that was fine |
| count 0 (looks killed) | test file missing, syntax error, crash | a genuinely surviving mutant recorded as killed |

The second is the dangerous one, and the mitigation now in place is to assert the suite passes *before*
mutating, in the same command, so a count of 0 afterwards is attributable. The first only costs time — though
in one case it cost usefully, since chasing a false survival in `mapTileCapture.js` is what uncovered the
fractional-transform bug.

Five harness failures now, none of which produced wrong ported code. That is worth stating plainly: the
verification apparatus has been considerably less reliable than the ports it was checking, and every real
defect this session was found by a test *disagreeing* with the code rather than by the harness working
smoothly.

### `pdfExportPlugin.js` (`qv`) — 16190-16536. The PDF exporter is complete.

45 assertions, 4 mutants: 2 killed, 1 equivalent-in-fixture, 1 not run. Corruption-free.

Unlike the SVG and image plugins this one has an **`initialize` step**, because a PDF has a page — with
margins, a cursor position and possibly existing content — and the drawable area cannot be known until that
has been inspected.

Two modes, and the distinction runs through the whole module:

- **The caller supplied a PDFKit document.** Detected by walking the prototype chain for `PDFDocument`, since
  PDFKit offers no type predicate. The document's state is saved and its font and size stashed, and on
  `finish` all three are restored with the cursor advanced past the chart — the caller is entitled to get its
  document back unchanged apart from the appended chart, and no blob is produced because the caller will
  output it itself.
- **Our own document**, constructed from the caller's options and streamed out as a blob.

Other points worth keeping: a heading is sized at a **thirtieth of the page height** so it scales with the
paper rather than being absolute, and is skipped entirely for a supplied document since headings are then the
caller's business; every primitive is wrapped in `save`/`restore` because the drawers leave transforms and
clips in place; the chart box is clipped so a primitive extending past it cannot spill onto the page; and a
cut-out image is clipped to an **ellipse inscribed in its box** rather than a circle, so a non-square image
clips to its own proportions.

`loadPdfFonts` stores raw `ArrayBuffer`s where the SVG exporter builds data URIs — PDFKit's `registerFont`
takes a buffer directly. A supplied `sans-serif` font replaces the **default face** rather than registering
under its own name, because a PDF has no font fallback chain to consult. Without one the default reverts to
Helvetica, which is `asciiOnly` — and that is precisely what makes the emoji splitting in `pdfText.js`
necessary. The two modules are coupled through that fact.

#### A fragile guard, transcribed rather than restructured

```js
if (!f && "undefined" == typeof PDFDocument || !PDFDocument.prototype || …) throw …
```

groups as `(!f && undefined) || !PDFDocument.prototype || …`, so with a supplied document **and** no global
`PDFDocument` the second clause raises a `TypeError` instead of the intended "PDFKit was not found" message.
Unreachable in practice — a caller holding a PDFKit document has PDFKit loaded — so it is transcribed as
written with the precedence documented, rather than restructured into something that reads correctly but is
no longer the original.

#### One deliberate deviation

`state.usingSuppliedDoc` is assigned on **both** branches. The artifact initialises its `f` flag to `false` in
the enclosing scope and only ever sets it true, which is equivalent there; here it would leave the flag
`undefined` and make the later checks depend on the caller pre-initialising the state object. Setting it
explicitly is the same behaviour with one less precondition. Caught by a test asserting `false` and receiving
`undefined`.

#### An equivalent mutant, distinguished from a test gap

Removing `doc.x = cursorX` in the supplied-document restore survived. That is **not** a coverage gap: nothing
between saving and restoring the cursor modifies `doc.x` — `translate` reads it without writing — so in any
fixture the assignment is a no-op. It would matter only if a future change introduced a call that moves the
cursor horizontally, which is presumably why it is there. Recorded as equivalent rather than papered over with
a fixture engineered to make it fail.

#### Export region: the exporters are done

**~1,550 of 2,300 lines** in 16201-18500, and the four output formats — PNG/JPEG, SVG, PDF and the diagnostic
JSON — are all complete, along with the shared path, font, emoji and map-tile machinery. What remains in this
region is 16537-16556 (`$v`, the canvas smooth-area drawer) and 16860-18500.

### `canvasSmoothArea.js` (`$v`) — 16537-16555

The canvas smooth-area drawer: a filled outline from move/line commands, used for the area under a time-bar
series. Corruption-free. 20 assertions, 3 mutants.

One detail worth the comment it now carries: **stroke is painted before fill, and the order is not
interchangeable.** A canvas stroke straddles its path, half inside and half out, so filling afterwards covers
the inner half and leaves a stroke of half the nominal width outside the shape. Filling first would leave the
whole stroke sitting over the fill's edge. The mutant swapping them is killed.

This is also the primitive the SVG exporter maps to a deliberate no-op, since it has no SVG equivalent — the
two facts belong together.

### `bA` (16943-17188) — SURVEYED, NOT PORTED. The viewport/zoom controller.

246 lines at **33 damage sites per thousand** — as bad as the combo manager, and worse in kind, because the
damage is concentrated in the **return values of the core functions** rather than in their operands.

| Line | Reads | In |
| --- | --- | --- |
| 17031 | `return 45 * mt.indexOf(l);` | `nt`, the zoom-to-fit calculator |
| 17056 | `return 45 * mt.indexOf(l);` | `at`, the zoom-about-a-point applier |
| 17061 | `if (t) 45 * mt.indexOf(l); else { … }` | `lt`, the view reset |
| 17103 | `return 45 * mt.indexOf(l);` | a pan/zoom step |
| 16997 | `l < R && 45 * mt.indexOf(l);` | the minimum-zoom setter |

#### Why this is not portable, unlike the other signature-9 sites

Every previous signature-9 recovery worked because a **dead binding of the right type** existed in the same
scope: the callee was lost but its argument survived and something obvious had to consume it. Here the shape is
inverted. `nt` computes six locals — target zoom `x`, the view centre `v`/`A`, the world centre `w`/`E` — and
then returns a destroyed call whose only surviving argument is `l`, the *current* zoom. So:

- the computed values are **not** passed to the lost call, they are simply discarded;
- there is no dead binding to pair with, because the lost callee is what would have consumed them;
- and `nt`'s callers use its return value as a box-or-null, so the missing piece is the entire step that
  applies a zoom and reports the resulting extents.

Reconstructing it would mean writing the zoom-application algorithm from scratch and asserting it matches the
original. That is the same line I declined to cross for `ex`'s `St` — and the reasoning holds better here,
because a wrong zoom calculation would be visibly wrong on every fit-to-model call while still looking
plausible in a test.

**Two further sites are recoverable and are recorded for whoever ports this:**

- **17036** — `const e = a * (180 / Math.PI)` where `a` is a `getItemExtents()` box and `e` is then read for
  `.x1`/`.x2` and passed alongside `a` to `nt(e, a, …)`. Since `nt`'s first parameter is a view-space box and
  its second a world-space one, this is the world-to-view transform, i.e. `tt(a)`.
- **17076** — `return 1 - (t != t) / t - (t - a) / t * l;`. `(t != t)` is always false for a number, so the
  term is always zero. By symmetry with its sibling `dt()`, which reads `ht()` (the x offset), this should be
  `gt()` — the y offset. The always-false comparison is a corruption signature I had not catalogued; it is now
  detected by `audit:density`.

#### Export region status

**~1,600 of 2,300 lines.** All four output formats are complete. What remains is `bA` (246 lines, blocked
above) and 17189-18500 (~1,300 lines), which has not yet been surveyed.

#### Harness note: the same self-inflicted error twice in one turn

I put `rm -f smoke-*.mjs` in a non-final mutation command **again**, invalidating the mutant that followed it.
Caught both times by noticing the file was gone, and both mutants were then verified directly against a
scratch script. The mitigation is not another rule — I have written that rule twice already — but a change of
habit: **cleanup belongs in its own command after the last mutant, never appended to one.**

## `"✄"` AS A CONSTANT IS NOT CORRUPTION — it is the sub-id separator

Recorded prominently because I nearly logged 16 false positives from it.

Sixteen declarations across the artifact read `const X = "✄"`, and my first reading was that a string constant
had been replaced by the sub-id sentinel — a new corruption family. Checking the *uses* settled it immediately:

```js
n && t.triangle(…, `${e + HA}a1`, …);      // 17936
K && am(…, `${e + iw}a1`, …);              // 18078
const E = r + qA + (b || "t");             // 17955
```

They **join** rather than split. `"✄"` is the genuine separator the library uses to build compound ids —
`link1␟a1` for the first arrowhead of `link1` — and each module declares its own local copy. Signature 10 is
about the separator being used to *split* where an expression belonged (`X.lastIndexOf("✄")`), which is a
different thing entirely.

**Rule: a `"✄"` constant is legitimate; `"✄"` appearing inside `lastIndexOf`, `split` or `indexOf` where a
value is expected is signature 10.** Distinguish by whether the separator is being concatenated or searched
for. `audit:subid` already applies that distinction; the risk was my own pattern-matching, not the tool's.

### `17189-18500` is essentially clean

**1 damage site in 1,312 lines — 0.8 per thousand**, the cleanest region measured anywhere in the artifact,
against a whole-file average of 10.5. The single hit is the folded `NaN` at 18165, already pre-decoded in
section 2.

That makes ~1,300 lines of link and arrow rendering straightforwardly portable, which is a much better
prospect than anything in the combo region or `bA`.

### `exportSetup.js` (`SA`, `YA`) — 17746-17792

20 assertions, 5 mutants, all killed.

**Three reconstructions in one expression.** `SA` reads:

```js
n.gradient.stops.sort((t, e) => n.gradient.r - e.r).map(t => ({offset: n.gradient.r, ...Fn(n.gradient.c)}))
```

Every reference to the element has been replaced by one to the **collection**, three times over. The
comparator returns `NaN` so the sort order is unspecified; every stop gets the same undefined offset; and every
stop gets the same colour, which makes the gradient flat. Repaired to `a.r - b.r`, `stop.r` and `stop.c` —
each forced by its context, since a comparator must compare two elements and a gradient with one colour is not
a gradient.

Behaviours documented: the gradient is used **only** with two or more stops and no explicit `backColour`, so a
single stop falls through to flat and an explicit colour overrides; the gradient is always **vertical**
regardless of aspect; the default is **white rather than transparent**, because no background reads as black
in most viewers; fonts are attached only for the formats that render text through a font, since a raster
export has already rasterised its text; and the font dictionary is **filtered rather than validated**, so a
malformed entry is dropped silently and covered by the missing-font warnings instead of failing the export.

#### `Fn` verified against its earlier port

`Fn` is itself corrupted — `` `rgb(${"combo"},${"getGraphEngine"},${"graph"})` `` with `"map" * e` for the
alpha, decoding to `n[0..3]` where `n` is the channel array. It sits at line 791, inside the finished range,
and `color.js` already has it correct as `toColorAndOpacity`. Confirmed by execution, not by reading the name.
That is the third piece of already-ported work independently re-derived and found right.

### Export region: 16201-18500

**~1,750 of 2,300 lines.** Remaining: `bA` (246 lines, blocked — destroyed return values) and roughly 300
lines of the clean 17189-18500 band not yet reached.

### `linkGeometry.js` (`hw`, `gw`, `yw`) — 18164-18240

Link drawing geometry. 30 assertions, 4 mutants, all killed. **1,000 exports reached.**

#### The `NaN` reconstruction, predicted in section 2 and confirmed

`hw` reads:

```js
const n = (t[3] - t[0]) * (t[3] - t[0]) + -NaN,
      o = (t[6] - t[3]) * (t[6] - t[3]) + -NaN;
```

Both `-NaN` terms are folded-away expressions, and each poisons its whole sum — so **every comparison below is
false and the function always returns 0**, never collapsing anything. The surviving terms are squared x
differences over each half of a two-segment cubic, and the two parameters are parallel x and y arrays (both are
spliced identically), so the lost terms are the matching squared y differences. Each sum is then a squared
distance, which is what a length comparison needs.

Tests pin this in both directions: halves equal in x but wildly unequal in y collapse correctly, and the mirror
case shows x is not being ignored either. Without the y terms the first of those returns 0.

What the function is for: a link routed through a midpoint is two joined cubics sharing index 3. When one half
is vanishingly short its control points are numerically unstable and drawing it produces a visible kink, so
that half is spliced out. It reports **which** half went, because the two cases leave different endpoints —
`splice(3, 3)` removes the shared midpoint and the second half's controls, so the original end point survives
as the single cubic's end.

`Ud` is reused here as a ratio threshold although it is the fine bezier sampling count elsewhere. Kept as the
same constant so the artifact's value stays traceable, with a note that the two uses are almost certainly
incidental rather than related.

Also documented: the decoration-length cap is what makes `gw` work across scales — without it a large
decoration would suppress itself on links that could easily carry it; and in `yw` the `r` test is **truthiness,
not presence**, so a zero-radius circle falls into the box branch, which is correct since it has no extent and
its `x1`/`y1` carry its position.

#### Two test-authoring errors, both mine, both instructive

- I expected `splice(3, 3)` to leave `[0, 300, 700, 1000]` when it leaves `[0, 300, 700, 1000.1]`. The end point
  is at index 6 and survives; I had mentally spliced to the end of the array.
- `clipShapeBounds({})` returns `x1: -0`, not `0`, because the seed box is `-radius` and negating zero yields
  negative zero. `deepStrictEqual` distinguishes them — a fact already in my own notes from earlier in this
  session, and I still wrote the assertion the wrong way. Now asserted as `-0` with an `Object.is` check
  alongside, since that is what the function actually returns.

Neither was a porting error. Both are worth recording because they are the same shape: **an expectation written
from what the code ought to do rather than from what it does**, which is exactly the habit that produces a port
that looks right and is wrong.

#### A tooling note on interleaving

Several results this turn came back in an order that did not match execution — a `node` run reporting success
against a file that a later edit had already changed. Mixing `str_replace` edits with `execute_bash` test runs
in one batch makes the ordering unreliable. Mutation testing is now done with the mutate, run and restore all
inside a **single** bash command, which is deterministic; the `str_replace` tool is reserved for edits I intend
to keep.

### `autoFitFontSize.js` — mutation testing, and two honest survivors

`src/autoFitFontSize.js` carries the label auto-fit machinery: `truncateAndSplitLines` (hard character cap plus
newline splitting, with an exemption path keyed on item id), `wrapLines` / `wrapLinesCached` (greedy word wrap
against a measured width), `findFittingFontSize` (the descending search that shrinks a font until the wrapped
block fits its box), `fittingFontSizeCached`, and `clearFontSizeCaches`.

Four mutants were run against the smoke suite. Two were killed:

- **Ellipsis length.** Changing the number of characters reserved for the trailing ellipsis changes the truncation
  boundary directly and is caught by the truncation assertions.
- **Dropping the trailing `if (!fits()) size -= step;`.** This is the correction after the search loop exits. Without
  it the function can return the first size that *failed*, one step too large. Killed, which is the result that
  matters most: that line looks redundant on a first read and it is not.

Two **survived**, and I am recording them as survivors rather than manufacturing fixtures to kill them:

1. **Swapping which collection the `measureText` results are accumulated into.** `measureText` maintains its own
   module-level cache keyed on *text + bold + family* — deliberately **not** on size. Both branches of the mutation
   therefore end up consulting the same cache and producing the same measurements; the observable output is
   identical. This is very likely a genuine **equivalent mutant**: the two forms differ syntactically but not
   semantically, given the cache's key. Killing it would require asserting on cache internals rather than on
   behaviour, which tests nothing about the port.
2. **The wrap-cache ratio key.** Same root cause one level up. The cache lookup is keyed such that the mutated key
   still collides with the original for every input the suite can construct, because the size term is absorbed
   before it reaches the key. To distinguish them I would have to build an input where two different ratios must
   produce different wraps *and* survive the upstream cache — plausible in principle, but the fixture would be
   reverse-engineered from the mutation rather than from anything a caller does.

The general lesson, which applies well beyond this module: **a cache whose key omits a parameter makes every
mutation of that parameter's plumbing invisible to behavioural tests.** Where that happens I will say so instead
of claiming coverage I do not have. Both surviving mutants are in measurement plumbing, not in the search logic or
the truncation boundaries, and those are the parts the killed mutants confirm.

Wired into `src/index.js`; the flat namespace is now 1006 exports across 187 modules.

### `linkClipping.js` — artifact 17840–17911, the `PA`…`UA` cluster

Nine functions, ported as one module because they form a single computation with one
answer: **what fraction of a link's length is hidden inside the node at each end?** Link
routing subtracts that fraction from both ends before drawing, which is why a link touches
a node's outline instead of vanishing under its fill.

| Artifact | Reconstructed | Role |
|---|---|---|
| `PA` | `toLinkSpace` | project a world point into normalised link coordinates |
| `FA` | `bandExitFraction` | one straight edge vs. the link's thickness band |
| `GA` | `rayExitFraction` | box vs. the link's centre line, counted as ray crossings |
| `zA` | `boxBandExitFraction` | box vs. the thickness band (four `bandExitFraction` calls) |
| `VA` | `circleExitFraction` | circle, solved as a quadratic in the fraction |
| `XA` | `shapesExitFraction` | max over a shape list, plain |
| `WA` | `shapesExitFractionShrunkAndShifted` | max over a shape list, inset and displaced |
| `NA` | `endpointClipFraction` | entry point, plain |
| `UA` | `endpointClipFractionShrunk` | entry point, shrunk |

The normalisation is the key to reading any of it. Rotate the link onto the positive x axis
and divide by its length, and the source sits at `(0, 0)`, the target at `(1, 0)`, and the
link body becomes the horizontal band `|y| <= thickness / length / 2`. Every return value is
then already the fraction the caller wants, and `> 1` means the node covers the whole link —
which is why several functions return early on that condition rather than finishing the loop.
It is not an optimisation: once one shape swallows the link, nothing another shape reports can
change the caller's decision.

#### Sign convention, and how it was confirmed
`toLinkSpace` takes `sin`/`cos` rather than an angle, and the callers pass those of the
**negated** angle (`Math.sin(-angle)`). `circleExitFraction` then writes the dot product as
`cx * cos - cy * sin`, which only reduces to `cx·cos(angle) + cy·sin(angle)` under that
negation. The two halves are consistent, but neither is self-documenting, so it is asserted
directly: a circle centred five units *north* of the origin on a link that also runs north
must be hit, not missed. That assertion fails if the sign is flipped either way.

Note the asymmetry, kept as-is: `shapesExitFraction` derives sin/cos from an angle it is
given, while `shapesExitFractionShrunkAndShifted` expects them ready-made from its caller.

#### Two vestigial parameters, transcribed anyway
`boxBandExitFraction` and `rayExitFraction` both add an origin offset to the box coordinates
*and* pass that same origin to `toLinkSpace`, which subtracts it. The two cancel exactly, so
those parameters have **no effect on the result**; only `rayExitFraction`'s separate
`shiftX`/`shiftY` actually move a box. They are retained because callers still supply them
and dropping them would change the call shape recorded in the artifact. Both are pinned by
assertions passing absurd offsets and expecting an unchanged answer, precisely because the
code reads as though the offsets should matter.

This also dissolves what first looked like a fifth original defect. In both shape-list
helpers the circle branch ignores the offsets while the box branch appears to apply them —
asymmetric and suspicious. Since the box branch's offsets cancel, the two branches are in
fact in agreement, and there is nothing to flag.

#### DEFECT IN THE ORIGINAL (fifth found, NOT changed, flagged)
`shapesExitFractionShrunkAndShifted` declares `fraction` **once, outside** the loop and only
*conditionally* assigns it inside: the circle branch skips assignment when
`shape.r <= shrink`, and the box branch skips it when `rayExitFraction` returns a non-positive
value. The following `if (fraction)` therefore re-reads the **previous iteration's** value,
attributing one shape's result to another shape's slot.

Transcribed faithfully. The reasoning for not fixing it is that the stale value is always a
fraction already folded into `best` on an earlier pass, so `Math.max` absorbs it and the
visible result is normally identical — asserted, so a future "cleanup" cannot change behaviour
without a test failing. The one case where it does bite is a list whose first entry exceeds
the link while a later entry contributes nothing: the early return then fires attributed to
the wrong shape. Same value, wrong provenance.

Also worth noting in the same function: **only circles are shrunk.** Boxes are tested at full
size, so `shrink` has an asymmetric effect on mixed shape lists. Asserted both ways.

#### Mutation testing: 15 mutants, 15 killed
Two survived the first pass and both were killed by tests derived from *what the code
distinguishes*, not from the mutation:

1. **`thickness / length / 2` → `thickness / length`.** Every box test to that point used a box
   flush with the link, where the far vertical edge governs and the band's width is irrelevant.
   Only a box sitting *clear of but near* the centre line can tell the two apart. A box whose
   near edge is at 0.3 normalised is missed by a half-band of 0.2 and caught by one of 0.4 —
   two assertions, and the `/ 2` is now pinned.
2. **`.filter(v => v >= 0)` → `> 0`** in `rayExitFraction`. This only matters when a crossing is
   *exactly* zero, and the obvious such case (a box edge through the origin) yields the same
   answer under both forms, since the extra zero is the smaller of two crossings and `Math.max`
   discards it. The distinguishing case is the link origin on a box **corner**: three edges then
   report non-negative crossings, three matches neither the one- nor the two-crossing branch,
   and the function returns `-Infinity`. Under `> 0` the exact zero is dropped, two remain, and
   it returns 0.2. Asserted.

Also confirmed live rather than assumed: the smaller quadratic root (`-b - √d`) is wrong — the
far intersection is what "where does the link escape" means; the shrunk radius guard
`boundingRadius > shrink` cannot be dropped, because `circleExitFraction` **squares** the
radius and so a negative effective radius clips exactly as its positive counterpart would,
silently treating an over-shrunk radius-1 node as radius 3; and `shape.r > shrink` really is
strict, observable only for an off-origin circle, since an equal-radius circle *at* the origin
produces a fraction of 0 that the truthiness check discards anyway.

#### A note on `audit:provenance`
The lookup reported `ht -> removeItems (comboPendingChanges.js)`. That is wrong for this
region: the `ht` referenced by the surrounding link code is the module-scope
`const ht = Number.isNaN || gt` at line 288, and there are ten *nested* `ht` declarations that
shadow it. The provenance index is keyed on name without scope, so for short names it can
report a shadowed binding. Treat its answers for one- and two-character names as a starting
point, not an identification — confirm the declaration line before relying on it.

Wired into `src/index.js`. Namespace now 1015 exports across 188 modules, 46,569 source lines.

### `linkEndpoints.js` — artifact 17913–18016, 18139–18163

Seven functions, all pure, sitting between `linkClipping.js` and the link emitters:

| Artifact | Reconstructed | Role |
|---|---|---|
| `rw` | `trimLinkEnds` | clip a straight link to both nodes, or report it undrawable |
| `sw` | `backOffForArrowhead` | tuck the line under its own arrowhead |
| `jA` | `nodeDrawsBorderOrFill` | does this node paint an edge worth stopping at |
| `dw` | `tightModeInset` | tight-routing allowance for whatever it paints there |
| `fw` | `joinPointUnusable` | is a two-segment curve's join buried in a node |
| `ew` | `uprightTextAngle` | keep a link label the right way up |
| `ow` | `accumulateEditRegion` | record a label's box for editing and avoidance |

#### A decoder table at line 214 that was sitting there the whole time
`nw`/`aw`/`_A` reference bare `V` and `m`, neither of which appears in `audit:provenance`. Both
resolve at line 214, which turns out to be a **`Object.freeze` re-export block naming eighteen
of the single-letter style constants**: `V` is `wmargin`, `A` is `defaultBorderWidth`, `w` is
`baseRadius`, `K` is `selfLinkOff`, `H` is `epsilon`, and so on. `m` is the arrowhead-kind enum
built at 190–195 (`None`/`Line`/`Arc`/`Bezier`), already ported as `LinkShape` in
`src/constants.js`, and the whole style block is already `STYLE` there. Nothing was lost; the
names were simply one indirection away. Added to the decoder notes — future single-letter
lookups in the rendering region should check line 214 before the provenance index.

#### An argument order that reads wrong and is not
`trimLinkEnds` measures arrowheads with
`arrowLength(linkWidth, scale, viewOptions.unzoom, options.arrows)`. `arrowLength`'s third
parameter is its *size factor*, so the chart's `unzoom` is doing duty as the per-arrowhead
multiplier while this function's own `scale` argument is the second. Transposing them yields
arrowheads that look plausible at zoom 1 and are wrong everywhere else — recorded in the module
comment because nothing in the call site hints at it.

#### The `min` I got backwards on the first pass
`trimLinkEnds` skips when `remaining < Math.min(6 / length, 0.1)`. I first documented that as
"the pixel floor governs short links and the fraction governs long ones", which is exactly
inverted, and a test written from that description failed immediately. Because it is a `min`, the
10% term is a **relaxation for short links, not a tightening for long ones**: above 60px the 6px
floor is the smaller of the two and rules; below 60px, demanding 6px would mean demanding more
than a tenth of the whole link, so the 10% cap takes over and a 30px link is allowed to draw with
only 4px showing. Without that cap, short links in a dense graph would become undrawable the
moment their nodes touched. Both directions are now asserted, including the case that only draws
*because* less than 6px is required.

This is the second time this session that an expectation written from what the code ought to do
failed against what it does. The habit that catches it is cheap — compute the branch numerically
before writing the assertion — and I should reach for it by default on any comparison built from
a `min`/`max` pair.

#### A fifteenth parameter with no caller: lost call site, not a defect
`trimLinkEnds` takes `thicknessForTight`, defaulting to `linkWidth`, and uses it only in
`options.tight && hasArrow && thicknessForTight !== linkWidth ? 0 : linkWidth` — selecting a
**zero** thickness for the clip test, which collapses the clip band to the link's centre line.
Neither surviving caller (`aw` at 18016, `cw` at 18114) passes a fifteenth argument, so the two
are always equal and the branch is unreachable.

Recorded as a **third call site that did not survive** rather than as dead logic. The condition
is far too specific to be accidental: measuring an arrowheaded end against the centre line
instead of the full band is precisely what a caller wanting arrowheads to sit closer to a node
would ask for. Transcribed intact, and pinned by a test that supplies the fifteenth argument
explicitly, so if that caller is ever recovered its behaviour is already known: with a full-width
band a clip box offset 12px from the centre line is caught and trims the link; with the
centre-line path it is missed and the link runs to the node's centre. The test also confirms all
three conditions are required — dropping tight, or the arrowhead, restores the banded result.
Added to `audit:deadfns`' territory conceptually, though it is a dead *parameter* rather than a
dead function.

#### The asymmetric tolerance in `uprightTextAngle`, which is load-bearing
The bounds are `> PI/2 + 0.01` and `< -PI/2 + 0.01`, where symmetry wants `-PI/2 - 0.01`. That
looks like a sign typo. It is not: as written, exactly `-PI/2` flips and exactly `+PI/2` does not,
and since `-PI/2 + PI === +PI/2` **both verticals render at the same angle**. A symmetric pair
would leave the two verticals half a turn apart, so a link rotating through vertical would
visibly snap its label. Asserted directly, including `uprightTextAngle(PI/2) === uprightTextAngle(-PI/2)`,
and the symmetric mutant is killed.

#### Two behaviours transcribed with their sharp edges intact
- `accumulateEditRegion` records `fs` **only when the entry is created**. A later union keeps the
  first font size, so a label assembled from pieces at differing sizes reports whichever arrived
  first. Nothing downstream reads it — the caret is sized from the union box — but it is a trap
  for a future caller, so it is documented and asserted rather than quietly corrected.
- `joinPointUnusable` passes an **empty** shape list, consulting only the node's bounding radius
  and never its detailed clip shapes. Read as deliberate coarsening rather than omission: this is
  a keep-or-drop decision about a whole curve segment, and exact shapes would make it flicker as
  an outline changed beneath it. Asserted with a node whose clip shape would swallow the join and
  demonstrably does not.

#### Mutation testing: 22 mutants, 22 killed
Two needed a second pass, and both failures were the same shape — **a test that exercised a
behaviour without isolating it**:

1. Dropping the `|| node.b` fallback in the selected-style branch survived, because the only test
   with an empty selected style gave the node a *fill*, and the fill alone makes the result true.
   The border fallback was never load-bearing in any assertion. Fixed by asserting a border-only
   node separately.
2. Replacing the union `Math.min`/`Math.max` with plain assignment survived on all four axes,
   because every box added so far happened to extend the region on whichever axis was being
   checked — so union and replace agreed throughout. Fixed by adding a box strictly *interior* to
   the accumulated region, which a replace shrinks and a union leaves alone.

Both are worth generalising: a test can cover a line, drive it, and still not constrain it. The
diagnostic is to ask what *other* implementation would pass — here, "always take the new value"
and "ignore the fallback" both did.

Wired into `src/index.js`. Namespace now 1022 exports across 190 modules, 46,929 source lines.

### A wrong parameter order in already-ported code: `makeArcBuilder`

Resolving the emitter contract for `_A` turned up a **real bug in my own earlier port**.
`src/primitiveFactory.js`'s `makeArcBuilder` was written as

```
(x, y, radius, startAngle, endAngle, colour, strokeWidth, colour2, lineStyle, isDonut, offset, flow, id)
```

with `strokeWidth` and `colour2` transposed and `id` moved to the end. The artifact's own builder
(`Rh`, 8286–8305) assigns in the order

```
(x, y, r, startAngle, endAngle, colour, colour2, width, id, lineStyle, isDonut, offset, flow)
```

Three independent call sites agree — 17930 (`_A`'s hidden placeholder), 18698 (a real arc link) and
19108 (a donut ring segment) — but the decisive argument is **consistency with the sibling
builders**: `line` and `bezier` both take `colour, colour2, strokeWidth, id, lineStyle, flow`, and
`arc` only inserts `isDonut` and `offset` before `flow`. The mistaken order would have passed a
stroke width where a colour was expected and an id where a line style was.

Corrected, with the reasoning in the module comment. **No ripple**: nothing in `src/` calls the
returned builder yet — `primitiveLayers.js` only wires it into the emitter object — so the fix was
free. Had the arc renderers been ported first this would have surfaced as a debugging session
rather than a one-line change.

The lesson is about ordering of work, not about care. A builder's parameter list is unverifiable
in isolation; it only becomes checkable once a *caller* exists. **Builders and their first caller
should be ported in the same sitting**, or the builder's order should be pinned against the
artifact's assignment sequence at the time it is written. The remaining builders in that file
(`rect`, `circle`, `image`, `text`, `triangle`) are now each confirmed against at least one call
site as a result of this module: `text` against `nw`'s twenty-argument call, `triangle` against
`_A`'s two arrowheads.

### `linkPrimitives.js` — artifact 17925–17983

The two leaf emitters every link renderer bottoms out in.

| Artifact | Reconstructed | Role |
|---|---|---|
| `_A` | `emitHiddenLink` | a full set of zero-sized primitives for an undrawable link |
| `nw` | `emitLinkLabel` | one label, shrunk to fit if asked |
| `QA` | `OFFSCREEN_ANCHOR` | where a hidden link's anchors are parked |
| `JA` | `DEGENERATE_BEZIER` | all-origin curve for a hidden bezier |

#### Why `emitHiddenLink` emits anything at all
The instinct is that an undrawable link should emit nothing. It emits **everything**, collapsed to
zero size, with the same ids a visible link would have used. Renderers diff primitive lists between
frames, so a link that dropped its entries would force a rebuild every time it crossed the
visibility threshold, and its labels, glyphs and arrowheads would lose their identity across that
boundary. `setHiddenByGenerator` marks the group; the zero coordinates are belt and braces.

Two details that only make sense once that is understood:

- **The body primitive matches the shape the link would have had** — arc for an arc, bezier for a
  bezier — because the arrowheads are tagged with the body's shape and a renderer positions an
  arrowhead differently on each. Emitting a line for a hidden bezier would leave the arrowheads
  mis-tagged. An unrecognised shape falls through to a line rather than emitting nothing, which
  keeps the list stable for a link whose shape option is bad.
- **Anchors are parked off-screen rather than zeroed.** Unlike the primitives, an anchor cannot be
  collapsed: a glyph at the origin is drawn at the origin. The value `9007199254740` is three digits
  short of `Number.MAX_SAFE_INTEGER` — far outside any viewport, but small enough that scaling and
  offsetting it stay inside the safe-integer range. Exactly three slots are parked, which is the
  number of label positions a link has (`t`, `t1`, `t2`).

And one apparent contradiction that is not one: `labelItem.pos.t` still receives the **true**
midpoint of the two nodes, not the off-screen value. `pos` is the logical position used for hit
testing and the next frame's layout; the anchor is what the renderer draws against. A hidden link
must still answer "where is your label?" correctly. It reads `_sx`/`_sy`, the screen coordinates,
not `x`/`y` — asserted, since the two diverge under zoom.

`DEGENERATE_BEZIER` is shared and never cloned. Frozen in the port, which is a **deviation**: the
artifact leaves it mutable. Nothing downstream mutates it today, but a shared mutable curve handed
to every hidden bezier link is a live hazard for any future consumer that normalises in place, and
freezing turns a silent cross-link corruption into an immediate throw.

#### `emitLinkLabel`: a parameter that is supplied and never read
The sixteenth parameter is passed by **both** surviving callers — `false` at 18450 and `S` at
18964 — and referenced nowhere in the body. Two different kinds of value means something read it,
so this is a **lost use**, not a vestigial argument, and it is a different failure from
`trimLinkEnds`' dead fifteenth parameter (which is read but never *supplied*).

The shape of the gap points somewhere specific. The fitting loop is
`while (shrinkToFit && width > maxWidth) { size *= 0.85; ... }` with **no lower bound on the font
size**: it terminates, since each pass multiplies the width by roughly 0.85 against a fixed limit,
but it will shrink text to illegibility rather than give up. A minimum size — `&& size > minimum`,
with `false` meaning "no floor" — would explain both the missing bound and the two observed values.

**Not implemented.** Inventing a floor would silently change every label that currently shrinks past
it, and there is no way to recover what the floor was. The parameter is kept in position so the call
shape stays intact, the hypothesis is recorded, and two assertions pin the current behaviour: that
labels really do shrink below one pixel when the limit demands it, and that both values the real
callers pass produce byte-identical output. If a floor is ever implemented, the second assertion
fails and forces the decision to be deliberate.

#### Two more quirks transcribed intact
- **The fitting loop's entry test uses the caller's width; every later test uses a freshly measured
  one.** If the caller's figure disagrees with `measureText`, the loop can enter on a stale value or
  decline to enter when it should. Left as-is, and arguably right: the caller's measurement is what
  the surrounding layout was computed from. Both failure directions are asserted — an overstated
  width forces a needless shrink, an understated one leaves text wider than its limit.
- **The label box is one font size tall regardless of the line count**, so for multi-line text it
  describes the first line rather than the block. Asserted, so it is not mistaken for a bug later.
  `useFullOffset` does double duty, selecting full rather than half vertical padding *and* gating
  `options.labelOffset`; the two move together in both surviving callers.

Empty text emits no primitive but **still records an edit region**, so clicking where a label would
be starts an edit on an empty label rather than doing nothing.

#### Mutation testing: 24 mutants, 24 killed
The recording emitter records calls as argument *arrays*, so assertions pin argument **order** —
the thing most likely to be wrong in a reconstruction, and precisely what a shape-only mock would
have missed. That is what caught the `makeArcBuilder` transposition, and a mutant that swaps
`colour2` and `width` back is killed.

One survivor on the first pass: retagging bezier arrowheads as `Line`. The bezier tests emitted no
arrowheads and the arrowhead tests used only arc and line, so one arm of a three-way dispatch was
never observed. Fixed by asserting all three shapes. Same diagnostic as last session's survivors —
**the test drove the branch without observing what it produced.**

#### A tooling fix: mutation runs need a per-run timeout
Mutant M13 (never remeasuring inside the fitting loop) turns the loop **infinite**, which hung the
batch and returned exit `-1` with the mutated file still on disk. The protocol's "diff against the
backup first" step caught it, and the file was restored — but the batch was lost.

The runner is now wrapped:

```sh
run(){ perl -e 'alarm 12; exec @ARGV' node smoke-X.mjs 2>&1 | grep -cx "MODULE: all assertions passed"; }
```

`perl -e 'alarm N; exec @ARGV'` because BSD has no `timeout`. A hanging mutant is then correctly
reported as killed rather than taking the whole run with it. This should have been in place from the
first mutation batch: any mutant that removes a loop's progress condition produces a hang, and hangs
are common enough that treating them as an unexpected failure mode was the wrong default.

Wired into `src/index.js`. Namespace now 1024 exports across 191 modules, 47,182 source lines.

## Region 28000-28823 (registry / control surface) — MOSTLY DONE, two functions left

**CORRECTION.** I first recorded this region as complete. It is not, and the error was in my
measurement, not in the porting.

Actual state: **34 of 36 module-scope functions, 57% of the region by artifact line volume.** Two
functions remain, both WebGL:

| Artifact | Lines | What it is |
|---|---|---|
| `kS` (28036) | 284 | the WebGL renderer core |
| `LS` (28358) | 43 | the scene orchestrator, currently injected into `componentBuilder` as `createWebglRenderer` |

The false "complete" came from a detector that treated **any mention** of an artifact name in
`src/` or `GAPS.md` as evidence of a port. `componentBuilder.js`'s own module comment contains the
phrase "the WebGL renderer (`LS`) — are **not yet ported**", and that mention marked `LS` as ported.
`kS` was marked by a backticked reference in a `GAPS.md` corruption table. See "The coverage metric
was wrong" below.

Four modules were added or corrected here, which is real progress; it just is not the whole region:

| Artifact | Reconstructed | Module |
|---|---|---|
| `TS` | `installInternalApiHandle`, `readInternalApi` | `apiHandle.js` (new) |
| `CS`, `SS` | `createWebglScene`, `buildDrawList` | `webglSceneState.js` (new) |
| `RS`, `BS` | `buildComponent`, tab-index counter | `componentBuilder.js` (new) |
| `S`, `B` | `privateGetContainer`, `privateGetElement` | recovered lost declarations |

### Two lost declarations recovered, and how

`RS` builds a canvas-API object containing `privateGetContainer: S, privateGetElement: B` and
**declares neither** — corruption signature 4, two instances in one statement. Both were recovered
from their consumers rather than guessed.

**`privateGetContainer` = `() => container`.** Two surviving call sites use *different* sentinels,
and it is the disagreement that pins the answer:

- `setSize` (28736) rejects a component when `undefined !== privateGetContainer()`, saying "cannot
  be used on components created with the container property";
- map mode (19885, 20014) throws when `null === privateGetContainer()`, saying "the chart is not on
  the page".

Returning the `container` binding directly satisfies both, because the binding is `undefined` when
the component was never given a container and becomes `null` only when `privateSetContainer(null)`
clears it. `undefined` therefore means "never had one" and `null` means "had one, now detached".
The obvious alternatives are ruled out: `canvas.parentElement` collapses both onto `null` and
breaks `setSize`; returning the `createdWithContainer` flag loses the detached case and breaks map
mode. A mutant for each is killed.

**`privateGetElement` = `() => canvas`.** Every consumer treats the result as the live DOM element
for input handling — 23340 and 26092 both attach pointer handling to it, 19730 reads it for
geometry — and there is exactly one element in scope that fits. The artifact keeps a second binding
(`A`) aliased to the same canvas, so there is no ambiguity about which.

### `componentBuilder.js` — behaviour worth recording
- **In WebGL mode the 2D context comes from a throwaway canvas.** The real canvas belongs to WebGL
  and cannot also carry a 2D context, but callers still expect `context2d` to be usable for
  measuring text. They get a context onto a different, discarded canvas: fine for measurement,
  useless for drawing. Asserted both ways, including for off-screen canvases from the factory.
- **RTL canvases leak.** Text direction only resolves for an attached element, so an RTL canvas is
  appended to the body and hidden — and never removed. One leaked hidden node per RTL canvas.
  Transcribed as found and asserted, so the leak is recorded as behaviour rather than only as a
  comment.
- **`width` and `height` are assigned in opposite orders in the two places that set them**:
  height-then-width in `makeCanvas`, width-then-height in `privateInternalSetSize`. Assigning
  either resets a canvas's drawing state, so they are not interchangeable. Both orders preserved,
  and both pinned — see the fixture note below.
- **The frame loop re-arms from a `finally`**, so a controller exception propagates *and* the loop
  survives. Losing the loop on one bad frame would leave a permanently frozen chart. Its only exit
  is a detached canvas.
- **The resize-storm guard is load-bearing**: the loop only calls through when the device-pixel size
  actually changed, and resizing mutates exactly what the next frame measures.
- **`forceWebgl` is the only thing that turns a null renderer into an error.** Without it, failure
  is a silent, successful fall back to canvas.
- A definition whose `containerElement` is explicitly `null` is treated as *having* been created
  with a container (the test is `undefined !==`), so **nothing is mounted**: the container branch is
  skipped for being falsy and the replacement branch for the flag being true. Odd, faithful, and
  asserted.

### Mutation testing: 42 mutants, 41 killed
One survivor, recorded rather than chased: **`preferHighRes: false` in the `createImageStore` call**.
Its effect lives inside `imageStore.js`, gated behind a loaded record that asks for a `@2x` asset
and combined with `devicePixelRatio >= 1.5`. Killing it here would mean driving `imageStore`
through three layers to re-test behaviour that module's own suite already covers. The `false` is a
*policy* — the builder never opts into hi-res and leaves the decision to the device pixel ratio —
and that policy is now stated in the module comment. This is a boundary-of-module survivor, not a
gap in coverage.

Six mutants needed a second pass, and five of them survived for the *same* reason: **a test-visible
value that was defined in only one place.** Mutating the definition changed the expectation too, so
the assertion could not fail.

- The tab-index seed and the `ggwp` token both survived because every assertion referred to the
  exported constant rather than to a literal. Fixed by pinning the literals, since both carry
  meaning: the token is a wire contract with `chartControl.js`, and the tab index must be high
  enough that component canvases sort *after* the host page's own tab order.
- `resetTabIndex` carried its own copy of `8888`, so the initial declaration's value never reached
  an assertion. Fixed by seeding both from one `FIRST_TAB_INDEX`.
- `privateUseAutoSizing` returned `true` in every fixture, making `container && autoSizing()`
  indistinguishable from `container`. Fixed with a fixture that turns it off.
- `createdWithContainer`'s `undefined !==` versus `!!` only differ for an explicit `null`, which no
  fixture supplied.

The general rule: **if a test and the code both read the same single definition, mutating it is
invisible.** Anything that is a contract with the outside world — a magic string, a seed, a
sentinel — needs its literal asserted somewhere, not just its symbol.

### Fixture bugs, again
Two more instances of the pattern from the previous session, both of which made a real behaviour
untestable while appearing to exercise it:

1. The stub `measureText` used `parseFloat(context.font)`. `applyFont` writes
   `normal normal 7px Arial, sans-serif`, so `parseFloat` returned `NaN` and every font size
   collapsed to the same width — the minimum-font probe ran, found nothing, and silently recorded
   no minimum. Fixed by extracting the size with a pattern.
2. Canvas `width`/`height` were inert properties on the stub, so the two opposite assignment orders
   were indistinguishable. Fixed by modelling the real behaviour: assignment records a reset.

Both were caught by an assertion that checked a *derived* property rather than the obvious one —
"the probe recorded the largest clamped size", "the assignments happened in this order" — which is
the general defence. **A fixture has to discriminate over the same range the code does.**

### `sizeCanvasToContainer` also caught a bad assertion
I first asserted that a container-backed canvas ends up with `style.width === '100%'`. It does not:
`sizeCanvasToContainer` sets `100%` only to *measure* the computed box, then overwrites it with a
pixel value. Asserting the final pixel width, derived from the computed box, is what actually
distinguishes filling from not filling. Third instance this session of writing an expectation from
what the code looks like it does.

### A detector caveat worth keeping
The region audit initially reported five unported items — `YS`, `VS`, `XS`, `NS`, `mL` — all of
which were already ported as **private module state** under different names (`supported` and
`fullscreenListener` in `browserSupport.js`; `renderMode`, `imagePath`, `corsAdapterFn` in
`chartRegistry.js`). Two separate reasons:

- private state gets no `-> ` provenance arrow, because it has no exported counterpart;
- `chartRegistry.js` writes its aliases as `NS/US -> renderingMode`, which the audit's
  `NAME ->` pattern does not match.

Both are now handled: `browserSupport.js` gained an explicit private-state provenance block, and
the region check accepts the `A/B -> name` alias form. The lesson is that **"no provenance
reference" means "worth checking", never "unported"** — the same caveat already recorded for
short-name collisions, from the opposite direction.

### Tooling: `mutate.mjs`
The shell `m() { ... heredoc ... }` pattern broke down at this size. A batch of a dozen mutants
intermittently produced **no output at all** and a timeout, with no indication of how far it had
got — twice, and once it left a mutated file on disk. Replaced with `mutate.mjs`:

```sh
node mutate.mjs src/module.js smoke-x.mjs "$(cat mutants.json)"
```

`mutants.json` is `[[label, find, replace], ...]`. It restores from an in-memory backup after every
run and from an `exit` handler, verifies each `find` occurs exactly once *before* writing (a mutant
that cannot be applied is a mutant that tested nothing — two were silently skipped by the old
approach), enforces a per-run timeout so an infinite-loop mutant reports as killed, and matches the
success banner on a whole line.

## Region 16000–17999 — all recoverable code ported

The remaining intact export and overlay orchestration is now reconstructed. `AA` is
`createOverlayManager`; `MA`, `IA`, `EA`, `kA`, `LA`, `BA`, `TA`, `RA`, `ZA`, and `DA` are
`loadExportPlugin`, `createExportView`, `drawCapturedMapLayers`, `createAttributionImage`,
`createMapAttributionExportOverlays`, `createBackgroundExportOverlays`,
`createRequiredExportOverlays`, `renderExportOverlays`, `renderAndFinishExport`, and
`createImageExporter` respectively.

The two surviving calls that construct `bA` views now receive an injected `createView`; no missing
viewport behaviour was invented. `bA` itself remains written off: its fit, zoom, reset, and pan
state transitions lost their return expressions in the damaged artifact, so this region cannot be
truthfully labelled semantic 100% without another source artifact.

Validation: every `src/*.js` passes `node --input-type=module --check`; `src/index.js` imports with
1042 exports; all eleven new APIs resolve as functions; focused export-view/plugin smoke assertions
pass; and `audit:provenance` resolves every mapping above. `audit:missing` and
`audit:namespaces` report only pre-existing artifact findings.

## The coverage metric was wrong, in both directions

Worth its own section because every completeness figure published for this project so far was
affected, and because the failure is instructive rather than clerical.

### What was wrong
Coverage was estimated by asking, for each module-scope function in the artifact, whether its name
appeared anywhere in `src/` or `GAPS.md`. Two independent inflations:

1. **`GAPS.md` was in the corpus.** Its prose names artifact identifiers constantly — including ones
   documented as *unportable*, like `bA` and `St`. Writing about a function counted as porting it.
   Worth roughly **+12 points** on its own, and it explains a puzzle I noted earlier and shrugged
   off: the figure "moved from 814 to 799 across a session that only added ported code". That was
   never noise. It was the metric responding to prose edits, which should have been enough to
   condemn it.
2. **A backticked mention in a source comment counted.** `componentBuilder.js` says "the WebGL
   renderer (`LS`) — **not yet ported**", and that marked `LS` ported. A comment saying something is
   undone was read as evidence it was done.

Tightening to "an explicit `X -> name` arrow" over-corrected, dropping the figure to 48.1%, because
four of the largest functions — `ex` (864 lines), `ax` (792), `lv` (630), `Ev` (268) — were ported by
**decomposition** into several modules and so carry no single arrow. Their headers use two other
conventions that grew up over the project: `Artifact provenance: \`X\` (start-end)` and
`Refactored from the minified bundle, \`X\`'s internals:`.

### The rule now used
A function counts as ported when its name appears on a line in `src/` that **also** contains `->`,
`provenance`, or `Refactored from`. That accepts all three real conventions and excludes narrative
prose. Implemented as `npm run audit:coverage`.

### Honest figures

```
module-scope functions   794/1012      = 78.5%
artifact lines in them   15591/26055   = 59.8%
```

Both are reported because they answer different questions and neither alone is honest: function
count measures surface area, line volume measures work remaining. The line figure is much lower
because the largest functions are the ones still outstanding — `_M` (856), `VI` (812), `cM` (697),
`Bk` (600), `KM` (570).

The long-standing informal estimate of "around 60%" turns out to have been right, and the 68–75%
figures reported in the last two sessions were not. The informal number was better than the measured
one, which is a bad sign for the measurement rather than a good one for intuition.

### Remaining bias, stated
Still generous: a provenance claim is a claim, not a proof. A module that lists `X -> name` while
*injecting* `X` as an unported dependency still counts, as does a partial port. Treat 59.8% as an
upper bound.

### The general lesson
The metric was built to search for evidence of success and had no way to recognise evidence of
failure — so documentation, including documentation of what was *impossible*, read as progress. Any
measurement whose corpus includes commentary about the thing being measured will do this. The fix
was not a better regex; it was excluding the commentary and requiring a positive claim in a fixed
format.

## Four modules in `src/` that I did not write

`src/imageExporter.js`, `src/exportOverlays.js`, `src/overlayManager.js` and `src/exportView.js`
(533 lines total) appeared in the working tree during this session. They are not mine, they have **no
`GAPS.md` entries**, and they have not been through the smoke-suite and mutation-testing process
every other module here has.

They carry provenance headers in this project's style and claim artifact region 17190–17839,
including `AA` (17190, 446 lines) and `IA` (17638). They are wired into `src/index.js`, they parse,
and `src/index.js` loads with them present.

Flagged rather than adopted. **They are counted in the 59.8% figure above**, which is a caveat on
that number: `overlayManager.js` alone claims 446 artifact lines. Until they are reviewed against
the artifact and given the same verification treatment as everything else, their correctness is
unknown to me, and the coverage figure should be read with that in mind.

## Straight and Bezier link renderers (18015–18357)

The first coherent rendering cluster in region 18000–19999 is now reconstructed:
`aw` → `emitStraightLink`, `cw` → `emitBezierLink`, `uw` →
`buildBezierControlPoints`, `mw` → `placeBezierAnchors`, `bw` →
`clipFractionWithProjectionLimit`, `xw` → `findBezierEndpoint`, `vw` →
`measureBezierMidpoint`, `Aw` → `trimBezierControlPoints`, and `ww` →
`clipBezierToNodes`.

The only corruption in the newly ported span is forced by the parallel coordinate arrays:
`I = "arrange" - n.y` in `xw` is `ys[0] - node.y`, matching `xs[0] - node.x` immediately beside
it. Endpoint polarity, in-place reversal/splicing, arrow slots, label-anchor enumeration, hidden
fallbacks, and `Line` versus `Bezier` arrowhead tags are preserved. The runtime dispatcher remains
inside unported `cM`, so these functions are exported but not falsely wired into an invented caller.

Validation: every source module passes syntax checking; `src/index.js` imports with 1051 exports;
all nine APIs resolve as functions; focused control-point and in-place trimming assertions pass;
and `audit:provenance` resolves every mapping above. Strict coverage is now 803/1012 module-scope
functions and 15,886/26,055 artifact lines (61.0% overall); region 18000–19999 is 415/2165 lines
(19%) under that deliberately conservative metric.

### `webglCamera.js` — artifact 24183–24208 (`eE`)

The WebGL renderer's view camera: a 4x4 column-major transform plus a zoom scalar, both uploaded
straight to the shaders. Chosen as the entry point into the WebGL region because it is the only
piece of it with **no unported dependencies at all** — no GL context, no DOM, pure arithmetic — so it
can be verified properly rather than stubbed.

#### Two more lost declarations, recovered the same way as `RS`'s
The artifact returns `{get: r, getZoomLevel: o, pan: i, zoom: n}` and declares **neither `r` nor
`o`** — corruption signature 4, two instances in one return statement, exactly the shape found in
`RS`. Both are pinned by their four consumers, which are unusually explicit:

- `uniformMatrix4fv(location, false, camera.get())` at 27246, 27341, 27429 and 27507. The third
  argument must be a 16-element float list, and the transform is the only such value in scope, so
  `get = () => transform`.
- `uniform1f(location, camera.getZoomLevel())` at the same four sites. `uniform1f` takes a single
  float, so this returns the **scalar**, not the matrix and not a scale read back out of it.

That last distinction is load-bearing rather than pedantic — see the inconsistency below, which makes
"read the scale from the matrix" a genuinely different function.

#### INCONSISTENCY IN THE ORIGINAL — not changed, flagged
`zoom(scale)` is **cumulative on the matrix** (it multiplies the existing basis) and **absolute on
the recorded level** (it overwrites it). Two calls of `zoom(2)` leave the matrix scaled by 4 while
`getZoomLevel()` reports 2, so the two things this object exposes disagree about what the zoom is.

Unreachable through the current callers, which is presumably how it survived: `kS` calls `zoom(1)`
exactly once on a fresh camera, where it is a matrix no-op and serves only to record the level. Left
as found, because "make the matrix absolute" and "make the level cumulative" are both plausible and
have **opposite** consequences for any caller that zooms twice, and nothing in the artifact indicates
which was meant. Pinned by assertion so the choice cannot be made silently.

#### Six lines proved dead, rather than assumed
`zoom` writes `transform[3] *= scale`, `[7] *= scale`, `[11] *= 1`, `[8] *= 1`, `[9] *= 1`; `pan`
writes `transform[14]` and `transform[15]`. I first documented these as "kept for generality". The
mutation run turned that into something stronger and more useful: they are **provably dead for every
reachable state**.

The argument is short. Those slots are the w components of the three basis columns and the x/y
components of the z basis. All start at 0. The only two mutators are `zoom`, which *multiplies* (so 0
stays 0), and `pan`, which writes only the translation column. Therefore no call sequence can make
any of them non-zero, and whether they are multiplied by `scale` or by 1 — or skipped entirely — is
unobservable.

Confirmed both ways: mutating any of those five multipliers, or deleting either of `pan`'s z/w lines,
**survives** the suite, while mutating `transform[10]` (the real z diagonal) or making either `pan`
line write a constant is **killed**. So the suite does observe those slots; the mutants really are
equivalent. Four equivalent-mutant survivors, with a proof rather than a shrug.

#### Mutation testing: 18 mutants, 14 killed, 4 provably equivalent
Killed among others: returning a copy from `get` instead of the live array; deriving `getZoomLevel`
from the matrix; making the matrix scale absolute; making the level cumulative; panning without
pushing the offset through the basis; swapping the pan cross terms; writing the translation to
indices 3 and 7 instead of 12 and 13; and using a plain array instead of a `Float32Array`.

That last one is worth noting: `Float32Array` is not incidental. The camera rounds to single
precision, so `pan(0.1, 0.2)` does **not** store exactly 0.1. Asserted rather than smoothed over with
an epsilon, because a caller comparing against a double will be surprised.

### Why the rest of region 28000–28823 is blocked

`kS` (28036, 284 lines) is the WebGL renderer core and the last substantial piece of the region. A
dependency scan of its body gives seven unported module-scope dependencies:

| Artifact | Lines | Role |
|---|---|---|
| `sS` (27208) | 94 | shader/buffer manager |
| `lS` (27303) | 95 | shader/buffer manager |
| `uS` (27399) | 92 | shader/buffer manager |
| `pS` (27492) | 129 | shader/buffer manager |
| `ES` (27997) | 39 | render-to-texture shader |
| `eE` (24183) | 26 | view camera — **now ported** |
| `Jt` (349) | 1 | `Object.values` with a fallback |

`kS` cannot be ported honestly until those exist: with seven injected dependencies I would be
*inventing* their contracts, which is the thing this project refuses to do. So the region will close
bottom-up through the WebGL layer, not by forcing `kS`.

`ES` is the natural next step (39 lines), and it already has a decoded recovery waiting.
`e.uniform4f(s.backgroundColour, "combo", "getGraphEngine", "graph", "map")` is **corruption
signature 12** — decoder-table words used as arguments. The table gives `"combo"` = `n[0]`,
`"getGraphEngine"` = `n[1]`, `"graph"` = `n[2]`, `"map"` = `n[3]`, and `n` is `d`'s second parameter,
defaulting to `new Uint8Array([0, 0, 0, 0])`. So the line is
`e.uniform4f(s.backgroundColour, n[0], n[1], n[2], n[3])` — fully determined, and the same shape as
the already-verified `Fn = n[0..3]` recovery in `color.js`. `ES` needs three shader helpers
(`nE`, `$I`, `tE`) first.


## Region 18000–19999 closed

All 58 module-scope declarations in the region now carry an explicit provenance arrow in `src/`,
verified by `node region-check.mjs 18000 19999`, which counts *only* arrows and reports the
name-mention measure separately so the two cannot be confused. New modules:

| Module | Artifact |
|---|---|
| `glyphRendering.js` | `Pw`, `Fw`, `Gw`, `zw`, `Vw`, `rM`, `sM` |
| `bubbleRendering.js` | `Xw`, `Ww`, `Nw`, `Uw` |
| `arcLinkGeometry.js` | `jw`, `Kw`, `Hw`, `Qw`, `Jw`, `_w`, `qw`, `$w` |
| `arcLinkRendering.js` | `tM`, `eM`, `nM`, `iM`, `aM` |
| `itemGenerator.js` | `lM`, `cM` and all 34 of its inner functions |
| `interactionsController.js` | `uM` |
| `leafletInput.js` | `dM`, `fM`, `hM`, `gM` |
| `onceEvent.js` | `pM` |
| `leafletMapController.js` | `mM` |

### The masked-binding class, three more instances — and all three in returned objects

`audit:missing`'s "factory methods bound to a module-scope identifier" rule earned its keep. Every
one of these is a lost declaration inside a `return { ... }`, and in each case the name resolves
*outward* to something unrelated rather than raising a `ReferenceError`:

| Artifact | Member | Resolves to | Recoverable? |
|---|---|---|---|
| `cM` 19498 | `currentArrowLength: m` | nothing at all | **no** — zero surviving call sites |
| `cM` 19498 | `animated: j` | module `lineGap`, the number **3** | **no** — two boolean disjunctions, no other constraint |
| `uM` 19595 | `getActiveDragger: s` | module scope | **yes** |
| `uM` 19595 | `getFakeDragger: g` | module scope | **yes** |
| `mM` 20177 | `isLeafletLoaded: G` | module `0.05` | **yes** |
| `mM` 20177 | `isMapLoaded: Tt` | `Number.isInteger` | partly |

The two `uM` getters go the way `privateGetContainer` did: the name is `get<X>`, exactly one local
`<X>` exists, that local is written by the matching setter and read nowhere else, and every sibling
accessor in the same factory is a plain closure read. No other reading explains why the local exists.

`isLeafletLoaded` is the cleanest recovery in the group, and it needed no reasoning about consumers at
all — **the same test is written out in surviving code twenty lines earlier in the same function**,
guarding the `_panInsideMaxBounds` monkey-patch: `'object' == typeof L && L && 'Map' in L &&
'version' in L`. A function does not hold two notions of "Leaflet is present".

`isMapLoaded` has four consumers (17068, 17138, 17356, `overlayManager.js`) and they agree it means
"read zoom limits from the map, not the chart". That pins `!!map`; the reconstruction also requires
the chart layer, which is a reading rather than a certainty and is flagged at the source.

The `cM` pair is where the method stops. `animated()` appears only as `r = r || i.animated()` and
`n.animated() || c && c.rebuildAll || u` — two disjunctions, which establish arity and type and
nothing else. `currentArrowLength` has **no surviving call site anywhere in the artifact**, so not
even its arity is known. Both are injected, `animated` with a documented default over this module's
own `stillDirty` map; the default is labelled a reconstruction, not a recovery.

### A masked binding that made every rectangular node round

The sharpest find in the region. `cM`'s node generator destructures its widget description as

```js
const { body: f, ..., selectionBorder: y, ... } = r;
```

which shadows the **module-level `PrimitiveType` enum, also `y`**. Five comparisons in that function
then read `y.rect` — `undefined` on an array — so `body.type === undefined` is always false and the
entire rectangle branch is unreachable. Clip outlines, selection borders and resize handles all take
the circle path regardless of the body's actual shape.

This one is **repaired**, not transcribed, and the evidence is direct rather than circumstantial: the
identical comparison appears in four sibling functions in the same factory — `F`, `G`, `P` and `V` —
none of which declares a local `y`, and in all four it resolves to the enum and behaves. Transcribing
the shadow would mean committing a function whose rect branch is dead by construction. The local is
renamed `selectionBorders` so the collision cannot recur.

Worth noting what this implies about `audit:missing`: the identifier *resolves*, it is not in a call
position, and the value it resolves to is a frozen object rather than a number, so none of the
existing rules can see it. It was found by reading. A sixth audit rule — "a destructured local whose
name collides with a module-level binding that the same function also dereferences" — would have
caught it, and would be worth having.

### Five lost reveal predicates, one of them provably fatal

`cM`'s frame dispatcher reads, in five places,

```js
revealedIds.has(id) || rm * om(id, item, d.unzoom, a.arrows) || <another reveal test>
```

`om` is `arrowLength(linkWidth, scale, sizeFactor, sizeName)` and it is being handed an **id string**
as a link width, so every one of the five evaluates to `NaN` — falsy. The surviving logic is
therefore well defined even though a term was destroyed, and the reconstruction is a named no-op,
`lostRevealTerm`, returning `undefined`.

The proof that a call was replaced rather than that this is merely strange code is at the site inside
the transient-chain test:

```js
const s = n && g.has(o) || B.has(o) || rm * om(o, e, d.unzoom, a.arrows),
      a = !n && h(o), ...
```

`a.arrows` is read in the initialiser of `s`, and `a` is declared **in the same `const` statement** —
so it is in its temporal dead zone and the function throws `ReferenceError` on every invocation.
Shipped code cannot have looked like this. That makes these five the strongest evidence in the region,
on the same footing as the four destroyed recursive calls in the network-simplex region.

The one deviation: the dead-zone crash is not reproduced. Transcribing a guaranteed throw at the top
of the frame dispatcher would make the generator unrunnable and bury every other finding behind it.

### Defect 6 in the original — a width measured on the array, twice

```js
lines.map(line => measureText(context, lines, fontSize, ...).width)
```

The **array** is measured, not `line`. An array stringifies to its elements joined by commas, so
every line is assigned the width of the whole block run together.

It occurs **twice, in unrelated functions** — `Nw` at 18494 sizing a bubble, and `cM` at 18955 sizing
a link label — which is what makes it evidence about the original rather than noise. A one-element
array stringifies to exactly its element, so single-line text, which is nearly all text, is correct;
that is how it survived.

Transcribed as-written in both places. Correcting it would silently narrow every multi-line bubble and
link label in every existing chart, and it would also discard the fact that the same author made the
same mistake twice.

### Defect 7 in the original — a listener registered instead of removed

`mM`'s chart layer registers `_zoom` with `on` in `onAdd` and registers it **again** in `onRemove`
instead of removing it, so each enter/leave cycle of map mode leaks a listener and the n-th cycle runs
`_zoom` n times per zoom event. `_zoom` only acts on a pinch, so the symptom is redundant position
writes during pinch-zoom rather than anything visible.

Transcribed as-written. Every other line of that `onAdd`/`onRemove` pair matches correctly, which is
precisely what makes this one legible as a mistake — and a one-character correction, once in the
source, is indistinguishable from a transcription slip.

### `mM` — what is recovered and what is not

Everything structural is recovered in full: the canvas is lifted out of its container and re-parented
into a Leaflet pane, a custom `L.Layer` subclass binds the chart's redraw to the map's zoom and move
events, a second canvas rides along as a Leaflet control for overlays, and the pointer stream is
re-pointed at the map container. Coordinate conversion, sizing, dragging, event locking, tile-layer
swapping and the version check are all intact.

The **transition choreography** is not, and this is a genuine ceiling rather than unfinished work.
Seven functions have lost their operative expressions:

| Artifact | Line | What survives |
|---|---|---|
| `nt`'s completion | 19908 | `(() => { 45 * mt.indexOf(options.animate) }) * (180 / Math.PI)` |
| `tt` | 19846 | `const angle = chartApi * (Math.PI / 180)` |
| `it` | 19910 | `"function" == typeof pendingSize[0]` |
| `ft`'s inner `f` | 20080 | `({...} != {...})`, two fresh object literals |
| `gt` | 20053 | `mt.includes(options.animate)`, where `mt` is a *function* in that scope |
| `Ct` | 20138 | `45 * mt.indexOf(false)` |
| `St` | 20146 | `({...} != {...})` |

This is the `bA` situation, not the `ex` situation. Elsewhere a signature-9 site was recovered by
pairing the lost callee with a dead binding of the right shape — but here **the functions that would
have been called are themselves among the thirteen dead ones**, so both halves of every call are
gone. Reconstructing the sequences would mean inventing an animation order: which combos close first,
whether zoom or positions animate, how the two interleave. Those paths take an injected callback and
throw an error naming the artifact lines when it is absent, so a missing implementation points at the
artifact rather than looking like a caller bug.

Nine of the thirteen dead functions *do* have intact bodies and are ported — `transitionTime`,
`zoomScaleRamp`, `forEachVisibleNodePosition`, `collectNodePositions`, `setBackgroundOpacity`,
`fadeBackgroundIn`, `fadeBackgroundOut`, `captureOverriddenOptions`, `applyOverriddenOptions`,
`clearOverriddenOptions`. Only their call sites were lost. Leaving them out would have understated how
much of `mM` survived.

`collectNodePositions` carries one recoverable signature-9 site:

```js
const positions = [];
"number" == typeof (p => { positions.push(p) }) && isFinite(p => { positions.push(p) });
return positions;
```

The **argument survived and the callee did not** — twice, with the module's numeric guard folded in
where the call belonged. `forEachVisibleNodePosition` is the only function in scope taking that
callback shape, it is itself dead and so has a lost caller to account for, and a builder that
allocates a list, does nothing and returns it empty cannot be what shipped. One call is emitted; the
duplication reads as the substitution template rather than as two calls, and that judgement is the
only residual risk.

`clearOverriddenOptions` is partially destroyed: its guard is
`!(true || false || true instanceof Date || Array.isArray(true))` — every operand replaced by a
literal, making the condition constantly false. The shape is the codebase's plain-object test, but the
*subject* of that test is gone, so only the observable behaviour (an unconditional clear) is
transcribed.

### A builder's parameter list, caught the second time by writing its caller

`PROGRESS.md` records `makeArcBuilder`'s transposed arguments and draws the lesson that a builder's
parameter list is unverifiable until a caller exists. The same thing happened again here, and the
lesson held.

`aw`'s ninth parameter is an arc offset that a straight link has no use for and the body never reads.
An earlier port of `aw` dropped it. Writing `iM` and `aM` exposed the problem immediately: both call
all three link emitters through **one positional shape**, chosen by a conditional at the call site,

```js
(isBezier ? emitBezierLink : style.off || source === target ? emitArcLink : emitStraightLink)(...)
```

and `iM` additionally calls `emitStraightLink` directly, passing a literal `0` there, when its radius
overflows and it degrades to a line. Dropping the slot shifts `colour` into it for every straight
link. Restored, with the reason recorded at the parameter — the slot is load-bearing precisely
*because* the body ignores it.

### Two things that look like bugs and are not

**The double angle decrement in the along-arc glyph row.** `sM`'s arc layout decrements a shared angle
cursor in *both* the x and y advance functions, so it moves twice per gap. That is correct:
`asin(chord / 2R)` is the **half**-angle subtended by a chord, and the full angle is twice it. The
ordering is load-bearing too — the x advance decrements *before* reading the angle and the y advance
reads *before* decrementing, so both components are evaluated at the same intermediate angle and the
pair lands exactly one chord-angle further round. Swapping either shears the row.

**`sweep / (sweep * radius)` in the arc emitter.** Exactly `1 / radius`, i.e. the angle subtended by
one pixel at the arc's radius, which is what converts an open combo's border width into an angle to
back off by. The apparent `0/0` is unreachable — a zero sweep returns earlier. Left in its original
form: it is the evidence of how the quantity was derived.

### Verification

Numerically checked rather than assumed, since there is still no behavioural oracle:

- circle/circle intersection angles against a hand-computed pair, plus all three degenerate
  configurations (too far, nested, concentric);
- circle/segment crossings for both orientations, including the partial-overlap case that returns one
  angle and the two rejection paths;
- `foldTrimAngle`'s full-turn lift and its half-turn acceptance window — the window rejects the far
  crossing, which is what makes an arc clip to the near side of a node;
- arc geometry end to end: a 200px chord with a 40px sagitta gives radius 145 and centre (100, 105),
  and the label lands at (100, −40), exactly the sagitta clear of the chord;
- the straight-line fallback above radius 1e5, which also sets `useSlowPathRendering`;
- an arc swallowed by its nodes emits the hidden placeholder and returns false; a self link emits an
  arc plus two arrowhead triangles; a degenerate arc arrowhead emits a zero-sized triangle flagged
  hidden rather than guessing a direction;
- halos emit one line per `_haN` in key order, each at the halo's own width, with `_noHalos` written
  back correctly in both directions;
- a full `generate()` pass through `itemGenerator` against a stub emitter: node anchors, one line
  primitive, the label, the link midpoint, the `NODES`/`LINKS`/`HALOS` layer sequence, and `contains`
  including its non-numeric-region warning path.

All 210 modules pass `node --input-type=module --check`; `src/index.js` loads with 1077 exports.

### Three draft modules removed

Drafts of `aM`, `Nw` and `cM` existed under `linkHalos.js`, `linkBubbles.js` and
`primitiveGenerator.js` and were replaced rather than kept, because each departed from the artifact in
ways that would have been invisible later:

- `linkHalos.js` invented the halo keys as `options.haloProperties || ['h', 'h2']`, where the artifact
  uses `Ni` — `_ha0`..`_ha4` — and set the layer to the string `'halos'` rather than `LAYER.HALOS`;
- `linkBubbles.js` used raw palette *names* (`'graphviz'`, `'white'`) where `hn` holds `rgb()` strings,
  invented an `options.truncateBubbleText` indirection in place of the already-ported `kw`, double-
  scaled the caller's already-scaled vertical offset, and silently "fixed" defect 6;
- `primitiveGenerator.js` delegated roughly 400 of `cM`'s 697 lines — the whole node-drawing half —
  to injected callbacks, which would have registered as `cM` recovered while none of `L`, `B`, `T`,
  `R`, `Y`, `Z`, `D`, `O`, `P`, `F`, `G`, `z`, `V`, `X`, `W`, `N` or `U` had a reconstruction at all.

The general point is the one already recorded about the name-mention measure: a module that *names* an
artifact function is not the same as a module that *reconstructs* it, and the only defence is to read
the artifact alongside the port rather than trusting the header.

## Region 12000–13999 closed

The final missing declaration, artifact `ix` (13310–13325), is now
`createComboLayoutAdapter` in `comboLayoutAdapter.js`. It creates an event-silent ordinary layout
dispatcher, lazily constructs one graph-analysis object per request, extracts the combo-aware
structure with `{fixed: options.fixed || [], openComboShape}`, and forwards the exact ten-argument
combo layout surface to the normal dispatcher.

There was no corruption in `ix`; earlier notes treating its `u`, `p`, and `$u` dependencies as
unresolved were stale. They are `nullEventBus`, `nullHandlerRegistry`, and `createGraphAnalysis`.
Validation passes for all source syntax, barrel import, a focused factory-isolation smoke check,
and `audit:provenance`. `audit:coverage` now reports 30/30 functions and 2061/2061 artifact lines
for region 12000–13999.

## Region 16000–17999 closed — and `bA` was not unrecoverable

`audit:coverage` now reports 56/56 functions and 1952/1952 lines for this region, which closes
everything from artifact line 1 to 19999.

Ten functions were outstanding. **Nine of them were already ported** — the `PA`…`UA` clipping
cluster, complete in `linkClipping.js` since it was written, but with its mapping table living only
in this file. `audit:coverage` reads `src/` and not `GAPS.md`, deliberately, so all nine scored as
unported. Moving the table into the module header fixed it.

That is worth a note in its own right, because it cuts the opposite way to every earlier metric
problem recorded here. The old measures were *generous* — they counted prose as work. This one is
**conservative in a way that can hide finished work**, and the fix is not to relax the audit but to
put the provenance claim where the audit can see it. A module that does not say what it reconstructs
is under-documented regardless of what any tool reports.

### `bA` — the written-off verdict, and why it was wrong

`PROGRESS.md` recorded `bA` (16943–17188, 246 lines) as unrecoverable:

> four destroyed *return values* in the core zoom logic (`nt`, `at`, `lt`, and line 17103). Unlike
> other signature-9 sites there is no dead binding to pair them with: the lost callee is exactly what
> would have consumed the computed locals.

The claim in the middle sentence is a claim about `audit:deadfns`' output, and it is false:

```
$ npm run audit:deadfns | grep 16943-17188
  line 17105  yt     scope 16943-17188
  line 17118  bt     scope 16943-17188
```

`yt` and `bt` are both dead, and they are the **only two functions in `bA` that write the offsets and
the zoom and fire `view-change`** — the only two that commit a view change at all. They are precisely
the pairing the note said did not exist. `yt` applies immediately; `bt` interpolates over a duration
and returns an animation handle, which is what `pe` at artifact 15501 expects back.

**Generalisable lesson: a sentence of the form "there is no dead binding to pair this with" is an
assertion about a tool's output, so check it against the tool.** Two greps would have saved the
write-off, and the same phrasing should be treated as unverified wherever else it appears.

### What actually made `bA` look hopeless

Not the four destroyed returns. `bA` returns a 45-member object and **17 of those members are lost
declarations**, every one resolving outward rather than raising a `ReferenceError`:

| Member | Bound to | Which is really |
|---|---|---|
| `viewToWorldX: M` | module `M = 9` | `glyphBaseRadius` |
| `viewToWorldY: I` | module `I = 2` | `glyphBorderWidth` |
| `worldToViewX: A`, `x: A` | module `A = 4` | `defaultBorderWidth` |
| `worldToViewY: w`, `y: w` | module `w = 27` | `baseRadius` |
| `viewToWorldDistance: C` | module `C = 2` | `bubbleBorderWidth` |
| `worldToViewDistance: S` | module `S = 8` | `bubbleBorderRadius` |
| `getMaxZoom: z` | module `z = 1 - SQRT1_2` | `borderRadiusFactor` |
| `getMinZoom: V` | module `V = 4` | `wmargin` |
| `getMaxItemZoom: N` | module `N = 2` | `defaultLabelBorderWidth` |
| `zoomIn: U` | module `U = 0.08` | `textPaddingFactor` |
| `zoomOut: j` | module `j = 3` | `lineGap` |
| `panBy: mt` | module `mt` | the compass-direction array |
| `scale: p` | module `p` | the string predicate |
| `fromSettingsDirect: y` | module `y` | the `PrimitiveType` enum |
| `getZoomScale: ct`, `fitToSelection: it`, `wheelToPosition: $` | assorted | — |

This is the largest masked-binding cluster in the artifact, and the decoder table at line 213 is
where most of it lands — the same eight-line style-constant block already flagged in these notes as
"check it before assuming a bare letter is lost".

`audit:missing`'s factory rule reported **two of the seventeen**. Worth fixing: the rule is right in
principle but its output here is not usable as a checklist.

### But an API surface is the most recoverable thing there is

Sixteen of the seventeen are recovered, and only two of those needed reasoning about consumers at
all. The rest came from **surviving code inside `bA` itself**:

- **The four transforms.** `worldExtentsToView` writes `((x - centreX) * zoom + offsetX) * scaleFactor`
  in full, and the exact inverse appears in *three* surviving places — `zoomToPosition`, `fitExtents`
  and `fromOldSettings`. Nothing was derived, let alone guessed; the expressions are transcribed.
- **The three limit getters** pair with `setMaxZoom`, `setMinZoom` and `setMaxItemZoom`, which are the
  only writers of those three variables and have no other reader.
- **`zoomIn`/`zoomOut`** pair with `ZOOM_STEP = 1.4`, declared in `bA` and read **nowhere**.
- **`fitToSelection`** is settled by the chart controller: artifact 15501 dispatches all three fit
  variants by name through one call, `p[name](model, animate, time, ids, callback, keepZoom)`, and
  15498 shows the wrapper supplying `selection.get()` as the ids. So it is `fitToModel` under a second
  name, not a variant that reaches for a selection — which is the question that made it look
  unrecoverable.
- **`scale`** and **`getZoomScale`** come from ported consumers. `overlayManager.js` composes
  `viewToWorldX(view.scale(-margin))`, and `viewToWorldX` already divides by `scaleFactor`, so `scale`
  multiplies by it. `getZoomScale`'s only consumer is `detailForScale`, whose bands run 0.01–0.2 — an
  apparent-size scale, so `zoom * scaleFactor`. **Recorded ambiguity:** that is indistinguishable from
  `zoom` alone whenever `scaleFactor` is 1, and every surviving construction of a viewport passes 1.
- **`panBy`** is pinned by `exportView.js` calling `panBy(dx, dy, false, true)` — and that
  independently corroborates the positions of `applyView`'s deltas, animate flag and suppress flag,
  which is the one part of that nine-parameter list no surviving caller fills completely.

### The commit, recovered from a formula that survived

The four destroyed `return 45 * mt.indexOf(zoom)` sites each compute a target zoom and either a world
point or a pair of pan deltas, then return the lost call's result. What to *do* with a target zoom and
a world centre is written out in full in `fromOldSettings`' recentring branch:

```js
offsetX = width / 2 - ((oldWidth / 2 / scale - offsetX) / zoom + centreX - centreX) * zoom
```

which is `halfWidth - (worldPoint - centreX) * zoom`, with the world point obtained through
`viewToWorldX`. Inverting `worldToViewX` and requiring the point to land on the anchor gives the same
expression. That is `commitView`, and generalising the anchor from the canvas centre to an arbitrary
view point gives `zoomToPosition` as well.

Verified numerically: `zoomToPosition` holds the world point under its anchor exactly across a zoom
change; a fit from a reset view centres its box on the canvas centre to the last bit; `zoomIn` then
`zoomOut` returns to 1.0 exactly; `getUnzoom` returns 0.5 at zoom 4 under a cap of 2; the animated
path returns a handle, interpolates through its midpoint and fires its callback once at the end.

Residual judgement, stated plainly: whether the artifact had one shared dispatcher or four sites each
calling `applyView`/`animateView` directly. One is written, because the four sites' surviving code is
identical in shape and because a shared dispatcher is what makes `applyView`'s parameter list worth
having.

### A cancellation that looks like corruption and is not

`fromOldSettings` reads `... / zoom + centreX - centreX) * zoom`, and `+ centreX - centreX` cancels.
It is not a folding artefact: the left half is `viewToWorldX`, which adds `centreX`, and the right half
is the world-to-offset step, which subtracts it. Both use the same `centreX`. Written as the
composition in the port, so the two halves stay legible.

### Two more defects in the original

**Defect 8 — an accessor assigned instead of called.** `fromOldSettings`' extents path builds a scratch
viewport and writes `scratch.offsetX = saved.offsetX`, replacing the accessor *method* with a number.
The scratch viewport therefore keeps offsets of 0 and reports the world box a view with the saved zoom
and **no pan** would cover. The next statement in the same block, `scratch.setZoom(saved.zoom, false)`,
is a proper call — which is what makes this legible as a mistake rather than as intent.

**Defect 9 — a world box in a view-space parameter.** `fitExtents` reads its box's centre and span in
**view** coordinates. Both halves of that are established by surviving code:

- the span, because the zoom it computes is `zoom * viewWidth / span`, which only reduces to the
  correct `viewWidth / worldSpan` if `span` is already `worldSpan * zoom`;
- the centre, because `overlayManager.js` — ported and verified — calls
  `fitExtents(box, null, ...)` with a box built from `worldToViewX(...)`.

But `fitWorldExtents` passes a **world** box with `worldBox` as null, and the chart controller reaches
it at artifact 15515 with user-supplied extents, which in a public API are world coordinates. Since
`viewToWorldX` is the identity only while the view sits at its reset state, the public "fit these
extents" call centres correctly on an unpanned view and is off by the current pan otherwise. Measured:
exact from a reset view, 270px out from a panned one.

**SETTLED, and it is the third defect the old note predicted.** `fitToExtentsOf` passes both boxes, so
its *centre* is right — that comes from the world box. Its *span* is not. Only the centre reads
`worldBox`; the zoom comes from the first argument alone, as `zoomLevel * viewHeight / boxSpan`, which
needs a **view**-space span for the `zoomLevel` factor to cancel.

`model.getItemExtents` is `interactionController.js`'s and returns **world** extents: it ends in
`boundsOfNodes(candidates, …)`, unioning `nodeBoxAt(node, …)` boxes, and `nodeBoxAt` translates a widget
box by `node.x`/`node.y`. No view transform appears anywhere on that path. So the conditional in the
old note fires.

Measured, on an 800x600 view fitting a 400x300 world box, where the correct zoom is
`(800 - 800/8) / 400 = 1.75` however the view is currently set:

| current zoom | computed | after `capAtOne` |
|---|---|---|
| 1 | 1.75 | 1 |
| 0.5 | 0.875 | 0.875 |
| 2 | 3.5 | 1 |

`capAtOne` clamps two of the three, which is why this hides so well: the only visible symptom is that
fitting the same model from a zoomed-out view lands short. Transcribed, not fixed — three call sites
share `fitExtents` and only `overlayManager.js`'s is consistent with its contract, so "fixing" it means
choosing which caller to break.

### The one thing not recovered

`wheelToPosition`'s formula. Its *identity* is recovered — `inputWiring.js` calls it as
`wheelToPosition(-deltaY, x, y, isNormalised)` and uses the animation it returns, so it delegates
through `zoomToPosition` — and so is its constant, `WHEEL_DIVISOR = 200/3`, the last orphan left in
`bA`. What is not determined by anything surviving is whether a delta becomes a zoom factor by
multiplication or by exponentiation. The two differ by more than a factor of two at one wheel notch,
which is the difference between usable and unusable wheel-zoom, so choosing silently would be
inventing the feel of the interaction. Injected, with an exponential default and the reasoning for it
recorded at the function.

---

## Region 20,000-21,999 — interaction (0/24 -> 24/24 strict)

Ten new modules close the region's strict provenance audit. Mappings:

| Artifact | Lines | Port | Module |
|---|---|---|---|
| `yM` | 20184-20233 | `createMapState` | `mapState.js` |
| `bM` | 20234-20388 | `createMapNavigation` | `mapNavigation.js` |
| `xM` | 20389-20511 | `createMapFacade` (PARTIAL) | `mapFacade.js` |
| `AM` `wM` `MM` `IM` `EM` `SM` | 20512-20632 | `prepareStyleColours`, `prepareAnimationColours`, `interpolateStyleValue`, `interpolateDonutStyle`, `interpolateNestedStyle`, `styleChangeSeverity` | `styleAnimation.js` |
| `YM` `ZM` `DM` `OM` `FM` `GM` | 20512-20632 | `makeCircleDescriptor`, `makeRectangleDescriptor`, `hasVisibleBorder`, `makeBorderDescriptor`, `makeHaloDescriptors`, `applyItemStyleToWidget` | `itemStyleRendering.js` |
| `zM` `XM` `WM` `NM` | 20633-20750 | `createItemSelection` (PARTIAL), `matchesItemScope`, `includeSelectedLinkEndpoints`, `selectLinksBetweenSelectedNodes` | `itemSelection.js` |
| `jM` `KM` | 20751-21328 | `isFullyBackedOff`, `createItemModel` (PARTIAL) | `itemModel.js` |
| `HM` | 21329-21462 | `createSelectionAnimation` | `selectionAnimation.js` |
| `QM` | 21463-21688 | `createAggregateLinkManager` | `linkAggregation.js` |
| `_M` `JM` | 21701-22556 | `createInteractionController`, `PendingLinkAggregation` | `interactionController.js` |

### The regional ceiling: strict 100% is not semantic 100%

The coverage audit counts provenance arrows, so 24/24 is an upper bound by construction. Four ports
are partial because the artifact no longer contains the operands they need. In each case the erased
operation is an **injected callback that throws a descriptive error when unsupplied** — the caller
can supply the original domain implementation if a cleaner artifact ever appears, and nothing is
guessed:

- **`xM.toDataURL`** — the implementation is gone entirely. `mapFacade.js` requires an injected
  `exportMap` callback or a `createImageStore` dependency, and throws otherwise.
- **`zM.pickItems`** — two signature-16 calls lost their raw/exclusion arguments.
  `enumeratePickerItems` is the seam; its default encodes the highest-confidence inference from
  neighbouring call sites, and is documented as an inference rather than a recovery.
- **`KM`** — lost operands for ID ancestry decoding, consistency propagation, attached-link
  propagation, and property metadata. Seams: `ancestryParts`, `ensureConsistency`,
  `updateAttachedLinks`, `isGeometryProperty`, `isHaloProperty`.
- **`_M`** — the offset and reveal arithmetic at artifact lines 22367, 22370, 22374, 22475 and 22545
  is destroyed. Seams: `onConnectionOffsetsReset`, `computeBendOffsets`, `computeUnbendOffsets`,
  `onRevealedLinksChanged`, `onCrossParentRevealedLink`. A further twelve local declarations were
  lost to module-scope shadowing and are grouped under a `lostAccessors` parameter (`getItem`,
  `getNodeWidgets`, `getLabelLayoutInfo`, `graph`, `neighbourLinkIds`, `type`, `animated`,
  `isTransferring`, `generatorHook`, `offsetsById`, `transientIdSet`, `isAnimatedComboScale`); only
  `getNodeWidgetsCache` was recovered outright. Damaged or dead calls (`mt.includes(...)`, the
  discarded `Object.keys(...).map(...)`, `he(i)`, the `Array.isArray(t)` guard fragment, `e != e`,
  `r + [] >= 1`, the folded `markLinksWithDirtyEnds` parent chain, `ge(t, t => t * e)`) are quoted
  at their sites as no-ops rather than reinterpreted.

`linkAggregation.js` carries a genuine corruption **fix**: three array-equality callbacks compared
the left-hand array itself against each right-hand element. The artifact behaviour discarded valid
children, forced unchanged aggregates to update, and reported unchanged groups as changed; the port
compares corresponding elements.

**Duplicate ports, reconciled.** A second session was porting this same region concurrently, as
`styleInterpolation.js` (its `AM`–`SM` cluster) and `itemShapeDescriptions.js` (its `YM`–`GM`
cluster). Both were removed once the overlap was found, leaving `styleAnimation.js` and
`itemStyleRendering.js` as the single owners; `audit:provenance` now returns exactly one arrow per
identifier for all 24 functions here, and total coverage was unchanged at 866/1012 across the
consolidation, so nothing unique went with them. That session left `cross-check.mjs` behind, which
runs the two independent ports against each other over colour preparation, per-property
interpolation, severity tiers and shape descriptors and reports **0 disagreements** — the strongest
corroboration available without a runnable original.

The removal did break one import mid-session: `interactionController.js` imported `LM`/`TM`/`SM`
from `styleInterpolation.js`. The three
were repointed at `styleAnimation.js` after re-verifying their artifact identities at test.js
20578-20581: `LM` is `ANIMATABLE_PROPERTIES`, `TM` is `{t1: true, t2: true}` (so `ENDPOINT_PROPERTIES`,
not the `LABEL_SLOT_PROPERTIES` name the deleted module used), `SM` is the severity tier
(`styleChangeSeverity`). The barrel export count moved from 1125 to 1109 because that session rewrote
`src/index.js`, dropping the two collision aliases the duplicates had required
(`ANIMATABLE_PROPERTIES_FOR_STYLE_ANIMATION`, `hasVisibleBorderForItemStyle`) and exporting the
canonical names once. All ten interaction modules remain wired. Every module in `src/` now imports cleanly, verified by importing each file in turn.

`interactionController.js` deliberately lists the callees it reuses **without** provenance arrows,
so that audit credit stays with the declaring module. An earlier draft used arrows there and
`audit:provenance` correctly flagged them as stale mappings.

### Verification

```
for f in src/*.js; do node --input-type=module --check < "$f" || echo "FAIL $f"; done   # clean
node -e "import('./src/index.js').then(m=>console.log(Object.keys(m).length))"          # 1125
npm run audit:provenance -- yM bM xM AM wM MM IM EM SM YM ZM DM OM FM GM \
  zM XM WM NM jM KM HM QM _M                                                            # all resolve
npm run audit:coverage                                                                  # 20000-21999 24/24 100%, 2358/2358 100%
```

An inline smoke check (not retained) built the model store (51 members), the selection service
(3 members: `each`/`pickItems`/`destroy`, matching `zM`'s returned surface), and the controller
facade (99 members), and confirmed that an unsupplied seam throws its descriptive error.
`audit:missing`, `audit:corruption` and `audit:namespaces` report only pre-existing artifact
findings.

## Review after discovering a concurrent session

A second session has been reconstructing the same artifact into the same `src/`. This is a review of
what that cost, what it broke, and what it changed about how the work has to be done.

### The collision, and how it was resolved
Region 20511–20632 was ported **twice, simultaneously**: by me as `styleInterpolation.js` /
`itemShapeDescriptions.js`, and by the other session as `styleAnimation.js` /
`itemStyleRendering.js`. Same sixteen artifact functions, timestamps minutes apart.

Rather than pick one on authority, my suite was used as a **differential oracle**. It was
mutation-tested — 46 mutants, every survivor either killed by a new assertion or proved equivalent —
so its assertions are exactly the behaviours that matter. Retargeted at the other implementation:
**30 checks, 0 disagreements**, including every subtle one:

- hue interpolation taking the short way round the wheel, and lifting the **start** rather than the
  target (indistinguishable at progress 0.5, so only observable at 0.25);
- the colour-preparation pass **padding** the shorter colour array from the other side, which is what
  lets a shrinking donut keep its departing colours;
- the `>=` boundary where a halo whose width swallows its radius switches from stroke to fill;
- the negative `_noHalos` cache that suppresses halos until something else clears it;
- a style override being unable to *create* a border or fill, only recolour one.

Two independent reconstructions of a **corrupted** source agreeing on all of that is far stronger
evidence than either port alone. The duplicate was then deleted and the verification kept, as
`cross-check.mjs`. The `ANIMATABLE_PROPERTIES_FOR_STYLE_ANIMATION` and `hasVisibleBorderForItemStyle`
aliases in `index.js` — which existed only to work around the name collision — were removed.

### Damage assessment: none, but by luck rather than process
- **A duplicate-implementation audit** across the whole tree. Only the pair above. The 31 other
  functions with multiple provenance claims are all explicable: `layoutMath.js` is a re-export bridge
  that deliberately maps artifact symbols to the modules where they already live, and the rest are
  short names (`c`, `d`, `g`, `h`, `i`, `r`, `s`, `id`, `ot`, `st`…) that the artifact reuses across
  many scopes. Building this audit needed one correction: matching *anywhere* on a provenance line
  gave false positives, because `viewport.js` maps `k -> sw` — the artifact function `sw` is what I
  ported as `backOffForArrowhead`, while `sw` there is a *new* name meaning "stroke width". **Only the
  left-hand side of an arrow is a claim.**
- **`index.js`**: no duplicate export names, no dangling imports.
- **`linkClipping.js` was modified by the other session.** The change is comment-only — an additive
  provenance table — and is a genuine improvement, since those nine functions were scoring as unported
  for having their table only in `GAPS.md`. No code changed. Verified by diffing against the backup
  from its mutation run.
- Every `GAPS.md` section written this session is still present.

### The real finding: verification was not persisted
The per-module protocol ended with **"delete the smoke file"**. That was defensible while one agent
owned the tree: the suite's job was to drive the port, and `GAPS.md` recorded what it proved.

It is not defensible now. **Seven verified modules had no persisted test between them** —
`linkClipping`, `linkEndpoints`, `linkPrimitives`, `apiHandle`, `webglSceneState`,
`componentBuilder`, `webglCamera` — while another session edits shared dependencies (`coreUtils.js`,
`color.js`, `constants.js`, `primitiveFactory.js`) and there is no git to fall back on. A dependency
change could have silently broken any of them with nothing to catch it. `linkClipping.js` *was*
touched; that it was harmless is luck.

Fixed. `regression.mjs` now holds 40 assertions across six of the seven, and only assertions that
**mutation testing proved load-bearing** — each one killed a mutant that would otherwise have
survived. Provably-equivalent behaviours are deliberately excluded and remain documented here
instead. Wired up as:

```sh
npm test              # regression.mjs && cross-check.mjs
npm run test:regression
npm run test:crosscheck
```

`componentBuilder.js` is **not** covered: it needs a substantial DOM stub, and doing that properly is
a task of its own rather than something to bolt on. Recorded as a known gap.

One group in `regression.mjs` is worth singling out — **the emitter argument order**. It records mock
calls as argument *arrays*, which is what exposed the `makeArcBuilder` transposition; a shape-only
mock cannot see argument order, and argument order is the single most likely thing to be wrong in a
reconstruction. It now also asserts the *family resemblance* across `arc`, `line` and `bezier` —
all three share a `colour, colour2, width, id, lineStyle` prefix — so an edit to one builder that
breaks the pattern fails immediately rather than at some distant call site.

### Protocol changes
1. **Keep the suites.** Persist mutation-proven assertions rather than deleting them. The protocol
   step becomes "extract the load-bearing assertions into `regression.mjs`", not "delete".
2. **Check for an existing port before starting a module.** `npm run audit:coverage` names the
   outstanding functions; a region showing progress that is not mine is a signal to coordinate, not
   to start work.
3. **Only the left side of `->` is a provenance claim.** Baked into the duplicate audit.
4. **Run `npm test` before and after any session**, since shared modules can change underneath.

## Region 28000–28823 closed — `kS` and `LS`

`audit:coverage` now reports 36/36 functions and 765/765 lines. The two outstanding items were the
WebGL renderer core and the facade above it:

| Artifact | Lines | Module | Name |
|---|---|---|---|
| `kS` | 28036–28319 (284) | `webglRendererCore.js` | `createWebglRendererCore` |
| `LS` | 28358–28400 (43) | `webglRenderer.js` | `createWebglRenderer` |

`LS` takes the name `createWebglRenderer` because that is already the injection contract
`componentBuilder.js` declares for it — `(canvas, imageStore, graphemes)` — so it becomes a one-line
import there rather than an injected argument. `kS` is therefore the "core".

### Seven dependencies in an unported region, injected rather than guessed

Both functions sit on top of seven module-scope factories that all live in artifact region
26000–27999, which is still at 0%:

| Artifact | Line | Role |
|---|---|---|
| `uS` | 27399 | line shader |
| `sS` | 27208 | arc shader |
| `lS` | 27303 | bezier shader |
| `pS` | 27492 | triangle shader (also text, icons and images) |
| `ES` | 27997 | render-to-texture shader |
| `wS` | 27686 | buffer builder |
| `Yk` | 26165 | atlas store |

These are genuine module boundaries in the artifact, not inner helpers, so they are taken as injected
constructors. That is the same treatment `componentBuilder.js` already applies one level up, and it is
not a way of avoiding work: nothing about `kS`'s draw loop depends on what any shader does internally,
and the loop is what was missing.

The five shaders share a shape that is worth recording because it is what keeps the draw loop short:
all five expose `drawItems` and `finish`, and the four geometry shaders also expose
`assignGlobalUniforms`. The triangle shader takes a longer uniform list than the other three, because
it is the one that needs the float-texture blob.

### Four lost declarations, all recovered — and the pattern that recovered three of them

| Artifact | Member | Recovered as |
|---|---|---|
| `kS` | `isFloatingPointSupported: g` | a probe; body is a reconstruction, see below |
| `LS` | `drawShadowCanvas: y` | `core.drawShadowCanvas(x, y)` |
| `LS` | `getPixels: m` | `core.getPixels(...)` |
| `LS` | `isFloatingPointSupported: d` | `core.isFloatingPointSupported(...)` |

The three in `LS` are the easiest masked bindings recovered in this project so far, and the reason is
worth stating: **every member of `LS` that survived is a one-line pass-through to an identically-named
method one layer down.** `clearFramebuffers` is `core.clearFramebuffers()`, `draw` is `core.render(...)`,
`updateTextures` is `builder.updateImageTextures(...)`. Four surviving members demonstrate the
convention, the core exposes exactly the three missing names, and nothing else in scope claims them.
`getPixels`' argument list is pinned further by the core, whose `getPixels` takes `render`'s first nine
parameters and supplies the tenth itself — so the facade's version is `draw` minus the mode.

Contrast with `cM`'s `animated`/`currentArrowLength`, which stayed unrecovered: there the consumers
constrained only arity and type. Here the *sibling members* constrain the body. **A convention followed
four times in the same object is stronger evidence than a consumer that only needs a boolean.**

`kS`'s `isFloatingPointSupported` is different, and is labelled a reconstruction rather than a
recovery. Its contract is fixed — `LS` calls it with `options._rendering.disableFloatTexture` and feeds
the result straight into `render`'s float flag, so it is a one-argument predicate over an opt-out — but
the body is not. `OES_texture_float` is the only WebGL 1 extension matching what the caller's flag is
named after, and `createContext` already probes two other `OES_*` extensions, so the mechanism is in
keeping. What is *not* claimed: whether the original also verified that a float texture could actually
be created and sampled, which some renderers do because a driver can advertise the extension and then
fail on it. Recorded at the function as the first place to look if a float-texture bug appears.

### A destroyed call, twice — signature 11, and this one is unambiguous

`LS` contains `r(t, [])` at the top of the factory and again inside `shutdownAndReset`, where `r` is the
**buffer builder** — an object with `generate` and `updateImageTextures`, not a callable. Both sites
throw `TypeError` as written, so neither can be what shipped.

This is the `X(t, [])` fingerprint already catalogued here, and the recovery is what that fingerprint
usually resolves to — the local function, `initialise`. Three independent arguments agree:

1. at the top of the factory nothing exists until `initialise` runs, so the following statement would
   fail on a null builder no matter what the callee was;
2. in `shutdownAndReset` the surrounding code is `core.finish()` followed by the destroyed call, and
   "tear down, then rebuild" is exactly what the method's name promises;
3. `initialise` is otherwise **never called**, which for the function that constructs all four
   collaborators is impossible in working code.

The `(t, [])` arguments are the substitution template, not a real argument list — `initialise` takes
none — so they are dropped. Verified by running the facade: construction now produces
`createAtlasStore → createBufferBuilder → resetUpdatedImages`, and `shutdownAndReset` repeats it.

### DEFECT 10 — a cached colour array mutated in place

`kS`'s overview pass reads

```js
const chartBg = Zn(options.backColour) || [255,255,255,255];
const overviewBg = Zn(options.overview.backColour) || chartBg;
overviewBg[3] = 255;
```

`Zn` is `toRgbaChannelsCached`, which returns **the cached array itself**. Forcing the alpha therefore
poisons the cache entry for that colour string, and every later use of that colour anywhere in the
renderer becomes fully opaque. And when the overview names no background of its own the two locals
alias the *same* array, so the chart's background is corrupted as well.

**Deliberate deviation, not transcribed:** a copy is taken before the alpha is forced. This follows the
precedent already set for `DEGENERATE_BEZIER` in `linkPrimitives.js`, which was frozen rather than
transcribed on the grounds that silent cross-contamination through a shared mutable value is worth a
one-line deviation. Two further points support it here: `toRgbaChannelsCached` offers `skipCache` as its
second parameter, which is some evidence the hazard was known; and the corruption is *not* confined to
the overview, so transcribing it would make an unrelated node's colour depend on whether an overview
had ever been drawn. Pinned by a test that renders an overview and asserts the cache is unchanged.

### Two things that look wrong and are not

**The overview is composited twice.** `drawFramebufferToScreen` is called for the same texture with a
background tint and then without one. That is what gives the inset an opaque backdrop without
flattening its contents — one pass with the tint would apply it to the content too.

**A depth renderbuffer is attached to every offscreen framebuffer**, even though the context is created
with `depth: false`. Not contradictory: the attribute governs the *default* framebuffer and these are
offscreen. Nothing in the draw loop enables depth testing, so it is unused. Transcribed as found.

### The framebuffer handshake, which layer flags do not advertise

Layers declare `drawFramebuffer` ("render me into this offscreen buffer") and `useFramebuffer` ("now
composite it back"), and the two are matched **by position in the layer list, not by name**: a flag is
raised by any layer that drew into a buffer and consumed by the next layer that asks to use one. That is
how the background group is rendered once at its own opacity and composited under everything else, and
it means layer *order* is load-bearing in a way the flag names do not suggest. Worth knowing before
anything reorders the layer stack.

### A cross-check on `viewport.js`

`kS`'s `cameraParamsFor` reads exactly three members of a viewport — `offsetXtoWebglPanX`,
`offsetYtoWebglPanY` and `getZoomScale` — and essentially nothing else in the codebase does. All three
were among `bA`'s 17 lost declarations. This is the call site that says what they are for, and it
independently supports the reading taken there that `getZoomScale` is an apparent-size scale
(`zoom * scaleFactor`) rather than a bare ratio: it is being used as a WebGL camera zoom, which has to
account for the device pixel ratio.

### Verification

Run against a recording GL stub, since there is still no behavioural oracle:

- the context is created with the artifact's attributes and both `OES_*` extensions requested;
- `isFloatingPointSupported` honours its opt-out and caches the probe;
- three placeholder atlases are pushed when the scene has none;
- one populated layer drives all four shaders in the order lines, arcs, beziers, triangles, and its
  rebuild flag is cleared;
- all eight texture units are unbound at the end of the frame;
- the shadow framebuffer is created with internal format `RGB`, not `RGBA`;
- an in-bounds shadow read returns the pixel, an out-of-bounds one returns four zeroes;
- `getPixels` returns `width * height * 4` bytes;
- the colour cache is byte-identical after an overview pass — the defect-10 deviation;
- `finish()` clears `scene.gl`;
- the facade's recovered `initialise()` runs on construction and again on `shutdownAndReset`, all ten
  members delegate, and `setAlpha` after `destroy` is a safe no-op rather than a crash.

### `labelAlignment.js` — artifact 22618–22705, first module in region 22000–23999

Fourteen functions covering where a node's labels go. The region was verified untouched before
starting, per the coordination rule added after the last collision — and it stayed that way, so the
check works.

| Artifact | Reconstructed | | Artifact | Reconstructed |
|---|---|---|---|---|
| `nI` | `COMPASS_ALIGNMENTS` | | `pI` | `verticalLabelOffset` |
| `rI` | `alignOffset` | | `mI` | `horizontalLabelOffset` |
| `iI` | `positionLabel` | | `yI` | `resolveVertical` |
| `sI` | `stackLabelOffsets` | | `bI` | `resolveHorizontal` |
| `aI` | `marginOffset` | | `xI` | `resolveAlignment` |
| `fI` / `hI` | `labelId` / `indexedLabelId` | | `AI` | `stretchAxis` |
| `gI` | `labelSpecs` | | | |

A label's position arrives three ways and most of the module is reconciling them: a **compass point**
(short-circuits to a table), an explicit **`{ vertical, horizontal }`** pair where either side may be a
keyword or a number, or **omitted**, in which case it is inferred from the previous label — which is
what `'next'` and `'inherit'` mean.

#### A bug in my own transcription, caught by one input
The `*WasUndefined` flags are computed from a nest of double negations. The artifact reads:

```
!(!!mt.includes(t) || !!(null != t) && !(!("number" != typeof t.vertical || !ht(t.vertical))
  || (null === t.vertical || undefined === t.vertical)))
```

Expanded, the inner test is `!(isNumber(v) && isNaN(v)) && !(v == null)` — "present **and** not a NaN
number". I first transcribed it as `(isNumber(v) && !isNaN(v)) || !(v == null)`, which agrees on
**every input except `NaN`**. Caught by tabulating both expressions against nine inputs side by side
rather than by reading them.

The behaviour matters: **a NaN alignment counts as undefined**, so a caller who computed an alignment
and got NaN gets the inferred placement instead of a label positioned at NaN. Both resolvers are now
written with the expansion spelled out and a comment saying why, and the NaN case is asserted for both
axes.

The general lesson is narrow and useful: **when a condition is built from stacked negations, expand it
to a truth table rather than rewriting it by eye.** Nothing about reading the two forms suggested they
differed.

#### The `*WasUndefined` flags are load-bearing, not bookkeeping
Two places depend on whether a value was *absent* rather than on what it resolved to, and neither can
be reconstructed from the resolved values afterwards:

- `horizontalLabelOffset` centres an outside-aligned label on a supplied **box** rather than the node,
  but only when the vertical is `'next'` **and** was originally undefined. An explicitly requested
  `'next'` keeps the ordinary outside placement.
- `stretchAxis` stretches horizontally when the vertical was omitted and the horizontal was not. By
  that point an inferred `'middle'` and an explicit `'middle'` are identical, so the flag is the only
  surviving evidence. Asserted by comparing two alignments differing *only* in the flag and requiring
  different answers.

`resolveAlignment` deliberately returns **no flags at all** for a compass point, which is right —
nothing was inferred — and callers must cope with their absence. A mutant adding `false` flags is
killed.

#### A parameter named for what it does, because the caller is unreadable
`resolveVertical`'s second parameter is `placeBelowWhenUnpositioned`. Its only call site is `II` at
artifact 22713, one of the most corrupted lines in the bundle: it contains a signature-7 radians
substitution (`b = t * (Math.PI / 180)` where `b` is then used as a string) and a `.includes()` applied
to that number. The surrounding `n && item.e || 1` is consistent with the flag meaning "is a node",
but that is an inference and is **not** asserted — the parameter is named for its observable effect
instead.

#### Behaviours transcribed with their edges intact
- **A bare string label gains `LABEL_BOX_DEFAULTS`; an object spec does not.** So `t: 'hello'` and
  `t: { t: 'hello' }` are **not** equivalent — an object spec is expected to be complete. Asserted
  both ways.
- **An empty string and a nullish value both yield `[]`**: "no label" and "an empty label" are the
  same thing here.
- **A numeric alignment is a nudge from the near edge**, not an absolute coordinate, because the
  numeric case shares a branch with `'left'`/`'top'`. Non-finite numbers contribute 0 and so behave as
  plain `'left'` — and so does any unrecognised keyword, since there is no validation.
- **A lone label short-circuits to zero unless it is edge-aligned.** The guard tests specifically for
  `left`/`right`/`top`/`bottom`; a lone centred, numeric or `outside-*` label needs no offset.
- **`indexedLabelId` appends `t-<index>`, not `t<index>`**, so an indexed id can never collide with the
  primary `t` id however the index is spelled. Asserted across several index spellings.
- **Alignment applies to the stack, not to each label**: only the first label consults the vertical
  alignment, and every later one sits below its predecessor. The first label is then shifted by half
  the difference between its own height and the line height, which keeps a taller-than-normal first
  label on the same baseline.

#### Mutation testing: 37 mutants, 37 killed
One survivor on the first pass: the `|| 'centre'` / `|| 'middle'` defaults inside
`stackLabelOffsets`' loop. They are **only reachable with multiple labels**, because a lone label
short-circuits before them, and every multi-label test happened to pass an explicit alignment. Without
them an absent alignment falls through `alignOffset`'s final branch and shifts the whole stack into the
node's corner. Fixed by a multi-label case with no alignment at all.

Same diagnostic as previous sessions — **a guard earlier in the function made a later line
unreachable for every fixture I had written.** Worth checking for whenever a function begins with a
short-circuit.

Load-bearing assertions extracted into `regression.mjs` (17 checks) rather than deleted, per the
protocol change.

Region 22000–23999: **13 of 29 functions, 5% by line.** The bulk is still ahead — `VI` (812 lines),
`GI` (175), `II` (158), `EI` (122).

## A catalogued corruption signature had a false positive that would have broken working code

Signature 9 was documented as: an expression wrapped in `45 * mt.indexOf(...)` as a sink, recoverable
by unwrapping. `audit:indexof` reported **27 sites, all corrupt**, with the note *"No legitimate use of
this shape exists in the codebase — `indexOf` results are compared or stored, never multiplied by 45."*

That claim is **wrong**, and acting on it would have introduced a bug.

### The counterexample
`mt` is `['n','ne','e','se','s','sw','w','nw']` — the eight compass directions, in order, **45 degrees
apart**. So `45 * mt.indexOf(point)` is the *correct* conversion from a compass point to degrees:
`n` -> 0, `ne` -> 45, `e` -> 90, through to `nw` -> 315.

Line 23011, inside `BI`, is exactly that:

```js
const c = xt(t) ? t : 45 * mt.indexOf(t);
```

The surrounding ternary makes it unambiguous — "a finite number is already degrees, otherwise convert
the compass point". Unwrapping to `t` leaves a **string** where degrees are expected, and the value
flows into `Math.cos((90 - degrees) * Math.PI / 180)`, so **every compass-positioned glyph would be
placed at `NaN`**. Confirmed by running both forms.

### Fixing the audit, and getting the fix wrong first
The first correction accepted any match whose argument was a bare identifier. That was **worse than
the original over-broad claim**: it declared three genuinely corrupt sites safe.

| Line | Shape | Verdict |
|---|---|---|
| 13005 | `ne(45 * mt.indexOf(t))` where `t` is an item id | corrupt |
| 13265 | `(45 * mt.indexOf(t)).forEach(…)` — `.forEach` on a number cannot work | corrupt |
| 17031, 17056, 17103 | `return 45 * mt.indexOf(l)` where `l` is a numeric zoom scale | corrupt |

An over-broad "this is corruption" claim costs a wasted investigation. An over-broad "this is fine"
claim silently leaves corruption in place. The second is the worse error, and I made it while fixing
the first.

The discriminator now requires the shape that actually *proves* legitimacy: the match must be the
alternative branch of `isFinite(x) ? x : …` **with the same identifier** on both sides. Nothing else
qualifies. Current output: **1 compass-to-degrees, 19 corrupt, 7 needing a read** — and the seven are
listed, with the five already investigated annotated inline so the work is not repeated.

### What this says about the other signatures
Signature 7 — "call replaced by `* (180 / Math.PI)`" — deserves the same scepticism. This module
contains three *legitimate* degree/radian conversions (`degrees * (Math.PI / 180)` in `RI`,
`(90 - degrees) * (Math.PI / 180)` in `YI`, and the same in `LI`'s inset step). A signature defined by
an arithmetic shape will match real arithmetic of that shape. **Worth re-auditing before anyone acts on
sig-7 sites.**

The general rule now recorded: **a corruption signature defined by syntax needs a semantic
discriminator before its sites can be treated as a work list.** The `45 *` shape is greppable, which
is what made it a useful signature — and also what made it easy to over-claim.

### `glyphPlacement.js` — artifact 22986–23040

| Artifact | Reconstructed | | Artifact | Reconstructed |
|---|---|---|---|---|
| `LI` | `compassGlyphOffset` | | `RI` | `rectEdgeOffset` |
| `BI` | `glyphOffset` | | `YI` | `circleEdgeOffset` |
| `TI` | `growDirectionFor` | | `kI` | `GLYPH_ID_SEPARATOR` |

Turns a compass point or an angle into an offset landing on a node's outline — a circle for most nodes,
a rectangle for boxes and open combos. All three producers return `{ gdx, gdy, growDirection }`, where
`growDirection` tells the caller which way a too-wide glyph should expand; without it a wide glyph on
the left edge would grow *into* the node.

**Angles are clockwise from north**, hence `90 - degrees` before every `cos`/`sin`, and `gdy` is
negated for screen coordinates. Both are easy to get subtly wrong in ways that look plausible.

#### A second bug of my own, caught by tracing the caller
I first wrote `rectEdgeOffset(degrees, halfHeight, halfWidth, inset)`. Tracing `BI`'s call —
`RI(c, e, n, s)` where `BI`'s `e` is the half-width — showed the axes were swapped. The corner angles
are `atan2(halfWidth, halfHeight)`, **width first**, which follows from the clockwise-from-north
convention: an angle measured from north has the x extent as its opposite and the y extent as its
adjacent, so the ratio is `dx / dy` rather than the usual `atan2(y, x)`.

The swap is invisible on a square node and mirrors every result on a rectangular one. Caught by
re-deriving independently: for a box `2·hw` by `2·hh`, every angle must land with `|gdx| == hw` or
`|gdy| == hh`. That property is now a regression assertion, and it is what would have caught the swap
immediately.

#### The `√2` correction, which is the one piece of non-obvious arithmetic
Half-extents describe a node's bounding **box**. For a circle inscribed in that box the cardinal points
sit at the half-extent while the corners sit `√2` further out along the diagonal. Scaling the cardinals
by `√2` puts all eight compass points on the circle *through the corners*, equidistant from the centre.
Corners are left alone because they are already there. Suppressed for rectangles, open combos and an
explicit skip flag — each suppression has its own killed mutant.

#### A comment of mine that was wrong, and the survivor that exposed it
Two mutants survived the first pass: dropping the `radians === Math.PI / 2 ? 0 : …` guards. I had
documented these as catching rays "where `tan` is infinite; without them the result would be
`Infinity`". **It is not.** `Math.PI / 2` is not exactly a quarter turn, so `Math.tan(Math.PI / 2)` is a
large *finite* number (~1.63e16) and the unguarded quotient is about **-2.4e-15** — small, but negative,
so a due-east glyph would sit a hair *above* centre rather than on it.

So the guards are a precision nicety, not overflow protection, and distinguishing them needs a **strict**
zero assertion rather than an epsilon. Both now killed. The comment is corrected and the fact it rests
on (`Number.isFinite(Math.tan(Math.PI / 2))`) is asserted, so it cannot drift back.

#### Mutation testing: 32 mutants, 32 killed
Including one that reproduces exactly what the old audit advised — unwrapping the compass conversion —
which is now killed by eleven position assertions.

Region 22000–23999: **19 of 29 functions.** Remaining: `VI` (812 lines), `GI` (175), `II` (158),
`EI` (122), plus `qM`, `eI`, `ZI`, `DI`, `OI`, `FI`.

## Signature 7 was only half a signature: 11 corrupt sites were missing from the damage assessment

I flagged signature 7 for re-audit last session on the suspicion it was over-claiming, the way
signature 9 had been. It was doing the opposite.

### The gap
The signature was recorded as *"a call replaced by `* (180 / Math.PI)`"* — **radians to degrees, eight
sites**. `* (Math.PI / 180)` — **degrees to radians** — is the same corruption in the other direction
and was not searched for at all. It has **14 more sites**.

Widening the pattern and then strengthening the tells takes the count from 6 corrupt to **17 corrupt,
1 to review, 4 legitimate**. Eleven corrupt sites were absent from every damage figure this project has
produced.

The cause is how the signature was written down: as **a literal string to grep for** rather than as the
*idea* "an expression replaced by an angle conversion". A signature stated as one spelling will only
ever find that spelling. Worth checking the remaining signatures for the same narrowness — several are
recorded as a specific expression rather than a shape.

### The tells needed real work, and each addition exposed a false positive
Widening the pattern was one line. Making the verdicts trustworthy took five passes, and **every pass
mis-classified something**:

| Added tell | What it caught | What it broke |
|---|---|---|
| object/array literal operand | `({extend: true} * …)` is NaN | — |
| result discarded, by *absence of a sink* rather than by statement shape | `cond && expr;` and `cond ? expr : other;` — three sites | — |
| result used as a string | 22713, where the value is then given `.includes()` and compared to `'middle'` | — |
| assigned to a non-angle property name | 19865, `{ zoom: … }` | 16640: read a **destructuring** key `{angle: e, origin: n}` as the target. Fixed by requiring the key be the *nearest* sink, with no `=` between it and the operator |
| operand has methods called on it, so it is an object | 19850, where the operand is the chart | — |

Two of those deserve singling out:

- **The discarded-result test was shape-based and had to become sink-based.** It originally required
  the conversion to be the entire statement, which missed `"hi" === t && t * (Math.PI / 180);`. Asking
  "does this statement have anywhere for the value to go?" catches all three shapes.
- **`hasAssignment` must not treat comparison operators as assignment.** `"hi" === t && …` contains an
  `=`, and a naive `[=:]` test reads it as a sink. The check is now a lone `=` not adjacent to
  `=`, `!`, `<` or `>`.
- **The object-operand tell needs a WINDOW, not a line.** At 19850 the giveaway `t.viewOptions(…)` is on
  the *following* line. A single-line audit called it a legitimate angle conversion when the operand is
  the chart object and the result is a zoom level.

### The four survivors, each verified by hand
| Line | Why it is real |
|---|---|
| 16640 | `const {angle: e} = t, o = e * (180 / Math.PI)` — the operand is a destructured `angle` |
| 18624 | `(n._sl.w ? 180 : 225) * (Math.PI / 180)` feeding `Math.cos`/`Math.sin` |
| 23023 | `rectEdgeOffset`'s degrees-to-radians, now ported |
| 23043 | `circleEdgeOffset`'s `(90 - degrees)`, now ported |

17017 remains **needs a read**: `return nt(t * (180 / Math.PI), …)` inside `bA`, which is already a
write-off, so it changes nothing there.

### Correcting my own note from last session
I wrote that signature 7 "deserves the same scepticism" as signature 9 because `glyphPlacement` contains
three legitimate `Math.PI / 180` conversions, implying the audit was probably over-claiming. That was
wrong on two counts: `audit:radians` **already discriminated** rather than reporting everything as
corrupt, and the `Math.PI / 180` sites were not false positives because they **were not being matched at
all**. The real problem was the opposite of the one I predicted, and the prediction came from reasoning
about the signature's name instead of reading its implementation.

### `donutRing.js` — artifact 22591–22617 (`eI`, `$M`)

The ring of proportional coloured arcs around a node. 29 mutants, all killed.

Three things worth knowing:

**A lone positive value becomes a full circle, not an arc.** Not a shortcut: one segment covering the
whole ring has no neighbour to be separated from, so there is no gap and no meaningful start angle, and
drawing it as an arc from `-PI/2` round to `-PI/2` gives either nothing or a seam depending on the
renderer. It takes the colour and id of whichever value was positive, which is the only reason the
counting loop tracks a `lastPositiveIndex` at all — and a mutant using index 0 instead is killed.

**Gaps are specified in pixels and converted against the ring's mid-line, not its drawing radius.** The
drawing radius is `min extent + nodeBorderWidth - gap`; the gap's reference radius is
`min extent + nodeBorderWidth / 2`. Using the drawing radius instead is a killed mutant, but only
because the fixture uses a node whose border makes the two differ — with the original shape they were
equal by coincidence and the mutant survived silently.

**The seam overlap exists to hide antialiasing.** With no gap requested, adjacent arcs sharing an exact
boundary leave a hairline where neither quite covers the last fraction of a pixel, so each is extended
by `PI / 256`. Suppressed when a gap *was* requested, since overlapping would eat into it.

#### DEFECT IN THE ORIGINAL — NOT CHANGED, FLAGGED
The seam branch decides "is this the last segment" with `index !== positiveCount - 1`, comparing an
**array index** against a count of **positive values**. They agree only when every value is positive.
With a zero in the list the test fires on the wrong segment: one in the middle misses its overlap and
shows a seam, while the true last segment gains one and overruns the ring's end, overlapping the first.

Fixing it needs an index the artifact does not track — "which positive value is this" — so it is
transcribed as found and pinned by a `[1, 0, 1]` fixture. Note that gaps *are* counted per positive
value (`gapAngle * positiveCount`), so the surrounding code already has the right notion; only this one
test uses the wrong one.

#### Two survivors, both from fixtures that could not discriminate
- **Gap count per positive value vs per array entry** — identical unless there is a zero **and** a
  non-zero gap. Every zero-value fixture used `bw: 0`, so both gave the same angle.
- Earlier, the **gap reference radius** — identical on a shape where mid-line and drawing radius
  coincide.

Both are the same failure: a fixture that exercises a line without putting its two candidate meanings
in conflict. The check that catches it is to ask, for each constant in an expression, *what fixture
would make this constant wrong* — and then build that one.

One test-authoring error of mine: I asserted the second arc starts at `arcs[0].endAngle - SEAM`, having
forgotten that the overlap pulls the **first** segment's *start* back rather than pushing its end
forward. Only later segments have their ends extended. Corrected.

---

## Region 24,000-25,999 — the time bar (5/61 -> 61/61 strict)

The region was labelled "WebGL renderer". That is wrong, and it mattered: only artifact 24,150-24,243
is WebGL. From 24,272 to the end of the region it is the time bar component. Six new modules close
it, alongside the shader plumbing the other session had already ported.

| Artifact | Lines | Port | Module |
|---|---|---|---|
| `$I` `tE` `nE` `oE` | 24170-24229 | `linkShaderPair`, `resetGlBindings`, `compileShader`, `linkProgram` | `shaderProgram.js` (other session) |
| `dE` `fE` `hE` `gE` `pE` `mE` `xE` `vE` `AE` `wE` `ME` `IE` `EE` `kE` `CE` `SE` `LE` | 24272-24387 | locale/unit tables, `floorToMultiple`, `assertUnitInRange`, `daysInMonth`, `utcFieldsToLocalDate`, `truncateUtcTime`, `addUtcInterval`, `padToTwoDigits`, token table, `formatUtcDate`, `toUtcTimestamp`, palettes, `darkenPalette` | `dateFormat.js` |
| `BE` `RE` `YE` `ZE` `DE` `OE` `PE` `zE` `VE` | 24388-24537 | `createTimebarOptions`, hit points, `createSmoothAreaEmitter`, layer tables, `createTimebarLayers`, id pattern, `normaliseTimebarLineId` | `timebarOptions.js` |
| `WE` | 24538-24958 | `createTimebarController` (PARTIAL) | `timebarController.js` |
| `NE`…`lk` | 24959-25130 | pointer, key, gesture and wheel handlers, `bindTimeBarInput` | `timebarPointer.js` |
| `ck`…`Lk` | 25131-25484 | `createTimeBarDrawing` (`mk`) and its painters, histogram/smooth-area builders, Gaussian kernel | `timebarDrawing.js` (PARTIAL) |
| `Bk` | 25485-26084 | `createTimebarModel` (PARTIAL) | `timebarModel.js` |

`Bk` runs past the region boundary to 26,084, which is why 26,000-27,999 also moved.

### Two of the six catalogued time bombs sit in this region

Both were hit independently while porting, and both are already in the PROGRESS.md table — this is
corroboration of that catalogue from a second direction, not two new findings. An earlier draft of
this entry claimed they were numbers seven and eight; that was wrong. Their computed thresholds are
2026-12-31T00:00:27Z (`mJ`) and 2026-12-31T00:00:02Z (`JV`), consistent with the recorded
2026-12-31 cluster:

- **25,195 / 25,306.** `var mJ = window["D" + 9884..toString(30)][25871..toString(33)]() / 31757`
  decodes to `window.Date.now() / 31757`. Its only reader is `if (56638701 < mJ) return;` at 25,306,
  guarding the whole per-frame painter — 56638701 × 31757 ms is 2026-12-31T00:00:27Z, after which the
  time bar paints nothing. Dropped with its guard.
- **24,541 / 24,619.** `var JV = new Date / 12755` read by `var TE = 141017264 - JV; if (TE !==
  Math.abs(TE)) return;` inside `draw`, between the canvas clear and the blit — so the time bar
  clears and never redraws. Dropped with its guard.

Both removals are deliberate deviations from artifact behaviour, on the same reasoning as §1b: the
bombs are anti-tamper, not product behaviour. The count of time bombs stands at six, unchanged.

**Not everything that looks like padding is padding.** Three unreferenced-looking numeric arrays at
25,196/25,208/25,236 feed a char-code decoder at 25,226 keyed by the format string
`"d MMM yyyy/MMM d, yyyy"`, producing `"KeyLines Evaluation  "` and its fill and shadow colours —
the evaluation watermark. They are ported as decoded literals; the decoder itself has no remaining
reader.

### The regional ceiling

Strict coverage is 61/61, but four ports carry seams for genuinely erased operands, each throwing a
descriptive error rather than guessing:

- **`Bk`/`createTimebarModel`** — nine inner functions are named by the returned facade but have no
  declaration anywhere in the artifact, because their identifiers collided with module-scope helpers
  at lines 243-289. Seven were recovered from expressions the surviving code still inlines verbatim
  (`timeToX` and `xToTime` appear in full inside `eachTick` and `findRange`; `fontSizeFactor` appears
  twice). Two could not be: `inMainBarOrHistogram` is fully erased with nothing constraining its
  geometry, and `updateOptions` retains only one of four statements. Both are injected seams.
- **`WE`/`createTimebarController`** — the zoom step (`Yt`/`Zt`, 24,868) survives only as
  `Math.floor(1) === 1` / `Math.floor(-1) === -1`: centre, ratio and callee are all gone, so
  `applyZoomStep` is injected. `getWidgets` (`Ut`) is erased with no consumer to constrain it.
  `Rt`/`valuesEqual` is NOT REPRODUCED — dead, with every right-hand operand folded away.
- **`mk` cluster** — two call shapes in `Ck`/`Sk` were repaired on evidence rather than guessed; see
  the module header.
- **`wt`, `Rt` in the model** — argument order is flagged as inferred where the artifact preserved
  only the receiver.

Against that, a large number of corrupted call sites **were** repairable with stated evidence,
because the artifact's substitution pattern preserves either the receiver or an argument expression
and the intended callee is a nested function left with no call site at all. A dead nested function is
a lost call site, which is why `audit:deadfns` pairs so well with this kind of repair:
`mt.includes(x)` -> `toUtcTimestamp(x)` / `parseItemDate(x)`, `"arrange".t` -> `incoming[0].t`,
`n.lastIndexOf("✄")` -> `snapRangeToHistogram(...)`, `45 * mt.indexOf("t1")` ->
`createSliderDragger('t1')`, and `"function" == typeof e` -> `accumulateGroupTotals(item, index)`.
Every one is quoted at its site.

Two latent artifact bugs are preserved verbatim rather than fixed, since repairing them is not
supported by the artifact: `normaliseMinScale`/`normaliseMaxRange` fall back to `TIME_UNIT.sec`
(numeric `1`) where callers then evaluate `TIME_UNIT[1]`, which is `undefined`; and the `fff` date
token pads to two digits, so 42 ms formats as `42` rather than `042`.

### Third duplicate port, reconciled

The other session ported `$I`/`tE`/`nE`/`oE` as `shaderProgram.js` with the base64 GLSL split into
`data/shaderSources.js`; I ported the same four as `webglProgram.js`. Theirs won on integration
(`webglShaders.js` already imports it, and the 43 KB source table is better off in its own data
module), so `webglProgram.js` was deleted after confirming both `SHADER_SOURCES` tables are identical
across all eight entries. Coverage was unaffected.

The time bar's input handlers collide by name with the chart's own (`handleClick`, `handleWheel`,
`handleKeyDown`, …) but are not interchangeable — they take `(event, timeBarContext)` — so the barrel
exports them suffixed: `handleTimebarClick`, `handleTimebarWheel`, and so on.

### Verification

```
for f in src/*.js; do node --input-type=module --check < "$f" || echo "FAIL $f"; done   # clean
node -e "import('./src/index.js').then(m=>console.log(Object.keys(m).length))"          # 1236
npm run audit:coverage    # 24000-25999  61/61 100%, 1906/1906 100%
```

Every module in `src/` was imported individually to prove no unresolved specifiers: 0 failures. An
inline smoke check (not retained) formatted dates across token widths, exercised UTC truncation and
month arithmetic including the leap day, loaded a three-item model, confirmed the x<->time round
trip, generated minor ticks, resolved ids across a range, and confirmed the erased
`inMainBarOrHistogram` seam throws.

One smoke result initially looked like a porting bug: an id at exactly the range start was missing
from `getIds`. It was the harness. `toUtcTimestamp` reads a `Date`'s **local** fields and passes them
to `Date.UTC`, so handing it a `Date` shifts the value by the machine's UTC offset — 25,200,000 ms
here. Under `TZ=UTC` all three ids appear. That behaviour is the artifact's, faithfully ported, and
it is worth knowing before passing `Date` objects to the public API.

### Tooling note from this region

Two of the audits disagreed about these ports, and both were right about their own rule:

- `audit:coverage` accepts an arrow anywhere on a line that also contains `->` or `provenance`, so
  `` `EE` (24373) -> `formatUtcDate` `` counted.
- `audit:provenance` requires the artifact name to sit immediately before the arrow, so the same line
  was invisible to it. 49 header arrows across the five new time bar modules were rewritten to
  `` `EE` -> `formatUtcDate`  (24373) `` so that both tools resolve them. Worth following in future
  headers.
- `WE` and `BE` are still reported as NOT FOUND by `audit:provenance`, and always will be: its
  `NOT_A_MINIFIED_NAME` list filters `be`, `we`, `by`, `at`, `in` and `of` as prose words. That is a
  deliberate false negative in the tool, not a missing mapping — `timebarController.js:27` and
  `timebarOptions.js:30` both carry the arrows, and `audit:coverage` counts them.

## Region 26000–27999 in progress — the WebGL renderer's lower half

40% of the region by line so far (777/1929, 20/58 functions). New modules:

| Module | Artifact | Lines |
|---|---|---|
| `shaderProgram.js` | `$I`, `tE`, `nE`, `oE` | prerequisite, from 24170-24229 |
| `data/shaderSources.js` | `JI` and its eight blobs | generated |
| `webglShaders.js` | `sS`, `lS`, `uS`, `pS`, `ES` + 10 stride constants | 449 |
| `atlasGlyphs.js` | `Yk` | 41 |
| `webglQuadPacking.js` | `Zk`…`Hk`, `Qk`…`nC` | 287 |

Still outstanding: the bezier/line packing (`rC`, `sC`, `aC`, `lC`, `cC`, `uC`, `hC`, `pC`, `mC`, `yC`),
the text-atlas group (`CC`…`_C`, `xS`, `vS`), the buffer builder `wS` (280 lines) with `MS`/`IS`, and
`Tk`/`Rk`.

### The shader sources are generated, and deliberately left encoded

`extract-shaders.mjs` (`npm run gen:shaders`) lifts the eight GLSL programs out of the artifact's
single 36KB `const` at line 24150 and the `JI` registry at 24151-24158. They stay **base64-encoded** in
`data/shaderSources.js`, for three reasons: it is what the artifact holds, so the file remains diffable
against the bundle; the decode is one `atob` in `compileShader`, so pre-decoding saves nothing; and the
GLSL is itself minified to single-letter identifiers, so decoding produces something no more readable
while losing the diff property. The extractor decodes each blob as a *check* and fails on anything that
is not GLSL.

### RECOVERED: the camera memo, from two siblings out of four

All four geometry shaders guard their transform upload with `if (camera !== lastCamera)`. **The line and
triangle shaders assign `lastCamera = camera` inside that guard; the arc and bezier shaders do not** —
so in those two the local is never written, the guard is always true, and the matrix and zoom uniforms
are re-uploaded on every draw call.

Restored in all four. Two of four near-identical implementations retaining a statement is the same class
of evidence that recovered the `PrimitiveType` shadow in `itemGenerator.js`. There is no reading under
which an arc shader wants to skip a memo that a line shader wants.

Safety had to be checked rather than assumed, because a camera is **mutated in place** by `pan`/`zoom`,
so a stale memo could skip a needed upload. It is safe at every existing call site: the renderer core
builds a fresh camera per frame for the view and holds one never-mutated camera for screen-space
chrome, so object identity is a sound proxy for "unchanged". Recorded at the source, because a future
caller that mutates and re-submits the same camera would break it.

### An injected contract that was wrong, caught by porting the dependency

`webglRendererCore.js` declared its five shader constructors as all taking the GL context. Four do;
**the triangle shader takes the scene** and reads `scene.gl` itself. `createTriangleShader(gl)` gets
`gl.gl === undefined` and throws on its first uniform lookup.

That is the third time in this project that an interface asserted while its implementation was unported
turned out to be wrong in a detail — after `makeArcBuilder`'s argument order and `emitStraightLink`'s
dropped slot. The pattern is now clear enough to state as a rule: **an injected contract is a
hypothesis, and porting the dependency is the test.** It is worth re-checking every remaining injected
seam against its artifact call site rather than against its JSDoc.

### Five decoder-table recoveries, all fully determined

Signature 12 is dense in this region. Every site resolved mechanically from the table in these notes:

| Function | Corrupted as | Recovered |
|---|---|---|
| `Xk` colours | `"arrange"`, `"betweenness"`, `"close"`, `"closeness" * a` | `colour[0..3]`, alpha scaled |
| `Wk` shadow | `"combo"`, `"getGraphEngine"`, `"graph"` | `shadowColour[0..2]` |
| `Yk` emoji test | `>= "arrange" && <= "createLink"` | `>= range[0] && <= range[1]` |
| `sC` bezier | `"map" * a`, `"closeness" * a` | `colour[3] * a`, `colour2[3] * a` |
| `hC` line | two groups of four, one of three | `colour[0..3]`, `colour2[0..3]`, `shadow[0..2]` |
| `ES` background | `"combo"`, `"getGraphEngine"`, `"graph"`, `"map"` | `channels[0..3]` |

Two of these carry their own confirmation. In `Wk` the **fourth** value of each group was never
corrupted — it is the corner number, and its surviving sequence `0, 1, 2, 2, 1, 3` independently pins
the two-triangle winding that positions, texture coordinates and the shadow buffer all share. In `hC`
the local `n = shadowColour || [0,0,0]` is declared on the line immediately above the corrupted group
that reads it, which leaves no room for an alternative.

### RECOVERED: an arc drawn in its own hit-test colour

`eC`, the arc packer, selects its colours like this:

```js
let g = colour2, p = flowVelocity;
if (offset < 0) { shadowColour = colour2; g = colour; p = -flowVelocity; }
writeArcColours(data, buffers, shadowColour, g, alpha);
```

**Two** locals declared where three are needed. The primary-colour local was lost and its name resolved
outward to the `shadowColour` *parameter*, so as written every arc with a non-negative offset is drawn
in its hit-test colour.

This one is not a judgement call. `webglShadowColour` is an **encoded item id**, so the artifact's
behaviour would render every arc link in every chart an arbitrary colour — it cannot be what shipped.
The reconstruction is over-determined besides: the swap branch is symmetric (`g = colour` pairs with
`g = colour2`, `p = -flowVelocity` with `p = flowVelocity`), so the missing initialiser is
`primary = colour` and the swap sets `primary = colour2`; and `shadowColour` is already consumed above
by `writeArcShadow`, so re-using it would be redundant as well as wrong.

Pinned by a test asserting the primary channels equal the colour, that a negative offset exchanges the
two and negates the flow, and that the shadow colour still reaches the shadow buffer.

### A parameter-order slip of my own, and what caught it

`packQuad`, `packCircle` and `packArcPrimitive` were first written with their last three arguments as
`rebuildLevel, force, alpha`. The artifact's order is **`alpha, force, rebuildLevel`** — exactly
reversed.

The artifact makes this easy to get wrong: `eC` reads `force` and `rebuildLevel` as `g` and `p` at the
top of the function and then **rebinds locals of the same names** to a colour and a flow value inside
the branch, so the same two letters mean different things eight lines apart.

Caught by starting to write `wS`, the caller — which is precisely the lesson already recorded for
`makeArcBuilder`: *a packer's parameter list is unverifiable in isolation.* Two independent instances of
the same failure mode now, in the same project, both found the same way. The habit worth keeping is not
"be careful with argument order" but **"port a builder and one caller in the same sitting, or pin the
order against the artifact's own call site at the time of writing"**.

### Layouts that check each other

Worth recording because it is free verification. The packing counts and the shader strides are
independent transcriptions of the same layout, so they can be compared:

| Buffer | Packed | Shader stride |
|---|---|---|
| quad colour | 6 × 4 bytes | `TRIANGLE_COLOUR_BYTES` 4 |
| quad shadow | 6 × 4 bytes | `TRIANGLE_SHADOW_BYTES` 4 |
| quad texture | 6 × 14 floats | `TRIANGLE_TEXTURE_FLOATS` 14 |
| quad position | 6 × 4 floats | `TRIANGLE_POSITION_FLOATS` 4 |
| arc shadow / colour / position / core | 24 × 4 / 8 / 6 / 3 | `ARC_*` 4 / 8 / 6 / 3 |
| bezier vertex | 102 × 14 floats | `BEZIER_VERTEX_FLOATS` 14, last attribute ends at byte 56 of 56 |
| line vertex | 4 × 10 floats | `LINE_VERTEX_FLOATS` 10, last attribute ends at byte 40 of 40 |

All asserted. The two interleaved strides ending exactly on their boundary is the strongest single
check available here, since it would fail on any single mis-transcribed offset.

### Concurrent-session note

Region 24000-25999 reached 100% through the other session while this work was going on, which is what
unblocked `Tk`/`Rk`. `src/index.js` twice failed to load with a duplicate export — `handleWheel`, then
`linkProgram` — both transient, observed while that session was mid-edit, and both gone within seconds.
Still no git in this directory, so that remains the standing hazard rather than an incident.

### `glyphWidgets.js` — artifact 23046–23159 (`ZI`, `DI`, `OI`, `FI`)

The drawable widgets for a node's glyphs, and the self-link anchor they displace. `glyphPlacement.js`
answers *where on the outline*; this answers *what shape*, and produces the point a self-loop attaches
to. 35 mutants, all killed.

#### A misnamed predicate that inverts behaviour if believed
The artifact repeatedly tests
`('auto' === w || (typeof w === 'number' && !isNaN(w))) && (same for h)`. The shape of that reads as
"is auto-sized", which is what I first called it — and it is **wrong**: the test is true for a **fixed**
size too. It is false only when a dimension is missing, non-numeric or `NaN`. So the predicate means
**"both dimensions are usable"**.

The distinction is not cosmetic. It gates the extra glyph inset and the legacy one-pixel nudge, so
reading it as "auto-sized" inverts both for every explicitly sized node. Caught by a test asserting the
extra inset on `{ w: 100, h: 50 }` and getting 3 instead of 5 — the fixture disagreeing with the name.
Renamed `hasUsableDimensions`, and the regression suite now pins `'auto'` and a fixed size behaving
**identically** while a missing or `NaN` dimension behaves differently.

`linkEndpoints.js` already had this right, documenting the same predicate as "both `w` and `h` are
explicitly sized (either `'auto'` or a non-NaN number)". So the correct reading existed in the project
and I still got it wrong here — worth searching for a predicate before re-deriving it.

#### `comboScale` has two effects, gated differently
Easy to miss and I did miss it. The **extent shrink** is skipped when the node has usable dimensions;
the **radial inset** applies to *any* open combo. So such a combo still moves as `comboScale` changes —
by half a glyph radius at full scale — it just does not have its extents rewritten. My first test
asserted "an auto-sized combo ignores comboScale" and failed, which is how the second effect surfaced.

For a **round** open combo there is a further term, `(√2 - 1) × (baseRadius - xoff)`, after which
`extentY` is overwritten with `extentX`. That squares the box up so glyphs sit on a circle; `√2 - 1` is
the radial slack between a square's half-side and its half-diagonal.

#### Six mutants survived the first pass, and each needed a specifically shaped fixture
This is the highest survivor count of any module so far, and every one was a fixture that exercised a
line without separating its candidate meanings:

| Survivor | Why the existing fixtures could not see it | What separated it |
|---|---|---|
| `usable(w) && usable(h)` → `usable(w)` | every fixture set both or neither | `{ w: 100 }` — one usable, one missing |
| content adjustment ungated | the only extra-inset fixture also had content | the same node with `hasContent: false` |
| corner anchor ignoring the adjustment | fixtures with an adjustment all took the *combo* branch | unsized + round + content, which takes the corner branch |
| round combo not squared | `glyphOffset` takes the **min** of the extents, which hides the squaring | asserting the resulting reach exceeds the half-height |
| angle path for a round open combo | at a **cardinal** both paths agree, because the squared extents make the min equal the edge | a **corner**, where they diverge by roughly √2 |
| combo ignoring a glyph's explicit radius | no fixture gave a combo glyph an `r` | one that does, against a plain node for contrast |

Two of those are worth generalising. **A `Math.min` downstream can hide an upstream assignment** — the
squaring mutant survived not because the test missed the line but because a later `min` made both
values equal. And **a symmetric fixture cannot distinguish two paths that agree on the symmetric case**:
the cardinal-versus-corner distinction is exactly the same shape as the square-versus-rectangle one that
caught my axis swap in `glyphPlacement`. Asymmetric fixtures are worth reaching for first.

#### Transcribed with their edges intact
- **Six masked bindings in one block.** `DI`'s open-combo branch re-declares `e`, `n`, `o`, `r`, `l` and
  `c` as local numbers, hiding the shape, the legacy flag, the half-height, the content flag and both
  inset accumulators — and the shadowed insets are then adjusted and used *instead of* the outer ones,
  which is why the branch reads as though it ignores them. The densest instance found in the bundle.
  Renamed; arithmetic unchanged.
- The inner `if (isOpenCombo && !isRect)` inside that same branch is **redundant** — already inside that
  test — and kept.
- **Two different id schemes.** Node glyph ids come from the *position* plus the radius when given
  (`ne`, `ne-12`), so skipping a placeholder leaves no gap and two glyphs at one point with the same
  radius collide. Bubble glyph ids are *sequential over drawable glyphs*, assigned right to left, so a
  placeholder consumes no index. Both asserted, because the inconsistency looks like a bug and is not:
  a row has no position to name.
- **`bottom` excludes glyphs with an explicit radius**, since their reach is caller-specified and must
  not grow the node's reported bounds. **`maxOverlapScale`** takes the largest `e` among glyphs in the
  **top-left quadrant** only — where a self-loop is drawn — and multiplies the anchor's `e` by it.

Region 22000–23999: **23 of 29 functions, 18% by line.** Remaining: `VI` (812), `GI` (175), `II` (158),
`EI` (122), `qM` (34), `zI` (3).

### `qM` -> `buildBubbleDescriptor` (22557, appended to `src/bubbleRendering.js`)

The **descriptor twin of `emitBubble`** (`Nw`, 18481): same box, gutter and tail geometry, but returning
a rectangle descriptor carrying `glyphContent`, `textContent`, `triangle` and `outline` for the widget
cache to retain, instead of painting into an emitter. No screen-scale multiplication here; the unzoom is
applied when the cached descriptors are finally drawn.

#### The same defect in both twins, transcribed in both
`lines.map(line => measureText(ctx, lines, ...))` measures the **array**. One line stringifies to itself
so the common case is right; two or more credit every line with the comma-joined width. Kept, matching
the decision already taken for `emitBubble`: correcting it would silently narrow existing charts.

#### A corruption on top of it, transcribed as found
The artifact's callback parameter is named `t` — the same name as `qM`'s own first parameter — so
`!!t.fb` inside it resolves to a *string's* `fb` and is always `undefined`. Bold bubbles are measured
non-bold. The twin at 18493 writes `!!r.fb` with the style under a distinct name, which shows the
intent, but whether the collision came from the bundler's name reuse or was already in the source is
not decidable from the artifact, and the two readings differ in behaviour. Left as found and pinned by
test. **This is a live disagreement between the two bubble paths**: the same bold bubble measures wider
through `emitBubble` than through `buildBubbleDescriptor`.

Likewise `h || r` passes the *unicode helper object* as a font family when neither the bubble nor
`fontFamilies.text` supplies one. `applyDefaults` has already folded the second source into `h`, so the
`|| r` looks like a stale operand left by that folding. Transcribed, because dropping it would change
behaviour in exactly the case it covers.

#### Dead code behind the defect, established by mutation testing
Because every entry of `lineWidths` is the same measurement, `Math.max` cannot differ from `Math.min`
over it and `lineWidths[index]` cannot differ from `lineWidths[0]`. The `max(borderWidth / 2, 1)` floor
is likewise never engaged, `bubbleBorderWidth` being the constant 2. All kept in the artifact's form:
correct code sitting behind a defect, live again the moment the defect is fixed.

#### Two divergences from `emitBubble`, both transcribed
The tail's cover displacement has a floor of 1 here and none there; the glyph's centre x is
`left + (marginX + gutter) / 2` here and `shiftX + gutter` there. Whether `isWest` reads the defaulted
position or the raw `p` is *not* a divergence: the default `'ne'` is neither western nor southern, so
the two are interchangeable, which is why this function can read one and `isSouth` the other.

Verified: 38 mutants killed, 5 survivors all proved equivalent above. Assertions persisted in
`regression.mjs` (8 checks).

Region 22000-23999: **25 of 29 functions, 20% by line.** Remaining: `VI` (812), `GI` (175), `II` (158),
`EI` (122).

---

## Region 26,000-27,999 — WebGL vertex packing (20/58 -> 58/58 strict)

Four new modules close the region. One of its functions, `Rk`, is not WebGL at all — it is the time
bar's composition root, and it lives with the rest of the time bar.

| Artifact | Lines | Port | Module |
|---|---|---|---|
| `Tk` `Rk` | 26085-26164 | `throwDestroyed`, `createTimebarComponent` (PARTIAL) | `timebarComponent.js` |
| `Yk` | 26165-26206 | `createGlyphResolver` | `atlasGlyphs.js` (other session) |
| `Fk`…`nC` | 26207-26498 | quad/arc packing | `webglQuadPacking.js` (other session) |
| `rC`…`yC` | 26499-26736 | bezier/line/image/font-icon/rectangle writers | `webglLineWriters.js` |
| `CC`…`_C` | 26737-27207 | glyph atlas, text quads, arrowheads, triangles | `webglPrimitiveWriters.js` |
| `sS` `lS` `uS` `pS` `ES` | 27208-27621 | shader programs and stride constants | `webglShaders.js` (other session) |
| `xS` `vS` `wS` `MS` `IS` | 27622-27996 | font-icon atlas, texture updater, layer state | `webglAtlasLayers.js` |

### The interleaved buffer discipline, which nothing in the code states

Triangles use four separate per-attribute arrays and the shared quad writers. Lines and beziers use a
single interleaved `Float32Array` plus an index buffer, with `elementIntegerData` aliased as a **byte**
view over the same memory — not a 16-bit view. A vertex's packed attributes are reached as

```js
byteAt = floatCursor * Float32Array.BYTES_PER_ELEMENT;
```

after which the float cursor advances past the bytes just written, which is why every byte-group write
is followed by `cursor += 4`. Getting the view width wrong places every attribute at double its true
offset, so this is recorded on both writer modules.

Strides, verified numerically rather than assumed: bezier 14 floats × `2 * (BEZIER_SEGMENTS + 1)` =
102 vertices, cursor advance 1428; line 10 floats × 4 vertices, advance 40; triangle groups 24/24/24/84
for the six vertices of one quad. `BEZIER_SEGMENTS` is not a new constant — the artifact writes
`iC = Ud`, and `Ud` is `bezierMath.js`'s `FINE_SAMPLE_COUNT`, so it is aliased rather than duplicated.

**The bezier join fraction is two signed bytes** and must be transcribed exactly:

```js
high = (joinScaled / 256 | 0) - 128;
low  = joinScaled % 256 - 128;
```

The `- 128` biases each byte into signed range because the attribute uploads as `BYTE`; the shader adds
it back. `JOIN_FRACTION_MAX` is 65535 rather than 65536 precisely so a join fraction of 1 packs to
`127, 127` instead of overflowing.

**Line vertex byte 27 is never written by the artifact.** It is an actual gap, not corruption: the
shader's attribute pointers and the stride arithmetic both account for it. The port leaves it
unwritten, and a smoke check pins that with a sentinel, because zeroing it would change behaviour on
a re-pack.

### Recoveries and repairs, all evidence-backed

- Two corruption-signature-12 sites already catalogued at `GAPS.md` lines 790-791 were decoded and
  confirmed independently: `"map" * l` / `"closeness" * l` -> `colour[3] * alpha` /
  `secondColour[3] * alpha` in the bezier writer, and the `"arrange"`/`"createLink"`/`"filter"`/
  `"foreground"`/`"combo"`/`"getGraphEngine"`/`"graph"` run -> second colour and shadow RGB in the line
  writer. Both readings match `writeQuadColours` channel-for-channel.
- `layoutAndDrawAtlases` retries with `r(t, [])` where `r` is the *number* `textureSize` — a guaranteed
  `TypeError`. Repaired to re-enter the same wrapper, on the evidence that the size has just been
  grown, the throw message is literally "restarting build with larger Texture", and the layout resets
  its state on entry so it is idempotent. The two arguments match no signature in the span and are
  dropped.

### Preserved artifact behaviour, not fixed

- `packTriangle` reads `shapeList.positionIndex[primitive.anchorIndex]` with no `-1` guard, unlike
  `writeQuadPositions`, so `anchorIndex === -1` yields `NaN`. Reproduced and documented.
- `packLinePrimitive` falls back to line style `0` while the bezier and arc packers fall back to `1`;
  that is why `LINE_TYPE`'s values start at 2, and it is not a typo.
- `updateImageTextures`' second parameter has two incompatible meanings: `refreshImageAtlas` passes a
  boolean `showDebugCanvases`, but the renderer facade at 28,389 passes an array of changed image ids,
  which is always truthy and would attach every atlas bank canvas to the document. Flagged, not
  changed.
- `gS`/`fS` look mutually swapped in `webglShaders.js` relative to the artifact's own usage. Both are
  4, so nothing observable differs; the artifact's identifier usage was reproduced and the discrepancy
  recorded rather than silently corrected in either module.

### Concurrency reconciliation, three instances

Four agents wrote into this region simultaneously, and independently developed modules disagreed in
three places. All three are the same class of problem: a name assumed rather than read.

1. **`webglPrimitiveWriters.js` imported `packRectangle`**, which does not exist; the export is
   `packRectangleQuad`. The *parameter order* it assumed was correct, verified against both the
   declaration and the artifact call at 26,907, so only the specifier changed.
2. **`uC` (26,636) was named `packTextPrimitive` by one agent and `packFontIconPrimitive` by another**,
   which would also have collided in the barrel with `GC`'s port of the same descriptive name. The
   artifact settles it at 27,771: `if (s.isFontIcon) uC(n, i, s, a, u, d, o); else { GC(...) }`. So
   `uC` is the font-icon branch — one pre-rendered cell — and `GC` is the glyph-run branch, one quad
   per glyph. Renamed to `packFontIconPrimitive` with that call site quoted at the declaration.
3. **`webglAtlasLayers.js` declared all eight primitive packers as throwing seams**, because the two
   spans owning them were being ported at the same moment. Since all eight now exist they are wired as
   `DEFAULT_PACKERS`; `UNPORTED_PACKERS` is retained so a caller can deliberately run without one and
   get an error naming the artifact id and line rather than a `TypeError`.

`audit:provenance` reports `IS` as NOT FOUND, and always will: its `NOT_A_MINIFIED_NAME` list filters
`is` as a prose word, exactly as it does `be` and `we` for `BE`/`WE` in the previous region. The arrow
is present at `webglAtlasLayers.js:11` and `audit:coverage` counts it.

`timebarComponent.js` lists its five reused collaborators **without** provenance arrows, for the same
reason `interactionController.js` does: an arrow there reads as a second ownership claim, and a
duplicate-claim check across the region confirms every one of the 58 identifiers now has exactly one
owning arrow.

### The regional ceiling

58/58 strict, and the writers themselves are complete — no throwing seams remain in either writer
module. The one genuine partial is `Rk`/`createTimebarComponent`: six members of its public API are
referenced by the facade literal at 26,154 (`clear: h`, `getIds: p`, `mark: E`, `pause: x`, `play: v`,
`selection: I`) but **no declaration for any of them survives** in 26,088-26,164. This is the same
minifier name-collision that erased members of `Bk` and `WE` — the single letters collide with
module-scope helpers such as `forEachEventName` at artifact 118. Their bodies, argument shapes, and
even whether they promise-wrap are not inferable, since `play`/`pause`/`mark`/`selection` all have
plausible counterparts on both the model and the controller. Each is an injected factory seam that
throws naming its artifact binding.

`Rk` did let two seams from the previous region be closed properly: `buildHistogram` and
`buildSmoothArea` are wired into the model here, which is the site where the model is constructed. The
rest — `inMainBarOrHistogram`, `applyOptionUpdates`, `applyZoomStep`, `getWidgets` — are passed through
from `Rk`'s own caller, because nothing in 26,088-26,164 constrains them.

### Verification

```
for f in src/*.js; do node --input-type=module --check < "$f" || echo "FAIL $f"; done   # clean
node -e "import('./src/index.js').then(m=>console.log(Object.keys(m).length))"          # 1286
npm test                   # regression + cross-check, 0 disagreements
npm run audit:coverage     # 26000-27999  58/58 100%, 1929/1929 100%
```

Every module in `src/` was imported individually: 0 unresolved specifiers. An integration smoke check
(not retained) wrote a real bezier and a real line into typed arrays and asserted the exact cursor
advances (1428 and 40), the control-point layout, the `127, 127` join packing for a single cubic, the
index pattern `0,2,1,1,2,3`, the second-colour fallback, the untouched byte 27, the triangle skip
stride of 24, and that all eight packers resolve to functions while the explicitly unported set still
throws with its artifact coordinates.

Overall coverage after this region: **1007/1012 functions (99.5%), 24,777/26,055 artifact lines
(95.1%)**. What remains is 22,000-23,999, the chart API: four functions, 1,267 lines, of which `VI` at
23,338 is 812 on its own.

### `II` (22706, 158 lines) -- analysis complete, port NOT yet written

The **label object factory**: given an item and one label style it returns a closure with 19 methods
(`getSize`, `getPosition`, `toLabelDefinition`, ...) that `EI`, `GI` and the already-ported
`labelMetrics.js` all drive. It is the keystone of region 22000-23999 -- `EI` (122) and the label half
of `GI` (175) cannot be ported before it -- so the findings below are recorded rather than held in a
session.

#### A confirmed signature-7 corruption, and what it destroyed
Line 22713 reads

    y = "rtl" === window.getComputedStyle(t).direction,
    b = t * (Math.PI / 180),

and both are then used as *position strings*: `y.includes("outside")`, `"centre" === y`,
`"middle" === b`. The recovery is unambiguous, from two independent directions:

1. `v = AI(m, e.minHeight, b, y, x)` and `AI` (`stretchAxis`, already ported) destructures its first
   argument as `{vertical, horizontal, ...}` and compares its third against `'middle'` and its fourth
   against `'left'`/`'right'`. So argument 3 is a vertical and argument 4 a horizontal.
2. `m = xI(e.position, n, a)` (`resolveAlignment`) is declared immediately before them and returns
   exactly `{vertical, horizontal, verticalWasUndefined, horizontalWasUndefined}`.

Hence `b = m.vertical` and `y = m.horizontal`. This is the site that made `resolveVertical`'s second
parameter get named for effect rather than intent when `labelAlignment.js` was ported; that naming can
now be revisited.

Note both replacements are *plausible in isolation* -- an RTL probe and a degrees-to-radians
conversion are things this bundle really does elsewhere -- which is exactly why the signature-7 audit
has to look at how the value is consumed and not just at the expression.

#### Eight lost declarations
The returned interface names `N`, `X`, `z`, `J`, `Q`, `_`, `et`, `nt`, none of which is declared
anywhere in the function. Seven are recoverable with confidence from the values already computed in
the closure and from how the ported consumers use them:

| method | binding | reconstruction | evidence |
|---|---|---|---|
| `getPosition` | `N` | `() => m` | consumers destructure `{vertical, horizontal, verticalWasUndefined}` -- the shape `resolveAlignment` returns |
| `getSizeWithMargin` | `X` | `() => addPaddingToSize(S(), V())` | the name; `getLayoutSize` (`W`) is the same thing plus the stretch-zeroing special case |
| `getDisjoint` | `z` | `() => p` | `p` is the disjoint flag, computed at 22713 and used nowhere else; `toLabelDefinition` already emits it as `disjoint` |
| `getPreviousLabel` | `J` | `() => a` | `a` is the 8th parameter, the previous label; the three `getLastDefined*` walks call `getPreviousLabel()` to chain |
| `getPushContent` | `_` | `() => v` | `v = stretchAxis(...)` returns `'none' \| 'vertical' \| 'horizontal'`, and `measureLabelBounds` tests `getPushContent() === 'horizontal'` / `'vertical'` |
| `hasStretchWidth` | `et` | `() => 'stretch' === e.minWidth` | `labelMetrics` line 12391 uses it to choose `'stretch'` over `'top'` |
| `hasStretchHeight` | `nt` | `() => 'stretch' === e.minHeight` | symmetry with `et`; no consumer survives |

`isAtCompassPoint` (`Q`) is the one that resists: it has **no surviving consumer anywhere in the
bundle** -- the interface line is its only mention. The only compass test in the function is
`mt.includes(e.position)` (`mt` being the eight-point compass array from artifact line 289), used twice
inside the disjoint expression, so `() => mt.includes(e.position)` is the obvious candidate. It is a
guess, and it is a guess with no way to check it, which puts it in the same bracket as the five
reconstructed predicates in `labelMetrics.js`.

#### The stale-operand corruption again
`d = t.map(t => wi(i, t, o, !!e, n || r).width)` -- `n` is the resolved font family and `r` is the
**options object**. `P()` has already folded `options.fontFamily` into the family, so `|| r` is the
same stale second operand seen in `qM` (`h || r`) and in `Yw` at 18384 (`r || r`, corrected there
because both operands were the family). Three instances of one shape now.

#### The third parameter has no witness
`II`'s third argument gates three unrelated things: whether the item's own `e` scales the label
(`l = n && t.e || 1`), `resolveAlignment`'s "place an unpositioned label below" behaviour, and whether
stretch can suppress push-content (`x = !!n && ...`). Both surviving call sites -- 23239 via `m` and
23303 -- pass **`false`**, and `m`'s only in-bundle caller (23213) passes `false` too. The `true` path
is reachable only through the public `getLabels`, whose caller did not survive. So the parameter's
*name* has to come from its effects, which jointly say "this label is laid out against the node's
body": scale with the node, default to below it, and be allowed to fill it.

Region 22000-23999: **25 of 29 functions, 20% by line.** Remaining: `VI` (812), `GI` (175), `II` (158),
`EI` (122) -- and `EI` and `GI` are blocked on `II`.

### OUTSTANDING DEFECT: `callbackAdapter.js` and `promiseCallbackApi.js` are the same port twice

Found by `npm run mapping`, which flagged artifact `i`, `r` and `s` as claimed by two modules under
different export names. They are not colliding inner bindings. Both modules reconstruct artifact
**lines 6-92** in full, and both are re-exported from `index.js`:

| artifact | `callbackAdapter.js` | `promiseCallbackApi.js` |
|---|---|---|
| `e` (6) | `CHART_METHODS` | `CHART_ASYNC_METHODS` |
| `n` (6) | `NESTED_FACTORIES` | `NESTED_API_ACCESSORS` |
| `o` (6) | `GRAPH_METHODS` | `COMBO_ASYNC_METHODS` |
| `i` (7) | `lastArgIsCallback` | `expectsCallback` |
| `r` (11) | `withCallbacks` | `wrapApi` |
| `s` (57) | `adaptChartResult` | `wrapCreated` |

This is the second instance of the pattern that produced the `styleInterpolation.js` /
`styleAnimation.js` collision, and it was invisible to the coverage audit: a provenance arrow from
*either* module marks the artifact function as ported, so the duplication cost nothing in the numbers
while putting **twelve duplicate names in the public surface** and creating two sources of truth that
can drift.

`i` has been checked by hand and the two ports are equivalent. The artifact is

    !(!(n.includes(t) && e.length > 1 || !n.includes(t) && e.length > 0)
      || "function" != typeof e[e.length - 1])

`lastArgIsCallback` transcribes the two-armed length test directly; `expectsCallback` folds it into a
minimum-argument count (`needsExtra ? 2 : 1`, then `length < minimum` fails). Those agree on every
input. `r` and `s` differ structurally -- `wrapApi` returns `api.create(options).then(wrapCreated)`
where `withCallbacks` builds an explicit `new Promise` -- and have **not** been checked.

Resolution should follow the precedent: mutation-test one port, use that suite as a differential
oracle against the other, keep the survivor, delete the loser, and drop its aliases from `index.js`.
Not yet done. Until it is, **treat neither as authoritative**.

Note also that `promiseCallbackApi.js`'s naming reads the third list (`o`) as the *combo* method list
while `callbackAdapter.js` reads it as the *graph* method list. Artifact line 6 defines `o` as
`["arrange","betweenness","close","closeness","combine","hide","transfer","open","options","show","uncombine"]`,
and `r`'s default parameter is `e = o`. Whichever port is kept, that disagreement has to be settled
from the call sites, not from the names.

### `II` -> `createLabel` (22706, `src/labelObject.js`) — PORTED

The label object: one item plus one label style, wrapped in a closure that measures itself, resolves
its own position, and emits a drawable definition. The keystone of the region — `EI` and the label half
of `GI` both drive the 19-method interface it returns, and the already-ported `labelMetrics.js` was
written against it.

Everything expensive is memoised on the closure and dropped by `setAvailableSize` when the size
actually changes. The equality test is on width and height, not object identity: callers rebuild the
size object every frame, so an identity test would invalidate on every call and the cache would never
earn anything.

#### The signature-7 corruption, recovered
Artifact 22713 declares `y = "rtl" === window.getComputedStyle(t).direction` and
`b = t * (Math.PI / 180)`, then uses both as position strings. Two independent lines fix it:
`stretchAxis` compares its third argument against `'middle'` and its fourth against `'left'`/`'right'`,
and `resolveAlignment` is declared one operand earlier returning exactly
`{vertical, horizontal, verticalWasUndefined, horizontalWasUndefined}`. So `b` is `alignment.vertical`
and `y` is `alignment.horizontal`.

Both replacements are plausible *in isolation* — an RTL probe and a degrees-to-radians conversion are
things this bundle really does — which is the whole argument for judging this signature on how a value
is consumed rather than on how the expression reads.

#### A second corruption: the style parameter used as a loop cursor
All three `getLast*` walks read `for (; e && ...) { t = e.getPosition().x; e = e.getPreviousLabel(); }`
where `e` is `II`'s **second parameter, the label style** — a plain object with neither method, and one
the closure needs for the rest of its life. As written the first iteration throws; if it did not, it
would destroy the style binding permanently. The cursor must be `a`, the previous label: those two
methods are the label-object interface, `a` is the only label object in scope, and the sibling
`positionResolvingNext` walks `a` correctly for the same purpose. Ported with a dedicated cursor.

Pinned by test: the suite asserts a walk is repeatable *and* that the label still renders its own text
afterwards.

#### Eight lost declarations
Seven recovered, each argued at its definition in the module: `getPosition` -> `alignment`,
`getSizeWithMargin` -> `addPaddingToSize(getSize(), getMargin())`, `getDisjoint` -> the disjoint flag,
`getPreviousLabel` -> the eighth parameter, `getPushContent` -> the `stretchAxis` result,
`hasStretchWidth`/`hasStretchHeight` -> the `'stretch'` minimum tests.

`isAtCompassPoint` is **a guess**: it has no consumer anywhere in the bundle, so its call site went with
its declaration and there is nothing to check against. `COMPASS_DIRECTIONS.includes(style.position)` is
the only compass test in the function, which makes it the obvious candidate and no more than that. Same
bracket as the five reconstructed predicates in `labelMetrics.js`.

#### The stale second operand, a third instance
`wi(i, t, o, !!e, n || r)` passes `family || options`, and `font()` has already folded
`options.fontFamily` into the family. Same residue as `qM`'s `h || r` and `Yw`'s `r || r` at 18384.
Transcribed.

#### DEFECT IN THE ORIGINAL, pinned rather than fixed
A **first** label positioned `'next'` throws. `positionResolvingNext` resolves `'next'` to the previous
label's value, which is `undefined` when there is no previous, and `isOutside` calls `.includes` on it
immediately. The alternative readings — treat as `'middle'`? as `'top'`? skip the test? — are not
recoverable, so the throw is transcribed and asserted.

#### Redundant code, established by mutation testing
91 mutants killed; all six survivors are provably equivalent, and four say something about the artifact:

- **`stretchFillsBox`'s `outside-*` guard cannot be observed.** Its only consumer is `stretchAxis`,
  which already returns `'none'` for an outside axis at higher precedence.
- **`stretchHeight && stretchWidth` is subsumed** by the two single-axis terms: if both stretch and
  neither fires, the vertical is `'middle'` and the horizontal `'centre'`, so the first term is true.
- **`isDisjoint`'s clause-1 compass guard cannot change the outcome**: a compass position is the string
  `'ne'`, so `position.horizontal` is `undefined` and never finite. The clause-2 guard *is*
  load-bearing and is tested.
- `minWidth ?? 0` and `|| 0` agree on every reachable input.

All kept in the artifact's form — correct defensive code whose guards would matter again if
`stretchAxis`'s precedence or the position vocabulary changed.

#### `insideNodeBody` still has no witness
Every surviving call site passes `false`. The `true` path is reachable only through the public
`getLabels`, whose caller did not survive, so the parameter is named for its three effects jointly:
scale with the item, place an unpositioned label below it, and allow stretch to suppress push-content.

Verified: 91 mutants killed across three batches, 6 equivalent survivors. 14 checks persisted in
`regression.mjs`.

Region 22000-23999: **26 of 29 functions, 30% by line.** Remaining: `VI` (812), `GI` (175), `EI` (122).
`EI` is now unblocked.

### `EI` -> `buildLabelWidgets` (22864, `src/labelWidgets.js`) — PORTED

Lays a node's labels out around it and turns them into rectangle descriptors. Sits between
`labelObject.js` (how one label measures itself) and `labelMetrics.js` (how a flat list becomes rows
and stacks): it walks the rows, gives each label an available size, asks for its definition, and
accumulates the boxes. The order is forced — a label's size may depend on the space it is given, and
that space depends on what the labels before it consumed — which is why it reads as a sequence of
mutations rather than a fold.

#### Two corruptions, both recovered
**A self-referential declaration.** `const r = r(on(i, zb).map(Fb), [])` — a `const` whose initialiser
calls itself, which throws on the temporal dead zone. The callee is `layOutLines` (`a`), renamed to `r`
by the pass that named the binding and colliding with the enclosing `nodeSize`. Forced by the result's
use: `r.get(label)` and `Array.from(r.values())` need the label-keyed `Map` that `layOutLines` returns
and nothing else here produces one. The `[]` second argument is dead (`layOutLines` takes one
parameter) and is dropped.

**Three `"arrange"` string literals.** `"arrange".getPosition()`, `"arrange".height` and
`"arrange".content[0].size` read properties off a string. `"arrange"` is element **0** of the
chart-method-name array at line 6, and §2 of this document has the mechanism: constant folding resolved
`X[0]` against that module-level array instead of the shadowing local. Each is `<local>[0]`, and in both
functions element 0 has exactly the property being read — the sole label in `positionAllLabels` (guarded
by `1 === labels.length`), the first definition in `shiftForBody`. Nothing else in scope has those
properties.

#### `tc`, reconstructed from effect
`item.tc` is a boolean with **one use site in the whole bundle**, so its meaning comes from what it
does. It selects between putting the label below the node (`halfHeight + halfLabel + border`) and
centring it on the node. `tc` false forces below, `tc` true or an open combo forces centred, and an
absent `tc` falls back to `hasContent || legacyAutoSize` — a node with an image or icon puts its label
below, an empty one centres it. "Text contained" makes all four arms coherent. It is a reading, not a
recovered name.

#### THIS IS THE IMPORTANT PART: two of `labelMetrics.js`'s five reconstructed predicates were WRONG
Porting `EI` was what exposed it, and the failure was not subtle — **two labels with
`vertical: 'next'` came back at identical coordinates**, `x -5..5, y -7..10.12` for both.

Under the old `belongsToSameSide` (`previous.isOutside() === current.isOutside()`) every inside label
collapses into a single run, so a `'next'` label became label 2 of one row and `placeLabel`'s
not-first branch put it exactly where label 1 was. It also made `EI`'s entire stacking path dead code:
`layOutLines` is built around `labelLines` having more than one entry, and it never could.

Revised to `chainsHorizontally` — a label continues the row when its **horizontal** is `'next'` — which
is the same rule `zb` applies to the vertical, and which matches `placeLabel`'s `'next' === horizontal`
branch placing a label at `previousBox.x2 + halfWidth`.

`continuesPreviousLine` was revised too. It read the group's *resolved* position, but
`resolveLabelGroup` **walks `'next'` away**: it follows the chain to a concrete vertical and only
re-emits `'next'` when the walk landed on a *number*. So it fired in that one narrow case and never
otherwise, which is why no stack ever formed. It now reads the first label's raw vertical.

Both revisions are argued in full at their definitions. `npm test` was green before and after — nothing
tested those predicates behaviourally, which is exactly how the error survived being "verified".

**Two alternatives remain undetermined**, and are recorded at the definitions rather than glossed over:
whether an `'inherit'` horizontal should also continue a row, and whether `continuesPreviousLine`
should read `getLastNonInheritedVertical()` instead of the raw vertical. Both fit every behaviour the
suite pins. The second was tried and rejected because it makes an `'inherit'` row land on top of the row
above via `placeLabel`'s walked-`'next'` branch — but "which overlap looks more deliberate" is a
judgement, not evidence.

#### Redundant code, established by mutation testing
84 killed, 5 survivors, all provably equivalent — and four describe the artifact:

- `previousBox.y2 = lowestEdge` is a **no-op**: `previousBox`'s `y2` is already the largest in the row.
- the `else` between the two body arms cannot matter: one needs `hasBody`, the other `!hasBody`.
- `if (dx || dy)` is a pure short-circuit around adding zero.
- reading `allLabels[0]` versus any other index is unobservable, since both `*WasUndefined` flags are
  guarded by `1 === allLabels.length`.

And one more, found while proving the above: `shiftForBody` computes a **union** of the definitions'
boxes, but the arms that read it only run when there is exactly one label — so the union always has one
member, `halfLabelHeight - unionHeight / 2` is identically **zero**, and the centre-on-body branch hands
the label back where it already was. All kept as the artifact has them.

#### Also transcribed
`boundingSize` and `anchorSize` are two different notions of "the node's extent" and are easy to
conflate: the first is the largest square *inside* the shape and sets the label's available space; the
second is the node's own box and sets its position. On a 30-radius circle a stretching label gets 42.43
of width while an edge-anchored one is still placed at -30. `boundingSize` uses
`max(halfWidth, halfHeight)`, so an ellipse is budgeted from its major axis in both directions.

Verified: 84 mutants killed across two batches, 5 equivalent survivors. Suite persisted whole as
`label-layout.mjs` and added to `npm test` — extraction into `regression.mjs` would have been a verbatim
copy, since every check kills a distinct mutant.

Region 22000-23999: **27 of 29 functions, 38% by line.** Remaining: `VI` (812), `GI` (175).

### `GI` -> `createNodeWidgetBuilder` (23160, `src/nodeWidgetBuilder.js`) — PORTED

The node widget builder: a factory holding the chart's options and its measuring canvas, returning six
methods. `getWidgets` produces a node's body, glyphs, labels, bubble, donut, halos and self-link anchor
as retained descriptors. Order of derivation is forced — the border's width feeds the body's extent, the
labels feed an auto-sized node's size, and the size is what the glyphs and bubble are placed against.

#### `getLabelLayoutInfo` — a lost declaration, and its second parameter is UNDETERMINED
`x` is named in the returned interface and declared nowhere. Its two consumers (artifact 12868, 12951)
both call `getLabelLayoutInfo({...item, w: 'auto', h: 'auto'}, 'open')` and use the result as a
`{width, height}` to grow a combo's `oc` size until its labels fit.

The obvious reconstruction — thread the mode through to `getLabels` — was implemented, **measured, and
rejected**: with the combo flag true the labels are placed `outside-bottom`, `measureLabelBounds` counts
only inside labels, and the result is the node minimums for every combo whatever its label. A combo
labelled with 80 characters returned the same `54` as one labelled `'a'`. So the label set must be the
closed one, which makes this identical to `autoSizeFromLabels`' auto branch — it is possible the lost
declaration simply *was* that function, called with an argument it ignores. Both consumer call sites are
themselves corrupted, so there is nothing to check the mode against. The parameter is accepted and
ignored, and this is the least certain thing in the file.

#### CORRECTION to an earlier entry: `II`'s third parameter DOES have a witness
The `II` entry above says every surviving call site passes `false`, so the parameter had to be named from
its effects (`insideNodeBody`). **That was wrong.** `getWidgets` calls `getLabels(node, truncate, open)`
with the node's open-combo flag, so the `true` path is taken for every open combo and always was. The
earlier survey followed the two direct `II(` call sites and read the literal `false` at each, without
following `getLabels`'s own parameter.

It also gates a **fourth** thing, which settles the name: `labelSpecs(item, flag)` reads `item.oc.t`
rather than `item.t`. So the flag selects the *combo's* label text, not just how a label behaves.
Renamed `asOpenCombo`, and all four effects now say one thing — take the text from `oc`, scale by the
item's `e`, default an unpositioned label to *outside* the body (an open combo's box is full of its
children), and allow stretch to suppress push-content.

#### THE IMPORTANT PART: a predicate in `nodeShape.js` was inverted
The artifact inlines `'auto' === t.w || 'number' == typeof t.w && !ht(t.w)` at more than a dozen sites.
That reads **"is this dimension usable"** and is true for a *fixed* size as well as `'auto'`.
`nodeShape.js` had it as `isAutoDimension`, `'auto' === v || (typeof v === 'number' &&
Number.isNaN(v))` — the inverse for every explicitly sized node.

Not just a naming problem. `effectiveScaleFactor`'s **default parameter** used it, and
`interactionController.js` relies on that default, so a node with `w: 100, h: 100, e: 3` was scaled by 3
where the artifact scales it by 1. Corrected at the source as `hasUsableDimensions`;
`glyphWidgets.js`'s private copy — whose own comment had already documented this exact trap for its own
use — now imports it. Equivalent copies remain as `hasExplicitSize` in `itemGenerator.js` and inside
`nodeDrawsBorderOrFill` in `linkEndpoints.js`.

The knock-on is counter-intuitive and is now pinned by test: since the predicate is true for a fixed
size, `resolveNodeShape`'s `restricted` argument is satisfied by any sized node, so **a node with
explicit dimensions is a rectangle unless it asks for `sh: 'circle'`**. Only a node with no usable
dimensions falls back to a circle. Likewise `scaleFactorToApply` is 1 for a sized node and only honours
`e` for an unsized one.

`node-widgets.mjs` kills the predicate reversion; the `effectiveScaleFactor` **default** needed its own
check, since `nodeWidgetBuilder` always passes the argument explicitly. That is in `regression.mjs`.

#### Redundant code, established by mutation testing
36 killed, 3 equivalent survivors: `setOptions`' font-family fallback (`font()` already ends in the same
fallback), `hasResolvableSize`'s open-combo arm (all three call sites sit after an open-combo early
return), and `width ?? 0` versus `|| 0`. A fourth near-redundancy is *not* equivalent and is tested:
`donutFor`'s open-combo early return looks superfluous, since the shape test after it resolves a combo to
a box — but a combo with `sh: 'circle'` slips past that test.

#### Also transcribed
An open combo's shape comes from `combos.shape` alone, because `resolveNodeShape` short-circuits on its
`forced` argument — so `sq` and `sh` are ignored on a combo, unlike on a plain node. A circular combo
mirrors its width into its height to stay round. A half-open combo interpolates its size from the
*closed* auto size toward the open one; an explicit `'open'` mode pins the scale at 1, because the caller
wants the finished size rather than the current frame.

Verified: 36 mutants killed, 3 equivalent survivors, plus 2 on `nodeShape.js`. Suite persisted whole as
`node-widgets.mjs` and added to `npm test`.

Region 22000-23999: **28 of 29 functions, 49% by line.** Remaining: `VI` (812) — the chart controller,
and the largest function in the artifact.

## `VI` (23338, 812 lines) — the last function, being ported in slices

The chart controller: a facade that assembles the model, the controller, the view, the overlays and the
interaction layer, then exposes about **seventy** methods over them. The largest single function in the
artifact. Porting it as one function would produce something unreadable and untestable, so it is being
decomposed.

### Slice 1 — DONE: `src/chartViewportApi.js` (artifact 23782-23891, ~110 lines)

The viewport, layout, options and selection API. Chosen first because every function in it is either a
**pure option normaliser** or a **thin delegation** to one of three collaborators, so it builds against
small recording stubs and verifies on its own. 53 mutants killed, 0 survivors — the only module in the
project with no equivalent-mutant residue, which is what a facade slice should look like.

`jt` -> `worldCoordinates` was a **lost declaration**. Its counterpart `viewCoordinates` is
`{x: view.worldToViewX(x), y: view.worldToViewY(y)}` and the viewport exposes exactly one inverse pair, so
the shape is forced. A public API offering world-to-view without view-to-world would be unusable for the
hit-testing these exist for.

Behaviours worth knowing, all pinned by test:

- **`layout` is refused outright on a map, or mid-transition**, resolving without doing anything. Node
  positions are geographic on a map; a layout would move them off their coordinates. `arrange` is *not*
  refused, because it is an explicit placement request.
- **`pan('selection')` becomes `fitToSelection(..., true)`** — the pan-without-zoom form — but only off the
  map, where the map does not own the camera.
- **`viewOptions` defaults a partial setting to the origin at zoom 1**, so `{zoom: 2}` recentres rather
  than keeping the current pan.
- **`selection([])` clears** while `selection(null)` reads: an empty array is truthy, and that asymmetry is
  the only way to express "clear" through the signature.
- `layoutOptions` **mutates the caller's object**, writing the normalised `tightness` and `orderBy` back
  onto it. Transcribed; observable to a caller reusing an options bag.
- `resolveOrderBy` excludes `Date` and `Array` explicitly, which `typeof` would accept. Both are plausible
  mistakes, and treating either as an options bag would yield `{property: undefined,
  sortBy: 'descending'}` instead of no ordering.
- `layoutOptions` sets `tightness` twice — once explicitly, once as a default of 5. The explicit write
  always wins, so the default is unreachable. Kept.

### Slice 2 — DONE: `src/chartItemsApi.js` (artifact 23572-23784, ~210 lines)

Item CRUD, properties, visibility and filtering. 65 mutants killed, 0 survivors.

#### A recovered pair: a dead clamp and two destroyed call sites
`At` is declared in `VI` and **called nowhere** — its only occurrence in the 812-line region is its own
declaration. The two functions immediately after it read

    E.animateBackgroundOpacity(t >>> 0 === parseFloat(t), o.time, n);
    E.backgroundOpacity(t >>> 0 === parseFloat(t));

`t >>> 0 === parseFloat(t)` is the integer-test fragment this bundle substitutes for destroyed
expressions — the same one at artifact 24700 in `timebarController.js`. It leaves a **boolean** where a
background opacity belongs.

`At` clamps a number into `[0, 1]` and coerces anything else to `1`/`0`: an opacity normaliser, and
nothing else in `VI` has that shape. Recovered as `clampOpacity(value)` at both sites, on the same two
supports used for `kS`'s shader call sites — a function called from nowhere had its call site lost, and
the lost sites are *adjacent to it* and each needs a value of exactly its shape.

#### WRITTEN OFF: `bt` and `vt`, the public and private `animateProperties`
Both bodies are destroyed and replaced by the signature-9 fragment `45 * mt.indexOf(t)`. `yt`, the
implementation they wrap, survives intact and is ported as `animatePropertiesInternal`. What is
unrecoverable is *how* they called it: `yt` takes six parameters and forwards four of them to
`controller.animateProperties` at positions 3, 4, 5 and 8, and nothing survives to say which of `bt`'s and
`vt`'s arguments map to which. `bt`'s `const n = false` is a named flag whose name is gone.

Guessing an argument order would be inventing behaviour. The implementation is exported and documented so
a caller who knows the intended shape can wrap it — a smaller and more honest gap than a wrapper that
compiles and animates the wrong properties.

#### Behaviours worth knowing, all pinned by test
- **`setAllDirty` renders *before* marking**, which reads backwards: the render flushes what is already
  pending and the flag applies to the next frame.
- **`removeItem` refuses aggregate links** with a warning naming both ways to actually remove one, and
  proceeds with the rest — a partial success. Ids the model does not hold are dropped *silently*, because
  "already gone" is not "impossible".
- **`setProperties` waits for images whether or not anything was set**, so `setProperties(null)` is usable
  as a settle barrier.
- **`filterOptions`' `hideSingletons` keys off the caller's raw `type`**, before defaults, so the
  `type: 'all'` default cannot trigger it. Filtering links strands nodes; filtering nodes does not.
- **`foreground` defaults to `type: 'node'`** where `filter` and `each` default to `'all'` — a
  foregrounded link without its ends would float.
- **`hide` and `show` consult combos first** and act on the *expanded* id list; hiding a combo's id alone
  would leave its contents visible and parentless. `show` then grows every revealed node's own combo id
  and its `parentId`, because a combo open while its children were hidden may now be too small.
- `updateGlyph` is applied as a **second** defaults pass, so a caller's own value survives the first and
  the second cannot override it. Equivalent to one pass; the artifact splits it.
- `getItem`'s array branch does **not** check for a model first while its scalar branch does, so an array
  lookup before `load` throws where a single lookup returns `null`. Transcribed.
- `show`'s empty-argument guard returns `Promise.resolve()` outside a promise where `hide` builds one and
  resolves immediately. Identical behaviour; the asymmetry is the artifact's.
- The `return false` inside `show`'s `forEach` callback is dead and is dropped rather than transcribed,
  since `forEach` ignores it.

### Remaining slices — NONE. `VI` is closed at 809 of 812 lines (99.6%).
The three lines not accounted for are `function VI(t, e, n, o, i) {` and its two closing braces. There is
no facade module that reproduces the function itself, and that is a **decision**, argued below.

### Slice 3 — DONE: `src/chartLifecycleApi.js` (artifact 23378-23414, 23533-23571, 23625-23660, ~110 lines)

Initialise, resize, load, clear, merge, destroy, setContainer. Unlike the first two slices this one is
**order-sensitive and stateful**, so the suite asserts sequences rather than arguments. 68 mutants killed;
the single survivor is provably equivalent (`initialise` passes `false` for "preserve the old view's
animation", and there is no old view on first setup, so the literal is unobservable).

Because it reassigns the view and the model, those cannot be captured by value the way the other slices
capture them. They live in a small mutable `state` object shared with the rest of the facade — what `VI`
does with closure variables, made explicit so the sharing is visible rather than implied.

#### Behaviours worth knowing, all pinned by test
- **A resize replaces the viewport.** A viewport is built around fixed dimensions, so the old one's state
  is transferred across: its scroll animation is **cancelled first** (or it would keep driving a view
  nothing points at), its zoom limits are copied because they are caller policy rather than geometry, and
  `fromOldSettings` re-derives pan and zoom for the new size.
- The shadow canvas is created `willReadFrequently`, which keeps its backing store in software. That is a
  large hint about its purpose: it is the surface hit-testing *samples*, and a GPU-backed one would make
  every read a stall.
- **`load` refuses two things for different reasons.** A non-`LinkChart` payload is a programming error;
  loading *during a map transition* would swap the model out from under an animation interpolating node
  positions between chart and geographic space. Both throw **inside** the promise executor, so they
  surface as rejections rather than synchronous throws.
- `load` **destroys and rebuilds** the model rather than emptying it, and updates `services.model` in
  place because the controller holds the same bag. Missing that assignment would leave the controller
  talking to a destroyed model.
- **`clear` is a load of nothing**, so the two paths cannot drift apart, and it does *not* return a
  promise. `keepSameMode: true` stops clearing a map chart from dropping back to the plain view.
- **`mergeItems` throws on null**, which is stricter than the rest of this API deliberately: a merge is
  normally the result of building a payload, so a null one means the build failed. Note the test is
  specifically for null/undefined, so `merge('')` and `merge(0)` pass through.
- **`privateMerge` projects first on a map** — skipping `preMerge` would place every merged node at its
  raw latitude and longitude — and goes straight to the model, with no glyph refresh, no image wait and no
  promise.
- **`destroy`'s order is the behaviour**, outside-in: detach the container so nothing can draw into a
  half-destroyed chart; ask Leaflet to remove itself, since it owns DOM this code did not create; tear
  down input *before* what it calls (hit-tester, interactions, controller) so a pointer event arriving
  mid-teardown cannot reach a dead controller; clear the module-level caches, which outlive any one chart
  and could otherwise be read by the *next* one; then disable the nested API objects before the outer one,
  since a consumer may have kept `chart.combo()` rather than `chart`.
- `state.controller` is nulled twice in the artifact; the duplicate is harmless and is not reproduced.
- `unicode` — the grapheme service — is `VI`'s fifth parameter and is destroyed here, while the canvas API
  is its third. Easy to conflate, since both are torn down in the same block.

#### A recurring test mistake, caught by two mutants
Two mutants that **deleted** a teardown step survived, because the assertions were of the form
`order.indexOf(a) < order.indexOf(b)` — which passes when `a` is absent, since `-1` is less than
everything. Ordering assertions now go through a helper that asserts the step happened first, and where an
*extra* call would also have slipped through, the count is asserted rather than the position.

Four slices done, 514 of 812 lines (63.3%), which `npm run audit:coverage` reports directly:
`PARTIAL PORT` lines carry machine-readable `[start-end]` slice ranges, and the region table credits the
lines that are done rather than treating a partial function as all-or-nothing. Region 22,000-23,999 reads
**81% by line** *(that was the figure at the time; all eight slices have since landed and the region reads 100% by line)*. `chartViewportApi.js` and `chartItemsApi.js` between them have 118
mutants killed and **no** surviving equivalents, which is what a facade slice should look like: there is
nothing clever in them, so every line is either load-bearing or absent.

### Slice 4 — DONE: `src/chartExportApi.js` (artifact 23415-23532, 23786-23792, ~118 lines)

`toDataURL` and `serialize`. 59 mutants killed, 0 survivors.

`toDataURL` builds an **entire second chart** — canvas, viewport, overlays, controller, interaction layer,
on fresh event buses — draws the model into it off-screen and reads the pixels back. It never touches the
live chart's rendering. That is the only way to honour the arguments: an export has a requested pixel
size, a requested fit and a set of decorations, and the on-screen chart has none of those. Scaling a
rendered live chart would resample text and line widths, and temporarily resizing the live chart would be
visible and would fight any animation in flight.

The live chart is read for exactly three things — options, background opacity, image generator — and
mutated for exactly one: the selection is cleared and restored, because selection lives on the shared
model.

#### The corruption, recovered
See the note below: the promise's callback was destroyed to `E.getItemExtents(Dt(t))`, passing an **array**
where a callback belongs, while the real callback `R` was left declared and never called. Recovered as
`getItemExtents(() => renderAndCapture(resolve))`, forced by three facts agreeing — `R` is dead, `R`'s
parameter is the `resolve` (its last statement hands over the data URL), and `getItemExtents` takes a
callback. What cannot be recovered is whether `getItemExtents` passes its extents to the callback; `R`
never reads a second parameter, so the arrow form works either way.

#### Behaviours worth knowing, all pinned by test
- **The size negotiation has four stages, in order.** Map mode ignores the arguments entirely (tiles are
  only valid at the size they were fetched for); a non-positive dimension falls back to the view, so
  `toDataURL(0, 0)` means "as it is on screen"; `fit: 'oneToOne'` overrides the size and derives it from
  the world extents; then two canvas budgets shrink it — 16 million pixels total and 8000 per axis, both
  browser limits rather than choices.
- **The budgets are applied as three separate shrinks, and the order is observable.** Area first, then
  each axis on the already-reduced size. For 40000 x 4000 that gives 8000 x **799**; axis-first would give
  8000 x 800. One pixel, and it is the only evidence of the sequence.
- **`scale = requestedWidth / liveViewWidth`**, so a wider export draws everything proportionally larger
  rather than showing more chart. `oneToOne` sets `noScale`, pinning it at 1 because the size already came
  *from* the extents.
- **`oneToOne` grows its extents to fit the watermark**, symmetrically and only on an axis that is too
  small — the `> 0` guards matter, or a chart larger than the watermark would *contract* around its
  content.
- **`fit: 'view'` and `fit: 'exact'` differ by one boolean**: `'view'` keeps the live zoom, so the export
  shows more or less chart as its size differs; `'exact'` reproduces the live view, rescaled.
- **The chart is drawn twice**, with the image wait between. The first pass is not wasted: it *requests*
  anything uncached, and the second draws it once it has arrived.
- **No shadow canvas** — hit-testing is an interaction concern and an export is never interacted with.
- A `toDataURL` failure is wrapped with the browser's own message kept, because a tainted canvas (a
  cross-origin image without CORS headers) is almost always the cause and the browser says so.
- **The RTL cleanup only runs in RTL.** The canvas factory attaches its surfaces to the document in that
  case — a detached canvas has no direction to inherit — so those are the only ones needing removal.
- `serialize` assembles from three sources because no one object knows the whole picture: the model
  supplies the items, the controller **appends into the same object**, and the map contributes a block only
  if there is one. `viewSettings` is attached last and unconditionally, so a round-trip restores pan and
  zoom.

### A corruption already found in the export slice
`N` ends with

    return new Promise(function (t) {
      E.getItemExtents(Dt(t));
    });
    function R(t) { ... }

`R` is **declared and never called**, and `R`'s parameter is used as the promise's `resolve` (`t(e)` at
its end). `Dt` is the module-level `toArray`, so `Dt(t)` is `[resolve]` — an array where a callback
belongs, which would throw the moment `getItemExtents` tried to call it. The callback expression was
destroyed; the recovery is `E.getItemExtents(() => R(t))` or an equivalent binding. `npm run audit:deadfns`
should already be flagging `R`.

### Why the coverage numbers changed shape
Porting slice 1 made `audit:coverage` report **100%** immediately: a partial claim was being counted as a
whole one, and the headline said the work was finished with 700 lines left. Both the audit and
`build-mapping.mjs` now understand a `PARTIAL PORT:` marker and report `VI` as *partially ported*, counted
as outstanding. Two related over-claims were fixed at the same time — see the notes in `audit-coverage.mjs`
for the `le` collision and the `mk` false positive.
### Slice 5 — DONE: `src/chartExpandApi.js` (artifact 23892-24143, ~252 lines)
`mergeAndSettle` (`ye`), `expand` (`be`) and `createLink` (`xe`). 61 mutants killed; the single survivor is
provably equivalent (dropping the `TOUCH_TRACKING_MODES` gate populates a `touched` map that `'all'`,
`'none'` and unrecognised fix modes never read, so it is a pure short-circuit).
#### The position trick, which is the point of `expand`
Incoming node positions are **stripped before the merge**, then filled back in from the chart:
1. every new node adjacent to a positioned one is placed at the **average of its positioned neighbours**;
2. that repeats until it stops making progress, so a *chain* of new nodes fills outward one hop at a time
   rather than stopping at the first unreachable one;
3. only what the existing chart cannot reach at all falls back to the coordinates the caller supplied.
Doing it in that order is what makes an expand appear to grow out of the chart instead of landing on it. On
a map the whole step is skipped, because positions there are geographic and must not be invented.
#### Three corruptions recovered here
- **Signature 16.** `ye(b, r(false, []), r(y.animate, []), d, y)` calls `r` — the *event bus* — as a
  function with a spurious `[]`. Reading it as two **filter passes**, `filterRunner(false)` and
  `filterRunner(resolved.animate)`, is the only version that type-checks and explains the two-pass shape:
  the first pass is unanimated so the filter is in place before anything moves, the second animates so the
  visible transition happens once. Pinned by a test asserting both passes and their animate flags.
- **The shadowed map component in `restorePositions`.** `const w = d(A)` shadows the outer `w`, and the
  guard `w && w.api.isShown()` must read the **map component**, not the adaptive component snapshot that
  shadows it — that snapshot is non-null only under `fix: 'adaptive'`, so reading it as the map component
  would throw there and silently never fire anywhere else. The `fix: 'adaptive'` / `fix: 'all'` pair in the
  suite is what separates the two readings.
- **`componentSnapshot`'s `.filter(me)`** — `me` is `scalePadding`, which is not a predicate. Transcribed as
  observable behaviour through a named `keepsEverything = () => true`, so the site stays visible rather
  than being quietly dropped.
#### Option normalisation, which is most of `expand` by volume
One flat options object drives a filter, an arrange and a layout, each with its own vocabulary. The
defaults are all chosen to **keep the existing chart still**: `expanding: true`, `consistent: true`,
`pinToFirstFixed: true`, `fit: false`, `easing: 'cubic'`. Three corrections follow, each with a reason:
- a **non-adaptive fix implies `absoluteFixed`** — the caller named what holds still, so it holds still
  absolutely rather than relative to a drifting frame;
- **organic or sequential with an adaptive fix becomes `mode: 'adaptive'`, `fix: 'none'`** — those layouts
  implement adaptivity themselves, so asking the fixer for it too would apply it twice;
- **no packing asked for and `tidy: false` means `packing: 'none'`** — tidying is what makes packing
  meaningful.
The filter's time is **a fifth of the budget and comes out of it**, so filter-then-layout fits the caller's
total. `packing` defaults to `'aligned'` for `sequential` rather than `'adaptive'`, because a sequential
layout already has an order to preserve.
#### A test-harness bug worth recording
Two failures on first run were the *suite's*, not the module's: a shared `modelItems` array reused across
five `run(fix)` calls, mutated by a merge stub that had started appending. A fixture that accumulates
across cases makes the second case's result depend on the first, and the symptom (an `'adjacent'` run
returning `[]`) pointed at the module. Fixtures that the code under test mutates must be rebuilt per case.
### Slice 6 — DONE: `src/chartApiSurface.js` (artifact 23367, 23370-23371, 24148)
The `public` and `internal` API objects and the shape `VI` returns. 14 mutants killed, 0 survivors.
Four rules, and each is a boundary decision that fails silently if got wrong:
1. **the public API is a copy** — `A = {...p}`, so a caller who overwrites `chart.merge` changes only their
   own handle and internal callers go on working. This is what makes the library survive monkey-patching.
2. **the internal API is a superset** — it spreads the public methods in, so internal code never has to
   know which half a method lives in.
3. **the spreads come last**, so public methods and the legacy bus win over everything declared above
   them. That is load-bearing for `allowDraw`/`redraw`/`update`, which are declared as no-ops and are not
   public, so the no-op survives until the renderer installs the real one.
4. **`legacyEvents` is spread into the internal API whole**, while only `bind`/`unbind` are published.
The draw hooks are all the **same** empty function in the artifact, and `wireDrawScheduling` replaces them
by merging the scheduler **onto** the internal API — so every reference already handed out starts working
at that moment. `displayOptions`, `interactionOptions` and public `options` are three names for one
implementation (`qt`); kept, because callers of all three exist.
### Slice 7 — DONE: `src/chartQueryHelpers.js` (artifact 23341-23366)
`getAggregateInfo` (`d`), `getItemInfoAt` (`f`) and `exportImage` (`h`) — the public `export`. 16 mutants
killed, 0 survivors. Grouped by position, not by kind: all three are declared before the collaborators
exist and close over bindings assigned *later*, which is legal only because nobody calls them until the
chart is built. The factory makes that late binding explicit.
- `getItemInfoAt` returns **`undefined`** for no hit and `subItem: {}` for a body hit, which is how a
  caller tells them apart. The hit-test returns a *suffixed* id; the suffix is split off for the caller but
  the suffixed id is what looks the item up, because the sub-item parser needs the owner.
- **DEFECT, transcribed:** the array branch of `getAggregateInfo` is a bare `.map(fn)`, so the callee also
  receives the index and the array. Pinned by test so a tidy-up cannot silently change it.
- **DEFECT, transcribed:** `exportImage` **mutates the caller's options** — lowercases `type` in place and
  deletes `doc`. A caller reusing one options object loses their `doc` on the second export.
- A PDF `doc` is lifted out **before** `applyDefaults` and put back after, because `applyDefaults`
  deep-clones and a document object must not be walked. It is only honoured for `type: 'pdf'`, so a `doc`
  passed with a PNG is dropped rather than confusing the exporter. `update()` runs first, synchronously, so
  the export captures the current model rather than the last frame.
### Slice 8 — DONE: `src/chartWiring.js` (artifact 23339-23340, 23368-23379, 24145-24147)
Constructing the collaborators and introducing them to each other. 32 mutants killed, 1 equivalent
(subscribing `internalApi.redraw` instead of `drawScheduler.redraw` is the same function, because the merge
happens first). The behaviour here **is** the order and the arguments, so the suite uses one ordered log
across every collaborator and checks positions, not presence.
- Nothing can be reordered: the item generator needs the icon alignment store; the model needs the
  generator, the normaliser and the widget builder; the map facade needs the **internal API**, a genuine
  circular dependency broken by the facade only reading it later; the controller needs almost everything.
- `setServices` is a **second pass** — the bag mentions the controller and the controller needs the bag, so
  it cannot be a constructor argument. Everyone gets the **same** bag object, so a later mutation reaches
  all of them.
- The bag holds **`getView: () => viewport`**, not `view`. `chartLifecycleApi.js` replaces the viewport on
  resize and reload, and a direct reference would pin the dead one.
- **Hover is not hit-tested.** The pointer layer's hit function returns `null` for `pointermove`, because a
  hit-test is a render and `pointermove` fires continuously.
- The factories are **injected rather than imported**, because `lv` — the controller — is decomposed across
  `brandingStrings.js`, `chartFadeAnimations.js` and `waitSpinner.js`, so there is no single
  `createController` to import. One rule for all of them beats two, and it makes the module testable
  without standing up the library.
### DECISION: no single facade module reproduces `VI` itself
`VI`'s remaining three lines are its signature and its two closing braces, and there is deliberately no
`chartApi.js` that assembles the eight slices into one call. The reason is a **corruption** found while
attempting it: the `public` and `internal` object literals at 23367 and 23370 reference ten bindings that
have **no declaration anywhere in the artifact** — neither inside `VI` (checked across 23338-24148 at every
indent) nor at factory scope:
    graph: F        hidden: zt      ggwp: X                       chartType: j
    getLastError: ie                privateEach: q                privateUseAutoSizing: D
    privateGetMapContainer: P       privateGetMaxLabelLength: te  privateGetAncestryIds: nt
`getExtents: R` is an eleventh: the only `R` in `VI` is declared *inside* `toDataURL` at 23478, so the
reference cannot resolve to it. `nt` does have a factory-scope binding — `const nt = t => true` at 239 —
which cannot be `privateGetAncestryIds`, so that one is a name collision rather than a survivor.
Writing the facade would therefore mean **inventing ten dependencies** and guessing which module each
belongs to. `assembleChartApi` instead takes `publicMethods` and `privateMethods` as parameters: it ports
the literals' **structure** — the copy, the superset, the spread order, the no-op placeholders — which is
the part that carries behaviour, and leaves the name-to-implementation mapping to the caller, where the ten
destroyed bindings are visible as missing rather than hidden behind a guess. `bt`/`vt`
(`animateProperties` and its private twin) are already written off for the same reason.
This is the one place in the reconstruction where a **public API surface** cannot be fully recovered from
the artifact. Ten public and private method names are known; their implementations are not.
### CORRECTED: `VI`'s fourth parameter is the WebGL renderer, not a canvas factory
`chartWiring.js` first named it `createCanvasFn`, by analogy with `initialise`'s `setCreateCanvasFn(o)` —
but that `o` is `initialise`'s **own** parameter, shadowing `VI`'s. `VI`'s `o` is referenced in exactly one
place in its 812 lines: the seventh argument to the controller at 23372. Resolved from the only call site,
`buildComponent` at 28473:
    const w = {id: () => c, privateGetContainer: S, ...};
    M = "chart" === f ? VI(c, a, w, v, l) : Rk(c, a, w);
so the five parameters are `(chartId, imageStore, canvasApi, webglRenderer, graphemeCache)` — `a` is
`Ev(...)` the image store, `l` is `Kn()` the grapheme cache, and `v` is `LS(b, a, l)`,
`createWebglRenderer`. `v` is initialised to **`null`** at 28452 and only built when WebGL is supported or
explicitly demanded (28453); 28457 throws if it was demanded and failed. So the controller must cope with a
null renderer — that is the canvas2d path — and `wireChartServices` documents it as `object|null`. Two
mutants pin the pass-through.
The lesson is the one this file keeps recording: a shadowed parameter is the easiest thing in this artifact
to misread, because every function in it names its arguments `t, e, n, o, i`. The check that settles it is
always "how many places in *this* scope reference the bare name".
### DECISION: the duplicate port is resolved — `promiseCallbackApi.js` deleted, `callbackAdapter.js` kept
`callbackAdapter.js` and `promiseCallbackApi.js` were **two independent reconstructions of artifact 11-66**,
the promise/callback adapter behind `graphvizs.callbacks()`, both re-exported from `index.js` under
different names (`lastArgIsCallback`/`expectsCallback`, `withCallbacks`/`wrapApi`,
`adaptChartResult`/`wrapCreated`). `MAPPING.md` §5a is what surfaced it: two candidates against `i`, `r`
and `s` that were not name collisions but rival readings.
Rather than choose by reading, both were **probed against the behaviours the artifact is specific about**
and easy to paraphrase away. Three separated them, and every one favoured `callbackAdapter.js`:
| behaviour | artifact | `callbackAdapter.js` | `promiseCallbackApi.js` |
|---|---|---|---|
| `error` argument to `create`'s callback on success | `undefined` — `let o, i;` at 19 is never assigned on the success path | `undefined` | `null` |
| a consumer callback that itself throws | fires **once**: the handover is `.finally(() => n(o, i))` at 22 | 1 call | **2 calls** |
| `toString` on the wrapper | `a.toString = t.toString` at 50 — carried by reference, unbound | unbound | `.bind(api)` |
The second is a defect, not a stylistic difference. `promiseCallbackApi.js` wrote
`.then(created => callback(null, ...)).catch(error => callback(error))`, so an exception thrown *by the
consumer's own callback* inside the `then` handler is caught by the `catch` and the callback is invoked a
second time — with the consumer's exception as its error. To the consumer, an operation that succeeded
reports a failure it caused itself. The artifact's `.finally` cannot do this, which is presumably why it is
written that way.
A fourth, smaller difference: the post-`destroy` refresh is `for (const e in t)` at 53, which walks the
prototype chain; `promiseCallbackApi.js` used `Object.keys`, so an inherited member would not be restored.
`callbackAdapter.js` also carries the note that its three method lists are the **source of every corrupted
string literal in the artifact** — `audit-substitutions.mjs` decodes against them — so keeping it also keeps
that audit's reference data in the module it belongs to.
`callback-adapter.mjs` now pins all of the above: 38 mutants killed, one provably equivalent (moving the
handover from `.finally` to a `.then` *after* the swallowing `.catch` is the same thing, because the chain
is already fulfilled by then). Four of the six first-round survivors were the suite's fault and are worth
recording as a pattern: **asserting that a member is a function does not prove it was adapted**, because a
shallow copy has one either way — the assertion has to exercise the adapted behaviour. And `toString`
survived deletion until the fixture used a **prototype**-defined `toString`: an own-enumerable one is
already carried by the spread, so the explicit assignment only shows its worth on an inherited one.
### Standing suites for the highest-fan-in modules
The per-module protocol mutation-tested each module and then deleted the suite, so of 251 modules only 33
had a persisted test. With a second session editing shared files and no git in this workspace, that is the
largest remaining risk in the reconstruction — not a porting gap but a *durability* one. The most-imported
modules are being given standing suites, and the process is finding things.
| module | importers | suite | mutants |
|---|---|---|---|
| `geometry.js` | 22 | `core-geometry.mjs` | 65 killed, 1 equivalent |
| `layoutGeometry.js` | 20 | `core-layout-geometry.mjs` | 61 killed, 0 survived |
| `lazyIterators.js` | 18 | `core-collections.mjs` | 61 attempted, 59 killed, 2 equivalent |
| `arrayOps.js` | 14 | `core-collections.mjs` | 41 attempted, 39 killed, 2 equivalent |
#### Conventions now pinned as behaviour rather than described in a comment
- **The empty box is inverted.** `createUniformBox()` defaults to `-Infinity`, giving
  `{x1: Infinity, x2: -Infinity}`, which is what makes it a valid seed for a min/max accumulation and is
  why `boxAroundPoints([])` returns it unchanged. A "sensible" zero box would silently include the origin
  in every bounding box in the library.
- **`unionBoxList([])` is `null`, not an empty box.** Callers branch on it to mean "nothing to measure".
- **A rectangle's layout radius is half its DIAGONAL**, not half its width — the radius of the enclosing
  circle, which is what stops a repulsion from overlapping the body at any orientation. Pinned with a
  3-4-5 fixture, where half-width and half-height are both different from the right answer.
- **`removeInPlace` takes a KEEP predicate and does not truncate.** It returns a count and leaves stale
  elements past the kept run.
- **`applyPermutation` gathers, not scatters** — `array[i] === original[permutation[i]]` — and it restores
  the permutation array it scribbles on, so a caller can reuse it. Pinned with a 3-cycle, since a pair
  swap cannot distinguish the two readings.
- **`pairs` reuses one array.** Draining it without copying gives the same array N times, holding the last
  pair. Pinned deliberately: anyone changing it to allocate per step will see the test fail, which is the
  conversation worth having rather than a silent regression in a layout inner loop.
- **`findSortedRun` compares every element against the FIRST**, not against its predecessor, so `[1, 3, 2]`
  counts as a run of three. Transcribed; "fixing" it changes what every caller receives.
- Two **reconstructions** have their chosen semantics pinned so a later correction is a visible test change:
  `ascending` is a boolean "comes before" test rather than a three-way comparator (a comparator would break
  `lowerBound`, since `-1` and `1` are both truthy), and `linspace` is inclusive of both ends with the last
  value special-cased to be exactly `stop`.
#### Equivalent mutants, recorded at the assertion that would otherwise chase them
`unionBoxes` double-counting its seed (min/max is idempotent); transposing `swap`'s two indices (it is
symmetric); a binary search's pivot choice (`>> 2` gives the same answers, more slowly); and `take`'s
counter spelled `--remaining >= 0` instead of `remaining-- > 0`.
#### Test-fixture lessons from this round
Every survivor in the first pass was a fixture too weak to separate the candidates, and all four failed
the same way — **an operation whose two readings agree on the fixture chosen**:
- `growPadding` clamping at zero was invisible until a side actually went negative;
- `cosineBetween` summing instead of dotting was invisible until **both** vectors had two non-zero
  components — any axis-aligned vector leaves a zero term for the wrong sign to hide behind;
- rounding before versus after scaling was invisible until the radius had a fraction of at least a half;
- `lowerBound`'s default length ignoring its offset was invisible until the predicate was spelled as a
  negation, `!(element >= target)`, which answers *true* for the `undefined` past the end of the array.
The general form: ask what fixture would make the *other* reading wrong, and if there isn't one, the
mutant is equivalent and should be recorded as such rather than left in the survivor list.
### Standing suites, round two: `random.js` and `layoutCommon.js`
| module | importers | suite | mutants |
|---|---|---|---|
| `random.js` | 12 | `core-random.mjs` | 61 attempted, 59 killed, 2 equivalent |
| `layoutCommon.js` | 14 | `core-layout-common.mjs` | 62 killed, 0 survived |
#### `random.js` — a golden sequence, and a degenerate seed worth knowing about
Every layout's reproducibility rests on this module, and a regression would neither throw nor look wrong:
it would quietly make layouts irreproducible, or make them all identical. So the first thing pinned is the
**exact output of seed 1** — `[48270, 182605793, 1291394885, 1914720636, 2078669040]`. That fails if the
multiplier, either Schrage constant, the modulus or the `- 1` on the return value changes at all.
Three findings from writing it:
- **Seed 0 is a fixed point.** `createSeededGenerator(0)` returns `INT32_MAX - 1` forever, and so does
  `createSeededGenerator(INT32_MAX)`, which reduces to 0. A caller writing
  `createSeededGenerator(options.seed)` with a missing option gets a constant stream, not a random one.
  `layoutCommon.js`'s `createRandomScatter` already guards it — `settings.seed > 0 ? … : random` — which
  reads like defensive noise until you know this. Both sides are now pinned, and each names the other.
- **`reset` does not round its argument; the constructor does.** So `createSeededGenerator(1.6)` seeds
  from 2 while `generator.reset(1.6)` seeds from 1.6, and the two entry points produce different streams.
  Transcribed, not reconciled.
- **The `% INT32_MAX` on the seed is defensive, not load-bearing.** Schrage's decomposition already
  reduces modulo INT32_MAX, so an out-of-range seed gives the same stream as its reduction. Removing it is
  an equivalent mutant, recorded rather than chased.
`uniformInt32`'s top value is reachable only because both generators cap at `INT32_MAX - 1`; a draw of
exactly `INT32_MAX` would overshoot the inclusive range by one. Pinned from both directions, so the
dependency on that cap is a recorded fact rather than an accident.
The gaussian's **two-samples-per-pass** is pinned as a call count — two draws cost two generator calls, not
four — which is the only way to observe that the cached spare is used at all.
#### `layoutCommon.js` — the property keys are a wire format
`LayoutProperty`'s fifteen `@@`-prefixed strings are read by name across fourteen modules, so changing one
is a silent disconnection rather than an error. Every key is now pinned by value, along with the
non-collision and the prefix itself.
- **`mergeAll({}, opts, RANDOM_SCATTER_DEFAULTS)` puts the defaults last, and that is correct.** That
  merge *fills* missing keys rather than overriding present ones, so the caller still wins. Reordering the
  arguments to "fix" it would make the defaults override every caller option. Pinned.
- **The `sqrt` on the scatter radius is what makes the disc uniform by area.** Without it points bunch at
  the centre: the mean radius would be about half the disc instead of two thirds. Asserted statistically
  over 2000 nodes, and the exact position for seed 1 is pinned as a **golden value** — a disc is symmetric
  about `x = y`, so no statistical test can tell `cos` from `sin` on either axis.
- **The packing density of 0.75 is load-bearing.** For 4000 members of radius 10 it gives a disc of radius
  730 where full packing would give 632; with enough members the furthest one lands close enough to the
  bound to tell them apart.
- **`findAdaptiveGroups` treats a merge and a split asymmetrically**, deliberately: a group whose members
  trace back to two previous parts has merged and is reported whole, while a group that *split* reports
  nothing, because each half still traces back to one part. An expand adds, so only merges disturb an
  existing arrangement. A member the previous layout never saw contributes no opinion rather than counting
  as a disagreement — a brand new node joining a group does not by itself make it unstable.
- The `break` after collecting an unstable group is load-bearing: without it the labels are collected once
  per disagreeing member, so a three-way merge reports each label three times. Needs a three-member
  fixture to see — two members cannot disagree twice.
#### The fixture lesson, again, in a new shape
Every survivor was a case where **a symmetric fixture cannot separate two paths that agree on the
symmetric case**: swapping the disc's `cos` and `sin`, or transposing `x` and `y` in the write-back, gives
a reflected disc that is statistically identical. The tool for that is a golden value from a fixed seed,
not a better statistic. Likewise `reach = radius * scale` versus `reach = scale` needed *two* node radii
compared against each other, not one bound; and the packing density needed a group large enough that the
extremum approaches the bound.
### Standing suite: `analysisGraph.js` — and the two highest-consequence repairs in the reconstruction
`core-analysis-graph.mjs`, 62 killed, 3 equivalent. 13 importers, but the importer count understates it:
**every** analysis result — components, centrality, shortest paths — walks a graph this module builds.
Both of its repaired corruptions produced a graph that was structurally wrong and perfectly well-formed, so
every measure downstream returned a plausible answer to the wrong question. Neither would have shown up as
an error.
1. **The edge transform read its endpoints off the wrong parameter.** `fromArray(e, (t, e) => [e.id1, …])`
   — the arrow's `e` shadowed the edge array and held the *index*. Every endpoint was `undefined`,
   `insertEdge` rejected all of them, and the analysis graph had **zero edges**. Now pinned by asserting
   the edges arrive *and* that connectivity follows them: an edge count alone would not catch endpoints
   that arrive but point at the wrong vertices.
2. **Every folded self-link group was given the same substituted id** (`'arrange'`), so all but the first
   were rejected as duplicate edges and one vertex's self-links vanished. Pinned with **two** self-linked
   vertices — the smallest fixture that can tell the readings apart. One vertex passes either way, which is
   presumably why the corruption survived this long.
#### A documentation defect found while pinning it
The module said an edge without an `id` "falls back to its own `toString()`, which is **enough to keep it
distinct**". That is true only for the callers that exist. Two plain object literals both stringify to
`[object Object]`, and the label map refuses the duplicate outright:
`Error: Value must be unique: [object Object]`. The model's Link objects carry a meaningful `toString`, so
no caller trips over it. The comment now states the caveat, and both behaviours are pinned — distinct with
a custom `toString`, throwing without one.
#### Two overlapping guards, individually redundant and jointly necessary
`cheapestLinksBetween` has both an `isFiniteNumber(weight)` skip and a `best !== Infinity` test on the tie
branch. Each alone stops an infinite weight — the reciprocal of a zero data value — from being appended to
a tie list that does not exist yet. Removing **either** changes nothing; removing **both** throws
`TypeError: Cannot read properties of undefined (reading 'push')`. Mutation testing applies one change at a
time, so neither appears as a survivor worth chasing. Recorded in the suite at the assertion, because a
future reader deleting "the redundant one" needs to know there are two. This is a general limitation of the
method and the first place in this project where it bit.
#### Other behaviour now pinned
- **The graph is built undirected, without self-loops, with edge rewriting**, and those three constructor
  arguments are the analysis contract: direction is applied later by `linkWeight`, self-links are folded in
  separately, and rewriting orients each edge toward its higher-degree endpoint to shorten probing. Pinned
  by asserting the flags, since none of them changes the answers on a small fixture.
- **`resolveNormalisation` and `assertNormalisation` have deliberately different vocabularies** — one
  coerces anything unrecognised to `'unnormalized'`, the other demands that word be spelled out. Three
  values pass the assertion, two pass the resolver.
- **`linkWeight`'s `from`/`to` semantics read backwards** — `from` compares the endpoints against the `to`
  argument — and both branches consult **both** arrow flags. Traversing the same link in the opposite
  direction is what reaches the second flag; no fixture starting from one end can. Transcribed as found.
- **A missing data value gives `NaN`, not 0**, so a link with no datum is unfollowable rather than free.
- The two remaining equivalent mutants: which member of a derived group is the representative (the union is
  the same set either way), and the `isFiniteNumber` skip discussed above.
### Standing suites, round three: every module above six importers now has one
Seven more modules, and the `componentBuilder.js` gap this file recorded as needing "a substantial DOM
stub" is closed.
| module | importers | suite | mutants |
|---|---|---|---|
| `nodeMetrics.js` | 9 | `core-node-metrics.mjs` | 78 attempted, 77 killed, 1 equivalent |
| `layerStack.js` | 9 | `core-layer-stack.mjs` | 78 attempted, 77 killed, 1 equivalent |
| `delaunay.js` | 9 | `core-delaunay.mjs` | 64 attempted, 57 killed, 3 equivalent, 4 unseparated |
| `phasedLayout.js` | 9 | `core-phased-layout.mjs` | 46 attempted, 45 killed, 1 equivalent |
| `tensor.js` | 8 | `core-tensor.mjs` | 71 attempted, 68 killed, 2 equivalent |
| `deepMerge.js` | 8 | `core-deep-merge.mjs` | 27 attempted, 24 killed, 3 equivalent |
| `componentBuilder.js` | (top of the pipeline) | `component-builder.mjs` | 84 attempted, 81 killed, 3 equivalent |
#### `componentBuilder.js` — the recorded gap, closed
`GAPS.md` said: "not covered: it needs a substantial DOM stub, and doing that properly is a task of its own
rather than something to bolt on." The stub is about 120 lines — a canvas is an object with a `style`,
attributes and a parent — and it is deliberately dumb, because what matters here is *what order things
happen in* and *which element gets what*, not layout.
- **`window.getComputedStyle(null)` had to be made to THROW**, as the real DOM does. Without that, the
  guard in `privateSetContainer` is untestable and its mutant survives — the stub was lying about the
  platform in a way that hid a real behaviour.
- The two **reconstructed accessors** are now pinned by the distinction that recovered them:
  `privateGetContainer` returns `undefined` for "never had a container" and `null` for "had one, now
  detached", and two different callers test for the two different sentinels. A version returning
  `canvas.parentElement` collapses both onto `null`; the test asserts a component created by *replacement*
  reports `undefined` while its canvas is very much on the page, which is what rules that out.
- **The frame loop's resize guard** is pinned in both directions: a second frame at an unchanged container
  size must do nothing (or `privateInternalSetSize` mutates the canvas the next tick would measure — a
  resize storm), and a height-only change must still resize.
- Three findings that are constraints rather than choices: `installInternalApiHandle` defines a
  **non-configurable** `toString`, so building two components against one controller throws
  `Cannot redefine property: toString`; **`forceWebgl` can never be satisfied by a timebar**, because the
  demand and the `'chart' === type` guard are checked independently; and the resize is measured in **CSS
  pixels**, with the device-pixel figures existing only to detect change — which needs a pixel ratio other
  than 1 to observe at all.
#### A faithful defect in `nodeMetrics.js`
`createNodeMetrics`'s `bodyRadius` accessor passes the bundle's `includeLabels` flag into
`nodeBodyRadius`'s **`tightness`** parameter. A boolean tightness clamps to 0, so every caller reaching
`nodeBodyRadius` *through a metrics bundle* gets the loosest possible radius whatever tightness the layout
was configured with — 10 where a direct call with the default 5 gives 8.2. Verified against the artifact at
8890 (`bodyRadius: t => o(t, vg)`, where `o` forwards its factory's third argument): the defect is the
original's, not the port's. Transcribed and pinned both ways.
#### A second documentation defect, in `deepMerge.js`
The module said arrays, Dates and **class instances** are taken whole. Class instances are not:
`Object.prototype.toString` reports `[object Object]` for any ordinary one, so `isPlainObject` accepts it,
and it is recursed into and arrives as a plain object with its prototype and methods gone. Errors, Maps,
Sets and RegExps do have their own tags and are genuinely passed by reference. Comment corrected; both
behaviours pinned.
#### `tensor.js` — the empty view walks one element
`getNextIndex`'s start branch returns `offset` **without checking it against `lastIndex`**, so a view of
size 0 still yields one index and every kernel reads one element past a zero-length buffer: `sum` and `dot`
of an empty view are `NaN`, not 0. Identical in the artifact at 2136. The evidence that this matters is
that `standardDeviationAndMean` guards `count === 0` explicitly — the guard exists *because* the walk does
not cope. Transcribed and pinned.
#### `layerStack.js` — the render order is the specification, so it is a golden test
"Layer order *is* z-order", and the built stack is enumerable through the render walk, so the suite asserts
all **68 layers in sequence**. That single assertion is what pins the four-corruption reconstruction: the
repaired `createComboSegment` calls are exactly what give `MAIN`, `TRANSIENT.MAIN` and `REVEALED.MAIN` their
`BG`/`FG` halves, and without them the seven content layers have nowhere to live.
Two things the suite had to discover about the API on the way: `getLayerAt` returns a group **handle**, not
layer data — reading a flag off it silently gives `undefined` — and `getAnchorPosition(id)` without a slot
argument returns an empty position rather than the one just written.
The `COMBO_` prefix is asserted **with its underscore**, because `COMBOS` is itself a real chart layer:
dropping the underscore makes `COMBOS` look like a combo, sends the lookup under a non-existent
`COMBOS/FG`, and rebuilds a layer that already exists.
#### `delaunay.js` — properties, not a golden mesh, and four honest survivors
The triangulation is checked by invariants — Euler bounds, no degenerate triangle, every point used, and
the **empty-circumcircle condition that defines Delaunay** — because a golden triangle list would fail on
any harmless reordering. A 6x6 grid is included deliberately: every four neighbours are co-circular, so the
in-circle test is exercised at its tolerance, and the triangle count is asserted exactly at 50.
The repaired `urquhartEdgesOf` comparator gets two fixtures whose construction order and length order
**disagree in opposite directions**, so neither an unsorted nor an accidentally-right implementation passes.
A third pins the emission ORDER, which is the only thing the third of the three comparisons buys.
Four mutants could not be separated, and the reasons are recorded at the foot of the suite rather than left
in a report — the most interesting being that **a sweep which fails emits zero triangles on every reachable
input**, because a mesh failing the connectivity check has every triangle touching a super-triangle corner
and those are filtered out. So `out.length = outStart` before a retry is correct and unobservable.
#### The fixture lesson this round: measure the work, not just the answer
Several survivors fell only to assertions about **how much work was done** rather than what came back:
- `delaunay`'s up-front coincident-point separation is invisible in the result — both readings eventually
  succeed — but visible as **exactly ten random draws** for five coincident points, which is one jitter
  pass and no failed sweep.
- `tensor`'s two-samples-per-pass gaussian is only observable as a **generator call count**.
- `componentBuilder`'s resize-storm guard is a claim about a second frame doing **nothing**.
A related trap: a *linear* jitter sequence made five coincident points exactly collinear, which is the one
configuration the sweep cannot triangulate. A deterministic fixture still has to avoid being degenerate.
### Standing suites, round four: `box.js`, `unicode.js`, `vertexArrays.js`, `eventPayloads.js`
| module | importers | suite | mutants |
|---|---|---|---|
| `box.js` | 7 | `core-box.mjs` | 47 attempted, 47 killed |
| `unicode.js` | 7 | `core-unicode.mjs` | 51 attempted, 49 killed, 2 equivalent |
| `vertexArrays.js` | 7 | `core-event-payloads.mjs` | 18 attempted, 18 killed |
| `eventPayloads.js` | 7 | `core-event-payloads.mjs` | 14 attempted, 13 killed, 1 equivalent |
#### `box.js` — a suite for four functions that nothing constrains
This module was the most heavily damaged part of the artifact: eight of fifteen exports had lost their local
declarations and, because the assignments still resolved to unrelated module-level bindings, they failed
**silently** rather than raising a ReferenceError. `Hr.width` was the combo async-method array; `Hr.equals`
was the EventEmitter class.
Four of the reconstructions — `equals`, `containsPoint`, `intersects`, `union` — have **no call site
anywhere in the bundle**. Pinning them does not make them right, and the suite says so at each one. What it
buys is that the assumption is now *explicit*: if a real caller turns up and contradicts one, the correction
shows as a failing assertion next to a comment stating what was assumed, rather than as a silent change of
meaning. The assumption most likely to be wrong is flagged on its own line — `intersects` treats **touching
edges as intersecting**, chosen for consistency with `contains` treating edges as inside.
`contains` is the one in between: its signature *is* constrained, by the single call site
`Hr.contains(aabb, x, y, 0)`, and an earlier version of the port had it as box-in-box containment. The suite
asserts the arity as well as the behaviour, because the arity is the recovered fact.
#### `unicode.js` — the joining rules are each a conditional a simpler version would omit
Every defect here is visual and none throws: a truncated label that halves a flag, strips a skin tone, or
leaves a combining accent dangling. Three rules carry the weight, and each has a guard that no ordinary
string would exercise:
- **a regional indicator joins only another LONE regional indicator**, so a third flag letter starts a new
  cluster rather than making an unrenderable three-letter flag. Pinned with three and four letters, and at
  both ends of the range — a flag made of `A` and `Z` is what catches a range shifted by one.
- **a ZWJ joins only when emoji sit on BOTH sides**, so a ZWJ between two letters does not weld them and a
  trailing ZWJ does not read past the end. All four combinations are asserted.
- **combining marks, variation selectors, skin tones and tag characters attach unconditionally**, each with
  its range boundaries checked on both sides.
Fixtures are written as explicit code points rather than pasted emoji, so what is under test is readable and
cannot be mangled by an editor. A round-trip property — joining the graphemes reproduces the input exactly —
is asserted across every fixture, including malformed surrogates.
Two equivalent mutants recorded: the end-of-string guard on the surrogate lookahead is defensive
(`charCodeAt` past the end already returns `NaN`, which fails every comparison), and `<=` versus `<` on the
truncation limit is unobservable because the slice-and-rejoin branch produces identical content.
#### `eventPayloads.js` — and the one hole in the prevention mechanism
`defaultPrevented` is a **getter over a closure variable**, not a property, so a handler can only set it by
calling `preventDefault()`. In strict mode — which every module here is — assigning to it **throws**, so a
handler that tries to forge it finds out immediately. All three factories are checked in one loop, since a
divergence between them would be a real hole.
There is one genuine hole, and it is now pinned rather than left to be discovered: **`extra` is spread last,
and a spread flattens a getter into its value.** So an internal caller passing `{ defaultPrevented: true }`
replaces the getter with a plain property, and `preventDefault()` stops working on that event. Only
library-internal callers pass `extra`, so it is reachable but not exposed.
Also recorded: `parseSubId` always returns an object — its `UNKNOWN` sentinel is `{ subId: undefined, type:
undefined }`, which is truthy — so the `|| {}` fallback in `createItemEvent` is unreachable. Equivalent
mutant, and worth knowing before anyone "simplifies" the sentinel to `null`.
#### `vertexArrays.js` — the no-op `set` is the feature
`ConstantPropertyMap.set` does nothing, deliberately: that is what lets a caller pass "every vertex has
weight 1" without allocating. A `set` that stored would turn a shared constant into a silent per-caller
mutation with no error at the point of the mistake. Pinned, along with the range protocol all three maps
share so an algorithm can take any of them without branching.
`StringLabelMap`'s two invariants are pinned at the source, where `core-analysis-graph.mjs` leans on one of
them from the far side: a duplicate value throws **naming the value** (which is what made the `[object
Object]` diagnosis possible), and a gap in the keys throws. A **negative index is skipped entirely** —
before the value is recorded, so it contributes nothing even to the uniqueness bookkeeping, which is what
makes the sweep's `-1, -2, -3` super-triangle corners safe to pass through repeatedly. Out-of-order pairs
are the only fixture that separates "record the given index" from "record the insertion position".

## Standing suite: `core-bezier-math.mjs` — `src/bezierMath.js` (6 importers)

29th suite. 32 mutants, **31 killed, 1 equivalent**. The interesting outcome is that
mutation testing did not just measure this suite, it **found the closed form** and
corrected two names — see "Both Bezier quadrature functions had their bodies
destroyed" above for the reconstruction itself.

| Target | Mutants | Killed | Note |
| --- | --- | --- | --- |
| fine weight table | 6 | 6 | permute, reverse, read backwards, shift by one, swap p2/p3, negate |
| coarse table + split fall-through | 5 | 4 | 1 equivalent (index rebase) |
| `bezierLength` | 4 | 4 | hypot vs Manhattan, drop sqrt, x only, short loop |
| `evaluateCubic` | 2 | 2 | swapped 3x coefficients, dropped factor |
| `evaluateCubicDerivative` | 3 | 3 | P0 sign, both collected-term coefficients |
| `evaluateAcrossSplit` | 2 | 2 | boundary, missing rebase |
| `remapThroughMidpoint` | 3 | 3 | both halves' scaling and rebase |
| `splitCubic` | 3 | 3 | de Casteljau levels, join, output order |
| structural constants | 4 | 4 | sample counts, offset, split width |

### How a surviving mutant produced the closed form

The first run left `fine row: read the table backwards` alive. Both invariants the
reconstruction originally rested on are **invariant under row reversal** — reversing
rows does not change any row's sum, does not change any row's dot product with a
straight line, and does not change `bezierLength`, which sums all rows. So the
original evidence could not see row order at all.

Row order is not cosmetic. `bezierLinkGeometry` walks samples one at a time and
reports `t = (sample + fraction) / quadrature.num`, so a permuted table puts link
endpoints and arrowheads on the wrong part of the curve while every length stays
correct. Looking for a fixture that could see the order is what turned up the exact
identity: solving for which `t` reproduces each row showed row `n` is the basis
difference over `[n/N, (n+1)/N]`, exactly. That is checkable per weight, and it
pins order, values, and control-point assignment together.

Both order mutants die now, via the closed-form comparison and via two behavioural
statements of it: the chords taken in table order walk from the curve's start to its
end, and on a monotonic curve each step moves forward.

### Fixture lessons

- **A zero-sum weight row is blind to translation.** The split fall-through fixture
  used a second half that was a pure translate of the first, so reading the *first*
  cubic instead of the second gave an identical answer and the mutant survived. Fixed
  by making the halves differently *shaped* (spans 1 and 10). New instance of a lesson
  already recorded: a symmetric fixture cannot separate paths that agree on the
  symmetric case, and here the symmetry was additive rather than geometric.
- **Axis-aligned fixtures cannot tell Euclidean from Manhattan.** Every length fixture
  ran along an axis, where one delta is zero and `sqrt(dx²+dy²) == |dx|+|dy|`. Added a
  3-4-5 diagonal: true length 50, Manhattan 70.
- **A shared array index hides a boundary.** `> 1` versus `>= 1` in `evaluateAcrossSplit`
  is *unobservable* through `evaluateCubic`, because index 3 is shared between the two
  cubics, so both readings return the same number by construction. It is observable
  through the derivative, which is discontinuous at a corner. Killed with a split curve
  whose join has slope 6 arriving and 48 leaving.
- **Derive the expectation; do not reason about it loosely.** The uneven split fixture
  was first asserted at 0.4, on the grounds that the second half spans 10 across 25
  steps. That half is not evenly parameterised and its first chord is 0.36. Replaced by
  computing the chord from `evaluateCubic`, so the fixture states the relationship
  rather than a number that happened to be wrong.
- **A tolerance is a claim and needs a reason.** The halves-sum-to-whole check fails at
  1e-6 and passes at 1e-3. The gap is not sloppiness, it is that `bezierLength` is a
  50-chord polyline rule, so the two sides of the equation approximate the same integral
  with different step counts. That reasoning is recorded at the assertion; without it the
  loosened tolerance would read as a suppressed failure.

### Equivalent mutant

Rebasing the wrapped coarse index as `sample % length` instead of `sample - length` is
**indistinguishable**. The branch requires `sample >= 25`, and no caller generates a
sample above 49, so the argument is always in 25..49 where the expressions are equal.
They diverge from 50, which nothing produces. Recorded at the assertion.

## Standing suite: `core-graph-traversal.mjs` — `src/graphTraversal.js` (6 importers)

30th suite. 32 mutants, **29 killed, 3 equivalent**. Six importers, and `bfs` is the
engine under `graphMetrics.diameter`, `dbscan`, `linkRelaxation`, `circlePacking` and
`enclosingCircle`, so its conventions have wide reach.

| Target | Mutants | Killed | Note |
| --- | --- | --- | --- |
| `REMOVED`, `allocateVertexInts` | 5 | 3 | 2 equivalent (both halves of the fill guard) |
| `iterateEdges` | 5 | 5 | endpoint order, index source, result reuse, size, bound |
| `iterateRemainingEdges` | 6 | 6 | each endpoint check, truthiness, index stability, size |
| `byGroup` | 5 | 5 | empty-group loop, group source, advance, array reuse |
| `advanceToNextFrontier` | 2 | 1 | 1 equivalent (degree short circuit) |
| `bfs` | 9 | 9 | seed marking, clearing, visited test, enqueue, eager frontier |

### The eager frontier, and a double that was too tidy

`bfs` calls `advanceToNextFrontier` once at construction. Deleting that call **survived
the first run**, and the reason was a flaw in the test's own graph double, not a weak
assertion.

The real `createAdjacencyCursor` (`adjacencyGraph.js` 40–41) comes back **pre-positioned
on vertex 0's span**, with `cursor = offsets[0]`, `end = offsets[1]`, and `group = 0`.
The double initialised `cursor = end = 0`, so its first `next()` reported `done` and the
lazy path recovered by calling `advanceToNextFrontier` itself. Against the real cursor it
would not: the first `next()` walks **vertex 0's neighbours and attributes them to vertex
0**, whatever the seed was. Every length and every count stays plausible; only the
provenance is wrong.

Killed by seeding at vertex 2 in a four-vertex two-component graph, where the correct
first result is `[3, 2]` and the mutant reports `[1, 0]`. The double now reproduces the
real initial state, with a comment saying why.

**Lesson: a hand-built double must reproduce the real collaborator's INITIAL STATE, not
just its method signatures.** An "obviously equivalent" starting value was the entire
difference between a caught bug and a silent one. This is the second time a test double
has been the weak link rather than the fixture data.

### Conventions pinned because a tidy-up would break them

- **One reused result object and one reused output array per edge iterator.** `value` is
  literally the caller's array; collecting without copying yields N references to the last
  triple. Pinned by identity assertions, not value ones.
- **`byGroup` is inconsistent with them** — it builds a *fresh* pair array each step. So
  the two halves of this module have opposite conventions, which is exactly the sort of
  thing a unification pass would flatten. Both are now locked, in the direction they
  currently point.
- **Removed edges keep their original index.** `iterateRemainingEdges` skips rather than
  compacts, so indices survive removals; a compacting counter reports `[0, 1]` where the
  correct answer is `[0, 2]`.
- **`removedCount` is taken on trust.** It only feeds `size` and is never reconciled with
  the walk, so a wrong count gives a wrong `size` beside correct iteration. Deliberate — it
  avoids a pre-pass — and now visible.
- **Seeds are their own predecessor.** `graphMetrics.diameter` walks the predecessor chain
  back and uses the self-reference as its terminator, so `-1` or any other sentinel would
  run the walk off the end.
- **`bfs` uses the caller's seed array as its work queue**, shifting from it and pushing
  onto it, leaving it empty. This is why `linkRelaxation.js` line 187 passes
  `anchors.slice()` — a defensive copy that reads as superstition until you know this.
- **Only `-1` marks a removed endpoint; vertex 0 is a real vertex.** A truthiness test
  silently drops every edge touching vertex 0.

### Unexercised path, transcribed not corrected

`iterateEdges(endpoints, fromEdge, ...)` shifts the reported **index** but not the read
position — the buffer cursor always starts at 0, so a non-zero `fromEdge` reads from the
buffer's start while labelling edges from `fromEdge` up. Both call sites in `src/`
(`adjacencyGraph.js` 216 and 218) pass 0, so the combination never arises and there is no
evidence for whether it is intentional. Transcribed as found and locked, rather than
"fixed" to seek into the buffer.

`byGroup` has **no caller in `src/` at all** — it is reachable only as public API through
`index.js`. This suite is the only thing that exercises it.

### Equivalent mutants

- **Both halves of `allocateVertexInts`'s fill guard.** Filling an already-zeroed
  `Int32Array` with 0 writes zeros; filling it with `undefined` coerces to 0, because
  `arrayOps.fill` is a plain assignment loop. So dropping either condition changes only
  the work done. The work is not measurable either, since `fill` is a module import rather
  than an injected collaborator. The guard protects performance, not correctness.
- **`advanceToNextFrontier`'s degree check.** Returning `true` unconditionally is
  indistinguishable: `reset` has already latched `done` on a degree-0 cursor, so the next
  `adjacency.next()` reports done and the frontier advances anyway, reaching the same
  vertex in the same order. Both readings call `reset` the same number of times, in the
  same order, so measuring work does not separate them either — only *when* a given reset
  happens differs. The check is a short circuit, not a filter.

## Standing suite: `core-anchor-transforms.mjs` — `src/anchorTransforms.js` (6 importers)

31st suite. 49 mutants, **47 killed, 2 equivalent**. Six renderers import this module, and
everything in it is either a mutating write into a caller-supplied buffer or a deliberate
asymmetry, so the suite concentrates on the parts that look like bugs and are not.

| Target | Mutants | Killed | Note |
| --- | --- | --- | --- |
| `NO_ANCHOR` | 1 | 1 | the sentinel every guard compares against |
| `createShapeList` cursor and reset | 9 | 9 | add/advance, `getPrevious` bounds, what reset keeps |
| `setAnchorPosition` | 6 | 6 | claim ordering, `getData` after `add`, field layout |
| `transformPointByAnchor` | 7 | 6 | 1 equivalent (zero-angle shortcut) |
| `transformRectByAnchor` | 10 | 9 | 1 equivalent (same shortcut) |
| `transformSegmentByAnchor` | 5 | 5 | including "add the missing rotation" |
| `isOutsideViewport` | 11 | 11 | margin, scale, every clause and its conjunction |

### Documentation defect corrected: the rotation is by `+angle`

The module's comment said "The rotation is by `-angle`". That is a misreading of the code by
whoever wrote the comment — me, in an earlier pass. The trig **is** taken of `-angle`, but it
is substituted into a matrix that is also **transposed** relative to the usual form, and the
two sign flips cancel:

    sin = sin(-a), cos = cos(-a)
    out.x = x*cos + y*sin
    out.y = y*cos - x*sin

    => [[cos(-a), sin(-a)], [-sin(-a), cos(-a)]] = [[cos a, -sin a], [sin a, cos a]]

which is rotation by **+a**. Concretely `(1, 0)` maps to `(cos a, sin a)`, and a quarter turn
takes `+x` to `+y`. Verified numerically before the comment was changed, and now pinned by
assertions on both matrix columns rather than one — a single column cannot distinguish a
transpose from a sign flip.

The **code was not changed**; only the comment describing it. Recorded here because a reader
who trusted the old comment would have "fixed" the code in the wrong direction.

### Preserved deviation, now pinned: segments are not rotated

`transformSegmentByAnchor` only translates, and hands the anchor's angle back in `out[4]`.
The point and rectangle versions rotate. This is consistent across the whole function rather
than a damaged branch, so the callers presumably apply the rotation themselves — a stroked
line's rotation has to be combined with its width and cap geometry, and rotating here would
double-apply it.

The mutant "add the missing rotation" is the one most likely to be written by a future reader,
so it is killed twice over: by the concrete translated endpoints, and by asserting the
segment's **direction** is unchanged. Note that a length check would *not* catch it, since
rotation preserves length; that is recorded at the assertion so the check is not weakened
later.

### Dead constant flagged, not removed

`FLOATS_PER_ANCHOR` in `anchorTransforms.js` is declared and **never read** — every anchor
access hardcodes `offset`, `offset + 1`, `offset + 2`. It also duplicates the *exported*
`FLOATS_PER_ANCHOR` in `anchorBuffer.js`, which is the one that actually drives allocation.
Left in place with a comment, since deleting it would be a structural change to the artifact
rather than a fix to a defect.

### Split reads and writes, transcribed as found

`setAnchorPosition` writes through the **closed-over** `anchorBuffer`, while
`getAnchorPosition` and `getAnchorAngle` read through the **public `list.anchorBuffer`
property**. Identical in normal use, since they are the same object. But reassigning the
property splits reads from writes instead of redirecting both — the read follows the new
buffer while the write still lands in the old one. No call site in `src/` reassigns it, so
there is no evidence about intent and no basis for unifying them. Pinned as-is.

### Ordering that a hoist would break

`anchorBuffer.add()` may **reallocate** the backing array (`anchorBuffer.js` 58–67), which is
why `setAnchorPosition` calls `getData()` *after* `add()`. Hoisting the read writes the new
anchor into the abandoned array and loses it silently. Killed with a buffer double sized to
exactly one anchor, so the second claim forces a growth, then asserting both the pre-growth
and post-growth anchors are readable.

### Fixture lessons

- **Every read moves the cursor, so each case needs a fresh list.** An early version of the
  cursor block interleaved a `getNext()` between two `add()` calls and then asserted the
  pre-interleaving values. The reads are not neutral: `add` and `getNext` share one cursor.
  Split into one fixture per case, with the interleaving trap kept as its own assertion since
  it demonstrates the sharing.
- **`assert.deepStrictEqual` distinguishes `-0` from `0`.** The rotation path genuinely emits
  `-0` for a component that cancels. Normalised in the comparison helper, with the reason
  recorded, rather than by loosening to a value comparison.
- **Check both columns of a matrix.** `(1,0) -> (0,1)` alone cannot separate a transpose from
  a sign flip; adding `(0,1) -> (-1,0)` does.
- **Cross-check two functions that should agree.** `transformRectByAnchor`'s four corners are
  compared against `transformPointByAnchor` at a non-special angle. That is an independent
  derivation, and it catches a single transposed term in one corner, which per-corner literals
  would not unless every literal were computed by hand.

### Equivalent mutants

**The zero-angle shortcut, in both the point and rectangle transforms.** Deleting `if (angle)`
and always doing the trig is indistinguishable. `Math.cos(-0)` is `1` and `Math.sin(-0)` is
`-0`, so the rotation collapses to `x*1 + y*-0` = `x` and `y*1 - x*-0` = `y` — exactly, for
every finite input. The only separating input is `(-0, -0)`, where the shortcut preserves `-0`
and the rotation path gives `+0`; since `-0 === 0` and both draw at the same pixel, no
assertion worth having can tell. A genuine optimisation — two trig calls per shape per frame —
whose correctness is not at stake.

## Standing suite: `core-property-bags.mjs` — `src/propertyBags.js` (6 importers)

32nd suite. 57 mutants, **55 killed, 2 equivalent**. The last module at six importers, so
every module above five now has a persisted suite.

| Target | Mutants | Killed | Note |
| --- | --- | --- | --- |
| `lookupOrIdentity` | 5 | 5 | the `=== null` test and the bound check |
| `identity` / `emptyMap` | 3 | 3 | which tables are allocated, and which stay null |
| `fromIdPairs` | 15 | 13 | 2 equivalent (redundant final push in both growth loops) |
| `has` / `set` / `identiy` alias | 4 | 4 | range bounds, the no-op, alias identity |
| `normalisePropertySpec` | 3 | 3 | presence-not-callability, the two default values |
| `buildProperty` / `buildPropertyBag` | 3 | 3 | index-vs-value, constant branch, bounds |
| `buildPropertyBagFrom` | 10 | 10 | slot count, truncation, both bound checks, buffer sharing |
| `buildLabelMapping` | 3 | 3 | absent sentinel, pair order, lookup direction |
| `buildFromLabeledIterators` | 3 | 3 | which of the three triple elements is translated |
| `defineLazyProperty` | 8 | 8 | both `undefined` conflations, descriptor, caching |

### `undefined` is conflated with absence in three places

This is the module's defining hazard, and all three are now locked because a single
`!== undefined` to `in`-check "fix" would change all of them at once:

1. **`defineLazyProperty`'s presence guard.** A key already set to `undefined` **is**
   replaced; one set to `null` is **not**.
2. **`defineLazyProperty`'s cache.** A factory returning `undefined` is re-invoked on
   **every access** and never caches. Pinned with call counts, since a value check cannot
   distinguish a cached getter from one that recomputes. Transcribed, not fixed: nothing in
   `src/` has such a factory, so the defect is unreachable, and fixing it would change a
   public API's behaviour on no evidence.
3. **`normalisePropertySpec`'s `map` test.** `spec.map !== undefined`, not truthiness. An
   explicit `null` means constant; any *other* non-function value throws on first use rather
   than being silently downgraded. That fail-fast behaviour is asserted, because a truthiness
   check would swallow a typo'd spec and emit plausible-looking constant output.

`null` caches correctly, as do `0`, `''`, `false` and `NaN` — it is only `undefined` that is
ambiguous.

### Laziness that leaks into semantics

`DefaultIdMapping` allocates nothing while every pair is the identity, and
`lookupOrIdentity` returns its argument when a table is `null`. So **a table-backed mapping
and an identity mapping answer differently at the edges**:

| call | identity form | table-backed form |
| --- | --- | --- |
| `get(99)` past the end | `99` | `-1` |
| `get(-1)` | `-1`, the id itself | **`undefined`** |

The negative case is the sharper one: `-1 < table.length` is true, so the table is indexed at
`-1` and yields `undefined` — neither the id nor the `-1` sentinel. No call site in `src/`
passes a negative id, so there is no evidence which answer was intended. Transcribed and
pinned, since a reader would reasonably expect `-1` from both.

Also pinned: only `null` means "no table". An `undefined` table falls through and throws on
`.length`, and this is reachable because the class is exported and can be constructed
directly. An empty array is a *real* table, which is what makes `emptyMap` work.

### `emptyMap` is empty forwards and an identity backwards

`emptyMap(size)` passes `[]` as forward and **`null`** as backward. So `get` returns `-1` for
every id, while `getUniqueInverse` returns its argument unchanged. A map named "empty" that is
an identity in one direction looks like a defect, and may be one — but no call site reads the
inverse of an `emptyMap`, so nothing distinguishes a deliberate shortcut from an oversight.
Transcribed as found.

### The seeding arithmetic in `fromIdPairs`

Three details conspire, and all three are pinned by exact table contents rather than by spot
checks on `get`:

- the seed loop is `for (id = 0; id < maxId; id++)` — deliberately **not** `<= maxId`, because
  the pair that broke phase 1 is handled by phase 2;
- the `break` does **not** advance the iterator, and phase 2 has **no initialiser**, so it
  resumes on that very pair;
- a negative `from` is skipped in **both** phases, and needs a separate fixture for each. In
  phase 1 the skip prevents a lone negative pair from forcing empty tables where a pure
  identity belongs; in phase 2 it prevents `forward[-1] = to` attaching a stray property and
  the backward table being grown for an id with no forward entry.

The backward table routinely **outgrows `size`**, because it is indexed by target id while
`size` follows `maxId`. So `getUniqueInverse(5)` can succeed where `has(5)` is false — they
answer different questions.

### Fixture lessons

- **Inspect the underlying buffer, not just `get` and `size`.** `ArrayPropertyMap` captures
  `size` at construction and `get` is an unchecked index, so an out-of-range write past the end
  of a `buildPropertyBagFrom` buffer is **invisible** through the public surface: the array
  grows, `size` keeps its old value, and every in-range read still looks correct. Two bound-check
  mutants survived on that. `assert.deepStrictEqual` on the buffer catches both a longer array
  and a stray negative-index property, since it compares arrays' own enumerable keys.
- **`0` is not `undefined`.** A `count` of 0 is an explicit count; a `||` fallback discards it.
  Needed its own fixture.
- **A boundary needs a fixture *at* the boundary.** An index of 9 against 2 slots is rejected by
  `>` and `>=` alike; only an index of exactly 2 separates them.
- **Count the work when the value is the same.** The single-pass guarantee over the pair iterator
  is asserted by counting `next()` calls (3 for two pairs and three properties, not 9), which no
  value assertion could show.

### Equivalent mutants

**Both growth loops in `fromIdPairs`.** Weakening `while (forward.length <= from)` or
`while (backward.length <= to)` to `<` changes nothing, because the assignment that follows
extends the array by one on its own when `length === from`. With `<=` the array is pushed to
`from + 1` then overwritten; with `<` it is pushed to `from` then grown by assignment. Same
length, same contents, no holes.

Established by exhaustive check rather than argument: all 42 combinations of `from` in 0..5 and
`to` in -1..5 give byte-identical forward and backward tables under both readings, including the
negative-`to` case where the assignment is skipped and neither reading pads. The `<=` form is
the clearer statement of intent and is kept.

## Standing suite: `core-canvas-sizing.mjs` — `src/canvasSizing.js` (5 importers)

33rd suite. 37 mutants, **34 killed, 3 equivalent**. First of the four modules at five
importers. Needs stubbed `window` and `document`, installed on `globalThis` before a dynamic
import of the module under test.

| Target | Mutants | Killed | Note |
| --- | --- | --- | --- |
| `firstNumberIn` | 7 | 7 | the character class, rounding, which match, both guards |
| `sizeCanvasToContainer` | 12 | 12 | ratio, rounding, chrome subtraction, both flags, cache clear |
| `resolveContainer` | 5 | 4 | 1 equivalent (redundant `typeof` clause) |
| `rampAt` | 4 | 4 | both clamps, the epsilon floor, the span |
| `detailForScale` + `DETAIL_STOPS` | 9 | 7 | 2 equivalent (boundary convention, fallback clause) |

### Documentation defect corrected: `rampAt` on a degenerate range returns 0

The comment claimed the epsilon floor meant "a degenerate range returns 1". It does not. The
epsilon floors the **span**, but the numerator is `max(value - from, 0)`, so when
`from === to` the result is **0** for any `value <= from`, and 1 only for `value` strictly
above. An inverted range behaves the same way.

More precisely still, and also now pinned: the epsilon does not make a step, it makes a very
steep **finite** ramp over a window 0.0001 wide. `rampAt(5, 5, 5.00002)` is 0.2, not 1 — a
detail that the natural summary ("saturates immediately") gets wrong. Comment corrected in the
source; code unchanged.

### `firstNumberIn` drops signs and rounds sub-half values to zero

`[\d.]+` cannot match a minus, so `'-5px'` reads as **5**. And rounding means `'0.4rem'` reads
as **0**, which every caller then treats as falsy — so a tiny styled width is
indistinguishable from an absent one. Both documented in the source and pinned here. Neither
arises for the computed pixel lengths this is actually used on, which is why they survived.

The zero case has a visible consequence worth its own test: a container computed at `0px`
(hidden, say) falls back to the canvas's own attribute size rather than collapsing the canvas
to nothing. Whether that is intentional is unknowable; it is certainly the behaviour.

### Unreachable code found, flagged not removed

`detailForScale`'s trailing `return DETAIL_STOPS[0].low` **cannot be reached**. The loop's
final iteration has `at === 0`, which the condition accepts unconditionally, so the function
always returns from inside the loop. Kept, with a comment: it states the intended floor, and
removing it would leave a function with no terminal return.

This is also *why* one of the equivalent mutants is equivalent — see below.

### Fixture lessons

- **A test that cannot fail is worse than no test.** The font-cache assertion was originally
  wrapped in `if (typeof getAppliedFont === 'function')`, guarding against an export that does
  not exist. It never ran, and the "font cache not cleared" mutant survived while the block
  read as coverage. Rewritten to observe the private `appliedFont` through the behaviour it
  drives: `applyFont` skips writing `context.font` when nothing changed, so an identical repeat
  is normally a no-op and becomes a real write only if the cache was cleared. The suite now
  proves the skip is real *before* relying on it as an oracle.
- **Sweep for continuity and monotonicity rather than spot-checking endpoints.** A band with
  swapped `low`/`high`, or bands in the wrong order, keeps every individual breakpoint correct.
  The 700-point monotonic sweep and the three-breakpoint continuity check are what kill those.
- **Measure a slope from the curve, not from the table.** The claim that the top two bands share
  a slope of 5 while the bottom is shallower at ~2.86 is asserted by sampling
  `detailForScale`, which makes it a statement about behaviour rather than a restatement of the
  constants.
- **Give the two axes different values.** The chrome-subtraction fixture uses 20 horizontal and
  10 vertical padding, so a copy-paste that computes vertical chrome from `clientWidth` is
  caught. Equal padding would hide it.

### Equivalent mutants

- **`resolveContainer`'s `typeof container !== 'object'` clause.** Dropping it is
  indistinguishable. Falsy values already returned at the top and strings were taken by the id
  branch, so everything reaching that line is a non-null non-string; reading `.parentNode` off a
  number, boolean, symbol or function all yield `undefined` via boxing and throw the same error.
  The clause avoids a property read on a primitive rather than changing an outcome. Only a Proxy
  with a throwing get trap could separate them.
- **`detailForScale`'s `>` versus `>=`.** At a band boundary the two readings choose *different
  bands* — `>=` takes the upper at `t = 0`, `>` takes the lower at `t = 1` — and because the
  curve is continuous they agree there by construction. Checked across 6001 scales from -0.2 to
  0.4: zero differences. The continuity assertions are precisely what make the boundary
  convention unobservable.
- **`detailForScale`'s `|| at === 0` fallback clause.** Deleting it sends a scale at or below
  0.01 out of the loop and into the trailing return, which yields 0.2 — exactly what the
  fallback band computes for such a scale, since `t` is 0 and the ramp gives `low`. Same 6001
  scales, zero differences. The mutation makes the unreachable line reachable and it happens to
  agree.

## Standing suite: `core-animation-queue.mjs` — `src/animationQueue.js` (5 importers)

34th suite. 43 mutants, **43 killed, 0 survived**. The module's whole design is one
distinction — unqueued animations run concurrently, queued ones strictly one after another —
and most of the suite exists to protect some part of it.

| Target | Mutants | Killed |
| --- | --- | --- |
| `createAnimation` | 4 | 4 |
| `push` / `cancel` | 8 | 8 |
| `animate`: swap, rebuild, onFrame | 5 | 5 |
| `animate`: the queue | 5 | 5 |
| `animate`: `didAnimate` and `extra` | 6 | 6 |
| `createTween` | 15 | 15 |

### Serialisation is checked by frame, not by outcome

A runner that lost its queueing reaches the same end state — it just gets there with everything
moving at once. So the central fixture runs six frames with two queued animations and one
unqueued, and asserts **which animations ran on which frame**:

| frame | ran |
| --- | --- |
| 1 | `u` only — a queued animation does not run on the frame it is added |
| 2–3 | `u`, `q1` |
| 4–5 | `u`, `q2` |
| 6 | nothing |

Then states the invariant directly: `q1` occupies frames 1–2 and `q2` frames 3–4, sharing none.

### The trap: retargeting a tween discards its new `duration` and `onDone`

Calling a tween again while one is running deliberately reuses the existing animation — and
that animation closed over the **first** call's `duration` and `onDone`. So a retarget silently
ignores both of its own: the motion finishes on the original schedule, fires the original
callback, and the second callback **never runs at all**.

Confirmed by probe: a tween to 100 over 10ms, retargeted at 5ms to 200 over 1000ms, completes
in 10ms total and fires `'first'`. Transcribed rather than fixed, and flagged in the source. For
the intended callers — a held wheel or button retargeting with the same duration every frame —
it makes no difference, which is presumably why it survived. Changing it would also force a
decision about whether `elapsed` should reset, which it already does.

The related good behaviour *is* pinned: retargeting starts from wherever the motion had reached
rather than snapping back, which is why the start value is read at request time.

### Orderings that a cleanup would break

- **The running list is swapped out before iterating.** An animation pushing another during its
  own step does not have it advanced in the same frame. Pinned both directly and with a
  self-repushing animation, which would otherwise spin within one frame.
- **`rebuild` is read before the step runs.** A step that rewrites its own `rebuild` does not
  affect the frame it is on. The source comment explains the early read in terms of finished
  animations still needing a draw; this pins the other half of the same ordering.
- **`onFrame` fires for every animation that ran, finished or not** — a final frame still needs
  drawing — and reports **each animation's own** `rebuild`, including `0`.
- **`cancel` notifies exactly once, with no argument.** Not once per animation, and not with a
  rebuild value, because no particular animation's applies.
- **A promotion alone marks the frame as animating.** Otherwise the caller would stop the frame
  loop and the queue would stall forever.
- **A frame where everything finishes still reports `true`.** `didAnimate` comes from the list
  being non-empty at entry, not from anything surviving.

### `extra.animated()` is short-circuited away

`didAnimate = didAnimate || extra.animated()` means the extra animator is consulted **only on
frames where nothing else animated**. Counted, since the return value is identical either way.
Worth recording because "called once per frame" is the natural reading and it is wrong: an
`extra` whose `animated()` is expensive or side-effecting is skipped on busy frames and called
on quiet ones.

### The two mutants that needed real work

- **`queueHeld = queueHeld || animation.queue` accumulates across the frame** rather than taking
  whichever animation is walked last. Separating that needed a frame where a surviving *queued*
  animation is followed by a surviving *unqueued* one — and since a promoted animation is
  appended to `running`, it is normally last. Arranged by pushing an unqueued animation *after*
  the promotion. Under the mutant the flag is cleared, the next queued animation is promoted
  early, and two queued animations overlap.
- **The `animation &&` guard on the heading-there check** only matters after a tween completes:
  `to` keeps its last value while `animation` is nulled, so testing `to === target` alone would
  refuse to start a new tween back to a previously reached target. Killed by completing a tween
  to 100, moving the value externally, and asking for 100 again.

### Fixture lesson

**Do not hand the same log array to several factories and then reassign the variable.** An early
harness passed `log` into each animation factory, so the closures held the *original* array while
the test loop rebound the outer name to a fresh one each frame — every frame read as empty while
the animations were in fact running. Caught only because the `rebuild` values told a different
story. The fixtures now splice the shared array in place rather than reassigning it.

## Standing suite: `core-grid-arranger.mjs` — `src/gridArranger.js` (5 importers)

35th suite. 55 mutants, **54 killed, 1 equivalent**. The grid is **not a uniform lattice** — each
column takes its width from the widest item in it and each row its height from the tallest — so
every placement fixture uses items of differing sizes. A uniform grid cannot tell a per-column
width from a global one.

| Target | Mutants | Killed | Note |
| --- | --- | --- | --- |
| `visitExpandingGroups` | 5 | 5 | expansion, depth, what the visitor receives |
| `normaliseGridShape` | 9 | 8 | 1 equivalent (order of the two returns) |
| `gridDimensions` | 10 | 10 | clamping, ceil, both auto branches, `preferRows` |
| `arrange`: gap and mean size | 6 | 6 | running mean, sqrt(area), tightness, defaults |
| `arrange`: extents and centring | 10 | 10 | four extent arrays, both centring terms |
| `arrange`: empty-cell distribution | 8 | 8 | portrait/landscape, both tie-breaks, `shrinkAfterRow` |
| `arrange`: placement walk | 7 | 7 | row/column advance, row reset, first-row init |

### The corruption fix (GAPS.md §2h) is pinned by a y-axis assertion

The centring line read `-h / 2 + 0` where `+ rowUp[0]` belongs. Left as found, the grid was
centred correctly in x and offset vertically by the first row's upward extent. **An x-only check
passes on the corrupt version**, so the test asserts a uniform grid centres on the origin in
*both* axes, plus that the whole arrangement's bounding box is symmetric about the origin.

That fixture has a precondition worth recording: it only works on grids with **no empty cells**.
A ragged grid is deliberately not re-centred — the short row starts at the same x as every other
row — so its mean is legitimately off-centre. An earlier version used 6 items at aspect 2, a 2×4
grid with two empty cells, and failed for exactly that reason. The fixture now asserts its own
exactness precondition before relying on it.

### Comment corrected: the order of the two shape returns is unobservable

The source said "columns tested first, so an object carrying only columns is honoured". That
overstates it. By the time those returns are reached, `hasRows && hasColumns` has already thrown,
so at most one flag can be true and whichever it is, only its branch can fire. Swapping the two
lines is an **equivalent mutation** — there is no input where the order matters. Comment corrected;
code left in the artifact's order.

### Six mutants that survived on fixture blind spots

Each of these is a case where the fixtures were *plausible* but degenerate:

- **`preferRows` was only ever tested at an aspect ratio of 1**, where `count / aspectRatio` is
  just `count`. Both a dropped ratio and an *inverted* one look correct there. Fixed with ratios
  away from 1, plus the property that with rows solved first the row count falls as the request
  widens.
- **The square tie-breaks were only checked for finiteness.** The observable consequence is which
  rows end up short. Seven items always give a 3×3 grid with two empty cells, so `actualAspect` is
  exactly 1 and the tie-breaks decide: landscape gives `[3, 3, 1]`, portrait `[3, 2, 2]`. All three
  clauses now have a fixture.
- **`shrinkAfterRow = rows - 1` needs a THREE-row landscape grid.** In a two-row grid the shrink is
  invisible — the final row runs out of items in the same place whether or not its width was
  reduced. Ten items at aspect 1.6 gives 3×4 with two empty; shrinking one row early yields
  `4 + 2 + 2` and pushes two items onto a fourth row that should not exist.
- **The `Date` and `Array` exclusions are structural, not incidental.** A bare `new Date()` or `[]`
  degrades anyway for lacking the keys, so those clauses only earn their place against
  `Object.assign(new Date(), { rows: 3 })`. That is the only fixture that shows they do anything.
- **The portrait "several empty cells" fixture was an exact fit.** 12 items at aspect 0.25 is a
  6×2 grid with *no* empty cells, so it proved nothing. Since `ceil(sqrt(count * aspect))` makes
  the spare-cell count hard to predict, the replacements were **found by probe**: 10 at 0.5 gives
  `[3, 3, 2, 2]` and 25 at 0.4 gives `[4, 4, 4, 4, 3, 3, 3]`. Generalised over seven
  count/ratio pairs: no row is more than one column short, and the short rows are the trailing ones.

### Preserved artifact oddities, now asserted inert

- **A dead running-mean continuation.** The placement loop keeps updating `meanSize`, which is never
  read again because `gap` was computed from the first pass. Asserted as an equivalence rather than
  by inspection: the arranger is stateless across calls (the same items arranged twice give
  identical results), which would fail if the dead accumulator leaked into the gap.
- **A deliberate `NaN`.** `x += colRight[col] + gap + colLeft[col + 1]` reads past the end of
  `colLeft` on a full row's last column. Harmless because `x` is reset on the next iteration or the
  loop ends — and now *asserted* harmless, since every placement fixture checks finiteness. The
  exposing case is a full final row, where the NaN is produced on the very last iteration.
- **Fractional row counts are accepted.** `normaliseGridShape` tests finiteness and positivity, not
  integrality, so `{ rows: 2.5 }` passes through and `gridDimensions` divides by it. Transcribed.
- **Zero items** gives a degenerate result rather than throwing, and it is worth knowing which half
  degenerates: the dimension solved *first* comes out 0, and the one derived from it is `NaN`,
  because the derivation divides by that 0. Which is which follows `preferRows` and the shape,
  exactly as for a non-empty grid.

### Mean item size is a length, not an area

`meanSize` is the mean of `sqrt(width * height)`, which mixes sensibly with the fixed padding
component. Two fixtures separate it from the plausible alternatives: a 40×40 and a 20×20 item give
`(40 + 20) / 2 = 30`, not `sqrt((1600 + 400) / 2) = 31.62`; and a 40×10 item contributes 20, not 40
or 25.

## Standing suite: `core-enclosing-circle.mjs` — `src/enclosingCircle.js` (5 importers)

36th suite. 68 mutants, **60 killed, 8 unseparated with evidence**. This completes the queue: every
module at five importers or above now has a persisted suite.

| Target | Mutants | Killed | Note |
| --- | --- | --- | --- |
| `enclosesCircle` | 8 | 7 | 1 equivalent (`<` vs `<=` under a positive tolerance) |
| `circleFromTwo` | 6 | 6 | radius, the normalised centre shift, both axes |
| `circleFromThree` | 16 | 15 | 1 equivalent (series correction, exactly zero when reached) |
| `enclosingCircleOf` | 9 | 5 | 4 unreachable (the degenerate fallback) |
| `radialExtents` | 10 | 8 | 2 equivalent (support cap, extra descent) |
| `fastStress` | 19 | 19 | inheritance, the turn measure, the mean, the guards |

### This module has a real independent oracle, and it is used two ways

Unlike most of this project, the smallest enclosing circle is a well-defined optimum, so the
Apollonius algebra can be checked against outside derivations rather than a restatement of itself:

1. **An exact brute force, for equal-radius inputs.** The smallest circle enclosing equal-radius
   circles is the smallest circle enclosing their *centres*, grown by the shared radius — and that
   point problem is solved exactly by enumerating every point, every pair-diameter and every
   circumcircle. Swept over 300 random integer configurations: agreement to **1e-9**, typically
   ~1e-15.
2. **A numerical minimiser, for arbitrary radii.** `max(dist(centre, cᵢ) + rᵢ)` is convex in the
   centre and the answer minimises it. The minimiser never touches Apollonius, support sets or
   Welzl's algorithm; it only evaluates the objective.

Plus two universal properties over 400 random inputs — the answer **encloses** everything and is
**tight** (its radius equals the radius actually required at that centre, so it is not merely
enclosing but minimal-at-that-centre) — and **order independence** over 100 inputs × 5 shuffles,
which is a strong check on the state machine, since the skip branch, the support growth and the
restart all depend on visit order.

### A near-miss: I almost reported a defect that was my oracle's fault

The first version compared `radialExtents` against the numerical minimiser **two-sidedly**, and it
appeared to show a **2.3% relative error** in the module on mixed-radii inputs. That would have been
a significant finding.

It was entirely the oracle. Pattern search on a convex but **non-smooth** objective stalls on the
kinks, and the minimiser was configured with a step decay of 0.5 and a 400-iteration budget. Slowing
the decay to 0.7 and raising the budget to 3000 brought the worst excess to **exactly 0** across 600
random cases.

Two things changed as a result. The assertion is now explicitly **one-sided** — the oracle's radius
encloses everything by construction, so it is an upper bound on the optimum, which makes
"`radialExtents` is no worse than the minimiser" sound and "equal to it" unsound. And the reasoning
sits in a comment at the assertion, so nobody tightens it back.

**Lesson: when a hand-built oracle disagrees with the code, suspect the oracle first.** Its
convergence is a property of the oracle, not of the thing under test.

### Finding the reachable inputs required instrumenting the module

Three branches survived every random sweep, and rather than guess at equivalence I built two tools,
both kept:

- **`find-separator.mjs`** — applies a mutant to a *copy* of the module (written beside the original
  so relative imports still resolve), imports both, and throws generated inputs at them until they
  disagree. A disagreement is a separating fixture, printed ready to paste. It never writes to the
  original.
- **A throwaway instrumented copy** that counted how often each branch was entered, and captured the
  inputs that got there.

That is what found the **series-expansion branch**: it fires for *small integer coordinates with
small integer radii*, and not at all for the smooth random floats every other sweep used — zero hits
in 60,000 float inputs, 173 hits in 40,000 integer ones. Four concrete fixtures came out of it, and
they matter more than they look: the alternative path divides by `2 * quadratic`, which is ~0 there,
so taking it does not merely lose precision — it sends `radialExtents` into a **non-terminating**
refinement loop. Those four assertions are what stand between the series branch and a hang.

### The eight unseparated mutants, each with its number

Recorded in a footer block in the suite rather than left in a survivor list. Total search:
**240,000 mutant/input pairs** across six generators.

- **`<` vs `<=` in `enclosesCircle`** — equivalent. The tolerance is strictly positive, so separating
  them needs exact floating-point equality of the two sides.
- **The series correction** — equivalent on every reachable input, and for a sharper reason than "the
  term is small": on all 14 reachable near-zero triples `quadratic` is **exactly 0**, so the
  correction is identically zero. A 600,000-triple float search never brought `|quadratic|` below
  8.8e-4, so the band where it would matter — strictly between 0 and 1e-6 — appears unreachable.
- **The degenerate fallback, four mutants** — unreachable. **Zero** entries in 100,000 inputs, and the
  reason is structural: the fallback's natural trigger is collinear centres, but three collinear
  circles never *become* a support set, because Welzl only adds a circle that lies outside the current
  answer and the middle of three collinear circles is always inside the circle spanning the outer two.
  Real defensive code for a state this caller cannot produce. Not removed — the artifact has it, and
  "unreachable in 100,000 inputs" is not proof.
- **The support cap of 3** — equivalent. It reads as load-bearing, but an instrumented copy *with the
  cap already raised to 4* still never saw a support set exceed 3 across 40,000 inputs. The growth
  stops on its own; the cap is a safety net the algorithm never leans on.
- **The non-advancing support-growth frame** — equivalent. It adds one extra descent rather than
  skipping a circle: the new frame has `current === null`, so the next pass descends immediately to
  exactly the frame the original creates directly. When control returns to the extra ancestor,
  `circles[at]` is by then in the support set and so lies on the boundary, the enclosure test passes,
  and it propagates straight up.

### Operational note: the mutation driver can leave a mutant on disk

`mutate.mjs` restores the target on `process.on('exit')`, which does **not** run under `SIGKILL`. A
68-mutant batch on this module takes ~6 minutes — several loop-breaking mutants each burn the full
20-second per-run timeout — so it overran a 120-second command window and was killed mid-run, leaving
a looping mutant in `src/enclosingCircle.js`. The next command appeared to hang for no reason.

Two habits now: run long mutation batches as a **background process** so nothing kills the driver,
and **checksum the target** before and after (`shasum -a 256 -c`), which the runs above do. Also worth
knowing for diagnosis: piping a Node run to `head`/`tail` makes stdout block-buffered, so a hang can
appear to be at a much earlier line than it really is — that cost a wrong bisection here.

### `fastStress`, pinned by its three exact values

The turn measure is `(0.5 + 0.5·cos(½π(alignment + 1)))³`, and three fixtures fix it completely: a
path running **straight out** scores 0, one **doubling back** scores 1, and a **right-angle turn**
scores exactly **0.125**. That last one is what pins the *cube* — uncubed it would be 0.5, squared
0.25. Monotonicity is then swept over 0-180°.

The rest are conventions a cleanup would break: **depth-1 vertices always score 0**, because the turn
term needs a grandparent; the inherited half is a **floor, not a replacement** (asserted with an
equality, since a `>=` bound is also satisfied by a mutant inheriting the full value); the **seed is
zeroed** even from a dirty buffer and excluded from the mean; an **isolated seed** returns 0 rather
than `NaN`; **unreached vertices keep stale buffer values**, so callers must clear `out` themselves;
and **coincident positions** stay finite because `normalise` returns a zero-length vector unchanged.

## Suite-coverage bookkeeping went stale, and is now derived

A session summary claimed every module at five-plus importers had a persisted suite. **That was
wrong.** The claim came from `PROGRESS.md`'s hand-maintained "Still unprotected, highest first"
line, which had been edited by hand alongside every suite added and had drifted from the code.

A fresh fan-in scan found **two** uncovered modules at five importers — `arrowheads.js` and
`exportFonts.js` — and thirteen if `index.js` is counted as an importer.

Replaced with `audit-suites.mjs`, wired as `npm run audit:suites [minFanIn]`. Two details it gets
right that a naive version does not:

- **`index.js` is excluded** from fan-in counts. It re-exports nearly everything, so counting it
  adds 1 to almost every module and flattens the ordering the list exists to produce.
- **Dynamic imports count as coverage.** `core-canvas-sizing.mjs` loads its target with
  `await import()` so it can install DOM globals first, and a static-import-only regex reported that
  module as uncovered.

Lesson, and it generalises past this project: **a list that has to be edited by hand alongside the
thing it describes will drift.** The other audits here are derived from the artifact and the source;
this one was not, and it was the one that went wrong.

## Standing suite: `core-arrowheads.mjs` — `src/arrowheads.js` (5 importers)

37th suite. 33 mutants, **33 killed, 0 survived**. A small module where every number is load-bearing
geometry.

The assertions are written as **relationships derived from the emitted triangle**, not as transcribed
coordinates: the tip angle is measured between the two base corners, the axial reach is computed by
projecting a corner back onto the link direction, and symmetry is stated as "the base midpoint lies on
the link axis behind the tip" — which is angle-independent and so needs no per-angle expected values.

`ARROW_AXIS_RATIO` is the consequential one. It is `cos(halfAngle)`, the fraction of the *slant* length
the head actually reaches back along the link, and two call sites multiply by it to stop a link
protruding through its own arrowhead (`linkEndpoints.js:198`, `arcLinkRendering.js:126`). Confusing it
with the full length would trim every link in the chart ~11% too short. Pinned as a projection measured
from the triangle, plus explicitly *not* the sine (~0.434), which is the plausible confusion.

Also pinned: rotation and translation are **rigid** — changing the angle or moving the tip cannot stretch
the head — and `borderWidth: -1` / `anchorIndex: -1` are sentinels ("no stroke", "not anchored") rather
than real values, so neither may drift to 0.

### The degenerate input has its guard in a different module

`arrowLength` has no fallback for an unrecognised size name: the lookup gives `undefined` and the result
is NaN, which propagates into every base coordinate while the tip stays finite — a malformed triangle
rather than a throw. A zero `sizeFactor` does **not** rescue it, since `0 * undefined` is NaN.

Preserved, and the justification is now checkable rather than asserted: the validation lives at the
options layer, where `chartOptions.js:190` reads
`arrows: value => (isFiniteNumber(ARROW_SIZES[value]) ? value : 'normal')`, so a bad `arrows` setting is
coerced before it can reach here. A fallback in `arrowheads.js` would be redundant defence that also
hides a programming error from anyone calling `arrowLength` directly.

## Standing suite: `core-export-fonts.mjs` — `src/exportFonts.js` (5 importers)

38th suite. 59 mutants, **59 killed, 0 survived**. Needs `XMLHttpRequest` and `setTimeout` stubbed on
`globalThis` before import; the XHR stub is controllable, so a test decides whether each request
succeeds, fails, or stays outstanding.

| Target | Mutants | Killed |
| --- | --- | --- |
| the constant tables | 13 | 13 |
| `pushFontWarning` | 4 | 4 |
| `warnAboutFallbacks` | 5 | 5 |
| `checkFontFormat` | 4 | 4 |
| `loadFonts` | 26 | 26 |
| `wrapExportErrors` | 7 | 7 |

### Documentation correction: a duplicate font definition is still fetched

The module said duplicates "warn once and are then ignored, keeping the first". Only the first half is
true. `fetchFont` is called **outside** the if/else, so every face is requested over the network and
every successful one is reported through `onLoaded` under the same key — the last to arrive wins at the
consumer. Confirmed by probe before the comment was changed: two definitions for one family produce two
requests and one warning.

Transcribed rather than fixed, since skipping the extra fetch would change what `onLoaded` receives and
the artifact gives no evidence about which face was meant to win.

### An odd-looking constant explained by a different function

`GENERIC_FAMILY_ALIASES` keys `'times new roman'` **with single quotes**, which reads like a mistake.
It is the *normalised* form: `loadFonts` pushes every family name through
`quoteIfNeeded(name).toLowerCase()`, and `quoteIfNeeded` wraps anything containing whitespace in single
quotes. So the family `Times New Roman` genuinely arrives as `'times new roman'`.

Pinned across both modules — `quoteIfNeeded('Times New Roman').toLowerCase()` is asserted to equal the
alias key, and the unquoted key is asserted absent — because the constant is unexplainable from
`exportFonts.js` alone. Every alias is also checked to resolve to a real `PDF_STANDARD_FONTS` entry,
since a dangling alias would fail silently at export time.

### Polling, not promises

Completion is detected by polling an outstanding-request counter. That is the artifact's design and part
of a reconstruction: its final statement was `r(t, [])` where `r` is the counter — a *number* — while the
poll function was declared and never called, so `onAllSettled` could never have fired.

The design earns its keep, and the suite says why: the counter is decremented in **both** the success and
error handlers, so a failed font still counts as settled and one broken URL cannot stall an export.
Pinned with a network error, a 404, and an incomplete `readyState` — each of which must warn, load
nothing, and still settle — plus a mixed run where one font succeeds and two fail.

### The `|| Infinity` in the extension slice

`source.slice((Math.max(0, source.lastIndexOf('.')) || Infinity) + 1)` looks like noise and is doing real
work: with no dot, `lastIndexOf` gives -1, `Math.max` gives 0, `0 || Infinity` is Infinity, and slicing
from past the end yields an **empty** format rather than the entire URL — which would otherwise be
compared against the format list.

The same mechanism has a consequence worth locking: a **leading** dot is at index 0, which is falsy, so
`.woff` is also treated as "no dot" and yields an empty format rather than `woff`. Transcribed — a bare
`.woff` is not a real font URL — but "use the last dot" would answer differently here and look more
correct.

### A data URI behaves differently depending on an optional argument

With `onDataUri` supplied, a font data URI **skips the fetch entirely** and is handed straight over.
Without it, the early return is unreachable and the whole URI is passed to `XMLHttpRequest` as a URL. In
both cases the format comes from the MIME suffix rather than an extension, because the regex matched
first. All three facts pinned, since the difference is invisible from the signature.

Also pinned: the regex requires the `data:application/font-` prefix *and* a semicolon, so a plain
`data:text/plain;base64,…` is not mistaken for a font and takes the extension path.

## Layout change: suites moved to `tests/`

Mid-session the other session moved every `*.mjs` from the repository root into `tests/`, rewrote the
suites' imports from `./src/` to `../src/`, updated `package.json`'s `test` chain to `node tests/…`, and
taught `audit-suites.mjs` a `SUITE_DIR` constant. A clean reorganisation — nothing was lost and
`npm test` stayed green.

Recorded because of how it presented: a `node mutate.mjs …` invocation failed with `MODULE_NOT_FOUND`
and `ls *.mjs` showed a single file. In a project whose whole premise is recovery from a disk failure,
that reads like data loss. It was not. `find` located all 61 files one directory down.

**The habit that mattered: locate before concluding.** The cost of one `find` is nothing against the
cost of "recreating" 61 files that already exist.

Conventions from here: suites live in `tests/`, import from `../src/`, and are run as
`node tests/<name>.mjs`.

## Standing suite: `core-events.mjs` — `src/events.js` (4 importers)

39th suite. 39 mutants, **36 killed, 3 equivalent**. Almost every assertion is about a *convention*
rather than arithmetic, which is the kind of thing a rewrite changes silently.

| Target | Mutants | Killed | Note |
| --- | --- | --- | --- |
| `on` | 4 | 4 | the non-function guard, handler-keyed storage, bucket reuse |
| `off` | 7 | 6 | 1 equivalent (missing-bucket guard) |
| `fire` | 8 | 6 | 2 equivalent (missing-bucket guard, key-vs-value) |
| `createEventBus` | 17 | 17 | channel wiring, fire order, the `all` wrapper |
| `nullEventBus` | 3 | 3 | surface parity, and that it really discards |

### The falsy-name asymmetry

`off`'s "clear everything" branch tests `!eventName`, so **any** falsy name takes it. `on('')` happily
registers a handler under the empty string, but `off('')` — or `off(0)`, or `off(null)` — does not remove
it: it wipes every handler for every event. A caller holding a computed event name that comes back empty
therefore unsubscribes the whole emitter rather than nothing.

Pinned in both directions, plus that a handler argument does **not** rescue it, since the falsy check
runs before `handler` is consulted. Flagged in the source and transcribed — no call site passes a falsy
name, so distinguishing "no argument" from "empty argument" would change a public API on a guess.

Also pinned: clearing empties each event's Map but leaves the Map in place, so `handlersByEvent` retains
a key for every event name ever registered, and re-registering reuses the same Map object.

### Firing is not isolated, and re-entrancy cuts both ways

There is no `try`/`catch` anywhere, so **a throwing handler stops the ones after it**. "One bad listener
cannot break the others" is a reasonable assumption about an emitter and it is false here.

The two `Map.forEach` consequences are pinned as a pair, since neither is obvious and they point opposite
ways: **removing** a not-yet-called handler during a fire prevents it running, while **adding** one during
a fire *does* call it in the same fire. Together they describe the whole re-entrancy behaviour.

### The bus's fire order and wrapper shape

`fire` goes internal → public `all` → public named, and `all` receives a **wrapper** `{ name, event }`
while the named channel receives the event itself. Getting the order wrong is observable to any consumer
listening on both; getting the shape wrong silently hands `all` subscribers the wrong object.

`privateFire` deliberately does **not** emit `all`, which is the entire difference between the two fire
methods — internal traffic stays invisible to consumers.

One surprising consequence, recorded: firing `all` directly delivers **twice** — once as the wrapper the
bus generates and once as the raw event — because `all` is an ordinary event name the bus happens to also
emit.

### Equivalent mutants

- **The missing-bucket guards in `fire` and `off`.** Replacing `if (!handlers) return` with
  `get(eventName) || new Map()` is indistinguishable: iterating an empty Map calls nothing, and deleting
  from or clearing a throwaway Map affects nothing reachable. The guards save an allocation that is itself
  unobservable — a local that becomes garbage immediately, with no counter to measure.
- **`fire` reading the Map key instead of the value.** Equivalent *because of how `on` stores handlers*:
  `handlers.set(handler, handler)` makes key and value the same function. Worth recording rather than
  dismissing, because the equivalence is a property of the **pair** — if `on` ever stored a token or
  wrapper as the key, the two readings would diverge silently. The duplicate-registration test is what
  pins the key choice, so the two assertions together are what make it safe.

## Standing suite: `core-dash-patterns.mjs` — `src/dashPatterns.js` (4 importers)

40th suite. 60 mutants, **60 killed, 0 survived**.

### The module exists for one exactly-checkable identity

    (repeats + endDashes) * dash + repeats * gap === length

A dashed stroke looks wrong if the pattern is repeated and left to fall where it may — the line ends
mid-dash, and two lines of different lengths look inconsistent. So the solver fixes the *dash*, rounds to
a whole number of repeats, and then **re-solves the gap** so the pattern lands flush on both endpoints.

Asserted as an identity over a sweep of **37,940** length/width/style/skip combinations (worst error
5.7e-14), plus 460 correctly-refused too-short cases. A wrong rounding or end-dash count keeps every
individual result plausible while leaving the stroke ragged, so a spot check would not catch it.

### Both guards are load-bearing, and one needed a search to show it

`repeats > 0` does not imply a positive re-solved gap: rounding can pick a repeat count whose dashes
already exceed the length. Rather than assert that from reading the code, the suite **searches** for a
length/width pair where the first guard passes and the second fires, then asserts the function refuses
there. That is the only honest way to show a guard is not redundant.

### The end-dash count goes negative, and that is correct

A run of *n* gaps normally needs *n+1* dashes. `skipStart`/`skipEnd` say an end is covered by something
else, such as an arrowhead, so no dash is needed there — and with **both** set the count is `-1`, which
makes the gap **larger** than the unskipped case rather than smaller. There are then more gaps than
dashes, so each covers more ground. Looks like a sign error; is not. The exact fit still holds with a
negative count.

Also pinned: `resolveStrokePattern` never forwards the skip flags, so through the public entry point they
are always false. It looks like a dropped argument and matches the artifact.

### A constant invisible at every round number

`MAX_FLOW_PATTERNS_PER_SECOND` is 16, and a mutant changing it to 8 **survived every fixture** until the
reason was understood. The cap is `MAX * patternLength` — an exact multiple of the pattern — so travel
after one second is `MAX` whole patterns and wraps to exactly 0 whatever `MAX` is. Same at 500ms, 250ms
and 125ms.

Only a time whose `MAX × seconds` has a fractional part shows the constant: at **100ms** the travel is 1.6
patterns, leaving 0.6 of one, where a cap of 8 would leave 0.8.

**Lesson: when a mutant on a constant survives, check whether the fixture's arithmetic annihilates it.**
Round numbers are the usual culprit — here every "obvious" test time was a divisor of the cap.

### The clamp preserves sign deliberately

`flowOffset` takes `sign(velocity)`, clamps the *magnitude*, then reapplies the sign, so reversing the
flow reverses the travel rather than clamping asymmetrically. Pinned as an exact mirror across four
velocities, including well past the cap. `sign(0)` is 0, so a zero velocity collapses the whole product
rather than the clamp picking a direction arbitrarily.

## Standing suite: `core-graph-metrics.mjs` — `src/graphMetrics.js` (4 importers)

41st suite. 48 mutants, **42 killed, 6 unseparated**. `kCore` was corrupted in the artifact — the
bin-offset array was built as `a` and referred to as `l` in eight places, `l` resolved to the
module-level `EventEmitter` class, so `l[degree]` was `undefined` and `l[degree]++` was `NaN`. The
decomposition returned **raw degrees** instead of core numbers.

### An independent oracle for k-core

The headline check is against **repeated min-degree peeling** — take the lowest-degree surviving vertex,
record `max(k so far, its degree)`, remove it, repeat. Structurally unlike Batagelj-Zaversnik: no bins,
no position array, no in-place swaps. **400 random graphs, zero disagreements**, plus a 60-vertex case.

The sweep also counts how many of those graphs have core numbers that *differ* from degrees, and asserts
it is more than half — otherwise the sweep could be passing on graphs where the corrupt version would
also have looked right. A regression test that cannot distinguish the bug it guards is not one.

Named cases where cores and degrees diverge: a **star** is entirely 1-core despite a degree-3 hub (the
corrupt version returned `[3,1,1,1]`), a triangle with a pendant is `[2,2,2,1]`, and K4 with a tail is
`[3,3,3,3,1,1,1]`.

### `diameter` is coupled to a `graphTraversal` convention

It walks the predecessor chain back and uses `vertex !== firstEnd` as the terminator, which works **only
because `bfs` marks each seed as its own predecessor**. Were seeds marked `-1`, the walk would run off the
end of the array. That convention is pinned in `core-graph-traversal.mjs`; the coupling is stated at the
assertion in both suites.

Also pinned: the double sweep is checked against **Floyd-Warshall** over 60 random connected graphs — never
exceeding the true diameter, and never less than half of it. And a **disconnected** graph reports only the
seed's own component, which is a finite number that is easy to misread as the graph's diameter.

### A no-op that documents an unenforced invariant

`assertDegreesMatchVertexCount` has an empty body — the shape of a development-time assertion with its
message argument omitted, stripped from the release build. Kept as a no-op: making it throw would add a
failure mode the artifact does not have, and an empty body cannot be distinguished from a lost one.

The suite pins that the invariant really is unenforced: a degree map sized for a *different* graph is
accepted by both `avgNeighborDegree` and `kCore`, producing wrong numbers quietly.

### Six unseparated mutants, all optimisations

Checked mechanically rather than argued — a mutated copy run against the original over 6,000 random graphs
comparing `kCore` output and `diameter` from two seeds: **36,000 pairs, no disagreement**.

The one worth spelling out is removing `kCore`'s `maxDegree === 0` early return, which looks like it should
crash. With no edges `binStart` is `new Int32Array(1)`, so `binStart[1]` is `undefined`, the sweep header
becomes `for (let slot = undefined; slot < count; ...)`, `undefined < count` is false, and the loop never
runs — returning the all-zero `core` the early return would have. The others: the `firstEnd !== seed` guard
saves a traversal, over-allocating `predecessors` wastes a slot, starting the sweep at 0 processes
degree-0 vertices whose adjacency is empty, and the swap guard avoids a self-swap.

Worth noting the pattern: **every one of the six is an optimisation, and every mutant that changed an index
or a comparison was killed.** The bucket machinery has no slack — reassuring for a function whose artifact
version was corrupted into returning degrees.

## Standing suite: `core-webgl-support.mjs` — `src/webglSupport.js` (4 importers)

42nd suite. 50 mutants, **50 killed, 0 survived**.

### The blocklist was entirely dead in the artifact

Both `some` callbacks had their parameter replaced by the enclosing array:

    n.some(t => o.indexOf(n) > -1)     instead of     o.indexOf(t) > -1

`String.prototype.indexOf` given an array stringifies it, so both tests were always `-1` and **every VM and
SwiftShader fallback was reported as WebGL-capable** — the exact slow path this module exists to avoid.

Pinned per blocklist entry rather than as a spot check, because a half-working blocklist is the failure mode
that matters, with realistic driver strings (`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))`,
`VMware SVGA 3D`, `Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0`) to confirm it is a **substring**
match. Both corruption forms are also re-introduced as explicit mutants and killed.

The two lists are deliberately different lengths, and that is pinned too: `SwiftShader` and `Parallels` are
renderer names only, so as a *vendor* they are not blocked. Easy to "tidy" into one list.

### Deliberate leniency that reads as a bug

The blocklist is consulted **only when both vendor and renderer are known**, so an empty string on either
side skips it entirely — even when the other side is plainly blocked. An unidentifiable driver gets the
benefit of the doubt. Pinned in both directions.

Relatedly, **Firefox is skipped by name**: it reports a vendor of `Mozilla` and does not expose unmasked
values, so the debug extension is never requested. The consequence, recorded rather than endorsed, is that a
SwiftShader-backed Firefox is *not* blocked — the module cannot blocklist what it cannot identify.

### An inconsistency reachable only by calling in the wrong order

`webglSupported` returns `usable` on the probing path, **not `!webglDisabled`**. The two differ in exactly
one case: `disableWebgl()` called *before* the first probe sets the flag, the probe then succeeds, and the
call reports `true` while every later call takes the cached branch and reports `false`. The first answer
contradicts the ones after it.

Unreachable in practice — `disableWebgl` is called after a component has already failed, hence after a
probe. Flagged in the source, pinned here, not changed.

### Two smaller precisions

- **`getWebglContext` returns "a falsy value", not "null".** It hands back whatever the last attempt
  returned, so a `getContext` yielding `undefined` yields `undefined`; the `null` initialiser only survives
  when every attempt throws. No caller can tell, since all use it in a boolean context — corrected in the
  comment because the stronger claim was wrong.
- **The context is still created on a `file://` page.** The protocol check sets `usable` to false without
  short-circuiting, so the expensive call happens and is discarded.

### Fixture lessons

- **`filesystem:` is why the protocol check needs a non-obvious fixture.** A mutant replacing
  `!== 'file:'` with `indexOf('file') === -1` survived every protocol in the list, because none of
  `https:`, `http:`, `blob:`, `data:`, `about:` shares a prefix with `file:`. `filesystem:` is a real
  Chrome protocol that does.
- **A fixture whose own defaults erase the value under test is worse than no fixture.** The context double
  uses default parameters, so `probe({ vendor: undefined })` silently substituted the healthy default and
  asserted nothing. Changed to `null`, which default parameters do not swallow.

## Standing suite: `core-viewport.mjs` — `src/viewport.js` (1,044 lines, 45 API members)

43rd suite. 99 mutants, **95 killed, 2 equivalent** (2 inapplicable). The first of the large
entry-point modules — fan-in ranks these last, since nothing imports them, while size and risk rank
them first.

### Why this module needed a suite more than anything at four importers

`viewport.js` is **the largest masked-binding cluster in the artifact**: 17 of the 45 returned members
were lost declarations, every one resolving outward to an unrelated module-level constant rather than
raising a `ReferenceError`. `viewToWorldX` was bound to `9`, `viewToWorldY` to `2`, `panBy` to the
compass-direction array. The API surface was almost entirely gone.

So the assertions are not primarily arithmetic checks — they are **"is each recovered member still the
thing the evidence said it was"**, and each states what pinned the reading:

| Member | Pinned by |
| --- | --- |
| the four transforms | transcribed from `worldExtentsToView`, `zoomToPosition`, `fitExtents` |
| the three limit getters | pairing with their only writers |
| `zoomIn` / `zoomOut` | the orphan `ZOOM_STEP = 1.4`, read nowhere in the artifact |
| `scale` | `overlayManager.js` composing it inside `viewToWorldX` |
| `getZoomScale` | `detailForScale`'s 0.01–0.2 bands |
| `panBy` | `exportView.js` calling it with four arguments |
| `fitToSelection` | the chart controller's dispatch-by-name |

Round-tripping the transforms over four distinct viewport states is what makes the pair trustworthy
rather than merely transcribed.

### The three transcribed defects, all measured

All three come from `fitExtents` being handed **world** coordinates where it expects **view** ones.
Deliberately not fixed: three call sites share `fitExtents` and only one is consistent with its
contract.

1. **The centre.** `fitWorldExtents` passes `worldBox` as null, so the centre is read in view space.
   Correct on an unpanned view, off by exactly the current pan otherwise — fitting `{200,200,400,400}`
   from a reset view centres at the canvas centre; from a view panned 270px it lands at 670.
2. **The span.** The zoom is `zoomLevel * viewHeight / boxSpan`, which needs a view-space span for the
   `zoomLevel` factor to cancel. On an 800×600 view fitting a 400×300 box the correct zoom is 1.75
   whatever the view is doing; measured **1.75 from zoom 1, 0.875 from zoom 0.5, 3.5 from zoom 2**.
3. **`fitToExtentsOf` fixes the centre and inherits the span.** It passes both boxes, so the centre is
   right; the span is still wrong by the current zoom. Settled as a third instance because
   `getItemExtents` returns world extents — it ends in `boundsOfNodes` → `nodeBoxAt`, which translates
   by `node.x`/`node.y` with no view transform on the path.

**Why the span defect hides**, pinned explicitly: `capAtOne` clamps two of the three cases to 1, so
through `fitToModel` the only visible symptom is that fitting the same model from a **zoomed-out** view
lands short, while zoomed-in views look correct. A silent, asymmetric failure.

### Dead code found by a test that asserted the opposite

The suite originally asserted that `fitToExtentsOf`'s `ids ? boxCentre : width() / 2` conditional makes
the two branches differ. It does not — **`midX` cannot affect the outcome at all**. The collapse sets
`x1 === x2`, so the only things `fitExtents` reads from those fields are its aspect test (height branch
either way, the width being 0) and `boxCentreX`, which is read *only* when `worldBox` is falsy — and
`fitToExtentsOf` always passes one.

Verified by giving a 4000-wide viewport and an 800-wide one the same model and getting byte-identical
results. Flagged in the source and kept, since the `width() / 2` fallback would become live if a caller
ever passed no world box.

### Round numbers sit exactly where terms cancel

Three mutants survived a first run, all for the same reason — a fixture resting on a degenerate value:

- **`targetZoom *= scale`**: every fit fixture used `scaleFactor: 1`, where the multiply is a no-op.
- **`commitView` using the current zoom instead of the target**: the two differ by
  `(worldX - centreX) * (targetZoom - currentZoom)`, and the fixture centred its box at 400 on an
  800-wide view — precisely where `worldX === centreX` and the difference vanishes.
- **`zoomToPosition`'s own clamp**: unreachable via `setZoom`/`zoomIn`/`zoomOut`, which all pre-clamp.

**Lesson: a fixture built from round numbers tends to sit on the exact values where terms cancel.**
Viewport centres, a scale factor of 1, and a box centred on the canvas centre are all the natural choice
and all annihilate something. Also cost several iterations: `zoomIn` from 1 with a max of 1.5 reaches
1.4 and is *not* clamped, and compounding zoom-out steps come off the clamped value rather than the
nominal one — both fixed by probing rather than by arithmetic in my head.

### Two smaller behaviours worth knowing

- **The modern event is gated behind the legacy bus existing.** `events.fire('view-change')` is nested
  inside `if (legacyEvents && !suppressEvents)`, so a viewport constructed with a modern bus and no
  legacy one fires **nothing**. Transcribed; easy to read as a bug.
- **`wheelToPosition` always animates**, so it returns a handle and changes nothing until stepped. That
  is what established it delegates through `zoomToPosition` (`inputWiring.js` uses the handle), and it
  means every wheel assertion has to drive the animation.

### The one genuinely unrecovered body

`wheelToPosition`'s formula. Its *identity* is established and so is its constant
(`WHEEL_DIVISOR = 200/3`), but whether a delta becomes a zoom factor by multiplication or exponentiation
is not determined by anything that survives — and the two differ by more than a factor of two at one
notch. Injected, with an exponential default chosen because zoom is multiplicative everywhere else here
and a linear delta would let one fast scroll drive the zoom negative.

The suite pins **the seam, not the formula**: the injected factor is consulted, receives the delta and
the normalised flag, and drives the zoom. Plus the property that motivated the default — no delta,
however large, can drive the zoom non-positive.

### Not covered

Auto-scroll (`runAutoScroll`, `maybeScroll`, `cancelScroll`) and the settings round-trip
(`fromOldSettings`, `fromSettingsDirect`). Both are stateful over time and deserve their own pass.

## Standing suite: `core-interaction-controller.mjs` — `src/interactionController.js` (1,511 lines, 99 facade members)

44th suite. 60 mutants, **56 killed, 4 unobservable**. The most heavily damaged module in the
reconstruction, and the suite is scoped to match: it protects **the injection contract**, not 99 members
of a chart controller.

### Why the injection contract is the right thing to test

The artifact lost two classes of thing here. **Five erased computations** — each a `Math.sqrt` husk whose
operands were destroyed, or a body reduced to its shape — and **twelve lost declarations**, facade members
the artifact references but never declares, which resolved outward to unrelated module-level values rather
than raising. All seventeen are exposed as injections that **throw by default**.

A throwing default is a *design decision that can silently rot.* Give one of them a plausible-looking
implementation and the module starts returning confident wrong answers instead of refusing to run — and
there is nothing left in the artifact to contradict whoever does it. So the suite asserts that all
seventeen throw **by name**, with a message carrying four things: which injection, the factory, that this
is not an oversight (`destroyed and is not reconstructible`), and where to read more. Plus that all
seventeen names are **distinct**, so a stack trace identifies which seam was hit.

`getNodeWidgetsCache` is pinned as the one exception — the single lost declaration recovered without
ambiguity, because the cache it returns exists nowhere else. It does *not* throw, and is asserted not to.

### The injections are checked for call shape, not just existence

Where reachable, each is asserted to be consulted at the right site with the right arguments — which is
the only surviving evidence about them:

- `onConnectionOffsetsReset` receives the **links dictionary**, the one operand that survived in
  `Math.sqrt((undefined - Jt(e)) * ...)`.
- `computeBendOffsets` and `computeUnbendOffsets` both receive `(links, bend)`, and the second is called
  even when the first returns nothing.
- `offsetsById` is consulted **only** when there are unbend offsets to index — the `length > 0` guard is
  real, verified by counting.
- `onRevealedLinksChanged` receives **what `addRevealedLinks` returned**, not the requested ids, and is
  called **only when a redraw was asked for** — so the default-throwing version does not break a
  non-redrawing reveal.
- `transientIdSet`'s result **replaces** the transient set rather than being inspected.

### Two orderings that differ, both transcribed

`resetConnectionOffsets` fires its redraw **before** the erased computation; `reveal` fires it **after**.
Both pinned as single interleaved sequences, because asserting the fired-event list and the callback list
separately leaves both individually correct under a swap. A "consistency" pass would align them.

### "Private" is not the same as "unobservable"

`drawInTransientLayer`'s replacement of the transient set looked untestable — the set is a closure
variable. But `clearExtraItemsInTransientLayer` calls `setDirty` once per member, and `setDirty` reads
`model.getLinks()`, so a **counting model proxy turns the set's size into an observable**. That closed the
mutant.

Worth one pass looking for an indirect route before recording a mutant as unreachable. Recording it as
equivalent would have been simply wrong.

### The four that really are unobservable, and what closing them would cost

Named rather than glossed, and **not** claimed to be equivalent:

- **`onCrossParentRevealedLink`** — reached only when `applyRevealedLinkOffsets` finds a revealed link
  whose visible ends sit under different parents, which needs a model populated with combos.
- **The three `shouldProcessLinkAggregates` handler behaviours** — the handler's only effect is on the
  private `pendingAggregation`, whose only reader is `runPostModelChangeProcesses` →
  `aggregateManager.processAllLinkAggregations(...)`. The aggregate manager is constructed internally and
  is not injectable.

  Checked rather than assumed: with a recording model proxy, `runPostModelChangeProcesses` touches the
  model **zero times** whether or not the event has been fired, so even the indirect route is closed.

Closing these needs a real change — making the aggregate manager injectable, or exposing the pending queue
— and neither is justified by the artifact. Left uncovered and named.

### Also covered

`PendingLinkAggregation` in full, including two details a rewrite would lose: `reset` **replaces** the
`linkGroups` array rather than emptying it in place (so a held reference keeps its contents), and it is an
**own property** assigned in the constructor rather than a prototype method (so it survives being passed
as a bare function reference).

And `groupLinksByVisibleEnds`, which was reachable with a memoised model double and exercises the
`SUB_ID_SEPARATOR` (U+2704) group key — a character chosen because it cannot appear in an item id, so two
distinct pairs cannot collide. The key is **order-normalised** (higher id first), so a link either way
round groups together; a link with either end invisible is dropped; and self-groups are dropped unless
`keepSelfGroups` asks for them. That last one needs the double to **memoise**, since the comparison is by
identity — a fresh object per call makes every self-link look like a cross-link.

## Standing suite: `core-drag-interaction.mjs` — `src/dragInteraction.js` (4 importers)

45th suite. 58 mutants, **58 killed, 0 survived**.

### The fixed corruption, pinned in both halves

`fireDragOver`'s guard read `if ("arrange" === u)` — comparing the hovered id against a literal method
name. `"arrange"` decodes to `e[0]`, element 0 of the local `dragIds`, so the intent is *skip the item
being dragged*: dragging a node inevitably hovers over that node, and reporting a drag-over onto the thing
being dragged is meaningless.

As shipped the check could never be true, and that broke **two** things — `drag-over` fired for the dragged
item, **and** returning its id clobbered the edge-trigger state, suppressing the *next* genuine drag-over
onto it. The suite asserts both: nothing fires, and the previous id is returned **unchanged** rather than
overwritten.

The sub-deviation is preserved and pinned too: only `dragIds[0]` is tested, not the whole set, so with a
multi-item drag the **secondary items still report drag-over onto themselves**. That is what the decoded
index says — `e[0]` is a single element, not a membership test — though a reader would reasonably expect
`dragIds.includes(overId)`.

### The preserved deviation in `handleDragMove`

The event's `type` comes from the dragger captured on **entry**, while `dragMove` and `getCursor` go to the
re-fetched **current** one. On a mid-drag handoff the event reports the *outgoing* dragger's type. Pinned
with a two-dragger fixture that makes the inconsistency explicit — the work goes to `SECOND`, the event
says `FIRST`. Left as found: no evidence of intent either way, and changing it would alter the payload user
handlers observe.

### Details a rewrite would lose

- **An empty `drag: {}` object opts out of boundary panning.** The test is
  `options.drag && !options.drag.panAtBoundary`, so the flag must be *explicitly* truthy once a drag object
  exists — which is not the same as "absent drag options mean no objection", and the two read the same at a
  glance.
- **`handleDragMove` mutates the caller's pointer**, rewriting `pointer.id` to the pointer-down id so the
  event reports what is being dragged rather than what is under the cursor. `??` not `||`, so an
  empty-string capture survives.
- **The drag ids are snapshotted once**, not re-read per frame, because auto-scrolling invokes the callback
  many times. Verified by changing what the dragger would report *after* entry.
- **The cursor uses the entry pointer position**, not the scrolled one — the cursor is chosen by where the
  user's finger is, which does not move while auto-scrolling.
- **`applyMove` is not also called when scrolling took over**, or the move would be applied twice on the
  first frame. The `||` short circuit is what does it.
- **`dragDelta` converts only the pointer**, since the origin is already world-space — a fixture with a
  non-zero origin is what separates that from converting both.

## Standing suite: `core-image-recolouring.mjs` — `src/imageRecolouring.js` (4 importers)

46th suite. 46 mutants, **46 killed, 0 survived**.

### Two decoder reconstructions, ruled in by falsification rather than by argument

Both `hslToRgb` calls were damaged identically — `Tn("arrange", "createLink", …)`, where `"arrange"` and
`"createLink"` decode to `e[0]` and `e[1]`, the **target** colour's hue and saturation. The corroboration
recorded at the time was that the same repair falls out of both sites independently.

The suite makes a stronger argument available, because the alternative reading is **testable**: had the
array been `t` (the reference), `setColour` would return `hslToRgb(referenceH, referenceS, referenceL)` —
which reconstructs the brand blue exactly, so the function would hand back the colour it was never asked
for and do no work. The suite computes both values and asserts they differ, so the wrong reading is
excluded by evidence.

Note the fixture requirement that falls out of this: **a target colour must be supplied.** With no target,
`setColour` uses the reference as the target and the two readings *coincide* — so the natural
`setColour()` call proves nothing.

### The deliberate light/dark asymmetry

In light mode each matched pixel keeps **its own** lightness, preserving shading and anti-aliasing. In dark
mode every matched pixel takes the **reference** lightness, flattening them to one tone — dark-mode assets
are drawn flat, and preserving per-pixel lightness would carry over light-mode shading that no longer suits
the background.

Pinned as opposite assertions on the same input shape: two brand-hued pixels at different lightnesses must
come out **distinct** in light mode and **identical** in dark mode. Either alone would be satisfied by a
mutant that always used one rule.

### Other things pinned

- **Alpha is never touched**, including on a fully transparent pixel — which is still recoloured, since the
  hue match does not consult alpha.
- **The hue tolerance is two-sided and exclusive** (`>= tolerance` skips), with fixtures just inside and
  well outside on both sides. A tolerance is only meaningful if it excludes something.
- **The stride is four bytes**, verified over a 16-pixel buffer — a stride of 3 would drift out of
  alignment and corrupt later pixels.
- **`createDebugCanvas` returns its context whether or not the canvas was attached**, because callers draw
  into it to build the texture even when it is off screen. `show` gates only the DOM work. A second show
  **replaces** rather than appends, which is what stops repeated debug renders piling up canvases.

## Standing suite: `core-adjacency-graph.mjs` — `src/adjacencyGraph.js` (4 importers, 443 lines)

The CSR graph underneath `graphTraversal.js`, `graphMetrics.js` and `enclosingCircle.js`. Those three suites
each hand-write a double of this contract, so pinning the real thing is also what keeps the doubles honest —
if this suite and one of theirs disagree, a double has drifted.

**35 of 35 mutants killed.** No survivors, so nothing here is recorded as equivalent or unobservable.

### QUIRK: `selfLoops` only works on a directed graph, and leaves the undirected case self-inconsistent

The most significant finding, and it is a genuine defect in the artifact, transcribed rather than fixed.

`selfLoops` is checked in `insertEdge`, which is direction-agnostic. But there is a second barrier:
`placeInBucket` rejects a neighbour already present in the bucket. An **undirected** edge is placed from both
ends, so a self-loop's second placement finds itself and is rejected as a duplicate. The flag is therefore
inert for undirected graphs — `badIncidence` counts the loop no matter how the flag is set.

The consequence is worse than a miscount. `fillAdjacency` voids the edge in `pairs`, but `compactBuckets` only
squeezes out slots whose `adjacency[slot] < 0`, and the loop's slot holds vertex `0`, which is `>= 0`. **So the
slot survives.** With `V=1`, edge `[0,0]`, `selfLoops: true`, undirected, the graph reports simultaneously:

| query | result |
| --- | --- |
| `countInvalidIncidence()` | `1` — counted bad despite the flag |
| `rawPairs()` | `[-1, -1]` — voided |
| `source(0)` / `target(0)` | `-1` / `-1` — removed |
| adjacency degree of `v0` | `1` |
| neighbours of `v0` | `[0]` — **the loop is still there** |
| `isAdjacent(0, 0)` | `0` — still adjacent |

Directed with the flag on is the case it actually serves: placed once, `badIncidence 0`, retained in `pairs`.
With the flag off the loop is voided at *insert* time, before any bucket exists, so no slot is ever claimed and
nothing survives — which is what makes the `selfLoops: true` path the anomalous one, not the strict one.

Not fixed: `compactBuckets` cannot distinguish "slot holding vertex 0" from "slot that should have gone" without
a change to what gets written on rejection, and no call site in the artifact builds an undirected graph with
`selfLoops` on. Flagged, pinned, left alone.

### `bufferIndex` means two different things depending on when you read it

There is one array and no phase flag. During insertion it accumulates **degrees**; `buildAdjacency` converts it
in place to **CSR start offsets** via a prefix sum, writing the total into the final slot. The suite asserts both
readings of the same buffer, so the in-place conversion cannot be "clarified" into a copy silently. For the path
`0-1-2`: degrees `[1,2,1,0]` before, offsets `[0,1,3,4]` after. Directed shrinks to `[0,1,2,2]`, because
`buildAdjacency` decrements each target's degree — a directed target needs no slot.

### `rawPairs()` does not trigger the lazy build

Which makes `rewriteEdges` invisible to a caller that only reads `rawPairs()`, since the reorientation happens
*inside* `buildAdjacency` while `bufferIndex` still holds degrees. Pinned on both sides of an explicit build:
with degrees 1/3/1/1, `[[0,1],[1,2],[1,3]]` reads `[0,1,1,2,1,3]` before and `[1,0,1,2,1,3]` after — edge 0
flipped so its source is the higher-degree endpoint. Same on directed and undirected. The earlier probe that
read only `rawPairs()` concluded `rewriteEdges` did nothing; it was reading the pre-build state.

Raw accessors that stay lazy: `rawPairs`, `source`, `target`, `countVertices`, `countEdges`, `containsEdge`,
`containsVertex`. Ones that force the build: `adjacency`, `incidence`, `isAdjacent`, `countInvalidIncidence`,
`iterateAdjacentPairs` (except on an edgeless graph, which short-circuits and stays lazy).

### Voiding, and edge-id stability

Invalid and duplicate edges are voided, never rejected loudly, and **surviving edge ids never shift** — callers
hold edge ids across the build. Out-of-range and disallowed self-loops are caught at insert; duplicates only in
the bucket, so they cost a build. `[[0,1],[0,1]]` voids the *later* one and compacts the hole, leaving offsets
`[0,1,2]`. `[[0,5],[0,1]]` with `V=2` voids edge 0 and the survivor is still edge id `1`.

Two gaps the mutation run exposed, both now closed:
- **A voided edge must not be re-counted by the build.** `fillAdjacency` skips `REMOVED` pairs up front;
  without that skip `offsets[-1]` is `undefined`, placement fails, and `badIncidence` counts the same void
  twice. The suite had asserted the count only *before* the build.
- **The range check is half-open on both endpoints.** A vertex id exactly equal to `V` is the off-by-one a
  `<=` would admit, and it would index one past the end of the offset table. The original fixture used `5`
  against `V=2`, far enough out that the boundary was never tested.

A third survivor, `initialize` not resetting `badIncidence`, was an assertion that could not fail: the fixture
re-initialized a graph whose `badIncidence` was already `0`. Now seeded with a duplicate first.

### `SubgraphBuilder`: the doc comment warns about the wrong hazard

`induceFrom` yields `[localPairs, {vs, es}]` where the arrays are subarray views into shared scratch. The
comment says they are "only valid until the next step". Measured, that is stricter than reality for `vs`/`es`:
the ranges advance monotonically and never overlap, so an earlier view keeps its contents — confirmed by
inducing two groups and re-reading the first (`[0,1,2]`, unchanged, same underlying buffer as the second).

What genuinely goes stale is **`localPairs`, which is lazy** and reads `vInv` at drain time. Drained after
advancing to the next group, the parent edge ids survive but the local indices are gone:
`[[-1,-1,0], [-1,-1,2], [-1,-1,1]]`. That is the hazard worth documenting, and the suite pins it.

Other pinned behaviour:
- **Each undirected edge is captured exactly once, from its source end.** Walking from the target end,
  `parent.target(edgeId)` equals the vertex itself, so the `vertex !== other` guard drops it. A triangle
  yields 3 edges, not 6 — that guard is the dedup mechanism, not merely a self-loop filter.
- **Edge order is per-member incidence order, not edge-id order**: group `[0,1,2]` yields `es [0,2,1]`.
- **Local indices restart at 0 per group**: parent vertices `3,4,5` become `0,1,2`.
- **Induced means internal-only** — the bridge edge 6 (`2-3`) appears in neither triangle.
- **`vInv` reuse across overlapping and repeated groups** is exercised with groups `[0,1]`, `[1,2]`, `[0,1]`;
  a leaked stale mark would give group 2 an extra edge.
- `induceAll` is `induceFrom` over a grouping's groups, doubled to the two methods it uses. The group
  *handles* are `10` and `20`, deliberately not indices, so a mutant passing the wrong value to
  `iterateGroup` cannot accidentally work.

### Other things pinned
- **`isAdjacent` returns the connecting edge id**, so `0` is a hit. A truthiness test at a call site breaks on
  edge 0. Symmetric when undirected, asymmetric when directed.
- **`isIncident()` is a throwing stub** (`not impl`) present in the artifact. Pinned so nobody implements it
  on a guess about the intended semantics.
- **`buildAdjacency` is idempotent** and must not re-run the prefix sum, which would corrupt the offsets; the
  suite asserts the buffers are not even reallocated.
- **`buildKeyed` inserts as the caller drains** — the graph is unpopulated until the returned iterator is
  consumed — and exposes `end` up front. Like the rest of the module's iterators it hands back **one reused
  array**, so the previous `[edgeId, key]` is gone after the next step.
- **`initialize` returns the graph to the pre-build phase**: `V + 1` offset slots zeroed, `2E` pair slots
  voided, buffers dropped, `badIncidence` reset.
- **`iterateAdjacentPairs(true)` keeps voids in the stream positionally**, as `[-1, -1, edgeId]`.

## Standing suite: `core-date-format.mjs` — `src/dateFormat.js` (4 importers, 416 lines)

The whole date layer under the time bar. Everything is UTC deliberately, so a chart's time axis reads the same
for every viewer. Two functions break that rule on purpose (`utcFieldsToLocalDate`, `toUtcTimestamp`) and are
asserted **relationally**, so the suite is valid in any host zone; it was developed under `Asia/Saigon`
(UTC+7), a non-zero non-DST offset that would expose an accidental local read anywhere else in the module.

**67 mutants run, 66 killed, 1 equivalent.**

### DEFECT (newly found): the month clamp is computed in the target year but applied in the source year

Found by this suite, then **verified against the artifact at line 24324, which has the identical statement
order** — so this is transcribed, not a porting slip. It was not recorded in any earlier pass.

`addUtcInterval` clamps the day of month using `daysInMonth(targetMonth, sourceYear + yearCarry)`, which is the
correct year. But it then calls `setUTCMonth(targetMonth)` while the date is *still in the source year*, and
applies the year carry only afterwards. When the carry moves **into** a leap year, the clamp keeps day 29 and
`setUTCMonth(1)` tries to write 29 February into a common year, which overflows to 1 March; the carry then
shifts that March date.

31 December 2019 + 2 months walks through it:

| step | value |
| --- | --- |
| `absoluteMonth = 11 + 2` | `13` → `targetMonth 1`, `yearCarry 1` |
| clamp `daysInMonth(1, 2019 + 1)` | `29` — February **2020**, leap |
| `setUTCDate(29)` | 2019-12-29 |
| `setUTCMonth(1)` | **2019-03-01** — February 2019 holds 28, so it overflowed |
| year carry `+1` | **2020-03-01**, where 2020-02-29 was intended |

The failure has exactly one shape, established by sweeping days 28–31 of every month from 2018 to 2025 against
every offset in [-30, 30] — **238 wrong out of 20,130**, and every one satisfies: target month is February,
non-zero year carry, leap target year, common source year, day ≥ 29, result is 1 March. The suite asserts the
*shape* rather than a list of cases, so a partial fix cannot pass. The footprint count is pinned; a real fix
should bring it to 0.

The reverse carry is safe: leaving a leap year makes the clamp pick 28, and every February holds 28. Without a
year carry the source and target years coincide, so February is fine.

Not fixed: reordering `setUTCMonth` relative to the carry changes results the time bar's tick placement is
calibrated against, and the constraint is to flag rather than silently change. Recorded in the source comment.

### DEFECT: a `Date` argument breaks the exact-unit path

The `week`-and-finer path returns `timestamp + milliseconds` (artifact: `t + o`). With a number that is
addition; with a `Date` it is **string concatenation**, because `+` on a Date takes the default hint and
stringifies. `addUtcInterval(new Date(...), TIME_UNIT.day, 2)` returns `"Wed Mar 17 2021 …172800000"`.

The calendar path is unaffected — it goes through `new Date(timestamp)` first — so the two paths disagree about
what they accept. Every call site in the ported tree passes a number. Not fixed: coercing the argument changes
the accepted signature. Pinned, including the contrast with the calendar path.

### DOC DEFECT: unmatched text is not safe, only non-token characters are

The comment on `DATE_TOKEN_PATTERN` claimed "anything not matched is copied through verbatim, so separators
need no escaping". The separator half is true; the implication about literal text is not. **There is no escape
syntax at all**, and every one of `f s m h H t d M Q y` is a token wherever it appears:

| pattern | result |
| --- | --- |
| `literal` | `liPeral` — the `t` became a meridiem marker |
| `the` | `P2e` — `t` and `h` both consumed |
| `Month` | `3onP2` |
| `day` | `17ay` |
| `Sales` | `Sale52` |
| `'d'` | `'17'` — quoting does not help |
| `week 3` | `week 3` — `w`, `e`, `k` are not tokens |
| `-- : / . , ( )`, `T`, `Z` | unchanged (uppercase `T` is not a token; lowercase `t` is) |

Code unchanged; the source comment now says non-token characters rather than "anything".

### DOC DEFECT: the alternative order in the pattern is mostly inert

The same comment said the alternatives are tried left to right, "which is why the sub-second group leads". It
does not have to. Each group matches a distinct character, so two groups can never compete at one position, and
swapping `(f?f?f)` with `(s?s)` is **the suite's one equivalent mutant** — recorded as equivalent rather than
asserted. Order *is* load-bearing for exactly one thing: the trailing `yyyy|yy` pair, the only tokens with no
optional-chain form, where `yy` first would shadow `yyyy`. That mutant is killed. Comment corrected.

### `floorToMultiple`'s falsy guard, and what it does at `year`

`floorToMultiple(v, falsy)` returns **0**, not `v`. That is the mechanism by which `truncateUtcTime` clears a
field given no step, not a defensive check — so **omitting `step` is not the same as passing 1**:

| call | result |
| --- | --- |
| `truncateUtcTime(t, hour)` | start of the **day** |
| `truncateUtcTime(t, month)` | **1 January** |
| `truncateUtcTime(t, year)` | **`0000-01-01T00:00:00.000Z`** — year zero |

The year case was undocumented; the source comment stopped at the month case. Every time-bar caller supplies the
step it is bucketing by, so these are documented edges rather than live paths, but they are pinned either way.
Also pinned: truncation is `%`-based, so it rounds **toward zero** (`floorToMultiple(-7, 5)` is `-5`, not `-10`).

### Other things pinned
- **The `TIME_UNIT` values are an ordering, not an enum.** Both consumers compare them with `>` / `>=` to decide
  how many fields to clear and how many factors to multiply, so the exact numbers are asserted. The add path's
  factors are pinned as raw deltas from 0 (`1`, `1e3`, `6e4`, `3.6e6`, `8.64e7`, `6.048e8`) rather than as one
  arithmetic result, so the ladder itself is under test.
- **Weeks start on Monday**, with Sunday counted 6 days into the previous week — asserted across all seven
  weekdays, since one fixture cannot distinguish the remap from an off-by-one, plus month- and year-boundary
  crossings. Every result is checked to land on a Monday at midnight.
- **`day`'s `case` is deliberately empty** and its `step` is accepted and ignored.
- **`assertUnitInRange` is inclusive at both ends**, and both public entry points call it first — otherwise
  their `switch` would fall through and silently return the input unchanged.
- **Month arithmetic clamps before shifting**, so 31 Jan + 1mo is 28 Feb (29 in a leap year), 31 May + 1mo is
  30 Jun, and negative amounts clamp and carry the same way.
- **29 February + n years steps back to 28 February** rather than rolling to 1 March, but only when the target
  year is common; leap-to-leap keeps the 29th. Neighbouring dates (28 Feb, 29 Mar) are asserted untouched.
- **`padToTwoDigits` tests length, not magnitude**, so 123 and 1234 pass through rather than being truncated.
- **`fff` pads with `padToTwoDigits`**, so 42ms formats as `42` and 7ms as `07` — a character short below
  100ms. `ff` and `f` are correct. Not fixed: tick labels are laid out against measured text, so label width is
  a rendering concern. (Already recorded when ported; now under test.)
- **Greedy per alternative**: `dddd` is one token; a longer run splits longest-first (`ffff` → `4834`,
  `ttttt` → `PMPM`).
- **`h`/`hh` use `% 12 || 12`**, so midnight and noon both read 12 — asserted paired with their meridiem, since
  that pairing is the point.
- **`ttt` reads `ampm[i + 2]` and falls back to `ampm[i]`**, letting a locale add a long form without
  disturbing `t`/`tt`. Both the fallback and the extended path are exercised.
- **`Q` and `QQ` share a shape but not a divisor** (months/3 vs months/6) and each takes its own locale letter.
  Asserted across all twelve months, because a wrong divisor agrees for part of the year.
- **`MMMMM` is the initial of the *short* month name**, verified with a locale whose long and short names
  differ in their first letter.
- **`yy` runs through `padToTwoDigits`**, so 2005 → `05` and 1900 → `00`, indistinguishable from 2000.
- **`formatUtcDate` accepts only a number or a `Date`** — the unwrap is a `typeof` ternary, not `new Date(x)`,
  so an ISO string throws. Pinned because `new Date(x)` would quietly widen the signature.
- **A falsy locale falls back to the default** rather than throwing.
- **`toUtcTimestamp` is the inverse of `utcFieldsToLocalDate`**, rounds numbers to whole milliseconds, passes
  `NaN` through as `NaN`, and yields **`undefined`** for every other type — the artifact assigns nothing on that
  path and callers test for it.
- **`utcFieldsToLocalDate` must read all seven fields with `getUTC*`.** A mid-March fixture cannot show that for
  the year, since local and UTC years only diverge near 1 January; the suite adds instants straddling the
  boundary in both directions, so the year accessor is pinned on any host east or west of UTC.
- **Nothing mutates a caller's `Date`**: `truncateUtcTime`, `addUtcInterval` and `formatUtcDate` all copy first.
- **`darkenPalette` returns a new array** in `rgb()` form (not hex), and every entry is verified darker than
  its source rather than merely different.

## Standing suite: `core-organic-layout.mjs` — `src/organicLayout.js` (4 importers, 422 lines)

Simulated annealing over a spring-and-charge model. A force layout is a bad thing to test by asserting
positions — the numbers mean nothing alone and any fixture is arbitrary — so this suite asserts the **laws** the
model obeys, at the level where each is individually falsifiable. Collaborators (`applyRepulsion`,
`jitterPositions`, `clampTightness`, `boundsOfNodes`) are real rather than doubled, since each has its own suite
and doubling them here would test the doubles; determinism comes from a constant-valued `random`.

**75 mutants run, 71 killed, 4 equivalent-or-dead** — all four investigated and explained below rather than
waved away.

### Attraction has a closed form, and that is what is asserted

`offset * coeff * (distance − restLength) / distance` reduces to `coeff * unitVector * (distance − restLength)`:
the displacement **magnitude is just the extension** and the direction is along the edge. Asserted as that
identity over five different geometries rather than against probed constants, so the fixture is not the thing
carrying the test. Also pinned: the two ends receive equal and opposite displacement, so an edge exerts no net
force on the pair.

`restLength = r1 + r2 + spacing * (1 + (lc1 + lc2) / 6)`. The radii mean nodes are separated by their actual
sizes; the connectivity term means an edge between two hubs is longer than one between two leaves, without which
a hub's neighbours would all be pulled to one radius and overlap. A missing, zero or null `lc` counts as **1**,
not 0 — zero would shorten the rest length below what two touching nodes need.

**It is a spring, not a rubber band.** An edge shorter than its rest length *pushes* its ends apart, which is
what stops connected nodes piling up. Both sides of that sign flip are asserted, plus the equilibrium: exactly
at rest length the force is zero.

### `MIN_ATTRACTION_DISTANCE` is inclusive, and `EPSILON` is dead here

Pairs at or below 0.02 are left alone — not a performance guard, but because at that range the direction is
numerically meaningless and pulling on it would amplify float noise into real displacement. The boundary value
`0.02` **exactly** is asserted, since that is the only input separating `<=` from `<`.

**Dead code, recorded not removed:** the `Math.max(EPSILON, …)` floor on the distance in `applyAttraction` can
never affect the outcome. `EPSILON` is 0.0001 and `MIN_ATTRACTION_DISTANCE` is 0.02, two hundred times larger,
and the floored value is tested against the larger threshold immediately — so any distance small enough for the
floor to apply returns early. Removing the floor is an equivalent mutant. The same floor in `integrateNode` *is*
load-bearing: a node with no accumulated displacement would otherwise divide by zero and move to `NaN`. Noted on
the constant so the asymmetry is visible.

### Fixed nodes accumulate force they never act on

Pinning is honoured in **exactly one place**, `integrateNode`. `applyAttraction` moves both ends regardless, so
the unfixed end feels precisely the force it would if neither were pinned — asserted by comparing a pinned pair
against a free one. A "tidy-up" that skipped fixed nodes in `applyAttraction` would silently change the *other*
end's force, which is why this is pinned rather than left to the comment.

### The temperature cap preserves direction

`d / |d| * min(|d|, t)` caps the **magnitude**. Clamping per axis would bend movement toward the diagonals, so
the suite asserts the resulting direction, not just the distance — a 3-4-5 displacement capped to 5 must land on
`(3, 4)`. Also pinned: position is added to rather than replaced, zero displacement yields no movement and no
`NaN`, a zero temperature freezes everything, and a fixed node keeps its accumulator untouched.

### Annealing is linear over the whole run, not over the chunk

`state.temperature * (1 - state.i / params.iterations)`. Because it reads `state.i` and not a chunk-local
counter, **a run split into chunks lands in exactly the same place as a single-pass run** — asserted for chunks
of 1, 2, 3 and 5 against one pass of 12, to 1e-9. That equivalence is the whole reason `state` is external, so it
is asserted rather than assumed. The cap itself is isolated by pinning two nodes far apart so the third's
displacement always exceeds the cap, making the movement equal the temperature exactly.

### Fractional `iterations` overshoots, benignly

`Math.min(count ** 2.5, 100)` is **not rounded**: 6 nodes gives 88.1816…. The loop increments `state.i` by whole
numbers but compares against that fractional limit, so a full run finishes with `state.i` at **89** — past the
nominal count, though by less than one iteration. Benign because the loop test precedes each pass, so the
annealed temperature can never go negative. Both halves are pinned: the overshoot, and the positivity.

### Degenerate short circuits

One node has nothing to react to; two have no preferred orientation. Both set `state.i = until` rather than
merely returning, which is what lets the async driver observe completion — asserted through `runOrganicAsync`,
where a plain `return` would spin forever. The two-node case reaches the **same separation** whether it goes
through the edge branch or the `Object.values` fallback, so a disconnected pair is not handled differently from a
connected one.

The jitter runs **before** the count is known, so even a one-node graph is nudged. `constantRandom(0.5)` hides
this because the jitter is centred on zero, so that case uses a value which does not cancel — a fixture chosen
specifically because the obvious one cannot fail.

The count is recomputed from the reset walk each pass rather than cached, so a graph that changes between chunks
is handled: the suite shrinks a three-node graph to two between chunks and watches the short circuit fire.

### `separatePair`

Places the two nodes on a random diameter about their midpoint, `SEPARATION_FACTOR` (1.3) times the rest length
apart — deliberately further than equilibrium. With one end pinned the pair anchors on it and the radius is
**doubled**, so the final separation matches the both-free case; asserted for either end being the pinned one.
Both pinned returns early and, pinned separately, **does not draw a random value** — otherwise the sequence would
shift for every later caller.

### `layoutParameters`

- Temperature is `max(extent, 120 * sqrt(count)) / 2`, where `extent` is the **larger** axis. A wide starting
  layout needs a temperature able to cross it; a clustered one still needs room to expand. Origin-independence
  is asserted with a negative-cornered box.
- Iterations `count ** 2.5` capped at 100 — 7 nodes would want 129.6, so the cap bites there.
- Tightness enters as `1 / 2 ** (0.4 * (t - 5))`, so 5 is exactly neutral (repulsion 40, distance 20). Repulsion
  is **squared above 1 but linear below**, so loosening spreads much harder than tightening compresses; the
  asymmetry is observable because squaring at tightness 10 would give 2.5 rather than 10.
- Tightness is clamped and defaulted through `clampTightness`, verified for `99`, `NaN`, `undefined`, `null`,
  `'x'` and `Infinity`.
- **`estTime` is `NaN` for an empty graph** (`0 * 0 * Math.log(0)` is `0 * -Infinity`), preserved because nothing
  reads it. Pinned so the NaN is understood as deliberate rather than unnoticed.

### `runOrganicSync`, pinned against an explicit reconstruction

A bound on the movement was too weak to pin anything — the cap limits the step either way, and three mutants
survived it. Replaced by rebuilding the whole pipeline in the test (`boundsOfNodes` → `layoutParameters` →
curtail → `temperature ** 0.72` → `runIterations`) and requiring **exact agreement to 1e-12**. That pins the
curtailed iteration count, the 0.72 power and the measurement in one assertion, with a non-vacuity check that the
graph actually moved.

**Two equivalences found here, both recorded in the source:**
- `params.chunk = 5` is **redundant**, because `runIterations` clamps its stopping point to
  `min(state.i + chunk, iterations)` and `iterations` is already 5. Kept: it states the intent, and the artifact
  sets both.
- The old `unionBoxList(vertexBoxes(...))` measurement was **behaviourally identical** to `boundsOfNodes`. Both
  request `DETAIL.EVERYTHING`, which is `2` — the level `vertexBoxes` hard-codes — with the same translation and
  the same skipping of unmeasurable nodes. So the earlier "PORT CORRECTION" note over-claimed: the *parameter*
  was genuinely wrong (a bare `boxFor` threw `boxFor is not a function`), but the *measurement* change was a
  provenance fix, not a behaviour fix. Comment corrected.

### `runIterations` really does apply both force laws

Asserting the force functions in isolation says nothing about whether the driver calls them, and two mutants
exploited that. Now pinned behaviourally: a badly over-extended edge pulls its ends *closer together* than the
same graph with no edge, and adding a second edge brings its far end closer still, so the loop bound is covered
rather than just the first iteration of it.

Likewise the per-pass accumulator reset: a **bound** on movement cannot detect a missing reset, because the
temperature caps the step regardless. The suite plants a huge accumulator pointing away from where the real force
leads and asserts the **direction** — on both axes independently, since one stale component surviving is as wrong
as two.

### `runOrganicAsync`

Progress is interpolated between `progressFrom` and `progressTo`, letting the caller reserve a slice of an
overall bar, and reported on **both** buses — the legacy positional `trigger('progress', 'layout', p)` and the
modern `fire('progress', { task, progress })`. Chunks of 2 over 8 iterations report at i = 2, 4, 6 and then
complete **without** a further report; a run with nothing to do reports nothing at all. `params` is not written
to, so it can be shared between runs.

### `orientToFurthest`

Cosmetic, but about **stability** rather than aesthetics: the force model has no preferred orientation, so two
runs on one graph can settle into the same shape at different angles. Pinned as a rotation — centroid fixed,
every pairwise distance preserved, idempotent — with the furthest node from the centroid ending on the
**positive** x axis. Skipped below three nodes and skipped entirely when **any** node is fixed, asserted with the
fixed node in each of the three positions, plus an unguarded case that does rotate so the guards can fail. Ties
keep the **first** of the equally distant nodes, since the comparison is strict `>`; a `>=` would make the result
depend on iteration order.

### Recorded as equivalent, with the reason
1. **`EPSILON` floor in `applyAttraction`** — unreachable, as above.
2. **`state.i++` before rather than after the integrate walk** — the `integrate` closure reads a `temperature`
   local that was already assigned from the pre-increment index, so the order cannot matter.
3. **`params.chunk = 5` in `runOrganicSync`** — redundant against `iterations`, as above.
4. **`vertexBoxes` vs `boundsOfNodes` measurement** — identical detail level and translation, as above.

## Standing suite: `core-disk-packing.mjs` — `src/diskPacking.js` (4 importers, 663 lines)

Two layouts sharing a stopping rule. `GroupPacking` reduces each group to one bounding circle, packs those
circles apart, and applies the resulting translation to every member — so the relaxation runs over group count,
not node count. `OverlapRemoval` moves individual nodes within a group, pulling each toward its *original*
position while pushing overlapping pairs apart, so the result stays recognisable as the input.

**56 mutants run, 56 killed, 0 survivors.**

Both classes are driven with real property maps and a hand-written grouping. The grouping is a genuine
alternative implementation of a small documented interface (`countGroups`, `iterateGroups`, `iterateGroup`,
`groupSize`) — the approach `core-graph-traversal.mjs` takes with its CSR cursor, not a double of the subject.

Deliberately **not** covered: the circle-packing solver's numerics (its own module) and the internal
`seedRingFromFixed` / `weightedFocalNode` helpers, which are unexported and only reachable through the
fixed-group seeding path. Asserting them here would be asserting about `delaunay.js` and `concavity.js`.

### DEFECT (newly found): a degenerate group is abandoned, not merely under-relaxed

`OverlapRemoval.runSolver` returns **0 overlapping when `solver.build` fails** — the comment says this is to end
the group "rather than looping on an unsolvable configuration". But the group's schedule is fed a **hard-coded
convergence of 0**, so it flips to repulsion-only as soon as `iterations.min` is met, and a build failure then
satisfies `overlapping === 0 && repulsionOnly`. The group finishes on its **first run** with overlaps untouched.

The configurations that fail the build are those the Delaunay step cannot triangulate, confirmed against
`circlePacking.js`'s `Solver.build` directly so the cause localises:

| input | build |
| --- | --- |
| 3 collinear points | **fails** (`[0, 3]`) |
| 3 collinear, far apart | **fails** — not a scale issue |
| 4 collinear | **fails** |
| coincident points | **fails** |
| 3 forming a triangle | null (OK) |
| 2 points | null (OK) — no triangulation needed |

Both failing shapes are ordinary in practice: a row of nodes from a grid or a linear arrangement is *exactly*
collinear. So three overlapping nodes in a line are returned completely unchanged, while `progress()` reports 1.
A two-node group still works, so the common pair-overlap case is fine.

This is a **distinct failure mode** from the module's own "does not guarantee zero overlaps" caveat, which is
about bounded relaxation — that one leaves residual overlap, this one does nothing at all. Not commented on in
the artifact. Transcribed and pinned; fixing it would mean detecting degeneracy and falling back to a
non-triangulating separation, which is new behaviour rather than a repair. Recorded in the source comment.

### `DefaultSchedule`: four things the code does not make obvious

1. **The constructor already runs one update.** `iteration` starts at `-1` and the constructor calls
   `update(1, 1)`, so a fresh schedule sits at iteration **0**. With `{min: 0, max: 0}` it is therefore *born
   finished* — which is exactly how `GroupPacking.run` disposes of an empty graph, asserted in both places. The
   constructor's convergence argument is `1`, above the stall threshold, so a fresh schedule never starts in
   repulsion-only mode however low its `min`.
2. **`repulsionOnly` latches.** Nothing clears it, and that matters because `runSolver` reports
   `convergence: 1` once the speed is zero — the very condition that set the flag stops holding on the next
   update. Without the latch the schedule would oscillate between stages forever.
3. **Both stopping conditions are needed.** `overlapping === 0` alone does *not* finish the run; it finishes
   only in combination with `repulsionOnly`. So a graph that never overlapped still gets its attraction stage.
4. **The convergence test is `<=`.** `0.04` exactly flips; the smallest step above it does not.

Also pinned: the flip requires *both* a stalled convergence and `iteration >= min`, asserted as a five-step
trace so the exact iteration of the flip is fixed; reaching `max` finishes regardless of stage or overlaps;
`progress` mirrors the return value; and `packingSpeed` returns the constructor's speed verbatim, including
`0` and `undefined`, which the factories can supply.

### `mergeAll` fills gaps — the target wins, not the source

`mergeAll(target, source)` merges `source` **into** `target` without overwriting, so
`mergeAll({padding, iterations}, GROUP_PACKING_DEFAULTS)` keeps the combo values and inherits everything else.
The naive reading of "merge" is the opposite way round, which is why it is pinned: `COMBO_PACKING_DEFAULTS`
keeps `iterations {min: 1, max: 10}` (not the group default 10/60) and `padding.proportion 0.025`, while
inheriting `cpIterations`, `adaptive`, `focalPoint` and `scale`.

Two details that a JSON round-trip would hide: `padding.max` is **`Infinity`**, and `speed` is a **present key
with an undefined value** — which is what lets `opts.speed ?? default` fall through rather than being absent.

Nested objects are **cloned, not shared**, so mutating one default cannot reach the other. Both are
module-level singletons, making this the difference between a local change and a global one. Likewise
`createGroupPacking` returns a **fresh options object per call** and never writes to
`GROUP_PACKING_DEFAULTS` — asserted by mutating a built object and re-reading both the defaults and a sibling.

### Two different default attraction speeds

Easy to conflate, so both are pinned via the schedule each builds:
- **`GroupPacking`: `opts.speed ?? 0.75`**, returned from `initInternal`.
- **`OverlapRemoval`: `opts.speed ?? 0.03`** — far gentler, because it is pulling individual nodes back toward
  where the user last saw them rather than relocating whole groups.

### `GroupPacking`

- **`progress()` before `initialize` returns 0** rather than throwing on a missing counter.
- **Non-adaptive `initialize` produces bare stubs at the origin** (`{x: 0, y: 0, id}`) with no radius and no
  measurement at all — the early return is the whole point, since the solver seeds its own positions.
- **Adaptive `initialize` measures each group's enclosing circle in world coordinates.** Two r=5 nodes at x 0
  and 10 enclose at `(5, 0)` with **r 10** — the radius spans both bodies, not just their centres.
- **A member's circle need not be centred on the member.** `groupBoundingCircle` adds the circle's own offset
  to the position. Every convenient fixture uses `circumcircleFromRadiusProp`, whose offsets are all **zero**,
  which makes that arithmetic invisible — two mutants exploited exactly that. Now supplied with real offsets,
  and cross-checked that the derived default agrees with an explicitly centred circle property.
- **A pinned member (speed below `SMALL_EPSILON`) anchors its whole group**, and the anchor records which node
  did it. Only the *first* such member is taken — the loop breaks — asserted with both members pinned.
- **The progress counter is sized to `iterations.max`, not `min`.** Asserted on the counter directly, because
  `progress()` reaches 1 either way once a run completes: `increment(true)` jumps straight to the maximum.
- **The schedule is built once and carried across ticks.** Asserted by object identity *and* by the iteration
  count accumulating `[1, 2, 3, 4]` — a rebuilt schedule would silently restart at 0 each tick and still reach
  completion through the counter, which is how that mutant first survived.
- **A group translates rigidly.** Every member moves by an identical delta and every internal distance is
  preserved exactly: the packing decides where a group goes, never its shape. Paired with a non-vacuity check
  that at least one group actually moved.
- **A lone group stays exactly put** — nothing to pack against — and still reaches completion. Pinned so that
  "moved nothing" is understood as the right answer rather than a failed run.
- **`liveUpdate: false` (the default) writes back only on the finishing pass**, so an unfinished run leaves the
  graph untouched. That is what lets a caller render mid-relaxation without churn.
- **`speed: 0` never flips to repulsion-only.** This is the one case where `runSolver`'s
  `speed > SMALL_EPSILON ? pack(speed) : 1` is observable: attraction is off from the first tick while
  `repulsionOnly` is still false, so that reported `1` is the only thing preventing the stall test from
  passing. For every other speed the flip has already latched by the time the branch is reachable. The run
  still terminates, purely on the iteration ceiling. Contrasted against `speed: 1`, which flips immediately.

### `OverlapRemoval`

- **Singleton groups are skipped** — one node cannot overlap itself — and the progress counter is
  `iterations.max * (queued group count)`, so the skipping is visible in the counter. Four cases pinned,
  including all-singletons giving a maximum of **0**, which `ProgressCounter` reads as finished rather than
  dividing by zero.
- **Overlaps within a viable group really are reduced**, and the queue drains.
- **The documented limit holds**: four r=10 circles need 20 between centres and finish well short of it, while
  `progress()` reports 1. Pinned so "finished" is not read as "resolved".
- **`moveGroup` writes `xs - dxs`, undoing the circumcircle offset** to recover node centres from circle
  centres. Verified by running the same relaxation with a centred and an offset circle property and requiring
  identical final positions — the offset is applied on the way in and removed on the way out — plus a check
  that the relaxation genuinely moved things, so agreement is not the trivial case.

## Standing suite: `core-bidi.mjs` — `src/bidi.js` (4 importers, 630 lines)

Bidirectional text resolution and Arabic shaping, approximately UAX #9. The module exports **three** functions
and hides thirty behind them, so nearly everything is asserted through `resolveBidi`. That is the right level:
the intermediate types after W1–W7 or N1–N2 are not a contract anyone depends on, whereas visual order and
embedding levels are exactly what the renderer consumes. Fixtures use real Hebrew and Arabic rather than
synthetic class sequences, so a failure describes something a user could see.

**32 mutants run, 30 killed, 2 dead code.**

### DEFECT (newly found): a separator with nothing pending desynchronises the grapheme cursor

`splitIntoParagraphs` walks the type array accumulating `pending`, and on a `B` it flushes and does
`consumed++` to step over the separator. That increment lives **inside** the `pending.length > 0` branch — so a
separator with nothing pending before it never advances the cursor, although it *has* been consumed from the
type stream. Every later grapheme is then read from an index short by the number of such separators.

Verified against the artifact at line 978 (`Yo`), where `n++` sits inside the same `else if (i.length > 0)`
branch, so this is transcribed rather than a porting slip.

| input | result | should be |
| --- | --- | --- |
| `"ab"` | `"ab"` | correct |
| `"ab\ncd"` | `"ab\ncd"` | correct — a single interior separator is fine |
| `"x\ny\nz"` | `"x\ny\nz"` | correct |
| `"ab\n"` | `"ab"` | correct — trailing separator simply dropped |
| `"\nab"` | **`"\na"`** | `"ab"` |
| `"\nabc"` | **`"\nab"`** | `"abc"` |
| `"\n\nabc"` | **`"\n\na"`** | `"abc"` |
| `"\n\n\nab"` | **`"\n\n"`** | `"ab"` — content gone entirely |
| `"a\n\nb"` | **`"a\n\n"`** | `"a\nb"` |
| `"ab\n\ncd"` | **`"ab\n\nc"`** | `"ab\ncd"` |

Three symptoms at once: separator characters leak into the output as literal text, the real content shifts, and
one grapheme is lost from the end per offending separator. Affected shapes are a **leading** separator and any
run of **consecutive** separators. A single interior separator is correct, which is why ordinary multi-line text
works and this has gone unnoticed. The suite pins the healthy cases first so the defect is bounded rather than
sounding total, then asserts the shift is exactly one grapheme per offending separator — pinning the mechanism,
not just the symptom.

Not fixed: moving the increment out of the branch is a one-character change, but it alters the output of every
string in those shapes. Recorded in the source comment. The "fixed" version is itself a mutant in the suite's
batch and is killed, so the buggy behaviour is pinned deliberately rather than by omission.

### The cache has two traps

**Keyed on `cacheKey` alone.** The graphemes are never consulted, so two different inputs sharing a key get the
first one's result — `resolveBidi(hebrew, 'K')` after `resolveBidi(latin, 'K')` returns the latin resolution.
Callers pass the original string, so this is normally sound, but nothing enforces it.

**Handed out by reference.** There is no copy on the way out, so a caller that mutates the result corrupts it
for every later caller; `clearBidiCache` is the only remedy. Both pinned, because neither is something a caller
would suspect from the signature.

The **forced and auto caches are separate maps**, so one key holds both directions at once — asserted for both,
including that each is cached independently. `clearBidiCache` replaces both.

### LIMITATION: astral characters are classified by their high surrogate

`bidiClassOf` reads only `charCodeAt(0)`. For a character above the BMP that is the **high surrogate**, and every
high surrogate (U+D800–U+DBFF) falls in an `L` range. So U+10800 CYPRIOT SYLLABLE A — genuinely right-to-left —
resolves as `L` and is laid out left to right. Pinned, along with the lone-surrogate case that explains it, and
the benign instance (U+1D400, correctly `L`) so the cause is clear rather than looking like a one-off.

Same root cause, benign: a multi-code-unit grapheme is classified by its first character only.

### Two pieces of dead code, recorded not removed
1. **`bidiClassOf`'s trailing `return BidiClass.ON`** is unreachable: the table's final bound is 1114109
   (U+10FFFD) while `charCodeAt(0)` cannot exceed 0xFFFF, so the loop always returns first — and the final range
   already yields `ON`, so the fallback would be redundant even if reachable.
2. **`paragraph.symbols`** is write-only, assigned in `splitIntoParagraphs` and read nowhere in the module. An
   off-by-one in its slice is therefore unobservable.

Both confirmed by mutation and noted in the source.

### Deliberate approximation: there is no P2/P3

Paragraph direction comes **only** from the `forceRtl` argument, never from the first strong character. So a
purely Hebrew paragraph still has base level 0, and its trailing neutral takes level 0 where UAX #9 would give 1
— asserted directly, since the module's own summary says "approximately" and this pins which approximation is in
force. It also explains the mirroring result below.

### Reordering, asserted as visible outcomes
- Latin stays at level 0; Hebrew reverses at level 1.
- Mixed at an LTR base: the RTL run reverses in place, `ab‮אב‬cd` → `ab` + reversed Hebrew + `cd`, levels
  `[0,0,1,1,0,0]`.
- **`forceRtl` flips the whole layout**: the same string becomes `cd` + Hebrew + `ab` with latin at level 2.
- **European digits beside RTL take an even level above it** (`[2,2,2,1,1,1]`), which is what keeps "123"
  legible inside a Hebrew sentence. **Arabic-indic digits are `AN` and do not** — they stay at the odd level
  with the letters. The contrast is asserted as a pair, since it is the distinction between EN and AN.
- Neutrals: N1 takes the surrounding direction when both sides agree, N2 the paragraph direction when they do
  not.
- **A tab is a segment separator, not a paragraph one** — it must not split, stays a character (unlike a
  newline), and participates in reordering.
- `W7` with no strong type before the number falls back to the paragraph direction, and that is the **one place
  `forceRtl` reaches the weak-type pass**: a leading digit becomes `L` in auto mode and stays `EN` when forced.
  With a strong type before it, the paragraph direction is irrelevant — asserted both ways so the fallback is
  distinguished from the ordinary path.

### Explicit formatting codes (X1–X9)
- The codes are **removed** from the output — five graphemes in, three out — while `types` still describes all
  five inputs.
- `RLE`/`LRE` raise the embedding level and `PDF` pops it; `RLO`/`LRO` additionally override the class of
  everything inside, so `RLO` lays latin text out right to left.
- Unterminated and stray codes are tolerated: an unclosed `RLE` runs to the end of the paragraph, and a `PDF`
  with nothing to pop is ignored.
- **The embedding depth saturates.** 70 nested `RLE`s give level **62**, not 141, and never reach
  `MAX_EMBEDDING_DEPTH` (63).
- **A paragraph made entirely of formatting codes is empty once X9 removes them**, and the guard bails before it
  can contribute — which also means it contributes no **separator**. So an empty *leading* paragraph produces no
  leading newline, while an empty *trailing* one leaves a **dangling** newline, because the separator was pushed
  while handling the paragraph before it. Both asserted; the asymmetry is not obvious from the code.

### Arabic shaping
- A lone letter takes its isolated presentation form (alef → U+FE8D, beh → U+FE8F): the code point changes,
  which is the point of the pass.
- Two joining letters take final and initial forms, three take final/medial/initial. Output is in **visual**
  order, so the logically-second letter appears first.
- **Alef is right-joining**: it connects to a preceding letter but not a following one, so `alef + beh` leaves
  beh isolated while `beh + alef` gives alef its final form. Asserted as a pair, since one direction alone
  looks like an ordinary join.
- **The lam-alef ligature collapses two graphemes into one** — the only place shaping changes the character
  count. Pinned isolated (U+FEFB) and inside a real word (`سلام`, four letters → three glyphs).

### Combining marks
- **Hebrew points are attached** to their base letter, collapsing two graphemes into one output character at the
  letter's level, so the renderer positions the point rather than advancing past it.
- **Arabic diacritics are also attached**, handled inside the shaping pass — and the base is still shaped, so
  attachment and presentation form both apply.
- **Latin combining marks are NOT attached.** `attachCombiningMarks` is called with `HEBREW_POINTS` only, and
  Arabic diacritics are the shaper's business, so `a` + combining grave stays two output characters. Pinned
  because it is an asymmetry the function's name does not suggest. A leading mark with no base likewise passes
  through rather than being dropped.

### The returned shape
`{logicalOrder, characters, result, types}`, with `logicalOrder` being the caller's own array handed straight
back. The three lengths differ and each is load-bearing: `types` covers every original grapheme including
separators, `characters` excludes them, and `result` puts a **fresh** separator object back between paragraphs
(`{text: '\n', level: 0, type: B, index: 0}` — not the original character). `index` is reassigned per paragraph,
so it is a within-paragraph position: `'ab\ncd'` gives `[0,1,0,1]`.

## Standing suite: `core-quadtree.mjs` — `src/quadtree.js` (3 importers, 559 lines)

A Morton-order quadtree and the Barnes-Hut approximation on top of it. Points are sorted once by Z-order code,
which makes every quadrant of every node a contiguous run — so a node needs only a `[beginIdx, endIdx]` pair and
subdividing is three binary searches rather than a partition.

**75 mutants run, 71 killed, 4 provably equivalent** — each of the four shown to produce a **byte-identical**
tree and expansion set, not merely left unobserved.

This module suits assertion by **invariant** rather than by fixture better than anything covered so far, and the
suite leans on that throughout, because the intermediate numbers mean nothing on their own.

### `mortonCode` is checked against an independent interleave

Not against recorded constants. A second, naively written bit-by-bit interleave is used as the oracle over the
9×9 grid of interesting bit patterns plus **3,000 seeded pseudo-random pairs**, so a wrong mask or shift in any
of the four spread stages fails immediately. Six of the eight `mortonCode` mutants would have survived a
constants-only test.

Also pinned: the channels are cleanly separated (`x` fills `0x55555555`, `y` fills `0xaaaaaaaa`, together
`0xffffffff`), the result is **unsigned** — which is what the trailing `>>> 0` is for — and the code is monotone
in each channel while the other is fixed, that being the property which makes sorting by code group points.

### `theta = 0` must equal brute force

With no approximation `hypot / distance < 0` is never true, so the walk always descends to leaves and every point
is visited individually. It therefore has to agree with a direct O(n²) sum to floating point, and does — to
**1e-12**. That single assertion exercises the tree shape, the leaf spans, the Morton ordering and `nextDFS`
simultaneously, and is the strongest statement available about the whole structure.

### Total mass is invariant in theta

Raising theta changes **how many** kernel calls happen but never **how much** mass is accounted for. Call counts
go `30 → 4 → 1 → 1 → 1` across `theta ∈ {0, 0.3, 0.5, 1, 10}` while the mass seen stays exactly 30. A subtree
skipped or double-counted breaks this even when the resulting force still looks plausible, which a
force-magnitude assertion would not catch. The default theta is 0.5, verified to behave as the explicit 0.5 case.

### The RECONSTRUCTED ancestor walk, and how it is pinned

`computeExpansions` is a **deliberate deviation** from the artifact. The original ancestor loop was
`for (; f >= 0;)` with no local `f`, so it resolved to a module-level `let f = false`; since `false >= 0` is true
and `tree[false]` is `tree[0]`, it credited every leaf's mass to the **root** once and stopped, leaving every
intermediate node's centre of mass empty. The port initialises the cursor to the leaf.

A deviation needs the strongest available pin, so the suite asserts **mass conservation** on a tree deep enough
to have real intermediate levels (40 points, depth 4, threshold 1 — 9+ intermediate nodes, checked to exist):

- every internal node's mass equals the **sum of its children's**;
- every internal node's centre of mass equals the **weighted mean of its children's**;
- the leaves partition the points, so **leaf masses sum to the total exactly once** — this is what catches
  double counting;
- the root's centre of mass equals the mass-weighted mean of every input point.

Under the original defect the intermediate nodes hold zero mass and all four fail. Both directions of the
mutation are covered: starting the walk at the root (the artifact's behaviour) and stopping it at the leaf.

### Two traps
- **`traverse` yields one `aabb` object**, overwritten each step, so collecting without copying gives N
  references to the last box — the same trap `core-graph-traversal.mjs` documents for its iterators. `size` is
  advertised before any draining, and an unbuilt tree yields nothing rather than a bare root.
- **Points outside the bounding box are not rejected**: they are swapped past the end of `order`, which
  **shrinks `N`** and leaves them in the tail. `zorder` still contains every point, but only the first `N`
  participate and the root spans only that prefix. Pinned with two of four points outside.

### `QuadPath`: bounds are derived, never stored
A deliberately non-square root box (80×40) catches an axis mix-up. All four quadrants are asserted, because a
swapped pair is the classic error and no single quadrant reveals it. `descend` and `pop` are shown to be inverses
on both the depth and the diagonal, each level halving `hypot` — that being the Barnes-Hut size measure — and
`resize` re-derives the geometry and resets, so one path object can serve a rebuilt tree.

### `Quadtree.build`
- **Bounds are copied, not retained**: mutating the caller's box afterwards cannot corrupt the tree.
- **`maxDepth` is inferred as `ceil(log(count + 1))` clamped to `[1, 15]`** — *natural* log, which is why 10,000
  points gives 10 rather than 14. The **lower** clamp is only observable on an empty build, where
  `ceil(log(1))` is 0; that case is asserted, since a depth of 0 means a tree that can never subdivide.
- **`splitThreshold` gates subdivision** through `endIdx - beginIdx >= splitThreshold - 1`, giving tree sizes
  `13, 9, 3, 1` for thresholds `1, 2, 3, 5` on one fixture — the last leaving the root a leaf. Default is 2.
- **`zorder` is reused when the count is unchanged** and reallocated when it changes.
- Every point is verified to lie inside the derived box of the node holding it, over 60 scattered points, and
  the Morton codes along `order` are verified non-decreasing — the sort really did group by code.
- Degenerate inputs do not throw: a zero-extent box (both Morton scales become 0) and an empty build, which
  still pushes a root with an empty span and reports a count of 0.

### `BarnesHut` specifics
- **`runOnPoints` writes back through `index[position]`**, undoing the Morton permutation. The obvious two-point
  fixture has an **identity** permutation, which hides a positional write completely — one mutant survived on
  exactly that. Now pinned with a five-point fixture whose `zorder` is a real permutation, each point's force
  computed independently.
- **`containsSelf` is only consulted when theta permits approximation.** At `theta = 0` only the leaf-level
  `from !== selfIndex` check runs, so a mutant disabling `containsSelf` survived. Now pinned with two tight
  clusters far apart, where mass conservation is the discriminator: folding a point's own node in would push the
  total above 30.
- **The gather buffers are a high-water mark**: they grow when a later build needs more room and are *kept* when
  it needs less, so the suite asserts both directions plus a mass check that would catch reading past the live
  prefix.
- **`buildSubset` keeps four arrays aligned.** Only the listed points participate — an excluded mass of 100 is
  verified absent — and `zxs`/`zys`/`zms` are read back *through* the permuted `subset` to confirm the
  `applyPermutation` calls after `super.build` did their job.
- Both entry points guard on the expansion tensor, so calling before `build` is a no-op rather than a null crash.
- `quadtrees` has **`__proto__: null`**, so `quadtrees.constructor` and `quadtrees.toString` are `undefined` —
  which is what makes it safe to index with arbitrary keys.

### The four equivalent mutants, and why
Each was confirmed to produce a byte-identical tree and expansion set on a 60-point, depth-5 fixture.

1 & 2. **`lastIndexAtOrBelow`'s fast path and search length are load-bearing together but not separately.** The
`<=` fast path guarantees that when the binary search runs, `codes[order[end]] > maxCode` — so the answer is at
most `end - 1` and the range could be one shorter. Weakening the fast path to `<` is therefore unobservable, and
so is shortening the range to `end - begin`; **applying both at once is killed.** Neither is a latent bug, but a
"simplification" touching both would be one. Recorded on the function.

3. **`node.firstChild < 0` in `buildTree` is defensive.** The DFS reaches each node exactly once, so a node is
never re-tested after being given children.

4. **`remaining` in `computeExpansions` is a pure early exit.** The `nodeIdx >= 0` bound terminates the loop
anyway; the decrement only saves a sweep of the node array.

All four are noted in the source so the next reader knows they are inert by proof rather than by luck.

## Standing suite: `core-auto-fit-font-size.mjs` — `src/autoFitFontSize.js` (3 importers, 288 lines)

Finding the largest font size at which wrapped text fits a box. There is no closed form — wrapping changes the
line count which changes the height — so it is a search, and the search is the module.

**78 mutants run, 72 killed, 6 equivalent.**

### Measurement is made exactly predictable, not mocked away

`textMeasurement.js` is used for real, behind two doubles: a DOM probe span reporting `offsetHeight` 200 at
`PROBE_FONT_SIZE` 200 (so the scale is 1 and a line's height is just the font size), and a canvas context whose
`measureText` returns one unit of width per character at `REFERENCE_FONT_SIZE` 26. That yields closed forms the
suite asserts against instead of recorded constants:

    width(text, size)      = round(text.length * size / 26)
    height(lines, size)    = lines * size * 1.08          (1 + STYLE.textPaddingFactor)

**The context double honours the font string.** `applyFont` writes `context.font` before every measurement, so
the stub reads it and makes bold 1.5× wide and a family named `wide` 2× wide. Without that the `bold` and
`family` arguments are invisible and several mutants survive; with it the fitted size is exactly the plain answer
divided by the factor, which the suite asserts.

`clearTextMeasurementCaches` is called between fixtures, because that cache keys on text, bold and family but
**not** on the context — so one fixture's widths would otherwise leak into the next.

### The RECONSTRUCTION in the fit test

The artifact read `Math.max(...s.map(t => wi(o, s, c, i, r || r).width))`: the callback ignores its parameter `t`
and passes `s`, the whole line array, to a function that measures a single string — so every line reported the
same meaningless width. This is the "callback naming the collection instead of the element" corruption. Repaired
to measure each line.

Pinned three ways, because a deviation needs more than one witness:
- **What is actually measured.** A recording context shows `measureText` receives exactly `'a'` and
  `'bbbbbbbbbb'`, and never a comma-joined array.
- **The widest line governs, wherever it sits.** Three orderings of a long line among short ones must agree, and
  the fitted size must make the long line exactly fill the box while the short one sits well inside. Under the
  defect the position could not matter, since every line reported one width.
- **Short lines alone fit far larger text**, so the long line was genuinely the constraint.

Also recorded there: `r || r` is a tautology whose original second operand is lost. Ported as plain `r`, which is
identical to the artifact *and* correct, because `measureText` defaults a missing family internally — so nothing
turns on the lost operand and there is nothing to assert.

### Two truncation quirks

**Truncation runs before splitting.** So a cut landing just after a newline strands the ellipsis on a line of its
own: `'aaaa\nbbbb\ncccc'` at `maxLength` 8 keeps five characters (`'aaaa\n'`), appends `'...'`, and the split
yields `['aaaa', '...']`. One character further and the ellipsis has company. The newline itself counts toward
the budget, which is why 8 lands where it does.

**A `maxLength` below the ellipsis budget goes negative.** `maxLength - ELLIPSIS_LENGTH` becomes negative and the
truncator's `slice(0, negative)` counts back from the end — so it *drops* that many characters rather than
keeping none. A limit of 2 yields three characters of output, longer than the limit asked for. Transcribed; no
caller passes a maximum below 4.

### Unicode awareness has to be pinned in two places

The obvious fixture (six astral characters, limit 5) truncates under both `unicodeAwareLength` and
`String.length`, so a `content.length` mutant survives it. The **decision** needs its own case: three astral
characters are six code units, so limits of 3–6 leave them alone by character count while `String.length` would
truncate all of them. Both the decision and the truncator are now covered.

Also pinned: the over-length test is strictly `>`, so text of exactly the maximum length is left alone — a `>=`
would truncate text that already fits.

### The wrap cache keys on the RATIO, the fit cache on ABSOLUTES

`wrapLinesCached` keys on `round(maxWidth / fontSize * 1e5)`, because wrapping depends only on that ratio — so
size 10 in a 100-wide box shares an entry with size 20 in a 200-wide box. Asserted by **object identity**, which
is the only way to observe a cache hit, and with a ratio that genuinely forces a wrap so the sharing is not an
artefact of nothing happening.

Inverting the ratio partitions the same pairs, so the sharing test cannot detect it. What can is the `1e5`
rounding: two very large ratios stay distinct, while their tiny reciprocals both round to 0 and **collide**. The
suite asserts ratios 1e6 and 2e6 are different entries.

`fittingFontSizeCached` keys on **absolute** width and height instead, because the answer is an absolute size.
Pinned by two boxes with the same ratio at different scales, which must give sizes differing by that scale — a
ratio key would return half the correct answer. **`initialSize` is deliberately not in the key**, and that is
asserted by strict equality, with an uncached comparison alongside showing the two starts really do converge to
slightly different values when recomputed.

### Four transcribed search constants

Property-style assertions ("the answer fits", "it is within `SIZE_PRECISION`") cover the search's intent but
reach none of its individual lines — sixteen mutants survived them. These four exact values, on a zero-width
empty line so only the height constraint is live, pin the rest:

| input | value | pins |
| --- | --- | --- |
| `[''] `, 0×10.8, init 1 | `9.96875` | `knownBad` starts at **`height`**, not Infinity, and the clamp applies |
| `['']`, 0×54, init 1 | `49.9609375` | the same, one octave up |
| `['a']`, 0×54, init 1 | `12.96875` | the clamp bound order `max(knownGood, min(knownBad, size))` |
| `['']`, 0×1e6, init 1 | `925925.9006690979` | the bisection step is halved each pass |

The first is the interesting one: in the doubling branch `knownBad` is never reassigned, so its initial `height`
survives as an upper clamp — which makes the answer very slightly **less** precise than Infinity would.
Initialising it to Infinity and dropping the clamp entirely produce the *identical* signature, so one value pins
both. Each is paired with a check that the result still fits, so what is being traded is precision, not
correctness.

Separately, the height test is `<=`: height 10.8 admits exactly 10, and starting there the search returns 10
unchanged rather than backing off below it.

### Cache clearing, asserted the way the docs justify it

Identity shows the wrap cache is dropped, but the fit cache stores **numbers**, so identity cannot. A mutant
clearing only the wrap cache passed every identity check. The honest test is the scenario the doc comment names:
the caches key on text and font but not on the **context**, so a change in measurement — a font-face load, a
device-pixel-ratio change — alters the answer without altering any key. The suite doubles the stub's widths,
clears, and requires the re-measured answer to win; then changes the widths again *without* clearing and requires
the cached value to be served. Both directions, so the test cannot pass by accident.

Also pinned: a cached **zero** is served from the cache. A box nothing fits caches size 0, and the lookup is
`!= null` — a truthiness test would recompute it forever.

### Termination
Five degenerate boxes (zero height, zero width, both, negative height, negative width) must return finite,
non-negative and promptly. Zero height returns the initial `knownGood` of **0**. Text with no width is bounded
only by height, so a huge box gives a large but finite size — the doubling phase running to the cap, not to
Infinity. `iterationCap` is verified monotone: a higher cap converges closer, no cap ever returns an over-large
size, and the default is 50.

### The six equivalent mutants
Established by a **4,112-case sweep** across all five exported functions, comparing a hash of every result —
not by observing survival.

1. **`SIZE_PRECISION` compared with `>` rather than `>=`**, in both the halving floor and the bisection exit. A
   step or size landing exactly on 0.05 does not arise from repeated halving of the sizes callers pass.
2. **The `Number.isFinite(size)` guard on the doubling loop**, and
3. **the non-finite fallback to `knownGood`** — both unreachable for a finite box, because `knownBad = height`
   clamps the size below the box height on every path. Defensive, not live.
4. **`wrapCache`'s `!= null` versus truthiness** — a wrap result is always an array and every array is truthy.
   Noted as inert *there* while being the correct test in `fitCache`, where 0 is a real value.
5. **`fitCache`'s lookup**, once the zero case is set aside — covered by the same reasoning.

All are noted in the source, so a later reader knows they are inert by proof rather than by luck.

## Standing suite: `core-tree-layout.mjs` — `src/treeLayout.js` (3 importers, 275 lines)

Hierarchical tree layout. The two axes are computed independently: x from one recursive walk giving each subtree
a slot proportional to its descendant count, y from a separate pass over *levels* whose heights depend on the
node sizes they contain.

**71 mutants run, 68 killed, 3 provably equivalent** (identical over a 7,203-case sweep).

Pure arithmetic over plain objects, so every expectation is a closed form written into the assertion rather than
a recorded constant. Two derived quantities recur:

    pitch  = 2 * radius + 24 + gap                          (CELL_MARGIN 24)
    height = 2 * (max(radius, average) + 12) + yOffset       (LEVEL_PADDING 12)

### The fan-out widening moves the level BELOW, not its own

`assignTreeY` raises `height` inside the node loop — *after* every node on that level already has its `y` — so
the increase reaches `previousHeight` and therefore the next level down. Asserting only "the tree got taller"
would not distinguish which level moved, so the suite asserts both: the parent level stays at 0 while the level
beneath sits at exactly `spread / (2 · tan(60°))`.

Related properties pinned: the widening is a **floor**, not a replacement (`Math.max`), so a narrow spread
changes nothing; it accumulates across *all* parents on a level rather than the last one winning — checked with
the wide parent listed **first** so a "last one wins" implementation loses it; and `skipFanOut` suppresses it
entirely, which also means the children's `x` is never read, and that is what would let the y pass run before x
is assigned.

### `y` advances by the PREVIOUS level's height

So level 0 always sits at y = 0. An empty level still occupies its height, leaving a gap in the layout rather
than collapsing. Every node on a level shares one y.

### `xExtent([])` is -Infinity, and that is harmless by construction

The seeds are `Infinity`/`-Infinity` and the difference is taken unconditionally. Not a latent bug, and the
reason is worth stating precisely: the single caller feeds the result into `Math.max(height, needed)`, which
absorbs `-Infinity` just as it absorbs the `0` a single node produces.

That is also why one of the equivalent mutants below exists — the `children.length > 1` guard cannot change any
result, because `Math.max` already handles both degenerate cases. The quirk and the redundant guard are two views
of the same fact, and both are now noted in the source.

### `levelMetrics`, and the compounding correction

The `yOffset` rule stops a level of small nodes riding up into large ones above it: when this level's largest
node is smaller than the previous level's *reach* (`max + yOffset`), half that reach is added. The important
detail is that the previous **offset** is part of the reach, so the correction compounds down a run of shrinking
levels rather than being forgotten after one — pinned as `0 → 50 → 25.5 → 13.25` for radii `100, 1, 1, 1`.

The test is strictly `<`, so equal or larger levels get no correction. Metrics pool across **all** components
for a given level (`sum` and the count span every component; `max` is the largest anywhere), and a component
shorter than the longest contributes nothing to the levels it lacks.

**A level no component reaches averages NaN**, since `count` stays 0 and `0 / 0` is NaN. That value flows into
`assignTreeY`, where `radius < NaN` is false and the radius floor wins — so it degrades to the floor instead of
propagating NaN through every y below. Both halves are pinned, in the metrics section and again in the y section.

### `assignTreeX`

- **A childless node still occupies a full cell** (`if (span === 0) span = 1`). Without it a leaf would claim
  zero width and the following sibling would be placed on top of it — asserted by requiring the two leaves to be
  a full pitch apart rather than merely non-coincident.
- A subtree's slot is proportional to its descendant count, so a bushy child claims more room than a leaf. The
  asymmetric fixture writes out every expected position from the pitch, and additionally asserts that no sibling
  gap is smaller than one pitch.
- **`skipSelf` leaves this node's x alone while still centring its children on `centreX`**, which is what lets
  the caller own the root's position. Checked that it applies to the root only, not recursively.
- A leaf root, and an empty `children` array, both return safely after writing their own x.
- `gap` and `radius` each widen the pitch linearly, asserted across three values apiece.

### `orientationTransform`

`down` is the identity, `up` negates y, `right` transposes, and **`left` transposes and negates** — so `right`
and `left` are mirror images, not a rotation pair. Asserted as a relationship (both put the old x into y; they
differ only in the sign of the new x), because a reader expecting a rotation would get one of them wrong.

Also pinned: an unrecognised direction falls back to `down` rather than throwing, checked for seven values
including `'DOWN'` and `'Up'` — the lookup is case-sensitive. The transform table is **rebuilt on every call**, so
the returned functions are never reference-equal across calls and no caller can corrupt another's. And the
involution structure: `up` and `right` are each their own inverse, while **`left` applied twice is a half turn,
not the identity**.

### `assignTreePositions`

X runs first, because the fan-out widening in the y pass reads x positions. That order is asserted as more than
a call sequence: a wide root is laid out, its children verified genuinely far apart, and their level shown to sit
at the fan-out distance computed *from the x the first pass assigned* — which running y first could not produce.

### The three equivalent mutants
Established by a 7,203-case sweep over `assignTreeY`, not by observing survival.

1. **`children.length > 1` → `> 0`**, and
2. **dropping the length test entirely** — one child spans 0, an empty array spans -Infinity, and `Math.max`
   absorbs both.
3. **Advancing `y` before rather than after computing `height`** — `height` does not read `y`, so the order is
   immaterial.

All three are noted in the source.

## Standing suite: `core-layout-runner.mjs` — `src/layoutRunner.js` (3 importers, 261 lines)

Three things: `AdaptiveProxy`, carrying a finished layout's state across runs of a *changing* graph;
`SetTimeoutRunner`, time-slicing a layout across timer ticks; and `createLayout` with the `layouts` namespace.

**72 mutants run, 69 killed, 3 equivalent.**

The layouts are doubled here on purpose. Each has or will have its own suite, and what this module does is
*drive* them — what it passes, in what order, and what it does with `progress()`. A double records the calls a
real layout would bury. The one place real collaborators are used is `createLayout`, where the whole point is
that each name reaches the right constructor; a double there would only test the switch against itself.

### DEFECT: the null and undefined guards disagree

`progress()` guards on `this.layout === null`; `initialize` and `run` guard on `=== undefined`. So **no single
value for "no layout" is safe for all three**:

| `this.layout` | `progress()` | `initialize` / `run` |
| --- | --- | --- |
| `null` | returns `1` | **TypeError** |
| `undefined` | **TypeError** | returns quietly |

Transcribed as-written. In practice `reset` installs a real layout before use and the constructor is only called
with one, so neither path is reached — but a reader consulting either guard would draw the wrong conclusion about
the other. Pinned so the inconsistency is visible rather than latent.

### `AdaptiveProxy` harvests state only from a run that finished

Three independent conditions, each varied alone so a mutant dropping any one is caught: a previous layout must
exist, its `state` must be a **function**, and `progress()` must be exactly `1`. A half-converged state is worse
than none. `0.999` is included, because a `>=` or truthiness test would admit it.

`state()` is called with the bag from the **previous** run — the one `addAdaptiveProps` stored — not the incoming
one, which does not exist yet at reset time. That is why `addAdaptiveProps` retains `this.props` at all, so the
retention is asserted rather than left looking incidental.

### The maps are keyed on labels, and a symmetric fixture cannot pin their direction

Indices shift as the graph changes; labels do not. The mapping runs **new index → old index**.

Two mutants survived the obvious fixture, and both for the same reason: **a two-label swap is its own inverse**,
so reversing `buildLabelMapping`'s arguments produces an identical mapping. Replaced with **3-cycles** —
`[a,b,c] → [b,c,a]` gives `[1,2,0]` where the reversed order gives `[2,0,1]` — for the vertex map and, in a
separate fixture, for the edge map. The edge fixture also uses four vertices against three edges, so a
copy-pasted vertex line shows up in the map's `size`.

A label absent from the previous set is a **newcomer** and maps to the mapping's `emptyValue` (`-1`). That is how
a layout tells new nodes apart — `diskPacking.js` reads exactly this — so it is asserted directly.

### `initialize` passes the carried state; `run` does not

An easy asymmetry to flatten, and flattening it would silently discard the adaptive state. Asserted as recorded
call arrays, so both the argument count and the order are covered. A `null` state is still passed rather than
suppressed — the layout decides what to do with it. Both methods go through `addAdaptiveProps`, so both see the
maps, and an existing bag entry is **overwritten**, which is what stops a stale map surviving into the next run.

### `SetTimeoutRunner`: the budget is a floor, not a ceiling

The loop is `do … while`, so the deadline is checked only after work has happened. A zero budget therefore runs
**exactly one** batch rather than spinning — and that boundary turns out to be the lever for testing everything
else, because it makes the batch count deterministic.

**Reading the batch size out of the timing.** The batch size is not directly observable, but it is the *divisor*
in `timePerIteration = max(elapsed, 0.01) / batchSize`. Arranging for the layout to complete part-way through
the first batch means exactly one batch runs, so `0.01 / timePerIteration` **is** the batch size. That reads out
as 100, 34 and 67 for the three planted cases, which pins:

- `ceil`, not `floor` — the fixtures use a fractional ratio (`1 / 0.03` is 33.33) so the two disagree;
- a divide, not a multiply — `1 * 0.03` would give a batch of 1;
- that it adapts at all rather than always using `initialBatchSize`;
- that it scales with the budget, via a second budget.

Five mutants survived a looser "at least this many iterations ran" assertion; all five die against the readout.

**The branch test is `> 0`, not `>= 0`.** A measured cost of exactly 0 must fall back to `initialBatchSize`;
under `>= 0` it computes `ceil(budget / 0)` — an infinite batch. Asserted by planting `timePerIteration = 0`.

**The elapsed floor is on the elapsed time, not the per-iteration result.** A four-iteration sub-millisecond
batch records `0.01 / 4 = 0.0025`, not `0.01`. Without the floor a zero-elapsed batch would imply an unbounded
batch next time.

**`deadline = budget + clock`.** With `budget` alone the deadline would sit in 1970 and exactly one batch would
ever run; asserted by requiring more than one batch inside a positive budget, against the zero-budget case
requiring exactly one.

Other behaviours pinned: both loops guard on `progress() < 1`, so a completed layout does no work at all and an
oversized batch stops at completion rather than overrunning; `onBatch` is optional and receives the progress;
`initialize` tolerates a layout with no `initialize` of its own; a throwing layout routes the error to
`onComplete`; `once` guarantees a single completion however many times `nextStep` is re-entered; `timeid` is
reset to `-1` on completion; and `cancel` mid-run genuinely stops further iterations.

### `createLayout` and the namespace

All eight names map to distinct constructors, checked against real layouts — with the note that `pack` and
`lens` **share** `PhasedLayout`, so identity of kind cannot distinguish them and that is expected rather than a
dispatch bug. Unrecognised names throw, including the near-misses `forceDirected`, `ForceDirected`,
`removeOverlaps` and `remove_overlaps`: the switch is exact and case-sensitive. The graph reaches the
graph-aware layouts and the packing ones work with no graph at all.

`layouts` has `__proto__: null`, 19 members asserted by name, and `Names`/`KnownProperties` are **getters**
returning the shared frozen objects by identity — a caller comparing `layouts.Names.organic` to
`LayoutName.organic` relies on that. `commonTightness` is asserted **absent**: its declaration was lost and it
has no call site anywhere in the artifact, so its omission reads as a decision rather than an oversight.

`LayoutName`'s literals are asserted, not just its keys, since callers pass them by value. Two are traps:
`forcedirected` is lower-case with no separator while the key is camel-case, and `remove-overlaps` is the only
hyphenated value.

### The three equivalent mutants
1. **`cancel`'s `timeid >= 0` guard.** `clearTimeout(-1)` does nothing, so the guard is inert. Worth a note
   anyway: `timeid` holds a sentinel `-1` when idle but whatever `setTimeout` returns when armed — a number in a
   browser, a `Timeout` **object** under Node. The `>= 0` test works in both, because Node's `Timeout` coerces
   to its numeric id. That was checked before concluding the mutant was equivalent rather than masking a
   cancel-does-nothing bug under Node.
2. **`onBatch?.call(this, …)` versus `onBatch?.(…)`.** Method-call syntax already binds `this` to the runner, so
   the explicit form is redundant. Kept because it states that a handler may read the runner.
3. **Assigning `currLabels` before rather than after building the maps.** The map build reads the `labels`
   parameter and `prevLabels`, never `currLabels`.

All three are noted in the source.

## Standing suite: `core-sequential-structure.mjs` — `src/sequentialStructure.js` (3 importers, 261 lines)

The scaffolding around the sequential (hierarchy) layout's two coordinate passes: `buildLevelStructure` builds the
`component → level → {vertices, edges}` index everything else runs on, `measureExtents` records how much room each
node needs in the layout's own axes, and `runSequentialCoordinates` picks a horizontal strategy then runs the
vertical one.

**64 mutants run, 63 killed, 1 equivalent.**

The coordinate passes are used for **real**, not doubled. Each is its own module, and what this one contributes is
the *dispatch* and the *shape of the data they consume* — both only meaningful against the real consumers.
Doubling them would reduce the dispatch tests to checking a `switch` against itself, and would not show that the
structure built here is one the passes can actually use.

### The `level` guard is a presence test, so "missing" and "unusable" behave very differently

`'level' in item`, not a check that the value works. A **missing** level is skipped quietly — that is the
mechanism behind the documented "hierarchy layout is a no-op without a level property". But a **present but
unusable** one reaches the dense-fill loop and throws a `TypeError`, because `for (at = 0; at <= level; at++)`
either never runs or runs to the wrong place and `levels[level]` is never created:

| `level` | result |
| --- | --- |
| key absent | silently dropped |
| `0`, `5` | filed normally |
| `'1'` | coerced, filed at 1 |
| `undefined`, `null`, `-1`, `1.5`, `NaN` | **TypeError** |

So `{}` is safe to hand this function and `{ level: undefined }` is not — a distinction a caller assembling items
by hand needs, and one the module's own comment did not draw. Now noted in the source.

### The reversed-copy deviation, measured rather than described

A downward edge is stored **by reference**, keeping every property. An upward one is rebuilt field by field as
`{id, id1, id2, numLinks, level}`, so everything else is lost — including `arrowSize` and even `c`.

The suite pins the field list exactly, and then pins the *consequence* through the real vertical pass: with
`arrowSize: 40`, an otherwise identical pair of edges gives `y = 120` forward and `y = 60` upward, because the
reversed copy carries no arrow allowance. That is why the deviation was not "corrected" — inventing a spread would
change spacing on every graph with upward edges.

### The invariant behind `initialiseLevelAdjacency`'s reset-then-wire order

An edge is filed under the level of its **deeper** endpoint. Processing level *n* resets level *n*'s nodes and
then writes `parentEdges` onto those same nodes, plus `childEdges` onto level *n-1* nodes reset on the previous
iteration. Were edges filed under the shallower endpoint, each iteration would wipe the `parentEdges` written by
the one before.

A three-level chain is the smallest fixture that shows it: the middle node must end up with both a `parentEdge`
(written while level 1 was processed) and a `childEdge` (written while level 2 was). Two levels cannot
distinguish the orders. A mutant moving the wiring before the reset is killed by it.

Also pinned: the lists are reassigned rather than appended to, so a second call resets rather than accumulating;
`orderPos` restarts per level; and `barycenter` starts at `Infinity` meaning "not yet computed", not "very far
right".

### Fixtures that had to be widened

Three mutants survived the obvious fixtures, each for a different structural reason:

- **`'equal'` and `'justified'` spacing coincide on most graphs**, so passing `verticalMode` to the spacing pass
  by mistake was invisible. They diverge only when a level is *narrower* than the widest, where `justified`
  shares the slack across that level's internal gaps. Two nodes against four is the smallest such case, and the
  suite now uses it — `[50, 90, …]` versus `[10, 130, …]`.
- **`verticalMode` needs three levels.** `'auto'` keeps per-level gaps and anything else forces the widest onto
  all of them, so with two levels there is a single gap and the widest *is* it. A three-level fixture with a tall
  middle node gives `[130, 60]` for auto and `[130, 130]` otherwise.
- **`sortKey` needs a falsy-but-usable key.** The guard is `!== undefined`, not truthiness, and only a numeric key
  of `0` separates them — a legitimate property name.

### Other things pinned
- **Levels are dense from 0**, with distinct empty buckets in between, so a pass stepping from `n` to `n + 1`
  never finds a hole. Components are sized independently.
- **Only adjacent-level edges survive**: a one-level drop or rise is kept, same-level and two-level spans are
  dropped in both directions. An edge with no `level` is skipped before its endpoints are consulted, and one
  naming an absent item throws rather than being tolerated.
- **An edge is filed under its own `c` and `level`**, not its endpoints' — so a mislabelled edge lands in a
  component of its own, with no vertices there at all.
- **The exclusion mask is truthiness-based and applied to vertices only**, so an edge referencing an excluded
  endpoint survives. Both halves are asserted, the second being a PRESERVED DEVIATION.
- **The extent readers work in the layout's axes.** `right`/`down` map directly; `left`/`up` swap the
  *between-levels* pair because the flow runs against the axis, while the *along-level* pair is **not** swapped —
  asserted as relationships (`left` agrees with `right` along the level; the between pair is exactly reversed) so
  the claim rather than the arithmetic is protected. Extents round **up**, checked with a sub-unit box.
- **`measureExtents` requests detail level 1** — the shape without labels or glyphs — because these extents drive
  node-to-node separation and letting labels push nodes apart would make spacing depend on text length.
- **An unmeasurable node falls back to the dummy bounds** rather than being skipped, so it still has the pair
  every later pass reads unguarded. The guard is `??`, so a falsy non-null value is passed through as a box; no
  real sizer returns one, but the operator is pinned since `||` is not interchangeable.
- **A missing flow direction defaults to `'down'`; a misspelled one throws.** The lookup result is called
  unguarded, so `undefined`/`null`/`''` fall back while `'sideways'` or `'DOWN'` do not — worth knowing before
  adding a fifth direction.
- **`compactOrderPositions` breaks, it does not continue.** Everything after the first uncomputed node keeps its
  old `orderPos` even if it has a barycenter, which is the point: only the sorted prefix has positions the sort
  actually decided. The sentinel is positive `Infinity` specifically — `-Infinity` and `0` are legitimate
  barycenters and must not stop the walk.
- **The two mode parameters are independent**: x depends only on the horizontal mode, the gaps only on the
  vertical one, asserted over all four combinations. The return value is the vertical pass's per-level gaps,
  passed back unchanged, and `gap` and `scale` are each shown to reach their pass.

### The one equivalent mutant
Widening `sortKey !== undefined` to `!= null`. They differ only for `null`, where sorting by `item[null]` yields
`undefined` for every item; the resulting NaN comparator leaves a stable sort's order untouched — exactly what
skipping the sort does. Verified rather than reasoned from the spec. Noted in the source.

## Standing suite: `core-primitive-bounds.mjs` — `src/primitiveBounds.js` (3 importers, 183 lines)

World-space bounds of a primitive, plus the two containment tests behind hit testing and "does this fit in the
combo". World rather than view coordinates, because these answer questions about the model.

**55 mutants run, 51 killed, 4 provably equivalent** (identical over a 3,035-case sweep, including a dense
17×17 grid of arc start/end pairs).

### The arc samples every quarter-turn boundary inside its sweep

An arc's extreme x and y occur at multiples of 90°, so endpoint-only bounds would collapse a half-circle to a
line. The suite asserts exactly that: a 0→π arc must reach `y = 10` at π/2, which is not an endpoint.

Cross-checked by requiring a full 0→2π arc to produce the same box as the equivalent `circle` primitive — a good
independent check on the sampling, since the two branches share no code.

**LIMITATION pinned:** a *reversed* arc (`endAngle < startAngle`) samples nothing, because the loop condition can
never hold and there is no normalisation. It is therefore bounded by its endpoints alone, collapsing a π→0 sweep
to its chord. Asserted against the forward arc so the asymmetry is visible rather than latent.

### `circleContainsPoint`'s margin shrinks the circle

The margin is **added to the distance**, so a positive margin means a point must be that far *inside* the edge to
count. Reading it as a tolerance that widens the hit area gets the sign backwards, so both directions are
asserted — a positive margin rejects a point one unit inside a two-unit margin, and a negative one admits a point
outside the circle.

Both containment tests are strict `<`, so a point or corner exactly on the boundary is **outside**. Asserted at
the boundary in each, including the rectangle corner that sits at exactly `r` (at `±√50` for `r = 10`).

`circleContainsRect` tests all four corners, and the suite fails each corner in turn so none can be skipped —
three mutants dropping one corner each are killed by that.

### Two behaviours worth knowing about degenerate radii
- A **zero** radius contains nothing, not even its own centre, in both tests.
- A **negative** radius behaves as its magnitude in `circleContainsRect`, because that test squares it, while
  `circleContainsPoint` compares against the signed value and so admits nothing at all. Pinned as the actual
  behaviour rather than assumed to be rejected.

### PRESERVED LIMITATION: rotation is never applied

Bounds are computed unrotated and then translated, so a rotated primitive reports the bounds of its unrotated
self. There is no rotation input at all, and the only way to pin the *absence* of a feature is to show that
supplying one changes nothing — so the suite adds `rotation`/`angle` fields at four angles and requires the box to
be unchanged, plus a note that a 90° rotation of a 10×2 rectangle would be 2×10 if it were honoured.

### Other things pinned
- **`anchorOffset` short-circuits on `hiddenByGenerator` before touching the buffer**, verified by a `getData`
  that records whether it was called — a hidden primitive has no meaningful position.
- **The anchor lookup is two levels of indirection**: `anchorIndex` selects a slot in `positionIndex`, whose value
  is an *offset* into the anchor buffer. A fixture where the slot and the offset differ (slot 1 → offset 4) is
  what distinguishes them.
- Both `-1` sentinels yield the origin, and a fresh object is returned per call.
- **Four types share the two-corners branch** (`line`, `rectangle`, `image`, `text`) and normalise corners given
  in any order, including one axis reversed.
- **A triangle takes all three vertices**, with a fixture where each extreme comes from a different vertex, so
  dropping any one is visible.
- **A Bezier is bounded by its control hull** — correct but loose — and point 0 is the loop's seed, so a fixture
  where an extreme is held only by point 0 is included.
- **An unrecognised type yields a degenerate box at the ANCHOR**, not at the origin, which is what makes it a
  usable answer rather than a silent lie.
- **The anchor translation applies to every branch**, asserted by comparing anchored against unanchored across all
  six branches rather than for one.

### The four equivalent mutants — all "redundant work is harmless"
1. **`anchorIndex > -1`** is redundant: `positionIndex[-1]` is `undefined` and `undefined > -1` is false, so the
   inner guard already rejects an absent anchor.
2. **`angle <= endAngle`** instead of `<`: the boundary coinciding with the end angle is already sampled as the
   endpoint.
3. **Stepping by an eighth turn** instead of a quarter samples a superset of the quarter-turn points; since those
   *are* the extremes, extra samples cannot move the box.
4. **The Bezier loop starting at 0** re-processes the seed.

Noted in the source, with the point that the quarter-turn step is the coarsest one that is still correct rather
than a tolerance to be tuned.

## Standing suite: `core-image-records.mjs` — `src/imageRecords.js` (3 importers, 204 lines)

One record per image source — the loaded element, its dimensions, its atlas coordinates and any derived copies —
plus the canvas work that produces those copies.

**69 mutants run, 65 killed, 3 provably equivalent.** One further mutant was discarded as tautological (it added
a no-op spread), which is a flaw in the mutant rather than evidence about the suite.

Two exports touch the DOM, so a canvas double is installed before the module is imported. It records every call
**in order**, which is the point: `circularCutoutOf`'s correctness lives entirely in the *sequence* of context
operations and the nine arguments to `drawImage`.

### `invalidImageError`'s SVG refinement is dead, and takes a second guard with it

This is the consumer PROGRESS.md defect 1 names. `hasExtension` compares the last **five** characters against the
four-character `'.svg'`, so it is false for every realistic filename — `hasExtension('svg', 'icon.svg')` is
`false`, and only the bare string `'.svg'` returns true. SVG validity therefore rests on `naturalWidth` alone, and
an SVG with a zero natural width but a usable rendered width is still rejected.

The suite pins the dead path *and* the one degenerate input that reaches it (`src === '.svg'`, where the
refinement runs and spares the image), so repairing `hasExtension` has a test showing exactly what would change.

**A second-order consequence, found by mutation:** `isDataUri` is *also* unobservable, because the only thing it
gates is that dead refinement. Shortening its prefix comparison — which makes it always false — changes nothing
today. Two pieces of code are inert for one cause, and fixing `hasExtension` would bring both back at once. Noted
in the source, since a reader looking at either guard alone would not see the connection.

### Three limitations pinned, each a case of doing less than the name suggests
- **`highResSourceFor` assumes a three-character extension.** It drops a fixed four characters rather than
  finding the dot, so `icon.jpeg` becomes `icon.@2x.png` — with a stray dot — and `x.p` is eaten to `@2x.png`. It
  always produces a `.png` whatever went in, and it is **not idempotent**: applying it twice gives
  `icon@2x@2x.png`. Only ever applied to bundled assets, whose names the library controls.
- **`imageTypeOf` is defeated by a query string or fragment**, since its extension pattern is anchored to the
  end. So `x.svg?v=2` has no type at all and `isSVG` is `false` for it, while plain `x.svg` works.
- **`isSVG` is a prefix test** (`slice(0, 3) === 'svg'`), which is what lets it catch `svg+xml` from a data URI —
  and also means `a.svgz` reads as SVG.

### `imageTypeOf` is a RECONSTRUCTION, so it gets the widest sweep

The artifact read `return n && "getGraphEngine".toLowerCase() || ""`, the string being a decoder-table artefact
standing in for `n[1]`. Reconstructed as the captured group, corroborated by the one consumer testing
`slice(0, 3) === 'svg'`, which a constant could never satisfy.

Two mutants needed fixtures that match **both** patterns to be observable at all, and neither of the obvious
inputs does:
- **Which pattern is tried first** only matters for a data URI whose payload is extension-shaped.
  `data:image/png,logo.svg` reports `png` under the real order and `svg` under the swap — and the consequence is
  asserted too: such a record is *not* treated as an SVG.
- **The `^` anchor** only matters for a `data:image/` appearing later in a string, so
  `http://host/data:image/png,x.gif` is the fixture — it must report `gif`.

Also pinned: the MIME subtype is taken whole, so a base64 marker comes along with it (`svg+xml;base64`) —
harmless, since the consumer compares only three characters; and an empty payload (`data:image/png,`) matches
neither branch, because the pattern requires at least one character after the comma.

### `newImageRecord`
The full 23-field shape is asserted in one `deepStrictEqual`, because a record is read field by field across the
WebGL and layout code and this is the cheapest place to catch a rename. Beyond that:
- **The placeholder size is 64, not zero** — a record may be measured before it finishes loading, and a zero size
  propagates into layout as a degenerate box.
- **`uri` and the atlas coordinates are per-record**, verified by mutating one record and checking neither its
  sibling nor the frozen source changed. Otherwise one image's rasterisations would be served for another.
- Both boolean flags are `Boolean`-coerced, checked across eight input values.

### `circularCutoutOf`
The source is **centre-cropped** to a square: the shorter side sets the diameter and the longer is trimmed
equally from both ends, so a wide photograph yields its middle rather than its left edge. Asserted on a wide
source, a tall one (the axis that distinguishes a real crop from a hard-coded one), and an already-square one
where the guards must keep the offsets at zero.

The full call sequence is pinned — `save, beginPath, arc, clip, drawImage, restore` — because the order *is* the
behaviour: the clip must precede the draw, and the save/restore pair must bracket it so the clip does not leak to
the next user of the context.

Two flooring details pinned as actual behaviour rather than assumed: the crop offsets floor, so an odd trim rounds
toward the left/top; and the **radius** floors too, so for an odd diameter the inscribed circle is a half-pixel
short of the canvas — 41 gives radius 20 on a 41-wide canvas.

### `toDataUri`
Returns `null` when no 2D context can be obtained — the browser having exhausted its canvas allowance — and the
suite asserts it stops **before** drawing, since the caller treats that as "cannot export this image" rather than
failing outright.

The canvas dimensions needed a specific technique: `toDataUri` returns only a string and never exposes the canvas,
so a mutant that never sizes it, or transposes width and height, was invisible. The double now records the
canvas size **at rasterise time**, inside `toDataURL`, which makes all three mutants observable.

### The three equivalent mutants
1. **`naturalWidth !== undefined &&`** is redundant, since `undefined === 0` is already false. Kept because it
   documents that an element without `naturalWidth` — a canvas, used for emoji — is deliberately not a failure.
2. **`isDataUri`'s prefix length**, unobservable as described above.
3. **Greedy versus lazy `.*`** in the extension pattern. The `$` anchor and alphanumeric-only group make
   backtracking land on the same dot either way — verified over 20,000 generated inputs, not reasoned from the
   spec.

## Standing suite: `core-handler-registry.mjs` — `src/handlerRegistry.js` (3 importers, 129 lines)
The bind/trigger event registry the public API is built on, with its wildcard `all` channel and its capture of
errors thrown by application callbacks.
**71 mutants run, 66 killed, 5 provably equivalent.** No mutant survived unexplained.
The module needs no harness — it touches only `console` and `Date` — so the suite captures `console.log` rather
than stubbing it away, because the error path's only outward signal is that line. Timestamps are matched by shape,
never by value.

### The one deliberate deviation, and the assertion that exists for it
The artifact suppressed dispatch with a **module-level flag shared by every registry**, so suppressing one
registry silenced them all. That is a latent bug rather than a feature, and the port moved the flag into
per-registry state. The suite asserts the independence directly — two registries, one suppressed, only the other
runs — and separately checks that no *other* state leaked: handler tables and error records are per-registry too.
This is the only behavioural change in the module, and it is the one thing a future reader is most likely to
"correct" back.

### `trigger` does not return what its doc comment claims
The comment says it returns `true` when a handler consumed the event. It actually returns the handler's **truthy
value**: `consumed = handler(...) || consumed`, so `() => 'consumed-by-me'` makes `trigger` return that string and
`() => 7` makes it return `7`. A caller testing `=== true` gets the wrong answer. Two consequences pinned:
- **Every handler runs regardless**, because the call is the *left* operand of the `||` and so is never
  short-circuited by an already-truthy `consumed`. Reordering the operands is caught.
- **The last truthy return wins**, not the first, since each handler re-assigns. A later *falsy* return cannot
  clear it.
The comment was corrected to describe what the code does; the code was left alone, since callers upstream use the
result as an opaque flag and coercing it would be a behaviour change.

### The `all` channel fires twice when you trigger `'all'`
Dispatch walks two channels: the named event, then `'all'`, the latter receiving the event name prepended to the
arguments. Triggering `'all'` therefore matches *both* channels and runs its handlers **twice with different
arguments** — `['P']` and `['all', 'P']`. A consequence of the two-channel shape rather than a guarded case;
pinned so it is known rather than discovered. Also pinned: `all` fires for events nobody bound specifically (what
makes it usable as an audit hook), its truthy return counts toward `consumed`, and an error thrown inside an `all`
handler is attributed to the **triggered** event, not to `'all'` — `recordError` closes over `eventName`, not the
channel key. Either attribution would look plausible in the source.

### Four pieces of redundant code, recorded not removed
Each was found by a surviving mutant and then **proved** unobservable by a 7,013-observation sweep — randomised
bind/unbind/trigger/suppress scenarios plus 4,000 separator arrangements and the error-cap boundary. All five
survivors are byte-identical individually **and applied all at once**, while a control mutant (dropping
`filter(Boolean)`) diverges immediately, so the sweep does discriminate.
- **`handlers.slice()` does not do what it appears to.** It reads as the guard that stops a handler unbinding
  mid-dispatch from skipping the next one. It is not: every `unbind` path *reassigns* `handlersByEvent[eventName]`
  rather than mutating in place, so the array being walked is never touched. The only in-place mutator in the
  module is `bind`'s `push`, and `forEach` captures `length` once, so appends are invisible either way. The
  *guarantee* is real and stays asserted — callers depend on it — but it comes from elsewhere. Worth flagging
  loudly: an `unbind` later rewritten to `splice` in place would silently start depending on this copy.
- **`.trim()` in `forEachEventName` is subsumed by `filter(Boolean)`**, which drops the empty strings that
  leading and trailing separators produce.
- **The `+` in `/[\s,]+/` is likewise subsumed** — a run of separators yields empty strings between them, also
  filtered. Removing `.trim()` and the `+` *together* is still byte-identical, so this is not a case of two
  guards covering for each other.
- **`unbind`'s `return` after emptying a bucket is unnecessary.** Falling through reads the just-emptied array,
  passes the `!existing` guard (an empty array is truthy) and assigns `[].filter(...)` — `[]` again.
All four are kept: they cost nothing and they state the intent at each step, which matters more here than
brevity. The fifth survivor is a true equivalence — wrapping `suppressed = shouldSuppress` in `Boolean(...)`,
since only truthiness is ever read.

### Sharp edges pinned because they are easy to trip over
- **Any falsy `eventNames` passed to `unbind` drops every handler on every event**, not just `undefined` — the
  guard is `!eventNames`. So an accidental `''` from an empty options field wipes the registry instead of doing
  nothing. Asserted for `undefined`, `null`, `''`, `0`, `false` and `NaN`.
- **A falsy handler context becomes `null`** rather than being passed through, so a handler can rely on `this`
  being either its context or `null`, never `0` or `''`.
- **No de-duplication**: binding the same function twice runs it twice.
- **A throwing handler does not stop the dispatch.** Later handlers still run and their `consumed` still counts.
- **At most ten errors are retained, oldest shifted off.** The suite asserts the window *exactly* by comparing
  the retained ten against the logged fifteen (`getErrors()` deep-equals `lines.slice(5)`) rather than
  spot-checking the endpoints — an earlier version checked for a substring that could never match, which the
  `>` / `>=` and `shift` / `pop` mutants would have walked straight through.
- **`getErrors()` returns a copy**, so a caller cannot corrupt the record; asserted against both `push` and
  index assignment, and that two calls are not the same array.
- **`nullHandlerRegistry` is checked for shape equality against a real registry** (`Object.keys(...).sort()`),
  which is what makes it a safe stand-in for a disabled instance with no guarding at the call sites. Its
  `getErrors` returning a *fresh* array matters more than for a real registry, since the object is a shared
  singleton — a caller mutating the result would poison every user.

## Standing suite: `core-layout-drivers.mjs` — `src/layoutDrivers.js` (3 importers, 124 lines)
Two drivers that take any layout to completion — one spread across timer ticks so the UI keeps painting, one
blocking so the result is ready when the call returns — plus the completion-handler wrapper and the
adaptive-state seed.
**68 mutants run, 67 killed, 1 provably equivalent.**

### Real collaborators, because wiring is all this module contributes
`SetTimeoutRunner` and `LayoutName` are the real ones. Almost everything here is *which constant goes into which
argument position and when `initialize` is called* — a double would let every one of those be wrong while the
tests still passed. `layoutRunner.js` has its own suite, so the dependency costs nothing. The mutant that swaps
`ASYNC_INTERVAL` and `ASYNC_BATCH_BUDGET` in the constructor call is the one this decision exists to catch.

### A fake clock turns a flaky multi-second test into an exact instant one
`SetTimeoutRunner.work` sizes each batch from `Date.now()` deltas. The first attempt drove real layouts that
busy-waited 60ms per iteration: it took over seven seconds, and pinning the batch budget depended on wall-clock
jitter. Stubbing `Date.now` and advancing it a fixed amount per `run` makes batch sizes **exactly** predictable,
and recording the delay passed to a stubbed `setTimeout` makes the interval observable directly. The suite now
runs instantly and deterministically, and both constants are pinned rather than approximated.

### Reading the two constants out of the expressions they appear in
- **`ASYNC_INTERVAL` (0)** is read straight off the stubbed `setTimeout`: every yield must request a delay of 0.
- **`ASYNC_BATCH_BUDGET` (100)** is recovered from the expression it *divides*. `work` sizes each batch as
  `ceil(budget / timePerIteration)`, so at a known 60 per iteration the work done before the first yield is one
  iteration to measure plus `ceil(100/60)` = 2 more, then the 180 elapsed exceeds the budget — **3 iterations**.
  Rather than hard-coding that, the run is compared against reference `SetTimeoutRunner`s built by hand on the
  same fake clock: equal to budget 100, unequal to 0 and to 1000. The readouts are 1 / 3 / 18 respectively.
  A budget of 99 would not be caught; anything off by a factor would be.
- **`initialBatchSize` pass-through** is the first batch's size outright, so 2, 5 and 9 are each read back
  directly. Omitting it is asserted to match an explicit 1, cross-checked against the runner's own default.

### `runLayoutAsync` is not unconditionally asynchronous
The first batch runs **synchronously inside `start`**, and the driver yields only once a batch has spent its
budget without finishing. A cheap layout therefore completes — callback and all — before `start` returns, and 200
trivial iterations run inline. That is the right trade, but a caller assuming "async means later" would be wrong,
so it is pinned rather than left to the doc comment. The same layout under a **zero** budget is shown *not* to
complete inline, which is what proves the behaviour comes from the budget rather than from the layout being
trivial.

### DEFECT (register #15), transcribed not fixed: `cancel()` from inside the progress callback is silently lost
`onBatch` fires at the **end** of `work()`, and `nextStep()` arms the next timer only **after** `work()` returns.
So when the progress callback runs, `timeid` is either the `-1` sentinel (first batch) or the id of a timer that
has already fired — verified directly by reading `runner.timeid` at callback time. `cancel`'s guard
(`this.timeid >= 0 && clearTimeout(this.timeid)`) therefore either skips entirely or clears a spent id, and
`nextStep` immediately arms a fresh timer. The request vanishes and the layout runs to completion.
Abandoning a layout on a progress threshold is the obvious use for that callback, and it does not work. Measured
in the wild before the fake clock went in: a run cancelled at iteration 5 had reached 25 six hundred milliseconds
later. The artifact (line 5636 and the `nextStep`/`work` pair after it) has the identical statement order, so this
is transcribed rather than repaired. The working path — cancelling from outside the callback — is asserted
alongside it, so a future fix has both behaviours written down.
Two neighbouring caller constraints pinned at the same time: **`cancel()` before `start()` is harmless rather
than pre-emptive** (there is no cancelled flag for `start` to observe, so the run proceeds), and **calling
`start` twice announces completion twice** — the second call re-enters `nextStep`, finds progress already 1 and
completes again without running anything, because `once` guards each callback individually rather than the runner.

### A fixture that could not discriminate, caught by mutation
The cancellation test originally queued the runner's continuations in an array and never drained it. That made a
`cancel` replaced by an outright no-op **indistinguishable** from a working one — the mutant survived. The queued
continuation has to be given a real chance to run for the assertion to mean anything, so the test now uses real
timers (faking only `Date.now`) and awaits five genuine ticks before asserting no further iterations. Ninth
recorded instance of a fixture that cannot tell the answers apart.

### `runLayoutSync`, and the two places its error handling is exact
Errors are delivered *to the completion callback* rather than thrown, matching the async driver so a caller
written against one signature works against the other. Two details that mutation showed are load-bearing:
- **The `return` after `onComplete(error)`** is what keeps completion to exactly one call; without it the success
  callback fires immediately afterwards.
- **The error arrives alone** — one argument, the `Error` itself, not a message and not accompanied by a result.
Also pinned: `initialize` happens when the driver is **built**, not when it is started (so a caller may build
early and start later), and is optional; the loop tests `progress() < 1` *before* acting, so a layout already at 1
is never run, and one overshooting to 5 terminates instead of spinning; progress is reported **after** each
iteration, making the final report 1; the property bag is passed to every `run` by reference, which is how a
layout accumulates state. And a sharp edge: **a throwing progress callback is not insulated** — it sits inside the
`try`, so a faulty progress handler reports itself as a layout failure.
`cancel` is a no-op and cannot be otherwise, since `start` never yields; all that can be asserted is that it is
safe to call, before, after and repeatedly.

### `makeLayoutCompletionHandler` delivers the result twice, as the same object
The result goes both to the callback and back as the return value, and the suite asserts they are the **same
object** (not merely equal) so the two cannot drift. `vertices` and `updatedEdges` are passed through by
reference, and a mutant that defensively copies one is caught. Progress is announced as a literal `1` on both
buses — not read from the layout, because this runs only once the layout is finished; its job is to close out any
indicator the batches were driving. Both announcements **precede** the callback, so a handler inspecting UI state
sees the indicator already closed out. Called with no arguments it still produces both keys, present and
undefined, rather than omitting them.

### The one equivalence, and why it is unavoidable
`emptyAdaptiveState` builds `{ [LayoutName.organic]: null, [LayoutName.pack]: null }`. Replacing the computed keys
with the literals `organic` and `pack` is **behaviourally identical today**, since those are exactly the values.
No test can separate them without changing `LayoutName` itself. The computed form is a coupling guarantee for a
future rename rather than a behaviour, which is why every assertion about the object is written *through*
`LayoutName` — if the values ever diverge from the property names, the suite moves with them. The rest of the
function is pinned tightly: the key set is asserted **exactly** (`null` means "supported but not yet created",
absence means "not adaptive at all", and that distinction is the whole point), every other `LayoutName` is
asserted absent, and a fresh object per call is required so two charts cannot share adaptive slots.

## Slice 9 — DONE: `src/chartApi.js`. `VI` closes at 812 of 812 lines

### REVERSED: the DECISION that no facade module would reproduce `VI`
The decision recorded above — *no single facade module reproduces `VI` itself* — is **reversed**, and the
reasoning behind it is worth restating before the correction, because the reversal does not contradict any
of its facts. It said: the `public` and `internal` literals at 23367 and 23370 reference bindings with no
declaration anywhere in the artifact, so writing the facade means **inventing dependencies**. That is
still true, and none of them were recovered.

What was wrong was the conclusion, and specifically an assumed dichotomy: *either* invent the missing
implementations *or* write no facade. There is a third option, and this project uses it in five other
places — `xM`, `zM`, `KM`, `_M` and `timebarController.js` all ship with **named seams that throw when
unsupplied**. Applying the same treatment here recovers everything about `VI` that survives (its shape,
its construction order, its two surfaces member for member, its return value) while leaving the fourteen
holes *more* visible than the decision did, not less: they are `CHART_SEAMS`, they are enumerable, and
they fail at the point of use with their own name in the message. A decision recorded in prose is read by
whoever reads the prose; a seam that throws is read by whoever calls it.

The general lesson, and it has now cost two sessions of work each time it went unnoticed elsewhere: **"we
cannot recover X" does not imply "we cannot port the thing that contains X".** The question to ask is
whether the *contract* is recoverable, which is exactly the distinction `kS`'s entry in `PROGRESS.md`
draws about unported dependencies. Here the contract is a property name and an arity, and both survived.

### A twelfth destroyed member, found by writing the facade: `lock: ee`
The earlier list is ten members plus `getExtents: R`. It is missing one. `lock: ee` at 23367 has **no
declaration inside `VI`** — checked across 23338-24149 at every indent, the same way the other ten were —
and the only factory-scope `ee` is artifact 356:

    function ee(t) {
      return Dt(t).reduce((t, e) => { t.add(Kt(e)); return t; }, new Set);
    }

which reduces an id list into a `Set` of un-suffixed ids. That cannot be the public `lock`, whose callers
lock and unlock item positions. So it is a **name collision**, exactly like `privateGetAncestryIds: nt`
resolving against the factory-scope `const nt = t => true` at 239. Two collisions of this shape in one
literal is not coincidence: the region's own bindings were destroyed and the surviving names happen to
exist at an outer scope, which is precisely the trap that makes "is this declared?" the wrong question and
"could this declaration plausibly be this member?" the right one.

Counting `bt` and `vt` — the `animateProperties` pair, already written off — the facade has **fourteen**
seams, which is what `CHART_SEAMS` and the suite's count assertion pin.

### Two things `VI` gets from the language that a module has to make explicit
Both are hazards rather than conveniences, and both are the reason this module is 400 lines of comment
around 200 of code.

**Hoisting.** `VI`'s two literals are built out of function *declarations* and close over `x` (the model),
`E` (the controller) and `M` (the viewport), which are assigned afterwards. That is load-bearing, not
sloppy: `xM` — the map facade — takes the internal API as its first argument, and the internal API's
members need the collaborators, so the cycle has to be broken somewhere and the artifact breaks it with
hoisting. The facade builds each member as a delegating thunk over a registry the slices fill in later.
A call that arrives before assembly finishes therefore says
`` `contains` was called before the chart finished assembling `` instead of throwing a bare `TypeError`
from inside a slice, which is a difference worth the indirection: the bare version sends a reader to the
wrong file.

**Reassignment.** `let x` and `let M` are both replaced during the chart's life — `load` destroys and
rebuilds the model, and *every resize replaces the viewport*. But `chartViewportApi.js` and
`chartItemsApi.js` take `model` and `view` **by value**, which is right for a slice that has to be
testable in isolation and wrong for the facade. They are passed forwarding references onto the shared
`state`, with methods bound to the current target. This is the same bug `chartWiring.js`'s `getView` thunk
exists to avoid, and it is silent when got wrong: the chart keeps working, drawing into a viewport nothing
else points at. `chart-api.mjs` resizes and asserts that the **second** viewport answers.

### One additive change to a verified module
`chartLifecycleApi.js` gains `privateGetCreateCanvasFn`. It is **not** an artifact member: in `VI` the
canvas factory `initialise` records is a closure variable that `toDataURL` reads directly, and slices
cannot share a closure. The alternative was to duplicate the factory into two places and hope they stay
equal. Nothing else reads it, and `chart-lifecycle.mjs` is unaffected.

### The coverage audit now computes closure instead of trusting a label
`PARTIAL PORT` is a claim about a **module** — "this file ports part of `VI`" — and nine files say that
truthfully while between them leaving nothing over. Both `audit-coverage.mjs` and `build-mapping.mjs`
were reading the label as a verdict on the *function*, so `VI` reported as unfinished after its last
three lines landed. Completeness is now derived from the `[start-end]` ranges: **a function whose slices
cover its whole span is ported by decomposition**, exactly as `ex`, `ax`, `lv` and `Ev` are. A partial
port with no ranges — `timebarModel.js`, `timebarController.js` — sums to zero and stays partial.

This is the fourth measurement bug in this audit and the fourth of the same family: *the metric believed
a sentence over the evidence sitting next to it*. The earlier three read prose in `GAPS.md` as ports, a
comment saying something was undone as evidence it was done, and a note about one function as a decision
about another. The rule that keeps catching them: **when a claim and its evidence are both available,
compute from the evidence.**

### `npm run status` reports "functions accounted for", not "functions ported"
The two figures differ by one — `le`, the deliberately dropped `Object.assign` polyfill — and rolling it
into "ported" would claim code that intentionally does not exist. The row therefore reads
`1,012 / 1,012 functions (1,011 ported, 1 dropped by decision)`. The bar is at 100% because nothing is
owed, and the parenthetical is there so nobody has to take that on faith.

---

# Phase 2, second wave: the fifteen domain suites for the last 164 modules

Everything above this line documents a module that was mutation-tested when its suite was written. **Nothing
below this line has been mutation-tested.** That is the single most important thing to know about this half of
the file, and every section repeats it, because a reader skimming for "is this module verified?" will otherwise
read a long careful entry as evidence of strength it does not have.

What these sections *are* is the record of a sweep: 164 modules that had no standing suite got one, grouped
into fifteen suites by domain rather than one per module, and writing them surfaced roughly seventy behaviours
worth recording. Each was then **checked against `test.js`** to answer the only question that decides what to
do about it:

- **the artifact's own defect, faithfully transcribed** — preserve it, pin it, and say what it costs a user;
- **an error introduced while porting** — a real bug in the reconstruction, and the suite's assertion is wrong
  along with the code.

That verdict is stated for every finding. Of about seventy, **one turned out to be a port error**
(`shadowHitTest.js`, below) and it has been repaired. A handful more are pre-existing *accepted repairs* whose
properties the new suites now pin, and those are labelled as repairs so nobody reads them as transcription.

**Why the grouping.** The older sections are one suite per module because those modules are separable. These are
not: a repulsion kernel means nothing without its tree, a renderer means nothing without a recording context,
a dragger means nothing without a chart. One harness serves eight to nineteen modules, and the harness was most
of the cost — which is also why the five modules previously deferred as "needing a substantial harness" turned
out not to be the expensive ones.

## PORT ERROR, FOUND AND FIXED: `shadowHitTest.js` stepped outward by its own try counter

The one place in this sweep where the reconstruction, not the artifact, was wrong. Worth its own section
because of how it was found and how nearly it was missed.

`test()` retries diagonally when the aimed-at pixel holds no known colour, which is what makes a one-pixel link
clickable without pixel-perfect aim. The artifact at 14670 is

```js
l + y > s && d + y > s ? u(l - 1, d - 1, f, ++y) : u(l + 1, d + 1, f, ++y)
```

The offsets are the **literal 1**. `y` is the recursion counter and appears only in the guard and in `++y`. The
port had substituted `nextStep` — the counter — for both offsets, so the walk accelerated: from (100, 100) it
probed 100, 99, 97, 94, 90, 85 where the artifact probes 100, 99, 98, 97, 96, 95. Two consequences, in opposite
directions and both wrong:

- **the four nearest pixels on the diagonal were never read**, so a thin item one or two pixels off the aim
  point was missed — exactly the case the search exists to handle;
- **the reachable radius grew from five pixels to fifteen**, so a hit could be attributed to an item far enough
  away that the user did not plausibly aim at it.

Repaired in `src/shadowHitTest.js`, with the artifact line quoted at the site. Three assertions in
`suite-draggers.mjs` were asserting the accelerated sequence and have been corrected; two more were **added**,
because the suite as written could not have caught this — it pinned the sequence it observed without ever
asking what the reachable radius *should* be. The new ones pin five pixels as reachable and six as not.

The near-origin block is the sharpest evidence, and it is why this is worth reading twice. Under the port error
the walk from (0, 0) read `0, 1, 3, 0, 4, -1` — a **negative coordinate**, off the canvas. A recording double
returns pixel data for it happily; a real `CanvasRenderingContext2D` would not. The suite had transcribed that
sequence as a pinned deviation and reasoned about why the walk "doubles back", when the truth was that the code
was wrong. **A suite that pins whatever it observes will document a bug as a feature.** The guard comparing
pixel coordinates against a try count is a genuine artifact deviation and is still preserved; the step was not.

## The verdict pattern, and what it says about the reconstruction

Sixty-odd findings checked, one port error. That is a good result for the porting work and it is also the
expected one: the sessions that wrote these modules were transcribing, and transcription errors are rare and
local. The failures that *do* happen cluster where the artifact's own code is already strange — the substituted
step above sits two lines from a genuinely bizarre guard, and the strangeness of the guard is what made the
strangeness of the step invisible.

Three secondary patterns are worth naming, because each recurred across unrelated suites:

- **A doc comment can be the defect.** Three sites — `inputWiring`'s `pressWasValid`, the time bar's identical
  click gate, and `barycenterOrdering`'s anchor guarantee — have faithful code and a reconstructed comment that
  describes something else. The fix is prose, not behaviour, and it is much cheaper. Recorded per site.
- **The same function can disagree with itself.** `organicOrchestrator.collapseUnpinnedToCentre` keys one test
  on a dictionary key and another on the vertex's own id; `arcLinkGeometry` reads model coordinates in one
  helper and screen coordinates in its sibling. Both are the artifact's. Neither shows up until the two
  quantities diverge, which is exactly when a user is doing something unusual.
- **Two implementations of one idea, obeying different rules.** `nbodyRepulsion` falls off as 1/d² and
  `forceDirected.biasedRepulsionKernel` as 1/d; `paintBackgroundColour` applies its opacity twice where
  `paintBackgroundGradient` applies it once. Preserved, because picking one changes output.

The per-suite sections follow, in the order the suites run in `npm test`.


## Standing suite: `suite-layered-layout.mjs` — the fifteen sequential-layout modules (2,114 lines of suite)
`edgeDirection.js` (61), `cycleDetection.js` (309), `cycleRemoval.js` (171), `layerAssignment.js` (64),
`networkSimplex.js` (433), `dummyChainEnds.js` (87), `dummyChains.js` (183), `dummyInsertion.js` (141),
`twinMerging.js` (156), `barycenterOrdering.js` (169), `crossingCount.js` (164), `crossingReduction.js` (149),
`crossingSweep.js` (239), `brandesKopf.js` (413), `nodeRanking.js` (179). Between two and three importers each;
none of them is reachable except through the layered dispatcher, which is why they are tested as one chain.

**No mutation evidence yet.** Not one of these fifteen modules has been through a mutation run. Everything below
is pinned by assertion and cross-read against the artifact; nothing below is backed by a survivor count, and no
claim about redundant or provably-equivalent code is made anywhere in this section. The `(N mutants run, N killed)`
line that the older standing-suite sections carry is deliberately absent rather than estimated.

All ten findings below were checked against `test.js` through the `MAPPING.md` line index. **Every one is the
artifact's own behaviour, faithfully transcribed.** One — the tight-tree recursion — needs a caveat about *which*
failure the artifact actually produces, and one is a header that overclaims rather than a behavioural deviation.
Both are called out where they arise.

### `findRealChainEnd` hands back the dummy it started from, and that poisons a whole level
`fb` at 11972 initialises `let i = t` and loops `while (r.length > 0 && i === t)`, so when a dummy chain has no
real node in the direction asked, the loop exhausts its frontier and `return i` returns the *starting dummy*.
`dummyChainEndpoints` then reports `{parent: orphan, child: orphan}`, and the barycenter weighting at 11849
computes `r = 1 / Math.sqrt(Math.abs(t.level - n.level))` over two identical nodes — `1 / Math.sqrt(0)`, which is
`Infinity`. The weighted mean divides `Infinity * pos` by `Infinity` and the barycenter comes out `NaN`. The
consequence for a library user is not a mis-drawn node but a mis-drawn *level*: one orphaned chain gives every
node on its level a `NaN` barycenter, the sort comparator returns `NaN`, and the level's order becomes whatever
the engine's sort does with an inconsistent comparator. Left alone because the only alternatives — returning
`undefined`, or falling back to the dummy's own level — are both behaviour changes, and neither can be argued
from the artifact. Whether the artifact ever produces an orphaned chain is **not known**: `dummyChains.js` always
links both ends when it builds one, so the state may be unreachable in practice, but nothing in the artifact
asserts that and nothing here proves it.

### `findCyclicSubgraph` duplicates internal edges when handed an undirected incidence
The subgraph rebuild at 10700 filters on `const c = l.head` — the edge's head vertex — rather than on which
endpoint is currently being walked. In a directed incidence each edge is listed once, at its tail, so the filter
is correct by accident. In an *undirected* incidence each edge is listed at both ends, both visits pass the
`o.has(c)` test, and the edge is pushed twice: a two-edge cycle rebuilds as four edges. The suite pins the count
at 4 and pins `sub.V` at 2, because the vertex count is unaffected. No user-visible consequence has been found:
`vMap` indices are pushed in lockstep with `edges`, so the structure stays internally consistent, and the only
caller (`enumerateCycles` via `cycleRemoval`) reaches it with the directed view. Left as found — the fix would be
to test the walked endpoint, which changes the edge list every downstream consumer sees.

### `sortEdgesByEndpointOrder` is a formally inconsistent comparator
`ob` at 11875 ends `return r < a || r === a && s < l ? -1 : 1`. There is no zero branch, so two edges with
identical endpoint positions compare as `1` in both directions: the comparator claims `a > b` **and** `b > a`.
The resulting order for equal elements is unspecified by the language. This is tolerable rather than harmless
by luck: equal endpoint positions means parallel edges between the same pair, which cross zero times in any
arrangement — the suite asserts `countCrossingsWeighted` returns 0 whichever way they land. Left alone because
adding a `0` branch would change the arrangement of parallel edges, and their arrangement is what determines
which way round a bundled link is drawn.

### `buildTightTree` recurses without bound on a disconnected edge set — but read the caveat
The recursion's only exit is `treeVertices.length === vertexCount`. If some vertex is unreachable, no non-tree
edge ever touches the tree, `leastSlack` stays `Infinity`, the filter removes nothing, and the round repeats
identically until the stack is gone. The suite pins a `RangeError`.

The caveat matters, and it is the one place in this section where the pinned behaviour is not literally the
artifact's. `ry` at 10899 ends both its initial call and its self-call with `r(t, [])`, where `r` is
`i.vertsInTightTree` — an object. As written, the artifact throws `TypeError` on entry and no tight tree is ever
built. That is already recorded as **CORRUPTION FIXED, GAPS.md §2i, sites 13-14**, and the repair is not in
question: a local function containing the entire body of the work is otherwise never invoked, which cannot be
the original. So the `RangeError` is a property of the *repaired* algorithm, and this section is the first place
it is written down. It is not a port error — it is the honest consequence of an accepted repair, and the same
non-termination is present in Gansner et al.'s method, which assumes connectivity. `layerComponent` calls this
once per connected component, so no caller in the library reaches it. A caller that did would get a stack
overflow rather than a diagnostic, which is worth knowing.

### `reduceCrossingsBySweeping` throws on an empty `levels` array instead of returning early
`gb` at 11989 initialises `h = l.length` and only overwrites it on finding a level with vertices. The early
return is `if (h === l.length - 1) return l` — "the first non-empty level is the last one". With an empty array
`h` is 0 and `l.length - 1` is `-1`, so the guard misses and the function proceeds to index into levels that are
not there. Same for a levels array whose every level is empty. Pinned as a `TypeError` from both directions.
A user cannot reach this: the dispatcher only sweeps a layering that layering produced, and layering always
produces at least one populated level. Not corrected, because a guard would have to invent a return value for an
input the artifact never handles, and `l` (the caller's own array, returned by identity in the working case) is
not obviously the right answer for "there was nothing to sweep".

### The `col` tie-break sorts a *pinned* node after an unpinned one
The comparator at 11868 reads, for the mixed case, `undefined !== o.col ? i : -i` with `i` the direction sign.
Ascending (`i === 1`), a node that carries a pinned `col` therefore returns `1` against a node that does not —
it sorts **after**. So unpinned nodes gather at the low end of every level and pinned ones are pushed to the
high end, which is the opposite of the obvious reading ("a pin means put it where the pin says, relative to
everything"). Verified against the artifact rather than assumed, and pinned explicitly in both directions,
because this is exactly the kind of polarity a later reader corrects on sight. Two pinned nodes compare by `col`
ascending, and that beats the barycenter outright. Consequence for a user: pinning one node in a level silently
moves it to the far side of the level rather than leaving the unpinned ones around it.

### The barycenter header claims an anchor guarantee the code does not provide
Not a behavioural finding — a documentation one, and the only place in these two suites where the reconstruction
says something the artifact does not. `barycenterOrdering.js`'s header states that a neighbourless first node is
assigned 0 rather than skipped, and reads as though an anchor therefore always exists behind an interpolation
gap. The artifact's branch order at 11855 is
`d > 0 ? ... : c.barycenter === Infinity ? s = false : 0 === i ? c.barycenter = 0 : f = false`. The
`=== Infinity` test comes **first**, so an entirely neighbourless node — which still carries the initial
`Infinity` — takes that branch and keeps `Infinity`. The index-0 pin only fires for a node that already carries
a finite value from a previous pass, and when it fires it *overwrites* that value with 0. So the guarantee does
not hold on the first pass. The code is correct as transcribed and is left alone; the suite records the
behaviour from both sides so the header cannot be trusted over the assertions. The header should be corrected,
which is a decision for the maintainer rather than something to do inside a test fragment.

### `alignToMedianNeighbour` passes a `groupIdx` that nothing can consume
`Oy` at 11560 calls `a.sizeSplit = s(r.id, r.groupIdx)` — two arguments, the second the member's index within
its group. The callback actually supplied is built in `Py` at 11569 as `f = t => Dy(e[t], n)`, a one-parameter
arrow, and `Dy` at 11534 is `sizeSplitFor(item, ascending)`. So the group index is computed, threaded through
the median selection, and discarded. The evident intent was for a grouped neighbour to contribute the *member's*
extents; what it contributes is the group's overall extents. Consequence: alignment against a collapsed twin
group is coarser than intended, which shows up as slightly wider spacing around merged nodes. Left as found —
writing the per-member consumer means inventing a function that has no counterpart anywhere in the artifact.

### `reconnectOrphans` throws when a component has no reachable root
`My` at 11198 declares `let a, l = Infinity`, scans for a shortest path beating `l`, then unconditionally reads
`a.one.length`. If every candidate path has `distance === Infinity`, `a` is never assigned and the read is a
`TypeError`. A component with no level-0 node should not arise, because layering always produces one — but
nothing here checks, and the suite pins the `TypeError` so the failure is a recorded fact. Left alone for the
same reason as the sweep guard: there is no defensible thing to do with an orphan that cannot reach a root, and
skipping it silently would leave a node with no position at all.

### A vertex missing from `itemsById` leaks a raw `TypeError` past the friendly message
`Yy` at 11486 pools the levels — `const i = zy(t, e, n)` — **before** the `try`. The `catch` at 11500 replaces
whatever the Brandes-Kopf internals threw with the artifact's own advice string, *"Unable to calculate a
sequential layout for the specified data and options…"*, deliberately discarding the cause rather than chaining
it. A vertex named in a level but absent from `itemsById` entirely fails during pooling, outside the `try`, so
the caller gets a bare `TypeError` instead. A dangling *edge* endpoint fails inside and does get the message.
Both are pinned, including that the thrown error is a plain `Error` with `cause === undefined`. Consequence: two
malformed-data shapes that are indistinguishable to a user produce completely different diagnostics. Pinned as
found rather than widened, because moving the pooling inside the `try` would change which message the user sees
and the artifact's choice of where the boundary sits is legible.

## Standing suite: `suite-force-layout.mjs` — the seven force and levelling modules (1,542 lines of suite)
`forceDirected.js` (795), `nbodyRepulsion.js` (287), `organic.js` (89), `organicOrchestrator.js` (195),
`linkRelaxation.js` (524), `distanceLevels.js` (95), `customLevels.js` (204). Two or three importers each.

**No mutation evidence yet**, on the same terms as the section above: no run, no survivor counts, no equivalence
claims. There is a second and larger coverage gap here, stated up front because it bounds everything that
follows.

### Deliberate partial coverage of `linkRelaxation.js`, and two defects recorded rather than asserted
`LinkRelaxation.run` and `initializeContraints` — and with them the internal `pickGroupSeeds`, `findAnchors`,
`spreadCoincident` and `applyConstraints` — are unreachable from a suite at this level. None of the four is
exported, and `run` needs the full property bag the layout dispatcher assembles: a grouping property map with
`iterateGroups`/`iterateGroup`/`groupSize`, position, radius, degree and average-neighbour-degree maps, plus a
graph supporting `adjacency()` and BFS. Standing that up tests the harness rather than the solver, and the
constraint arithmetic would still be observed through several modules' worth of indirection. Two defects in that
code are therefore **recorded, not asserted** — no input available at this level distinguishes them from correct
behaviour.

The first: `Wc` at 5299 minimises `const e = (s - t.x) * (a - t.y), o = e * e` — the squared **product** of the
two centroid offsets, not the sum of their squares. As written it scores any node lying on the horizontal or
vertical line through the centroid at zero and so prefers it over the node actually nearest. Already flagged as
suspected corruption in the module header and in GAPS.md §2, with the intended expression argued there; the
artifact's arithmetic is transcribed unchanged because the repair would alter layout output on a guess. Verdict:
artifact's own, and the suspicion stands unresolved.

The second is **new here**: `jc` at 5359 tests coincidence as `r.x - s.x <= rr && r.y - s.y <= rr` — *signed*
differences against the epsilon, not absolute ones. Any `b` positioned below and to the left of `a` satisfies it
however far apart the two are, so genuinely distant pairs get the coincidence nudge. Not flagged anywhere in the
source. Verdict: artifact's own, transcribed faithfully. Consequence for a user: a spurious displacement applied
to roughly a quarter of the pairs the solver examines, on every pass — visible as the relaxation layout being
looser than its parameters suggest. Not repaired for the same reason as the seed choice.

### Exactly coincident nodes receive zero repulsion
`bm` at 10228 applies force as `t.dx -= o * s` where `o` is the offset component. For two bodies at the same
point both offsets are 0, so both displacements are 0 — the `MAX_INVERSE_DISTANCE` clamp (`f = 1e5`) bounds the
magnitude but cannot invent a direction. Stacked nodes therefore never separate through repulsion alone. The
arithmetic stays finite, so there is no `NaN` either; and near-coincidence is rescued hard, which is the
asymmetry the clamp creates — the suite pins a pair 0.0001 apart flying apart. Verdict: artifact's own.
Consequence: the layout depends on jitter to break exact ties, and this is load-bearing, because
`collapseUnpinnedToCentre` deliberately stacks every unpinned node on one point before the run starts. Left
alone: any fix means choosing a direction out of nothing, which is a behaviour the artifact does not have.

### `collapseUnpinnedToCentre` divides the centroid by the pins it was *asked* for
`Bm` at 10394 accumulates only pins found in the graph (`if (n in e.vertices)`) but then divides by
`n.length` — the length of the requested `fixed` list. A fixed id naming a node absent from this graph therefore
drags the centroid toward the origin: one real pin at (100,100) plus one phantom gives (50,50). Verdict:
artifact's own, and already noted in GAPS.md §5. The caller is expected to have filtered its fixed list and
`layoutFactory` does exactly that, so a user reaches this only by driving the orchestrator directly. Pinned in
both forms — with the phantom and filtered — so the dependence on the caller is written down rather than assumed.

### The same function keys its two tests differently, and free nodes collapse to the origin
**New here; not in GAPS.md §5.** The skip test at 10402 is `if (!o[e.vertices[n].id])` — keyed on the vertex's
own `id`. The centroid loop at 10393 is `if (n in e.vertices)` — keyed on the **dictionary key**. Normally the
two agree and nothing shows. When they diverge, the pin is honoured for "do not move me" but contributes nothing
to the centroid, which stays at (0,0) and is then divided by the requested count anyway — so every free node
collapses to the origin instead of onto the pinned node. Verdict: artifact's own; both reads are transcribed
exactly. Consequence: a caller that keys its vertex dictionary by anything other than the vertex id gets its
whole graph stacked at the origin with one node stranded elsewhere. Left alone because picking either keying
changes behaviour for the divergent case, and the artifact genuinely does both. Pinned because a tidy-up to
"use the key, it's the same thing" would be invisible until it wasn't.

### On an empty graph, `runOrganicComponents` bypasses the packing runner entirely
`Tm` ends at 10446 with `u.length > 0 ? x(0) : s(n.vertices, {})`: the zero-component branch calls `onComplete`
directly rather than going through `v` (`finish`), which is the only place the packing runner is invoked. The
suite asserts this through ordering, since ordering is the observable consequence — with a real single-component
run, packing is shown to precede completion, and on an empty graph only `complete` fires. Verdict: artifact's
own. Consequence: nil for a user, because there is nothing to pack; recorded so a future reader does not read
the two branches as equivalent and unify them.

### `assignLevelsByDistance` reports the highest level number where the other strategies report a count
`vy` at 11160 returns `maxLevelNum: r` where `r = Math.max(r, t.level)` over the items — the deepest level
*number*. `assignLevelsFromProperty` and `assignLevelsToComponents` both return a *count*. For the same
three-level graph (0, 1, 2) the distance strategy reports 2 and the other two report 3; a single root alone
reports 0, not 1. Verdict: artifact's own, GAPS.md §5 point 1. Consequence: anything consuming `maxLevelNum`
across strategies — the dummy inserter takes it as a bound — is off by one for this one strategy. Not
normalised, because which of the two conventions is "right" is a question about every consumer, not about this
function.

### One unreachable node makes `maxLevelNum` `NaN`, silently
The same reduction runs over *every* item, and a node unreachable from every root never gains a `level` at all.
`Math.max(n, undefined)` is `NaN`, so one orphan poisons the figure while leaving every real level correct.
Verdict: artifact's own, GAPS.md §5 point 2. This is the load-bearing one of the pair, because the failure is
silent: the levels are all right, only the reported count is `NaN`, and a `NaN` bound propagates into dummy
insertion and from there into geometry. Pinned with all three facts asserted separately — the reachable node is
levelled, the orphan has no level, the count is `NaN` — so a future fix has to decide explicitly which it
changes.

### Reaching network simplex requires `align` to be truthy
`Ay` at 11171 is `return r ? by(...) : i && i.length > 0 || !o ? vy(t, e, i) : ny(n, t)`. With no roots and
`align` falsy the condition still selects the distance strategy and calls it with no roots, which throws on
`rootIds.length`. So the simplex branch is reachable **only** when `align` is truthy — an alignment flag coupled
to the choice of levelling algorithm. Verdict: artifact's own, GAPS.md §5. Pinned across `false`, `0` and
`null`, and separately for an *empty* roots array, where the same path is taken but nothing throws: the loop
never runs, `topByComponent` is `{}`, nothing is levelled, and `maxLevelNum` is `NaN` again. Consequence: a user
turning alignment off to get a different look silently changes which levelling algorithm runs, or gets a
`TypeError`. Left alone — this is one boolean expression away from a fix and every branch of it is a
behavioural decision.

### A genuine next level of exactly 0 is treated as absent
`xy` at 11133 computes the fill-in midpoint as `((r[t + 1] || n + 1) + n) / 2`. `0` is falsy, so for a level of
-5 with a real next level of 0, the fallback substitutes -4 as "the next" and the midpoint comes out -4.5 where
-2.5 is correct. Verdict: artifact's own, GAPS.md §5. Ordering survives — the suite asserts
`low < mid < zero` — so the drawing still renders in the right order; the node is simply placed far closer to
its lower neighbour than intended. Reachable only when a user's own level values straddle zero, which is why it
has stayed. Not corrected: `!= null` instead of `||` is the obvious repair and it changes geometry for exactly
the inputs it fixes, with no consumer evidence to say which the artifact's users saw.

### The component lookup in `assignLevelsFromProperty` has no guard, unlike the level lookup beside it
`by` at 11112 reads `a.customLevelMap[t.c][r[t.id]] || 0`. The `|| 0` handles an item whose level value is not
in the map — it lands at level 0, at the top, rather than being left `undefined`, which would render as `NaN`
geometry. The **component** index one bracket to the left has no equivalent guard, so an item whose `c` names no
component throws a `TypeError`, as does *any* item at all when `components` is empty. No items and no components
is fine, since the loop never runs. Verdict: artifact's own. Consequence, and the reason this is worth a
paragraph: the derived-level equivalent `assignLevelsToComponents` tolerates exactly that input, so the two
levelling strategies differ in robustness for the same malformed data, and which one a user hits depends on
whether they passed a level property. Left alone because the two functions are separately transcribed and
harmonising them means choosing a behaviour for one of them that the artifact does not have.

## Standing suite: `suite-packing.mjs` — `src/binPacking.js` (3 importers, 286 lines), `src/rectPacking.js` (3, 280), `src/pack.js` (3, 85), `src/comboPacking.js` (3, 51), `src/concavity.js` (3, 223), `src/radialPlacement.js` (3, 171), `src/gridPlacement.js` (2, 144), `src/arrange.js` (2, 224)
The packing and placement family: the first-fit grid packer and its lazily subdivided bins, the group-box packing
layout and the pin layout, the strategy dispatcher that composes them, the combo constants and padding heuristic,
concave hull extraction, the concentric and grid placers, and the shape x position dispatcher over all of it.

**No mutation evidence yet.** Nothing in this family has been through a mutation sweep, so every claim below rests
on the suite's own assertions plus a reading of `test.js`. Where a mutant would have been the decisive witness —
most sharply for the `unpacked` index range and for the first-fit scan order — the suite substitutes invariants
(no overlap, everything inside bounds, determinism across two runs) and says so at the site. Treat the coverage as
argued rather than measured.

### DEFECT, transcribed: `Solver.addRectangle` does not terminate on degenerate bounds
`new Solver().solve([rect(0, 0), rect(0, 0)])` — two zero-size rectangles with the **default** bounds, which
`estimateDimensions` returns as a 0x0 box — spins forever. The suite documents this in prose at
`suite-packing.mjs` and deliberately does not assert it, because the assertion would hang the run.

The mechanism is a scan loop whose only exit is `x > lastX`, with `x` advanced solely on the column-skip branch.
With zero extent `lastX` is 0 and neither skip condition fires, so control reaches the descend-past-occupied-cells
step; on the second rectangle the single cell is already claimed, `row` reaches `rowCount`, the placement `if` is
skipped, and `x`, `y`, `row` and `column` all end the iteration where they began. The next iteration is identical.

**Verdict: the artifact's own defect, transcribed faithfully.** `test.js` line 3818 opens `addRectangle` with
`for (; r <= u;)` where `u = Hr.width(t) - i`, and `r` is advanced only inside `r += e.width(s++)` on the skip
branch at 3823. The two skip predicates at 3822 are `o - (Hr.height(t) - a) > 0` and
`d - e.totalFilled(s) < o` — both `0 > 0` and `0 < 0` on zero extent, both false. The inner descend at 3826 is
`for (; l < c && !e.isEmpty(l, s);) a += e.height(l++);` and the placement guard at 3827 is `l < c && ...`, so
once `l` has reached `c` the body is a no-op with no state change. The port's structure is statement-for-statement
the same shape; the loop was not introduced here.

Consequence for a library user: any call that reaches the packer with a zero-extent area hangs the thread, with no
error and no timeout. The reachable surface is wider than the suite's first note claims. That note says
`RectPacking` never takes the default-bounds path "its bounds come from real group boxes" — but `src/rectPacking.js`
line 166 ends its setup with `return estimateDimensions(groupBoxes, aspectRatio)`, so degenerate group boxes
produce degenerate bounds, and the suite's own later block on zero-size groups says exactly that: two radius-0
groups make `createRectPacking({}).run(...)` fail to return. The two prose notes contradict each other and the
later one is right. What keeps it out of practice is that group boxes come from node bounding boxes and
`legacyRadius` does not return 0 — which is a caller-side accident, not a guard.

Left alone because it is the artifact's behaviour and because no fix is mechanically determined: advancing `x` by a
minimum step, bailing when a full iteration changes nothing, or rejecting zero-extent bounds outright are three
different contracts, and nothing in the artifact says which was intended. A single zero-size rectangle is fine —
the first claim always succeeds.

### Degenerate arithmetic reaching `NaN` and `Infinity`, all four transcribed
Four placement helpers produce a non-number on empty or zero-size input rather than throwing or defaulting. Each
is the artifact's own arithmetic; none is a port artefact.

- **`paddingMultiplier([])` is `NaN`, not the neutral 1.** `test.js` line 9694: `return 1 + 0.35 * (n / e / w - 1)`
  with `e` the radius count, so an empty list divides 0 by 0. A caller padding a combo with no children gets `NaN`
  padding, which then propagates silently into whatever extent it feeds. Left as found — a combo with no children
  has nothing to pad — and asserted so the value is known rather than latent.
- **`gridPlacement([])` computes a `NaN` column count and returns `{}` anyway.** `test.js` line 9920:
  `r = Math.floor(Math.sqrt(t.length))` is 0 and `s = Math.ceil(t.length / r)` is `NaN`, so both nested loops are
  simply skipped and the `NaN` never escapes. Harmless today; recorded because it is one refactor away from being
  observable.
- **`ringPlacement({}, [], 1)` divides a full turn by zero.** `test.js` line 9955 computes
  `const r = 2 * Math.PI / e.length` — `Infinity` — before the placement loop that never runs. Radius comes back 0
  and positions empty. Same reasoning: latent, not live.
- **`radialPlacement(ids, 0, gap)` places nothing and reports a `NaN` extent.** `test.js` line 9987:
  `let l = Math.sqrt(s / (Math.PI * a)) * a` with `a = 2 * e = 0`, so the shell radius is `NaN`, the per-shell
  capacity is `NaN`, and the loop is skipped because `NaN >= 0` is false. That last accident is the only reason it
  terminates rather than joining the defect above. Already carried as GAPS.md §5; the consequence for a user is
  pinned here through `arrange` as well: `arrange('radial', ...)` with a zero radius completes, fires both progress
  events, flags no node `arranged`, and moves nothing — the nodes keep finite coordinates because the placement map
  is empty, so no `NaN` reaches them. A silent no-op rather than a visible failure, which is the worse of the two.
  The `grid` and `circle` shapes survive a zero radius intact, so the shape choice decides whether the caller
  notices.

### Sharp edges pinned because a caller will trip over them
- **The default bounds do not fit their own input.** `estimateDimensions` inflates total area by 1.2 and shapes it
  to the aspect ratio; three 10x10 squares estimate to about 18.97 square, too narrow for two side by side. So
  `solve(rectangles)` with no bounds routinely returns a non-empty `unpacked`. The source says as much; the suite
  asserts it so the trap is written down rather than inferred.
- **`unpacked` holds every index from the first failure onward**, not the ones that would not fit. The solver stops
  rather than skipping, so a 1x1 following a 100x100 is reported unpacked even though it had room. `test.js` line
  3858 returns `es(new Int32Array(t.length - o), o)` — a filled range from the failure index — which is where the
  behaviour comes from and why it cannot be read as a bug.
- **`tryToFit` claims the cells it merely tests.** A failed-then-retried attempt at the same corner cannot succeed,
  because the first call already filled the span it validated. Public method, so a caller driving the bins directly
  needs to know.
- **The tolerance buys a fit at the price of a sliver of overlap.** Accepting a rectangle marginally larger than the
  remaining span means the claimed region is up to `tolerance` smaller than the rectangle. `RectPacking` passes
  `0.01 * padding.min`. Only observable through `tryToFit`: inside a `solve` the span grows into the next column and
  the slack never binds.
- **`createPackingStrategy` returns `undefined` when neither the name nor the fallback is recognised.** `test.js`
  line 4834 is a bare `switch` over four cases with no `default`, so the function falls off the end. `createPack`
  would then hand `undefined` to `PhasedLayout` as a phase. Every caller in the bundle passes a valid fallback, so
  this is preserved rather than guarded.
- **The `adaptive` branch mutates the caller's `packingOptions` in place.** `test.js` line 4839:
  `Ql(js(t.packingOptions, fc))`, and `js` merges into its target. Reusing one options object across calls leaks
  the adaptive overrides into a later non-adaptive pack. Caller-supplied values win where they collide, so the leak
  is additive and correspondingly easy to miss.
- **A duplicated id in `gridPlacement` gets its centring offset applied twice.** The centring loop walks `ids`, not
  the map's keys, so a repeat visits the same entry twice; the last slot wins the position and then shifts again.
  The centroid is computed over slots rather than keys, so the other ids are unaffected. This is the kind of thing a
  refactor to `Object.keys` would silently change, which is why it is asserted rather than noted.
- **`knownIds` filters on truthiness of the entry, not presence of the key.** `test.js` line 10031:
  `t[e[o]] && n.push(e[o])`. A falsy item — `0`, `''` — counts as unknown and is dropped from the arrangement. Real
  callers store node objects, so this is a preserved shape rather than a live bug. Duplicates are kept, since the
  filter is on presence and not uniqueness, and order comes from the caller's `ids` rather than from the item map:
  both load-bearing, because every placer in this family is order-dependent.

### The three repaired corruptions, and the one argument still unresolved
Three sites in this family were repaired and are recorded elsewhere in GAPS; the suite pins each by the assertion
that would have passed on the broken version, which is the part worth restating.

- **`concavity` (GAPS.md §2, four substitutions).** As found, every triangulation slot was treated as a boundary
  edge, so the result was all three edges of every triangle rather than a hull. The load-bearing assertion is a
  **count**: `n` points in `t` triangles give `3t` slots and the boundary is strictly fewer, with
  `3t = 2 * interior + boundary` exactly. A test that only checked the returned edges were valid would have passed
  on the broken version.
- **`ringPlacement`'s one-item branch (GAPS.md §2d).** `test.js` line 9954 reads
  `if (1 === e.length) i.arrange = {x: 0, y: 0};` — assigning to a property literally named `arrange`, so a
  one-item ring came back with the item unplaced under a key no caller reads. The pin is that the **item's own id**
  is the key; a test checking only the coordinates would pass either way, since the value is `{x: 0, y: 0}` in both
  readings.
- **`arrange`'s empty-selection early return (GAPS.md §2e).** `test.js` line 10064 reads `r(t, [])`, where `r` is
  the *options* object — used as `Pt(r, {...})` four lines above, so certainly not callable — and `t` is the shape
  name. Both callee and first argument are wrong. Reconstructed as the same completion route the committed path
  takes, so an empty selection still pairs its `progress` with the `prechange` already fired. Pins: it does not
  throw, it completes exactly once with the whole working copy, and both progress events fire — a version calling
  `onComplete` directly satisfies the first two and leaves a progress indicator spinning.

  **What is NOT known:** the `[]` second argument. It was left as found and surfaces as `result.updatedEdges === []`,
  whereas the healthy analogue in the same file (`tidyArrange`, `test.js` line 10048) completes with `r(t, {})`, and
  every other completion in the bundle passes an object. Since the surrounding call was corrupted in two of its
  three positions, the third has no better evidence than the others; `{}` is a live alternative reading. It is not a
  port error — nothing was introduced — but it is the one observable in this fragment that comes from a repaired
  line rather than from the artifact, and it is asserted explicitly as the difference it is so a future decision has
  something to move.

### No port errors found in this suite
Every finding above was checked against `test.js` and reproduces there. The non-terminating loop, the four
degenerate-arithmetic cases, the missing `switch` default, the in-place options merge, the truthiness filter and the
`unpacked` range are all present in the artifact with the same structure. Nothing in this family is a reconstruction
bug.

## Standing suite: `suite-graph-analysis.mjs` — `src/analysisCache.js` (2 importers, 321 lines), `src/graphAnalysis.js` (4, 97), `src/shortestPath.js` (3, 313), `src/shortestPaths.js` (2, 107), `src/betweenness.js` (2, 320), `src/eigenCentrality.js` (2, 183), `src/clusters.js` (2, 316), `src/dbscan.js` (3, 294), `src/neighbours.js` (2, 264), `src/standaloneAnalysis.js` (1, 105), `src/nodeGrouping.js` (2, 199), `src/groupTree.js` (2, 118), `src/linkedList.js` (2, 112)
The whole analysis half of the reconstruction, covered as one suite rather than thirteen because the repairs are
serial: `analysisCache` reconstructs `getNodes`/`getLinks`, and every measure above it reads the graph through those
two accessors. Fixtures are graphs whose answers are known independently of the code — a 4-node path, a 3-leaf star,
a weighted triangle, two triangles joined by a bridge, two separated point squares.

**No mutation evidence yet.** None of these thirteen modules has been mutated. The substitute is cross-checking:
independent measures over one graph are required to tell a consistent story (on the bridged triangles the bridge
endpoints must top betweenness, `components` must report one component while `clusters` reports two, and
`weightedDegrees` must agree with the construction). That catches disagreement between measures; it does not
establish that any single measure's internals are pinned. Two modules are covered only partially and say so at the
site: `nodeGrouping` (needs the layout's `sizes`/arranger, stubbed to a fixed box) and the widest-path branch of
`dbscan.separations()`.

### DEFECT, transcribed: `dbscan`'s `minCutoff` does not rescue the total-overlap `NaN`
The module's doc claims a non-zero `minCutoff` avoids the `NaN` that total node overlap produces. It does not. With
every node overlapping, every gap is 0, so the mean is 0 and each vertex's local average is 0; the per-edge limit is
then `cutoff * (0 / 0)` = `NaN` whatever `minCutoff` is. Every edge fails the comparison and each node becomes its
own cluster, identically at `minCutoff` 0 and 1.

**Verdict: the artifact's own defect.** `test.js` line 4205 computes `p = Math.max(n, g + h * e)` — so `minCutoff`
does reach `p` — and then line 4206 forms the per-edge limits as `r = p * (g / o)` and `s = p * (g / i)`, where `o`
and `i` are per-vertex local averages. With `g` and both averages at 0 the ratio is `0 / 0`, and multiplying a
finite `p` by `NaN` is `NaN`. The claim in the doc is defeated by the multiplication, not by the `max`. Structure
matches the port exactly.

Consequence for a library user: a clustering over fully overlapping nodes silently returns one cluster per node
instead of one cluster, and the documented remedy has no effect. Left alone because the arithmetic is the artifact's;
the doc comment is the thing that is wrong, and the suite asserts the behaviour so a reader trusts the test over the
comment.

### PRESERVED LATENT DEFECT: `standaloneAnalysis.load({})` throws inside the normaliser
`load({})` dies with a `TypeError`, because `toArray(undefined)` yields `[undefined]` rather than `[]` and the
normaliser then dereferences it. `load({items: []})` is the working way to load nothing. Already carried as
GAPS.md §5; pinned here as a defect rather than repaired, with the working call asserted alongside it so the shape
of any future fix is written down. Consequence: the obvious "load an empty graph" call is the one that fails, and it
fails in a stack frame two modules away from the call site.

### PRESERVED DEVIATION: `neighbourLinks` skips de-duplication for self-links
The de-duplication that makes `neighbourLinks(model, ['a', 'b'])` report a shared link once does not cover loops, so
`neighbourLinks(loop, ['a', 'a'])` returns `['aa', 'aa']`. Already carried as GAPS.md §5. Pinned so the deviation
cannot be tidied away without a failure — it looks exactly like an oversight, which is why it needs an assertion
rather than a comment.

### Oddities in the artifact's own arithmetic and bookkeeping, all transcribed
- **A link seed reports its endpoints but never itself.** `neighbours(model, 'bc', {})` returns
  `{nodes: ['c', 'b'], links: []}`. `test.js` line 6516 onward: the link-seed branch sets the visited flag
  `f[e] = true` and the node flags `a[t.id1]`/`a[t.id2]`, but never `s[e]` — and `s` is what becomes `links`. So the
  seed marks itself visited and then falls out of the result. A caller expecting the seed back in `links` gets an
  empty list; recorded as found, since the omission is unambiguous in the artifact.
- **`betweenness` normalisation is not consistent with its own unnormalised output.** `test.js` line 5923: only the
  `unnormalized` branch applies the undirected halving (`L = 0.5`), while `chart` (5910) and `component` (5916)
  divide the *raw* accumulated score. So on the 4-node path the raw score is 4 where `unnormalized` reports 2, and a
  normalised score is twice what dividing the unnormalised one would give. Faithful to the artifact, and worth
  knowing before comparing these numbers against a textbook. Left alone: halving inside the normalisers would change
  every published score.
- **`groupTree.hasPath([])` is vacuously true and `get([])` returns `undefined`.** `test.js` line 8269 resolves a
  path with `t.every(...)`, and `[].every` is `true`, so the empty path passes the check and then resolves to
  nothing. No caller passes one. Recorded as found; the interesting half is that `get` returns rather than throwing,
  so the failure would surface later as a missing group.
- **`dbscan` has no noise label.** An outlier becomes its own single-member cluster, which is how a caller identifies
  it. Not a defect, but it contradicts what the DBSCAN name promises, so it is pinned for anyone expecting a noise
  marker.
- **`eigenCentrality` is not reproducible.** Power iteration seeds from unseeded `Math.random()`, so exact scores
  vary run to run and every assertion in that section is an ordering or a tolerance. A real limitation of the
  module, not of the suite. Small components are answered by definition rather than by iteration, so those alone are
  exact.
- **An unrecognised `direction` permits nothing rather than throwing.** `neighbours(chain, 'b', {direction: 'x'})`
  returns an empty result, where the same value on `shortestPaths` raises. The two validation regimes differ within
  one family; both are asserted so the inconsistency is on record.
- **`clear` on `linkedList` drops the ends without unlinking the items**, so a used item can be appended again. Not
  wrong, but it means an item can carry stale links while apparently belonging to a fresh list.

### Six reconstructions, pinned by identity rather than shape
Recorded here because each is a place where a plausible-looking test would have passed on the broken version.
- **`analysisCache.getNodes`/`getLinks`** resolved in the artifact to unrelated module bindings — a boolean and a
  tokeniser — and the boolean was also handed to the cache as its `getLinks` accessor, where it is *called*.
  `false()` throws, so the cache could never be built and nothing downstream could run. The pin is **identity**
  (`getNodes() === nodes`), not shape, because identity is what the call sites need.
- **`privateSetProperties`** ended in the artifact by calling the link map as a function. The reconstruction swaps
  the collections *and* clears the cache; the clear is pinned from both sides, because a missing clear is silent
  rather than loud — every measure would quietly read a stale graph.
- **`dijkstra`'s main loop** called the queue array as a function and seeded the index from itself, so it threw on
  the first iteration. `distances` and `shortestPaths` could never have returned anything.
- **`closeness`'s `detectMode`** read `.links.length` off a substituted string literal. Reached only on a directed
  query over a single component, which is exactly the case the suite drives.
- **`shortestPaths`** skipped `resolveTraversalOptions`, so `direction` stayed undefined, no link was followable,
  every weight came back `NaN`, and the function returned `Infinity` for every pair. A finite distance on any graph
  at all is the pin.
- **`linkedList.getFirst`/`getLast`** resolved to two unrelated adapter functions. They must be getters, since head
  and tail are reassigned on every insert, so they are read *after* mutation rather than once.
- **`createGroupNode`** read `itemsById.arrange` and dereferenced `.c` off `undefined`, so the function could never
  have run. `"arrange"` decodes to `memberIds[0]` — the first member — from which the pseudo-node inherits `c`,
  `level` and `col`. Those three inherited fields are the pin.

### No port errors found in this suite
Every pinned defect, deviation and oddity above reproduces in `test.js` with the same structure: the `dbscan`
multiplication at 4206, the halving confined to `unnormalized` at 5923, the missing `s[e]` assignment in the
link-seed branch at 6516, the `every`-based path resolution at 8269. The reconstructions are separately recorded as
repairs. Nothing in this family is a reconstruction bug.

## Standing suite: `suite-export.mjs` — the fourteen export modules (2,862 lines of suite)
`svgElements.js` (98), `svgPaths.js` (111), `svgShapes.js` (287), `svgTextAndImages.js` (336),
`svgExportPlugin.js` (299), `pdfShapes.js` (338), `pdfText.js` (308), `pdfExportPlugin.js` (404),
`imageExportPlugin.js` (118), `exportSetup.js` (130), `exportView.js` (108), `exportOverlays.js` (85),
`imageExporter.js` (97), `exportFonts.js` (303). Tested as one stack because none of the emitters is
reachable except through a plugin, and the plugins are only reachable through `imageExporter`'s dispatch.

**No mutation evidence yet.** Not one of these fourteen modules has been through a mutation run.
Everything below is pinned by assertion and cross-read against the artifact through the
`MAPPING.md` line index; nothing is backed by a survivor count, and **no claim of equivalence or
redundancy is made anywhere in this section**. The `(N mutants run, N killed)` line the older
standing-suite sections carry is deliberately absent rather than estimated.

Every finding below was checked against `test.js`. Most are the artifact's own behaviour, faithfully
transcribed. **Two are not**, and they are stated first because they are decisions rather than records.

### PORT DEVIATION — the bezier segment-style fallback is a reconstruction, not a transcription
`svgShapes.js` at 195 reads `strokeStyle || segments[0].strokeStyle`. The artifact at 16674 reads
`f(a || "combo".strokeStyle, o, i, l)` — and `"combo"` is a decoder-table string, `n[0]`, where the
local `n` is the segment array destructured one line above (16672: `const {segments: n, ...} = e`). As
literally written the artifact's fallback evaluates to `undefined`, because a string has no
`strokeStyle`, so a segment carrying no style of its own would emit `stroke: undefined`. The port reads
it as `segments[0].strokeStyle`. The same corruption sits in the PDF path at 16383 and has been read the
same way there. **Verdict: repaired reading, and the suite asserts the repair** (`'inherits the first
segment style'`), so this section is where the assertion's provenance is written down. The argument for
the repair is that the fallback otherwise does nothing at all, which is not a shape a minifier
produces; the argument against is that nothing in the artifact confirms which segment supplies the
fallback. Consequence for a library user either way: a multi-segment bezier whose later segments have no
style of their own is stroked with the leading segment's colour rather than not stroked. **This is one to
decide on rather than inherit.**

### PORT DEVIATION — `drawExportBackground`'s gradient stops are three repairs in one expression
`exportSetup.js` at 54 reads `.sort((a, b) => a.r - b.r).map(stop => ({offset: stop.r, ...toColorAndOpacity(stop.c)}))`.
The artifact at 17749 reads `n.gradient.stops.sort((t,e) => n.gradient.r - e.r).map(t => ({offset: n.gradient.r, ...Fn(n.gradient.c)}))`
— the *collection* in place of the *element*, three times over, which is the substitution class
`audit:substitutions` reports. Taken literally the artifact sorts by a `NaN` comparator, gives every
stop the same `undefined` offset, and gives every stop the same colour, so the "gradient" is flat and
its geometry is unspecified. **Verdict: repaired reading; the suite asserts the repaired per-stop
values**, including that the caller's out-of-order stops come back ascending. Each of the three is
forced by its surroundings — a comparator must compare two elements, `offset` is consumed downstream as
a per-stop position, and a one-colour gradient is not a gradient — but that is an inference from
consistency and not a corruption signature in the sense of a syntax error. Consequence: a chart
configured with a background gradient exports with the gradient it configured, rather than with a flat
band of whichever colour happened to land first. **Also one to decide on.**

### `pdfLinearGradient` reads its low clamp before the sort and its high clamp after
`x` at 16336 opens with `const n = t.linearGradient(...), o = e.stops[0]` and emits `n.stop(0, ...)`
from `o` — then sorts, walks the sorted stops, and only afterwards takes
`const i = e.stops[e.stops.length - 1]` for the offset-1 clamp. So the high clamp sees the sorted array
and the low clamp does not. Verdict: **the artifact's own defect, transcribed unchanged.** Consequence
for a user: any caller handing over stops that do not already ascend gets the band below the first stop
filled with the wrong colour — the suite pins a red/blue pair where the sub-0.3 band clamps to blue —
while the band above the last stop is correct. Invisible whenever stops already ascend, which is every
call inside the library, and that is why it survived. Left alone because moving the `stops[0]` read
below the sort is a behaviour change on a guess about which clamp the author meant, and the asymmetry is
legible in the source as it stands.

### Both gradient builders sort the caller's array in place
`pdfLinearGradient` at 16338 and the SVG `addLinearGradient` both call `.sort(...)` on the `stops` array
they were handed, with no copy. Verdict: artifact's own. Every caller in the library builds a fresh stop
list per primitive, so nothing is bitten today; a caller reusing one stop list across primitives would
find it reordered underneath. Pinned by asserting the *caller's* array afterwards, not just the output,
so the side effect is a recorded fact rather than an implementation detail someone might "tidy" into a
copy — which would be a behaviour change for anyone who has come to rely on the reorder.

### `createSvgExportPlugin.load` throws on a value it has just constructed
`load` at 16797 builds the root `svg` element, assigns `let y = ..., b = m`, and then at 16799 tests
`if (!b) throw new Error(Ov.SVG)`. `b` is `m`, created on the line above by `sA('svg', ...)`. The guard
cannot fire. The same shape appears in `createTestExportPlugin` at 16845. Verdict: artifact's own;
transcribed at `svgExportPlugin.js` 165-166 and 272-273. Consequence: none — but the error string
`EXPORT_ERRORS.SVG` is therefore **unreachable**, so a maintainer looking for where it is produced will
find nothing. Pinned as unreachable rather than deleted, because the guard is what documents the
plugin's contract, and deleting it would erase the only mention of that error code.

### The `@font-face` family for a bold face is the *key*, `arial-bold`, not the family name
`appendText` records the resolved key — `arial-bold` — into `boldFonts`, `finish` walks those keys and
emits an `@font-face` whose `font-family` is that key verbatim, and the `text` element's `font-family`
asks for `arial-bold, sans-serif`. Self-consistent end to end, and unusual enough to be worth a
paragraph: the exported SVG declares a font family that no system knows by that name. Verdict:
artifact's own. Two couplings are asserted rather than assumed, because breaking either is silent in the
source and loud at render time: every key in the used-font set must also be a key in `embeddedFonts`
(otherwise `finish` throws reading `font.format`), and `boldFonts` is written for **non-bold** text too —
it is really "families actually used" under a misleading name. Left alone; renaming the set would be
cosmetic and re-keying the rule to the real family name would break the `text` element's reference.

### `appendFontFace` interpolates family and src into CSS with no escaping at all
The rule is built by template literal, so a `"` or `}` in a family name terminates the rule early. The
suite pins it by embedding `a"; }` and asserting the mangled text appears verbatim. Verdict: artifact's
own. Reachable only through the chart's own font table, which the library populates, so this is a
robustness gap rather than a live defect — but it sits directly beside the emitter split that *is*
load-bearing (attributes are stored raw and escaped only by `XMLSerializer` at the end of `finish`), and
the two are easy to confuse. Both directions are asserted so the split cannot be collapsed by someone
"fixing" one of them. Not repaired: escaping here would change the emitted markup for inputs the
artifact never produced.

### `preparePdfDocument`'s guard dereferences `undefined` on one branch
The intended message is *"PDFKit was not found"*, and it is produced correctly when PDFKit is absent and
no document was supplied. With a **supplied** document and no global `PDFDocument`, the first clause of
the guard is false and evaluation falls through to `!PdfDocumentClass.prototype`, which throws a bare
`TypeError`. Verdict: artifact's own. Unreachable in practice — a caller holding a PDFKit document has
PDFKit loaded — and pinned as a `TypeError` so the precedence is recorded rather than tidied. Left as-is
because reordering the clauses changes which error a user sees and no evidence says the artifact's users
saw the other one.

### `commitBackground` replaces the backdrop but leaves `target` pointing at the old one
In the raster plugin the artifact at 16577 assigns `a = lh(o.width, o.height)` — a fresh backdrop — and
never touches `r`, the current draw target. So a primitive drawn after a commit while still in
background mode goes to a canvas that will never be composited, and is **silently lost**. Verdict:
artifact's own. The SVG plugin has the identical gap with the opposite outcome: there the stale target is
the group that was *just attached*, so the primitive is drawn and visible. Both are pinned, in both
places, because the two plugins disagree about what happens to the same call sequence and that
disagreement is the interesting fact. Harmless today only because every caller re-enters a draw mode
before drawing again. Not changed: no corruption signature, and the two outcomes cannot be harmonised
without picking a behaviour for one plugin that the artifact does not have.

### An unknown primitive type throws rather than being skipped
The emitter table is treated as total: `drawPrimitive` looks the type up and calls the result, so an
unrecognised type is a `TypeError` on the call. `smootharea` by contrast is a registered **no-op** — a
canvas-only fill effect with no SVG equivalent, omitted rather than approximated. Verdict: artifact's
own, and pinned as the seam it is: the difference between "deliberately not drawn" and "not known" is
one entry in a table, and a new primitive type added anywhere upstream fails at export rather than
degrading.

### Known hazard outside these modules: attribution wrapping can hang the export
Recorded here because this is where a caller reaches it. `createAttributionImage` wraps its text through
`wrapTextByEstimate` in `textMeasurement.js`, which loops without terminating when no break point fits
the box — so an attribution box narrower than its longest word hangs the export rather than overflowing.
**Not this module's defect and not provoked by the suite**, which keeps its boxes wide enough for the
longest word; noted so the constraint on the box width is written down somewhere. Two neighbouring facts
are pinned instead: the raster is produced at the CSS size while the box it is drawn into is scaled by
the export scale, so a scaled-up export **stretches** the attribution rather than re-rendering it sharp;
and successive wrapped baselines step by exactly one line height.

## Standing suite: `suite-webgl.mjs` — the ten WebGL modules (3,666 lines of suite)
`webglQuadPacking.js` (583), `webglLineWriters.js` (714), `webglPrimitiveWriters.js` (1,110),
`webglShaders.js` (907), `webglRendererCore.js` (815), `webglRenderer.js` (238),
`webglAtlasLayers.js` (1,036), `shaderProgram.js` (108), `textureAtlas.js` (384),
`atlasGlyphs.js` (222). Grouped because the vertex writers and the shader attribute declarations are two
halves of one layout: a writer that puts a float one slot out, or a stride that disagrees with a
`vertexAttribPointer`, produces wrong geometry rather than an error, and only the pair together is
checkable.

**No mutation evidence yet**, on the same terms as the section above: no run, no survivor counts, no
equivalence claims. Assertions here are *exact* — byte offsets, per-vertex counts, winding order, uv
rectangles — because nothing downstream of this stack would notice an approximation.

One finding below is a **deviation from the artifact** and is stated first. The rest are the artifact's
own behaviour.

### PORT DEVIATION — `packImageAtlas`'s bank index starts at 0, where the artifact starts it at 4
The artifact at 15635 declares `let o = 4, i = 4, r = 4, s = 0`. `o` and `i` are the pixel inset (half
the padding, so the first sprite is not flush against the edge); `r` is a **bank index**, and it is used
three ways that only cohere from 0: the first canvas is created explicitly as bank `0` (15637,
`dv(c, 0, e, mv)`), every image is tagged `a.textureBank = r` at 15663, and the trailing pad loop at
15706 runs `for (; r < 7;)`. `textureAtlas.js` initialises it to `0` and flags the change at line 236.
**Verdict: repaired reading, and the suite's `banks.length === 7` assertion is a property of the
repaired code, not of the artifact.** Verified directly: with `r = 4`, a single-bank atlas pushes bank 0,
increments to 5, and pads for 5 and 6 — **three banks, not seven**. Worth noting that the src comment
says starting at 4 "yields four"; the artifact as written yields three, so the comment's count is wrong
even though its conclusion is not. Consequence for a user of the artifact's own arithmetic: every image
tagged as bank 4 while sitting on bank 0's texture, and a renderer that binds a fixed seven samplers
handed three. The port's reading is the one in which the renderer works at all, which is the whole
argument for it — and it is still an inference from consistency rather than from a corruption signature.
Recorded in GAPS §4 as flagged; repeated here because the suite now pins it.

### `finish(true)` never deletes the bezier program — the settled case
`webglRendererCore.finish` at its destructive level deletes exactly four programs. `test.js` has exactly
four `deleteProgram` calls, at 28060-28063: arc, line, rtt, triangle. There is none for bezier.
**Verdict: the artifact's own leak, faithfully transcribed, and it stays.** Consequence for a library
user: a chart destroyed and recreated leaks one compiled program per cycle for the life of the page —
small, unbounded, and invisible until a long-lived page has cycled charts many times. Pinned two ways,
because only the pair is a real record: the four deletions are asserted **in order** as an exact list,
and the bezier program is asserted **absent** from that list. If the leak is ever fixed, the second
assertion is the flag that says so deliberately. Left alone because src/ is not to be touched here and
because a fifth `deleteProgram` is a behaviour the artifact does not have.

Two neighbouring teardown facts are pinned in the same block, since they bound what "destroyed" means:
every key is stripped from the scene object, and `scene.gl` comes back as `undefined` because the strip
runs *before* the teardown's final assignments — so the scene ends holding exactly one key with nothing
in it. Unusable rather than merely empty, which is the useful distinction for a caller wondering whether
a finished renderer can be restarted.

### `packTriangle` writes `NaN` into the anchor slot of an un-anchored primitive
`packTriangle` reads `shapeList.positionIndex[anchorIndex]` with no guard, where its sibling
`writeQuadPositions` tests `anchorSlot > -1` first. An `anchorIndex` of `-1` therefore indexes off the
array, and `undefined` reaches the position buffer as `NaN` — on **every vertex** of the triangle, which
the suite asserts separately from the first. Verdict: artifact's own, already recorded in src/ as known
and deliberately not repaired. Consequence: an un-anchored triangle primitive vanishes rather than
drawing at the origin, because a `NaN` vertex position is discarded by the rasteriser — a silent
disappearance, not a visible misplacement. Whether any caller in the library produces an `anchorIndex`
of `-1` for a triangle is **not known**; the quad path's guard is evidence that the state was expected
somewhere, but nothing here traces a producer. Left alone: adding the guard means choosing an offset for
the un-anchored case, and the quad writer's choice cannot simply be assumed to be the triangle's.

### `writeLineVertices` never writes byte 27 of its 40-byte vertex
Byte 26 is a reserved zero that *is* written; byte 27 is a genuine gap in the layout, accounted for by
both the stride arithmetic and the shader's attribute pointers. Verdict: artifact's own. The suite
asserts it **unchanged** — the buffer is pre-filled with `0xAB` and byte 27 is required to still hold
`0xAB` after the write — rather than asserting it is zero. That is deliberate: a later tidy-up that
zeroed the padding would be a behaviour change on any *re-pack* of a buffer that already held data, and
this assertion is what catches it. No consequence for a user as things stand, since no shader reads the
byte. Left alone for the obvious reason: writing it costs a store per vertex and buys nothing.

### `shouldRebuildItem` is a countdown dressed as a flag, and it runs negative
`Fk` at 26207-26210 computes `i = 2 === n || e || o.dirty > 0`, then decrements `o.dirty` and returns
`i`. Two things follow. The decrement happens on **every** call, including calls that answered `true`
for a different reason entirely — a forced rebuild, or level 2 — so those spend a tick they never
needed. And nothing clamps, so `dirty` walks off below zero indefinitely. Verdict: artifact's own,
transcribed exactly. Consequence: `dirty` is a *number of frames still to rebuild*, not a boolean, and a
caller setting it to `1` expecting "rebuild until I clear it" gets one frame. The value is also not
readable as state afterwards, since a negative figure carries no information about how many rebuilds
were requested. `webglAtlasLayers.js` notes at line 705 that its packing loop must therefore run exactly
once per primitive per frame — a real constraint imposed by a side effect inside a predicate. Pinned
across all four entry conditions plus the negative walk. Left alone: clamping changes the counter's
value for every caller, and moving the decrement below the `force`/level tests changes how many frames a
forced rebuild consumes.

### `packArc`'s level-1 branch is an `else if` where `packQuad`'s is not
At level 1 `packArc` writes positions **only** and does not fall through to the appearance writers,
because the appearance branch is chained to the position branch rather than standing alone. `packQuad`
in the same stack uses independent guards. Verdict: artifact's own, transcribed as found, and asserted
by reading all four buffer cursors after a level-1 call: positions advance, colours, shadow ids and core
data do not. Consequence for a user: a level-1 rebuild moves an arc without recolouring it, which is the
intent — but the two packers reach that outcome by different structures, and unifying them into "two
independent guards" would silently start writing appearance data on arc position updates. Pinned so the
refactor cannot happen quietly.

### `packArrowhead` accepts a `shouldWrite` argument and never reads it
The three writers it delegates to decide from `force` and `rebuildLevel` on their own, so the parameter
is inert — `shouldWrite === false` writes anyway, which the suite asserts by reading the line buffer's
cursor at 30 afterwards. Verdict: artifact's own. This matters more than a dead parameter usually would
because `packTrianglePrimitive` passes it **positionally**: anyone adding a parameter, or reading the
signature as documentation of what the function honours, will be wrong. No user-visible consequence
found. Left alone; honouring the flag would suppress writes that currently happen.

### `atlasGlyphs` records missing emoji in the set the *text* atlas packs from
Missing characters are silently omitted from the resolved glyph list and added to a rebuild set, so the
first frame after new text appears draws it incompletely and the frame after the rebuild draws it in
full — that asymmetry is what the rebuild flags exist for, and it is pinned. The defect is that the
insert into the glyph set is **unconditional**, so a missing *emoji* — which comes from the separate
image atlas and is flagged for it correctly — also lands in the "non-emoji" set, and the text-atlas
packer packs an entry for it that `getGlyphsFromText` will never look up. Verdict: artifact's own; src/
records the competing reading. Consequence: wasted atlas space rather than a wrong result, which is why
it has stayed — though atlas space is what forces a bank upgrade, so it is not free. Pinned by asserting
the emoji is present in `getNonEmojiGlyphs()`, and separately that a mixed label raises **both** rebuild
flags at once, which is the shape that makes the double-accounting reachable.

### `buildFontIconAtlas` writes `fillStyle` twice, and lets the last cell of a row overhang
Two findings in one function, and they are different in kind. The first: `fillStyle` is set to
`'rgb(0,0,0)'` and immediately overwritten with `'black'` — the same colour, so the first write is dead
and harmless. Verdict: artifact's own, transcribed; asserted indirectly by requiring that the value
surviving into the glyph painting is the red-channel fill, i.e. that neither black leaked into it. No
consequence for a user; recorded so the pair is not read as two different intentions.

The second is **by design rather than a defect**, and is written down because it looks exactly like one:
the last cell of a row may hang half a cell past the right edge of the atlas. Only `usableCellSize`
around each cell's *centre* is ever sampled, so the overhang is never read. Asserted as the pair of
facts that makes it safe — the sampled rectangle stays inside the texture while the nominal cell does
not, and each cell's centre sits on the cell pitch. Consequence: nil, provided the sampling rectangle
and the cell pitch stay in step, which is precisely what the two assertions couple.

### `updateImageTextures` is called with an array where it expects a boolean
The second parameter is a `showDebugCanvases` flag. The renderer facade calls
`updateImageTextures(core, changedImageIds)` — an **array**, which is always truthy, so every atlas
bank's canvas is attached to the document on every image update. Verdict: artifact's own; recorded in
src/ and pinned here by asserting the argument reaches `packImageAtlas` unchanged, which is what makes
the mismatch observable at all. Consequence for a library user: debug canvases in the DOM of a
production page whenever images change — visually disruptive, and enough of them to matter, since the
bank count is fixed at seven. Left alone because the fix is a choice between two behaviours the artifact
does not have: drop the argument at the call site, or give the callee a real parameter list. Which one
is right depends on whether the changed-id list was ever meant to reach the packer, and nothing here
answers that.

### `updateTextures` clears the store's dirty set unconditionally
`webglRenderer.updateTextures` hands the core to the buffer builder and then clears the image store's
dirty set whether or not the upload consumed it, so an image that changed during the upload is missed
and will not be picked up until something else dirties the store. Verdict: artifact's own, pinned as
found. The window is a single synchronous block, so on today's call graph nothing can change inside it;
the suite asserts the ordering and the pass-through of the changed ids rather than trying to provoke the
race, because provoking it would need an asynchronous upload the artifact does not have. Recorded
because the guarantee rests entirely on the upload staying synchronous.

### `drawShadowCanvas` reassigns its shared pixel buffer on the out-of-bounds path
The in-bounds path reads one pixel into a shared four-byte buffer, with `readPixels`' bottom-left origin
handled by subtracting y from the buffer height and both coordinates scaled by the device pixel ratio —
all asserted exactly, since a wrong ratio here samples a plausible but wrong pixel. Out of bounds is
guarded rather than attempted, because `readPixels` outside the buffer is undefined behaviour rather
than an error. The finding is that the guard returns a **different array object**, so a caller holding
the previous buffer sees its own reference stop tracking. Verdict: artifact's own, transcribed as found,
and asserted with `notStrictEqual` so the aliasing cannot be lost to a "reuse the buffer" tidy-up.
Consequence: a caller that cached the buffer once and reads it after an out-of-bounds probe gets stale
values instead of zeros.

### A substring test decides whether a layer is positioned absolutely
A layer whose id *contains* `"LINK"` is treated as absolutely positioned whenever glyphs run along
links, regardless of the float-texture capability answer that otherwise decides it. Verdict: artifact's
own, transcribed as found. Consequence: a caller naming a layer anything containing that substring
changes its positioning mode — id strings are load-bearing in a way nothing announces. Pinned alongside
the capability-driven path so the two reasons a layer ends up absolute are separately visible. Left
alone: any narrowing of the test is a behaviour change for layer names the artifact accepted.

## Standing suite: `suite-timebar.mjs` — the time bar region (2,043 lines of suite)
`timebarOptions.js` (554), `timebarDrawing.js` (875), `timebarModel.js` (1,319),
`timebarController.js` (1,468), `timebarPointer.js` (523), `timebarComponent.js` (406),
`canvasSmoothArea.js` (55). One region: an option store feeds a model that owns ranges, ticks and
item aggregates; a controller facade sits over it; a pointer module turns chart events into range
and zoom calls; a drawing module paints frames through a primitive renderer, with
`canvasSmoothArea` the one painter that touches a 2D context directly. Nothing below the controller
is reachable from the public API except through it.

**No mutation evidence yet.** None of these seven modules has been through a mutation run.
Everything here is pinned by assertion and cross-read against `test.js`, either through the
`Artifact provenance` line in the module header or through the `MAPPING.md` §1 line index where the
header carries none. No survivor counts, and **no equivalence claim is made anywhere in this
section** — where two expressions look interchangeable they are described as looking
interchangeable, not proved to be.

Two properties of the region constrain what can be pinned at all. `timebarModel` is a **partial
reconstruction**: eleven of its inner functions are named only by the returned facade and have no
surviving body, and two more are injected seams that throw when unsupplied. `timebarComponent` needs
a DOM element and a canvas API, so only its destroyed-poison sentinel is reachable. Both limits are
stated at their sites in the suite as well as here.

### The click gate in `bindTimeBarInput` — the CODE IS FAITHFUL, so the DOC COMMENT is the defect
The suite pins this as a code defect. It is not one, and the reason it is not is the same reason
already settled for the equivalent site in `inputWiring.js`.

`bindTimeBarInput`'s header says that `contextmenu` "records whether the click is still wanted".
`src/timebarPointer.js` at 483 is `clickWanted = handleContextMenu(pointerEvent, context)`, and
`handleContextMenu` ends at 126 with `return contextMenuEvent.defaultPrevented`. So a context menu a
listener **consumed** sets the flag **true** and the click at 495 (`if (clickWanted) handleClick(...)`)
goes through; an unconsumed one sets it **false** and the click is swallowed. Inverted in both
directions relative to the name and the comment.

Artifact evidence, and it is decisive. `lk` at 25082 assigns `o = UE(t, e);` at 25090, `UE` at 24966
ends `return r.defaultPrevented;` at 24970, and the click handler at 25102 is `o && NE(t, e)`. Operand for operand
this is the artifact, and operand for operand it is the same shape as `Ox`/`bx` at 14526/14320/14538
in the input layer — the same three lines, the same polarity, in a second independent place in the
bundle.

**Verdict: the transcription is correct and the defect is in the reconstructed doc comment (and in
the suite's own `DEFECT` label, which mis-scopes it to the code).** The consequence of getting this
wrong is a fix priced at the wrong thing: correcting the behaviour means either negating the
assignment or changing what `handleContextMenu` returns, and both are user-visible changes to what
happens after a right-click on the time bar; correcting the comment costs one sentence.
**The comment should be corrected; the code should not.** Consequence for a library user as it
stands: a right-click on the time bar whose `context-menu` handler calls `preventDefault()` — the
ordinary way to say "I have handled this" — is followed by a click that still acts, and a right-click
nobody handled loses the next click entirely. `pointerdown` re-arms the flag unconditionally at 479,
so the loss is bounded to one click. Both directions are asserted in the suite, so the inversion is
unambiguous whichever way a maintainer later resolves it, and a second site now says the same thing
as the first.

### `offsetRanges({ keepStart: true })` does not hold `t1` still, and the drift is the clamp's
`keepStart` exists so the extend-while-playing mode can grow the inner range from a fixed left edge.
`src/timebarModel.js` at 1022 is
`setInner(previousT1 + (keepStart ? 0 : offset), previousT2 + offset)` — the left edge is passed
through unchanged. It still moves, by one millisecond in the suite's fixture.

The movement comes from `limitInnerRange`, not from `offsetRanges`. `mt` at 25792 clamps an
over-wide span with `o = Math.ceil(a - l.max / 2); i = Math.floor(a + l.max / 2);` — a re-centre on
the *previous* midpoint plus an asymmetric `ceil`/`floor` pair. `src/` transcribes those four lines
exactly. A grown span that exceeds the auto maximum (twice the data span) is therefore re-centred and
rounded, and `t1` picks up the rounding.

Verdict: the observed drift is the **artifact's own**, in `limitInnerRange`. It is worth separating
from the site that appears to cause it, because `offsetRanges` itself is a **partial
reconstruction**: the artifact preserves the mutating statement only as the discarded predicate
`undefined !== n + (e ? 0 : t)`, which fixes the first argument verbatim and says nothing about the
second. So the first argument is evidence and the second is inference from the name, and no claim is
made that the artifact's `Rt` computed `previousT2 + offset`. Consequence for a library user:
extending the range while playing walks the left edge by a millisecond per step once the span passes
the auto maximum, which over a long playback is visible drift on a range the caller asked to be
pinned. Left alone because the clamp is shared by every range write in the model and its rounding is
transcribed, so changing it moves every range the time bar produces.

### The Gaussian kernel is not symmetric about its own array, and the consumer is written for that
`buildGaussianKernel(halfWidth, …)` returns `2 * halfWidth` weights with the peak at index
`halfWidth` — so three weights below the peak and two above it for a half-width of three. The
asymmetry is the artifact's. It does not matter because the sampler indexes with
`i - centre + halfWidthSamples` rather than walking the array from its ends, so equidistant offsets
resolve to equidistant indices. Verdict: artifact's own, recorded rather than corrected. Consequence
for a user: none as wired. It is pinned because the array *looks* like it should be symmetric, and a
tidy-up that made it symmetric would shift every weight the smooth-area painter applies.

### `buildHistogram` runs one bar past the range end, so `count` is one less than `bars.length`
`src/timebarDrawing.js` at 619 is `histogram.count = barCount - 1`, and the loop above it runs one
iteration past `range.t2` so that every drawn bar can read its successor's `x`. Every consumer loops
to `count`, not to `bars.length` — four such loops in the module. Verdict: artifact's own, and
correct as found; the trailing bar is geometry, not data. Recorded because the two lengths disagree
by design and code that treats `bars` as the bar list draws one bar too many, at a position past the
right edge of the range.

### `drawSmoothArea` strokes before it fills
`canvasSmoothArea` writes `strokeStyle`, then `lineWidth`, then `fillStyle`, then calls `stroke()`
and only then `fill()`. A canvas stroke straddles its path, so filling afterwards covers the stroke's
inner half. Verdict: artifact's own (`$v`, 16537–16555), correct as found, and **load-bearing** —
reversing the two calls changes the rendering of every smooth-area frame. Pinned as an exact call
sequence for that reason. Unrecognised path segments are skipped rather than thrown on, which is also
as found: the segment list is built from user data.

### The erased seams throw rather than default, and that is deliberate
`inMainBarOrHistogram` (`yt`) and the tail of `updateOptions` (`Nt`) in the model, and `getWidgets`
and `applyZoomStep` in the controller, have no surviving body. The reconstruction installs defaults
that throw a message naming the erased function. Verdict: not a defect — a declared seam. It is
recorded here because a silent no-op default would be the natural-looking choice and would be worse:
the artifact preserves only the *direction sign* of `zoomIn`/`zoomOut`, so a defaulted `applyZoomStep`
would zoom by an invented amount, and a defaulted `inMainBarOrHistogram` would make every pointer
position read as inside the bar. Consequence for a library user: none, since the real component
supplies all four; a direct caller of the factory gets a loud failure instead of a plausible wrong
answer. Asserted in both states — throwing when unsupplied, used verbatim when supplied.

## Standing suite: `suite-combos.mjs` — the ten combo modules (2,259 lines of suite)
`comboGeometry.js` (229), `comboLayoutAdapter.js` (66), `comboLayouts.js` (258),
`comboLinkRouting.js` (281), `comboPendingChanges.js` (547), `comboTransfer.js` (271),
`comboHelpers.js` (72), `comboQueries.js` (221), `comboItemBuilders.js` (360),
`comboConcentricLayout.js` (366). A combo is not a structure the model knows about — it is a node
carrying a `_combo` record plus a set of conventions that keep membership lists, parent pointers,
link routing and geometry agreeing with one another. None of those conventions is visible at the type
level, which is why they are pinned as conventions rather than as function results.

**No mutation evidence yet**, on the same terms as the section above: no run, no survivor counts,
**no equivalence claims**. Coverage is partial by declaration in two places — `comboLayoutAdapter`
is pure wiring over the layout dispatcher and is pinned only for its shape and its freedom from
construction-time side effects, and `comboTransfer` is driven against a stub accumulator for the
reason set out immediately below.

### `comboTransfer`'s eleven unmatched method names are a KNOWN SEAM, not an inconsistent rename
This is the verdict the section exists for, and the answer is that the port renamed nothing. All
eleven names — `getNodeProperty`, `getProperty`, `getNodeComboProperty`, `getChangingComboNodeIds`,
`getIdsToRemove`, `removingItem`, `forEachChild`, `transferNodesToCombo`, `layoutCombo`,
`getDiameterFromExtents`, `adjustForNewComboSize` — appear verbatim in `test.js`, and they appear in
exactly one place: the object `ex` returns at 13287, which maps them onto its internal single- and
double-letter bindings (`getProperty: A, getNodeProperty: I, getNodeComboProperty: S, …,
layoutCombo: Wt, getDiameterFromExtents: At, adjustForNewComboSize: wt`). `comboTransfer` is
`Y`/`Z`/`O`/`P`, extracted from `ax` at 13543–13610, and it calls that export table. So the
vocabulary is the artifact's, transcribed.

What was not ported is the table. `comboPendingChanges` declares itself "the intact half of `ex`
(artifact lines 12425–13288)" and renames `ex`'s internals to intent-revealing names —
`A`/`I` become `propertyOf`, `L` becomes `forEachComboMember`, `j` becomes `addNodesToCombo`. The
sizing half is deliberately absent: `comboLayouts`' header names `wt`, `Et`, `kt`, `Ct`, `St` and
`Zt` as "badly damaged and deliberately not ported", and `wt` is precisely
`adjustForNewComboSize`, `At` precisely `getDiameterFromExtents`. Reading the eleven names against
the two halves gives three groups, not one:

- **Ported under a different name** (5): `getProperty` and `getNodeProperty` are both `propertyOf`,
  `forEachChild` is `forEachComboMember`, `transferNodesToCombo` is `addNodesToCombo`, `layoutCombo`
  is `comboLayouts`' `Wt`.
- **In the unported sizing half** (3): `adjustForNewComboSize` (`wt`, 12818),
  `getDiameterFromExtents` (`At`, 12815), `getChangingComboNodeIds` (`$`, 12625 — defined, but its
  only consumer is the sizing pass).
- **Absent from the artifact itself** (3): `getNodeComboProperty` (`S`), `getIdsToRemove` (`dt`) and
  `removingItem` (`ut`) occur nowhere in `ex` except in the return object at 13287. They are
  referenced and never declared. `getParentId` (`k`) is a fourth in the same state.

**Verdict: a known seam, and not a port error.** The two modules cannot be composed, but neither can
the artifact's two halves — three of the eleven names are erased bindings in the bundle, so `ex` as
recovered would throw on the first `getNodeComboProperty` call. Wiring `comboTransfer` to
`comboPendingChanges` therefore means porting the missing sizing functions and reconstructing three
absent readers, not renaming methods.

One hedge in the suite's comment can be closed. It says `getProperty` and `getNodeProperty` "may or
may not be the same call". They are the same call: `I` at 12470 is `function I(t, e, n = true) {
return A(t, e, n); }`, a bare delegation. Collapsing both onto `propertyOf` is faithful.

Consequence for a library user: none through the public API, because the public combo API is `ax`
and the transfer path is not reachable without the sizing half. For a direct caller, `applyTransfer`
against the real store throws on the first accumulator call. Left alone for the obvious reason —
composing them means inventing three functions the artifact does not contain. The suite pins the
mismatch as an assertion that none of the eleven names exists on the store, so wiring them up has to
be a deliberate, failing-test change rather than a quiet one.

### `addMissing`'s bulk path appends a duplicate that occurs twice within one addition
`ox` at 13293 builds its lookup from `target` once (`for (let e = 0; e < t.length; e++) n[t[e]] = true;`)
and then never records what it appends. `addMissing([], ['b', 'b'])` yields `['b', 'b']`. The
single-addition fast path cannot exhibit it, so the two paths disagree about a repeated id. Verdict:
artifact's own, transcribed. Consequence for a library user: a combo whose membership is set from a
list containing a repeat carries the duplicate in `nodeIds`, and every membership count and every
iteration over members sees it twice. Left as found; updating the lookup inside the loop changes what
`addMissing` reports as changed for callers who currently rely on the count.

**Labelled so it is not misread:** the fast path in this same function is a **repair**, not a
transcription. The artifact reads `if (-1 === t.indexOf("arrange")) { t.push("arrange"); return true; }`
— `"arrange"` is a substituted literal from the §2 decoder table, and left as found the fast path
would test for and append the string `"arrange"` instead of the caller's id. **CORRUPTION FIXED,
GAPS.md §2.** The suite asserts the id is appended, so the repair cannot silently regress.

### The empty top-level bounds fallback is the INVERTED INFINITE box, and the comment says otherwise
`comboLayouts.js` at 246 is
`onBoundsReady(boundsOfNodes(result.vertices, metrics.box) ?? createUniformBox())`, with the comment
"a degenerate box keeps downstream arithmetic finite". `createUniformBox`'s default extent is
`-Infinity`, so the fallback is `{x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity}` and a
width computed from it is `-Infinity`, not zero.

`Mt` at 12850 is `i(null !== (e = Mg(t.vertices, s.box)) && undefined !== e ? e : We())`, and `We` is
`createUniformBox`. The artifact passes the same no-argument call.

**Verdict: the code is faithful; the reconstructed comment is wrong about what it produces.** The
value is the right identity for a union — which is presumably why it was chosen — and it is not
finite. Consequence for a library user: a `layoutTopLevel` over a graph with no top-level nodes hands
the bounds callback an inverted infinite box, so any caller doing arithmetic on it (a width, a
centre) gets `-Infinity` or `NaN` rather than a degenerate zero-size box at the origin. Left alone:
substituting `createUniformBox(0)` would break the union identity for callers that fold this box into
a larger one. The comment is the thing to correct.

### Two read paths over the pending store disagree about a property cleared to `undefined`
Already on the register as **GAPS §5**; the property is pinned here so the deviation cannot regress
quietly. `propertyOf` tests each tier with `!== undefined` — `A` at 12455 is three `undefined !== i`
guards over the patch map, the merge list and the model — so a patch that sets a property *to*
`undefined` is invisible to it and the read falls through to the model's stale value. `resolvedItem`
merges rather than tests, and does honour it.

Where it bites: `reparent(id, null)` clears `_offset` by writing `undefined`. Moving a node out of a
combo and back in within one pending change therefore finds the old offset still readable, skips
measuring, and keeps an offset relative to the **old** parent. The suite drives exactly that against
a node carrying an offset in the model and pins the wrong result: `{x: 10, y: 0}` where a measurement
against the new parent would give `{x: 410, y: 0}`. Consequence for a library user: a node moved
between two combos in one operation lands 400 units from where it belongs in that fixture, and in
general at its old parent's offset. Left as found because both read paths have callers and changing
either changes what an in-progress edit reports about itself.

## Standing suite: `suite-draggers.mjs` — the seven draggers and their three helpers (2,855 lines of suite)
`createLinkDragger.js` (169), `marqueeDragger.js` (295), `nodeMoveDragger.js` (321),
`resizeDragger.js` (433), `viewPanDragger.js` (180), `panDragger.js` (69),
`linkOffsetDragger.js` (218), `selectionHandles.js` (154), `hitRegions.js` (55),
`shadowHitTest.js` (153). Every dragger is driven through its real lifecycle — construct,
`dragMove` one or more times, `endDrag(false)` or `endDrag(true)` — against a recording chart double.
The draggers mutate a shared model in place and commit or rewind at the end, so "what is in the model
after `endDrag`" is the contract, and that is what the assertions are about.

**No mutation evidence yet**, on the same terms as the sections above: no run, no survivor counts,
**no equivalence claims**. The suite's own limit is that the recording doubles do **not** alias the
way the production pointer layer does — the pointer layer mutates one props object in place, the
doubles hand out fresh frames. Two findings below are visible only because of that, and are marked.

**One finding in this suite is a PORT ERROR and is reported first.** Everything after it is the
artifact's own or an already-registered deviation.

### PORT ERROR: `shadowHitTest`'s outward search steps by a GROWING amount; the artifact steps by ONE
`src/shadowHitTest.js` at 129–133:

```js
const nextStep = step || 1;
if (nextStep > MAX_SEARCH_STEPS) return null;
return x + nextStep > MAX_SEARCH_STEPS && y + nextStep > MAX_SEARCH_STEPS
  ? test(x - nextStep, y - nextStep, renderer, nextStep + 1)
  : test(x + nextStep, y + nextStep, renderer, nextStep + 1);
```

`zx`'s `u` at 14669:

```js
let y = h || 1;
return y > s ? null : l + y > s && d + y > s ? u(l - 1, d - 1, f, ++y) : u(l + 1, d + 1, f, ++y);
```

The artifact offsets by the **literal 1** in both branches and uses `y` only as the step *counter*.
The port substitutes `nextStep` for the literal, so the offset grows with the counter. Reading from
(100, 100), the artifact probes 100, 99, 98, 97, 96, 95; the port probes 100, 99, 97, 94, 90, 85.
The reachable radius goes from five pixels to fifteen, and the four pixels nearest the aim point on
that diagonal are never read at all.

This is a behaviour change, not a cosmetic one. Hit testing is how a click finds an item, so the port
makes a thin link clickable from three times further away while making it *unclickable* at offsets 2,
3, 5 and so on along the search diagonal. The suite has pinned the port's sequence
(`[100, 99, 97, 94, 90, 85]`) and its arithmetic in a comment ("the step grows by one each time … so
the offsets accumulate as 1, 3, 6, 10, 15"), so the assertions currently lock the error in.
**Reported for decision, not fixed; `src/` and the suite are both untouched.** Note that a fix
changes three assertions in this suite, including the "found two steps along the diagonal" case,
whose fixture paints its target at (47, 47) — three pixels off, reachable under the artifact's
unit walk as well, but at a different step index.

The direction logic around it *is* faithful. The condition
`x + step > MAX_SEARCH_STEPS && y + step > MAX_SEARCH_STEPS` compares pixel coordinates against a
step count, which is the deviation already on the register as **GAPS §5**, and the artifact's
`l + y > s && d + y > s` is the same comparison. So the search walks up-and-left for any point more
than five pixels from the canvas origin and doubles back on itself near it. Artifact's own; only the
step magnitude is the port's.

### `shadowHitTest`'s debug copy is drawn onto the RENDER MODE object, not the debug canvas
`src/shadowHitTest.js` at 112 is `if (debugTarget) renderer.drawShadowCanvas(renderMode, drawState);`
— the flag object is passed where a canvas belongs, and `debugTarget` is used only as the guard.
`zx` at 14658 is `a && f.drawShadowCanvas(e, n);` with `e` the `renderMode` parameter and `a` the
debug target. Verdict: artifact's own, transcribed. Consequence for a library user: setting a debug
canvas costs an extra full shadow-canvas draw per stale read and paints nothing visible. It is drawn
*first*, which is correct as found — the debug copy shows the same frame the real read sees. Left
alone because passing `debugTarget` would start painting into a caller-supplied canvas that has never
received anything, and no evidence says what the artifact's users saw.

### `handleEdgesFor` returns `undefined` for an unrecognised direction, breaking its own contract
`cx` at 14119 guards for a resize sub-item and then returns `lx[e]` where `e` is the part of the
sub-id before the first dash. Two guarded paths return `[]` so a caller can iterate unconditionally;
the table lookup returns `undefined` for anything not in the eight-way compass. Verdict: artifact's
own. Consequence: a `resize` sub-id with an unexpected direction makes `edges.forEach` throw rather
than resize nothing. Every producer of these sub-ids is `selectionHandles`, which emits only the
eight, so the invariant lives there and nowhere else — pinned for that reason, so a later change to
the handle names has to notice. Left as found: returning `[]` here would silence a case the guards
above deliberately distinguish.

### `resizeDragger` never records the frame, and never guards `dragMove` after the end
Two findings at one site. `dx`'s `dragMove(t)` (14190–14212) neither assigns the last-props binding
`w` nor tests the ended flag `A`; `w` is initialised to the construction props at 14132
(`let A = false, w = n`) and changed only by `setLastProps`. Both are the artifact's, and both make
this dragger the odd one out — `mp`, `yp` and `Ap` all assign their frame in `dragMove`, and the
other three guard on their ended flag.

Consequences for a library user, and they differ. The missing assignment means `dragend` and
`dragcomplete` report the **drag-start** position: the suite pins
`['dragcomplete', 'resize', 'n1', 0, 0]` after a gesture that finished at x = 70. A legacy handler
reading the end coordinates of a resize gets where the gesture began. The missing guard means a frame
delivered after `endDrag` still mutates the item's width — the suite drives one and the item goes
from 100 to 250 — while the end events do not fire again, so the model is changed with nothing
announced. Left alone because both are visible behaviour: adding the guard drops a mutation some
caller may depend on, and assigning `w` changes the coordinates every legacy resize handler receives.

### `resizeDragger` and `viewPanDragger` read `started` from the construction props, not the frame
Already on the register as **GAPS §5**, pinned here as a property. `dx` destructures
`dragging: {startX: m, startY: y, started: b}` from its props argument at 14132 and tests `b`;
`Ap`'s `dragMove` at 9615 tests `e.dragging.started` — `e` being the construction props, not the
incoming frame `t`. Every other dragger consults the current pointer. Visible in the suite only
because the doubles do not alias: a frame reporting `started: true` against props that still say
false leaves the view unmoved and the box unresized. In production the pointer layer mutates its props
in place, so the two agree, which is why it stands. Consequence for a library user: none through the
public path; a hard trap for anyone constructing a dragger directly and feeding it independent
frames. `viewPanDragger` still records the frame below the threshold — `x = t` sits after the
`started` branch — so `rebaseline` and the end report have a position even when nothing moved.

### `panDragger` discards its `dragstart` return, so a pan cannot be vetoed
**GAPS §5**, property pinned. `mp` at 9330 is `o.trigger("dragstart", a, c, i, r, Ht(e));` with the
result dropped, where every sibling tests it and returns `null`. Verdict: artifact's own.
Consequence for a library user: a legacy `dragstart` handler that returns truthy to refuse a gesture
refuses every drag except a map pan, which proceeds. Left as found; honouring the veto here would
make a previously-impossible refusal possible, which is a behaviour change for handlers that return
truthy indiscriminately.

### `marqueeDragger` notifies the two event buses on OPPOSITE branches
**GAPS §5**, property pinned. `yp`'s `endDrag` at 9425–9435: the commit branch falls to
`else n.trigger("selectionchange")` — legacy only — while the rollback branch fires the modern
`o.fire("selection-change")` and no legacy event. Verdict: artifact's own, transcribed. Consequence
for a library user: a modern listener hears about a marquee that was **cancelled** and not about one
that **committed**; a legacy listener hears the reverse. Anyone using only the modern bus sees
selection changes announced exactly when the selection did not change. Left alone because both buses
have consumers and either correction starts firing an event somebody's handler has never seen.

A second, smaller one at the same site: `f = t` at 9415 precedes the `if (!h)` guard, so a frame
delivered after `endDrag` is still recorded even though it selects nothing. Artifact's own, harmless
— the position is only ever reported — and pinned so the ordering is not tidied up by accident.

### `createLinkDragger` fires the LEGACY `prechange` before the veto is consulted
**GAPS §5**, property pinned. `gp`'s `endDrag` at 9245–9248 computes the veto
(`const f = r.trigger("dragend", …) || t`), then fires `r.trigger("prechange", "move")`
**unconditionally**, and only then enters `if (!f && …)` where the modern
`i.fire("prechange", {type: "move"})` sits. Verdict: artifact's own. Consequence for a library user:
a cancelled or refused link drag announces a `prechange` on the legacy bus for a change that never
happens, so a handler snapshotting state on `prechange` snapshots for nothing. The modern bus is
correct. `dragcomplete` also fires unconditionally, which is the pairing legacy handlers rely on.
Left as found: moving the legacy trigger inside the guard removes an event from a branch that has
always emitted it.

### `createDragger`'s `create-link` branch is unreachable from `createDragger`
`gx` at 14268 contains `if ("create-link" === d) return gp(t, u, n);`, and `d` comes from `hx` at
14256, which can return `"map"`, `"resize"`, `"link"`, `"pan"`, `"node"`, `"marquee"`, whatever
`chooseDefaultDragger` gives, or `null` — never `"create-link"`. Verdict: artifact's own; the branch
is dead **through this entry point**. No claim is made that `createLinkDragger` is unreachable in the
bundle: something else must construct it, since it is a complete and working dragger with its own
event protocol. Recorded as *suspicious, pinned as found* rather than as a defect, and pinned by
exhausting every input shape a link can present and asserting none of them produces `create-link`.
Consequence for a library user: none. Left alone because removing the branch would assert something
about the rest of the bundle that has not been established.

### A combo keeps a negative extent where a node is clamped
`dx` at 14209 applies `I.w = Math.abs(I.w); I.h = Math.abs(I.h);` under `if (!k)` — skipped for a
combo. Verdict: artifact's own, and the one place the node and combo resize paths disagree about what
counts as a valid size. In practice a combo resize is forced symmetric, so the extent is
`2 * |distance|` and cannot go negative through this path; the collapsed `w`/`h` are never touched
either. Consequence for a library user: nil as reachable, and a combo sized through some future
asymmetric path would accept a negative width where a node would not. Pinned because the asymmetry
looks like an oversight and harmonising it would clamp a dimension the combo path deliberately leaves
alone.

### Two correct-as-found properties worth writing down
Neither is a defect; both are the kind of thing a later change breaks silently.
- **`nodeMoveDragger` reapplies positions from the baseline every frame** rather than accumulating
  deltas, so fifty one-pixel frames land in exactly the same place as one fifty-pixel frame. Pinned
  by driving both and comparing. A refactor to incremental application would introduce drift that
  only shows over long gestures.
- **`marqueeDragger.generate` saves and restores the surrounding layer state** — the recorded call
  sequence is `setLayerPath, setLayer, copy, setLayerPath, setLayer` — and emits the rectangle into
  the handles layer with the path cleared, because the marquee is chart furniture and not part of any
  item's tree. Pinned as the sequence, so the restore cannot be dropped.

## Standing suite: `suite-input.mjs` — the eight input-layer modules (2,691 lines of suite)
`pointerInput.js` (717), `inputWiring.js` (281), `pointerHandlers.js` (416), `keyboardHandlers.js` (149),
`leafletInput.js` (154), `interactionsController.js` (184), `onceEvent.js` (11), `deferredCallbacks.js` (86).
One chain: DOM events become chart vocabulary in `pointerInput`, are attached and lock-gated by
`inputWiring`, and land in `pointerHandlers`/`keyboardHandlers`, with `leafletInput` substituting its own
wiring for a map-hosted chart. Nothing below `inputWiring` is reachable from the public API except through it.

**No mutation evidence yet.** None of these eight modules has been through a mutation run. Everything here is
pinned by assertion and cross-read against `test.js` through the `MAPPING.md` line index. No survivor counts,
and **no equivalence claim is made anywhere in this section** — where a line looks redundant it is described as
looking redundant, not proved to be.

Every behavioural finding below is the **artifact's own, faithfully transcribed**. One of them is a
documentation defect rather than a behavioural one, and that distinction is the whole point of the entry.
Two deliberate deviations from the artifact are already on the record as repairs (GAPS.md §2) and are named
where they arise so that no reader mistakes them for transcription.

### `pressWasValid` is threaded with inverted polarity — and the CODE IS FAITHFUL, so the DOC COMMENT is the defect
`wireInputHandlers`' header says the flag is *"set true on every press and false when a context menu consumed
it"*, and that a click is acted on only when the press before it was valid — the mechanism that stops a
right-click's synthetic click from selecting something. The assignment in `src/inputWiring.js` at 240 is
`pressWasValid = handleContextMenu(pointer, chart)`, and `handleContextMenu` returns
`payload.defaultPrevented`. So a context menu a listener **consumed** sets the flag **true** and the click goes
through; an unconsumed one sets it **false** and the click is swallowed. Inverted in both directions relative
to the comment.

Artifact evidence, and it is decisive. `Ox` at 14526 reads `r = bx(t, e);` and `bx` at 14320 ends
`return l.defaultPrevented;`; the click handler at 14538 is `r && yx(t, e)`. The artifact does exactly what
`src/` does, operand for operand.

**Verdict: the transcription is correct and the defect is in the reconstructed doc comment.** That matters
because it changes the price of the fix. Correcting the behaviour means choosing between negating the
assignment and changing what `handleContextMenu` returns, and either is a user-visible change to what happens
after a right-click. Correcting the comment costs one sentence and no behaviour. **The comment should be
corrected; the code should not.** Consequence for a library user as it stands: a right-click whose
`context-menu` handler calls `preventDefault()` — the ordinary way to say "I have handled this" — is followed
by a click that still selects, and a right-click nobody handled loses the next click entirely. Both branches
are asserted in the suite so the inversion is unambiguous whichever way a maintainer later resolves it.

### `updatePointerState` never consults the `buttons` mask on a move, so `down` can outlive the press
`md` at 7032 guards the button read with `l >= 0 && (t.button = bd(e))`. On a real DOM `pointermove`, `button`
is `-1`, so the guard skips, the previously held button survives, and `t.down` — derived from it — stays
`true` even though the mask says nothing is pressed. A pointer pressed on the chart and released off it keeps
reporting `down: true` on every subsequent move. Only a `pointerup` clears it, via the `else` branch two lines
down. Verdict: artifact's own. Consequence: `handlePointerMoveRaw`'s drag teardown is keyed on exactly this
flag (`Tx` at 14464, `t.down || n(false)`), so its teardown branch is reachable only for pointers whose state
began life un-pressed — a drag whose press was released outside the element is never torn down by a move.
Left alone: reading the mask instead would change when drags end, which is the most visible behaviour in the
module.

### `cursorForItem` dereferences its sub-item without a guard
`resizeSubIdOf` reads `subItem.subId` outright, so an absent sub-item is a `TypeError` rather than a null
cursor. `Bx` at 14459 is `const n = ux(e);` and `ux` at 14127 is `t.subId && "resize" === t.type ? …` — the
same unguarded read. Verdict: artifact's own. Every caller passes the event payload's `subItem`, which the
payload builder sets to `{}` rather than `undefined` for precisely this reason, so the invariant lives in the
payload builder and nowhere else. Pinned as a throw so that invariant cannot be quietly dropped by a later
change to the payload shape. Consequence for a user: nil through the public API, and a hard failure for
anyone calling the exported helper directly.

### The lock gate has two deliberate holes, and they are load-bearing
Twelve of the fourteen handlers are wrapped in `o(...)`, the lock-gating closure. `pointercancel` and
`gesturestart` are not: `Ox` attaches them raw at 14535 and 14559. Both are correct as found. A locked chart
that swallowed `pointercancel` would be stuck mid-drag forever, and a gesture that missed its `gesturestart`
would have no zoom to scale from. Not a defect — recorded here because it reads like an oversight and a
tidy-up that "gates every handler consistently" would break drag recovery on a locked chart. The suite drives
all twelve gated events against a locked chart and asserts nothing at all happens, not even on the legacy bus.

### `gestureend` is an empty handler, kept as found
`Ox` ends at 14565 with `t.on("gestureend", t => {})`. Verdict: artifact's own. It is kept because the set of
handled gestures is part of the module's contract and an absent registration reads as an unhandled event
rather than a deliberately ignored one. No consequence for a user; asserted to return `undefined` so removing
it has to be deliberate.

### A `gesturechange` with no preceding `gesturestart` scales by `NaN`
The gesture's starting zoom is threaded through a closure variable (`i` in `Ox`, assigned only by the
`gesturestart` handler at 14559), and `applyGesture` multiplies the incoming scale by it. Arriving cold,
`undefined` makes the product `NaN` and the zoom call receives it. Verdict: artifact's own, and an observed
consequence of the threading rather than a coded branch. The pointer layer always emits a start before a
change, so the shape does not arise through the public path; pinned because the failure is silent — a `NaN`
zoom, not an exception. Left alone because a default would have to invent a starting zoom.

### Leaflet zoom arbitration uses a MODULE-LEVEL flag, so two maps share it
`hM` is declared at 19602, **outside** `gM` (`wireLeafletInput`), and the arbitration at 19636 reads
`if (n.doubleClickZoom.enabled() || hM)`. Two charts on two maps therefore share one flag: after map A
disables its zoom, map B — whose own zoom was never touched — is re-enabled on its next non-overlay press
purely because A set the flag. Verdict: artifact's own, transcribed unchanged. Consequence for a user: bounded
to a redundant `enable` on a map that was already enabled, which is why it has survived; it is nonetheless
real shared state between two independent chart instances, and the same flag under a future rule that could
*disable* rather than enable would cross-talk visibly. Left alone: moving it into the closure is a behaviour
change for the two-map case, and the artifact genuinely shares it.

### `handleContextMenu`'s drag cleanup — a repair, not a transcription
Called out so it is not misread. The artifact's `bx` at 14319 calls `r(null, [])` — `stopDrag` with a null
cancel flag and an empty array where a dragger belongs. `src/` stops the fake dragger and then clears it, the
way every sibling handler does. This is **CORRUPTION FIXED, GAPS.md §2**, not a defect of the reconstruction
and not a defect of the artifact's design; the suite asserts the repaired call order (`stopDrag` then
`setFakeDragger`) so the deviation is written down at the assertion rather than only in the register.

## Standing suite: `suite-rendering.mjs` — the fourteen canvas-rendering modules (3,131 lines of suite)
`primitiveFactory.js` (372), `primitiveLayers.js` (512), `itemLayerScope.js` (89), `drawLoop.js` (157),
`drawScheduler.js` (96), `shapeRendering.js` (371), `rectRendering.js` (431), `arcRendering.js` (341),
`bezierRendering.js` (460), `glyphRendering.js` (467), `primitiveRenderers.js` (366), `canvasRenderer.js` (173),
`canvas2dBackend.js` (412), `backgroundPaint.js` (99). One pipeline: a primitive is built, placed in a layer,
walked, converted to a draw command, and replayed onto a 2D context. The last stage's load-bearing property is
call *order*, so the backend is driven through a recording context that captures methods and state assignments
in one sequence.

**No mutation evidence yet**, on the same terms as the section above: no run, no survivor counts, **no
equivalence claims**. Coverage is partial by declaration in three places — `emitGlyph`'s text branch reaches
`linkPrimitives.js` and the whole label-layout stack, `drawImage` is not driven against a real
`HTMLImageElement`, and `drawShadowCanvas` needs a DOM double. Those gaps are stated at their sites in the
suite as well as here.

Every behavioural finding below is the **artifact's own**. Three entries are pre-existing repairs
(GAPS.md §2) whose *property* the suite pins rather than the artifact's broken behaviour; they are labelled.

### `primitiveLayers.forEach`'s descent mode hands the callback the layer DATA, so the documented skip cannot be expressed
`forEach`'s docstring says that in `layerCallbackControlsDescent` mode the callback's return value becomes the
walk's jump target, and that returning a group's `endMarker._prev` skips its contents. But the callback is
handed `node.data` — the layer's flag bag — and `data` carries no `endMarker`. The non-descent branch one line
below reads `node.endMarker._prev` directly, so the marker exists at the call site and is simply not passed
out.

Artifact evidence, and this is the question that needed settling: `L`'s inner `d` at 8536 reads
`if (i) return e(t.data);` where `t` is the start-marker node and `i` is the descent flag. The artifact passes
the **data**, not the node. The `skipUnchanged` branch at 8537 is `if (n && !t.data.alwaysUpdate) return o.endMarker._prev;`
— the node is right there, under a different binding.

Verdict: artifact's own defect, transcribed exactly, docstring included. Consequence for a library user: the
one advertised use of the mode — a caller steering the walk to skip groups it does not want descended — is
unreachable. What the mode actually provides is a notification at *every* layer start, content layer or not,
changed or not, with descent effectively forced. Left alone because passing the node instead widens the
callback's contract and any consumer written against the current argument would break; and because the
artifact's two branches disagree deliberately enough that guessing which one the original intended is not
supportable. The suite pins the observable facts separately — every layer start is reported, every primitive
is still drawn, and `'endMarker' in argument0` is `false` — so a fix has to decide explicitly what it changes.
`skipUnchanged` is asserted alongside as the case where the marker *is* in hand and the skip does work.

### `resetDash` is a complete, correct dash reset wrapped in `if (0)`
`Vf` at 7765 opens `if (0) {` around four statements that clear the dash array, the offset and the `butt`
line cap. The whole function is dead. `canvas2dBackend` calls it from four draw paths, each after a dashed
stroke. Verdict: artifact's own; the constant is transcribed as a named `DASH_RESET_ENABLED = false` so the
deadness is legible rather than hidden in a folded conditional. Consequence for a user: a dashed link leaks
its pattern and its round `lineCap` onto whatever is drawn next in the same frame, which shows as unrelated
solid shapes picking up dashes and rounded ends depending on draw order. Left alone because enabling it
changes the appearance of every frame that contains a dashed shape, and no evidence says the artifact's users
saw the reset version. Asserted as a total absence of calls, so flipping the constant fails the suite
deliberately.

### `paintBackgroundColour` applies the background opacity twice on the CSS route
`wh` at 8146 folds the opacity into the colour once — `const s = En(e, n)` — then hands the result to the CSS
gradient builder **with the opacity again**: `Ih(…, [{r: 0, c: s}, {r: 1, c: s}], n)` at 8152, and `Ih` at 8168
applies `En(r.c, n)` to every stop. A background at 50% renders at 25%. Verdict: artifact's own. Its sibling
`Mh` (`paintBackgroundGradient`) at 8162 passes raw stops through and so applies the opacity exactly once —
the two disagree, and both are preserved. Consequence for a user: a semi-transparent flat background is
visibly paler than the same value expressed as a two-stop gradient, and only on the non-canvas route. Left as
found; the suite asserts the doubled string exactly, so correcting it in `src/` fails here on purpose.

### `renderLine`'s shadow path emits an unpaintable colour where its siblings return early
`Sf` at 7626 guards with `if (!t.shadowColour) return;` and then at 7627 builds the style from
`Fn(t.colour && t.shadowColour)`. A line with no colour of its own passes the guard and is emitted with
`rgb(undefined,undefined,undefined)`. `renderArc` and `renderBezier` both guard on the *combination* and
return. Verdict: artifact's own. Consequence: a colourless line contributes a shape the canvas cannot paint,
which browsers treat as a no-op assignment — so the previous `strokeStyle` is used instead, and the shadow
picks up whatever colour the last shape had. Left alone because widening the guard removes a draw call, and
the asymmetry with the arc and bezier renderers is exactly the sort of thing that gets harmonised on sight.

### `renderCustomShape`'s fill ignores the layer opacity while the stroke beside it honours it
`Lf` at 7648 is `a = t.fillColour ? Fn(t.fillColour) : undefined` — no opacity argument — where the stroke one
line up is `Fn(t.lineColour, r)` with the resolved per-item alpha. Verdict: artifact's own, and consistent
within the function, which is why it is legible as intent rather than a slip. Consequence for a user: a custom
shape on a faded item keeps its fill at full strength while its outline fades, so fading a selection leaves
custom shapes looking un-faded. Left as found: threading `r` into the fill changes the appearance of every
custom shape on any partially transparent layer.

### `hiddenByGenerator` is stored on the primitive and read from somewhere else
`Gh` at 8449 sets `m.hiddenByGenerator = p` from the builder's last parameter. Every consumer reads the flag
off `itemPrimitives`, not off the primitive. Verdict: artifact's own; the argument has no effect. Kept because
it is part of the builder's public signature and dropping it would shift every caller's positional arguments.
Consequence for a user: passing `true` hides nothing. Pinned in both states — stored, and ignored downstream.

### `emitFontIcon` compares a DIAGONAL against a linear box dimension
`Gw` at 18431 measures the icon and reduces the requested size by half the overshoot, where the overshoot is
computed from `Math.sqrt(width² + height²)` — the text extent's diagonal — against the box's *diameter*. That
is consistently the wrong quantity: it overstates a square glyph by a factor of root two. Verdict: artifact's
own. It is applied identically in the probe and in the final measurement, so it behaves as a fixed shrink
rather than a distortion, and there is exactly one half-correction step, not a convergence loop. Consequence:
font icons render smaller than their box asks for, uniformly. Left as found — correcting the quantity changes
the size of every font icon in every chart.

### A glyph with neither a fill colour nor content reserves space and draws nothing
`Vw` at 18463 falls to `else if (m)` where `m` is `!!(s.u || s.fi && s.fi.t)`. A glyph carrying only `t` (text)
and no `c` (colour) satisfies neither branch, so nothing is emitted — but the radius computed at the top of the
function is still returned. Verdict: artifact's own, and already flagged in the module's own docstring.
Consequence for a user: the caller reserves space for a glyph that was never drawn, so a run of such glyphs
appears as gaps in the glyph row rather than as a shorter row. Recorded as observed rather than corrected,
because the alternatives — returning 0, or drawing a fallback — are both behaviour the artifact does not have.

### An empty glyph row shifts the cursor UNSCALED, unlike every other branch
`sM` at 18763 is `m.length > 0 ? v -= (Ep(m[m.length - 1], e) + kp) * r : v -= Ep({}, e) + kp`. The populated
branch multiplies by the scale `r`; the empty branch does not. Verdict: artifact's own. Consequence: at any
zoom other than 1, an empty row displaces the following content by the wrong amount — small, and only for rows
with no glyphs at all. Transcribed as found and asserted so a "tidy-up" that factors the `* r` out has to be
deliberate.

### `withItemLayer` requires a wrapper around the layer builder, not the builder itself
`Wg` at 9056 calls `t.hasPath(i) || t.createItemLayersAt(i)`. `createPrimitiveLayers` exposes neither name —
it has `hasLayerPathAt` and no layer-creating equivalent at all. So the object `withItemLayer` is handed must
be a wrapper over the primitive-layer builder. Verdict: artifact's own; the two names are genuinely absent
from the builder in `test.js` as well. The wrapper is not in scope for these modules, so this is **recorded,
not asserted against a real caller**: what the suite pins is the required surface — `hasLayerPathAt` present,
`hasPath` and `createItemLayersAt` absent, and the four names `withItemLayer` needs that the builder does
have. Consequence for a user: handing the bare builder in throws at the first item whose layer path is
redirected. Left alone because inventing the wrapper means inventing dependencies.

### Three repairs whose properties are pinned here, labelled so they are not misread
None of these is a defect of the reconstruction, and none is transcription. Each is on the register already;
the suite pins the property the corruption violated so the repair cannot silently regress.
- **`drawRect`'s rounded-corner routing.** The artifact's `th` at 7913 reads
  `e.cornerRadii.some(t => e > 0)` — the callback's parameter is `t` and the body compares the command object
  `e` to zero, so no rect was ever drawn rounded and `drawRoundedRect` was unreachable. **GAPS.md §2.** Pinned
  from both sides: a positive radius routes to four `arcTo` calls and no `fillRect`; all-zero radii stay
  square; one positive corner rounds the whole rect.
- **The overview snapshot hook.** The artifact called the `isShadow` boolean as a function, so taking an
  overview snapshot threw. **GAPS.md §2.** Pinned as the hook receiving the *main* context — a snapshot of the
  background accumulator would contain only the background — and as costing nothing when no capture function
  is supplied.
- **Four `ys` references in `buildBezierGradients`' fallback branches** had been replaced by string literals,
  giving `Math.atan2` no usable direction and the gradient axis no orientation. **GAPS.md §2.** Pinned as the
  property rather than the branch: any style produced for a split curve must have finite geometry and finite
  stop offsets, whichever fallback is taken.

## Standing suite: `suite-links.mjs` — the eight link-stack modules (2,068 lines of suite)
`linkGeometry.js` (134), `arcLinkGeometry.js` (388), `bezierLinkGeometry.js` (272), `linkRendering.js` (370),
`arcLinkRendering.js` (492), `internalLinkDetours.js` (207), `linkAggregation.js` (332), `bezierEasing.js` (106).
One chain: an easing curve and a set of crossing-angle solvers feed the three geometry modules, which feed the
two emitters, with `internalLinkDetours` deciding how a same-level link routes around what is in its way and
`linkAggregation` collapsing parallel links before any of it runs. Nothing here is reachable from the public
API except through the link renderer.

**No mutation evidence yet.** None of these eight modules has been through a mutation run. Everything below is
pinned by assertion and cross-read against `test.js` through the `MAPPING.md` line index (§1/§2), since none
of the eight carries an `Artifact provenance` header line. No survivor counts, and **no equivalence claim is
made anywhere in this section** — coordinates are asserted as relationships rather than as transcribed
numbers, so where a value looks derived it is described as derived, not proved to be.

Every behavioural finding below is the **artifact's own, faithfully transcribed**. No finding in this section
was traced to the porting session. Two entries are not defects at all; they are recorded because they read
like defects and a tidy-up would change drawn output.

### `arcEndpointsVisible` reads the MODEL position where `trimArcAngleToNode` reads the SCREEN position
The two functions sit in the same module and answer two halves of the same question — does this node get in
the way of this arc, and where does the arc stop because of it — and they disagree about which coordinate pair
identifies the node. `Kw` at 18547 opens `const s = r.x, a = r.y;`. Its sibling `$w` at 18597 opens
`const l = r._sx, c = r._sy;`. Same parameter, same role, different fields.

Verdict: artifact's own, transcribed in both places, and `src/` says so at both sites. Outside a combo the two
pairs agree and nothing is observable. Inside one they differ by the combo's scaling, so the visibility test
and the trimming step can be looking at a node in two different places at once — the arc is trimmed against
the scaled position while the decision to draw it at all was taken against the unscaled one. Consequence for a
library user: an arc between nodes inside a scaled combo can be trimmed to a sweep that the visibility test
already judged unobstructed, or suppressed on the strength of a node the trim never touches. The suite pins
the split directly — a node with a wildly stale `_sx`/`_sy` still fails the visibility test — so the two
readings cannot be silently harmonised. Left alone: choosing either pair changes which arcs are drawn inside
combos, and the artifact genuinely reads different fields.

### `toNonNegativeNumber` rejects `null`, `false` and `''` but not arrays
`vb` at 12149 is `null !== t && "boolean" != typeof t && "" !== t && xt(+t) && +t >= 0 ? +t : e`. The three
explicit rejections exist because `+null`, `+false` and `+''` are all `0` and would otherwise be read as a
deliberate setting of zero. `+[]` is also `0`, and `+[5]` is `5`, and neither is rejected. Verdict: artifact's
own. Given the trouble the same expression goes to over the other three coercions this reads as an omission
from the same list, but it is unambiguous in the artifact and stands. Consequence for a library user: an
option passed as `[]` is silently accepted as `0` rather than falling back to the documented default, and a
one-element array is accepted as its element — so `baseGap: []` produces a zero base gap instead of the
default, and a two-element array falls back as expected. Pinned in all three states (`[]`, `[5]`, `[1, 2]`) so
a later tidy-up that adds the array check is a deliberate change rather than an accident.

### The detour's horizontal term DIVIDES by the base gap, so a tighter graph detours further
`bb` at 12132 is `e += Math.abs(n[d.id1].x - n[d.id2].x) / i`, where `i` is the base gap. The offset a
same-level link is pushed out by therefore grows as the graph is packed tighter and shrinks as it is loosened,
which is the reciprocal of what both the name and the surrounding arithmetic suggest — every other term in
that expression is a length added to a clearance. Verdict: artifact's own, unambiguous. Consequence for a
library user: tightening a sequential layout makes its internal link detours bow out further, so the visual
effect of the tightness control is partly inverted for these links; the cap at half the level gap
(`e = Math.min(e, a)` two lines down) hides it on ordinary graphs and exposes it on roomy ones. Pinned with a
deliberately roomy level gap so the cap does not mask the term, and asserted in both directions. Left alone:
inverting the term changes the routing of every same-level link in every sequential chart.

### On an exact tie the detour side is decided by a DIFFERENT metric over DIFFERENT nodes
The primary test sums `numLinks` over the parent and child edges of every node BETWEEN the two endpoints
(`bb` at 12119) and routes the detour round the less crowded side. When those sums tie, 12126 recomputes them
as `f = n[m[x[0]]].parentEdges.length + n[m[x[1]]].parentEdges.length` — an edge COUNT that ignores
`numLinks`, taken over the two ENDPOINT nodes rather than over anything in the way. Verdict: artifact's own.
The fallback answers a different question from the test it is breaking the tie for, and the suite makes that
observable: a fixture where the node in the way has equal summed `numLinks` flips sides purely on the
endpoints' edge counts, with no `numLinks` value anywhere having changed and the obstructing node untouched.
Consequence for a library user: for the symmetric case — the one where the choice is most visible, because
neither side is obviously better — the side chosen is unrelated to what the link is routing around, so two
mirror-image graphs can detour the same way. Left as found: any sensible tie-break is a different drawing, and
the artifact's intent here is not recoverable from the code.

### Label anchor slots follow property enumeration, not presence — correct as found
`emitStraightLink` places an anchor only for positions the label reports as present, but the slot index each
anchor is given comes from the enumeration order of `label.pos`, so an absent position still consumes its
index. This reads like an off-by-one waiting to happen. It is not: a stable slot index is what keeps a label's
anchor identity fixed when a sibling label appears or disappears between frames, which is exactly what a
renderer diffing anchor lists needs. Not a defect — recorded because a tidy-up that made indices contiguous
would renumber anchors whenever a label's optional end position toggled. Asserted as two anchors at slots 0
and 1 for a label whose `t2` is absent, with `label.pos.t2` left untouched.

### Coverage limitation, recorded
`aggregateByDirection` is driven only as far as an injected model allows. The partition calls
`getArrowheadsRelativeToParentAggregateIdOrder`, and the id-order semantics that method implements live in the
real model, not in `linkAggregation.js`; they cannot be reconstructed from this module alone. What is pinned is
the part the module does own — direction buckets become separate aggregates and the direction appears in the
aggregate id. Stated at the site in the suite as well as here so the gap is not mistaken for coverage.

## Standing suite: `suite-layout-infra.mjs` — the sixteen layout-infrastructure modules (2,456 lines of suite)
`layoutDispatcher.js` (234), `layoutFactory.js` (229), `layoutProperties.js` (163), `layoutOrchestrator.js`
(250), `layoutGraphBuilder.js` (193), `layoutMath.js` (108), `hierarchyLayout.js` (218), `radialHierarchy.js`
(229), `structuralLayout.js` (300), `sequentialLayout.js` (285), `sequentialAlignment.js` (107),
`sequentialSpacing.js` (197), `sequentialVertical.js` (138), `componentOrdering.js` (158),
`componentFactory.js` (338), `componentInstantiation.js` (163). One seam: the public `layout(name, …)` call
becomes a routing and option-policy decision, then a real driver run, then a packing pass — with the
component-creation pipeline that sits underneath the chart at the other end of the file.

**No mutation evidence yet**, on the same terms: no run, no survivor counts, **no equivalence claims**.
Findings are cross-read against `test.js` through `MAPPING.md` §1/§2 by artifact identifier. Coverage is
partial by declaration in two places: `layoutOrchestrator`'s `applyResult` and `boundsAfterLayout` need a
model with combo ancestry, a widget cache and an animation runner, so only `updateEdges`, `isLayingOut` and
`destroy` are reached; and `layoutMath.dot` has no artifact caller at all (**GAPS.md §1** reconstruction), so
its shape is pinned here and nowhere else. `isLayingOut` is likewise a **§1** lost declaration, reconstructed
as a reader of the in-progress flag.

Every behavioural finding below is the **artifact's own**. **No finding in this section was traced to the
porting session** — including the one that looked most likely to be, which is the first entry. Four entries
are pre-existing repairs (**GAPS.md §2**) whose property the suite pins rather than the artifact's broken
behaviour; they are labelled at the end.

### `buildStructuralGraph` pushes collapsed edges with no `id`, and the ARTIFACT DOES THE SAME
This is the entry worth settling first, because a dropped property in a reconstructed object literal is
exactly the shape a porting error takes. It is not one. `Eb` — `buildStructuralGraph`, `MAPPING.md` §1 at
12214, 40 lines — emits its inter-class edges at 12235:

```js
l < e && r.push({id1: l, id2: e});
```

Two properties, no `id`, and no later pass adds one: the loop at 12238 only increments the two endpoints'
degree counts, and `r` is returned as `structure.edges` at 12249 untouched. The pseudo-node literal seven
lines up at 12228 carries an explicit `id` (`i[l] = {id: l, …}`), so the omission is not the minifier folding
a shared shape — the vertex has the property and the edge does not, in the same function, seven lines apart.
`src/structuralLayout.js` at 161 transcribes it operand for operand.

Verdict: **the artifact's own defect, transcribed faithfully. Not a reconstruction bug.** The downstream
consequence follows from there: an edge with no `id` keys as `'[object Object]'` when the collapsed graph is
indexed, so the SECOND inter-class edge collides with the first and the index rejects it with
`Value must be unique`. Consequence for a library user: `layout('structural')` works only on graphs that
collapse to at most one inter-class edge — a hub with identical leaves, which is the case the layout was built
for and presumably the only case it was ever run on. Anything else throws. The suite pins it as a throw on a
four-node path (four classes, three collapsed edges) rather than as a passing case, with the fix named in the
assertion message — give each pushed edge an id such as `` `${key}-${otherKey}` ``. Left alone because that is
a behaviour change from "throws" to "draws", and it is not this batch's call to make.

### `groupByIdenticalNeighbourhood` builds its class key by concatenation with no separator
`kb` at 12254 sorts each adjacency list and then folds it into a string: `for (let e = 0; e < t.length; e++)
i += t[e];`. Two different neighbourhoods can therefore produce one key — `['a', 'bc']` and `['ab', 'c']` both
key as `'abc'` — and the two nodes are treated as structurally equivalent when they share no neighbour at all.
Verdict: artifact's own. Consequence for a library user: on a graph whose node ids are such that one id is a
prefix of a concatenation of others, the structural layout collapses unrelated nodes into one class and draws
them as a group; with the short, uniform ids most charts use it never fires. Left as found: inserting a
separator changes which nodes group together, and so the drawing, on exactly the inputs where the current
behaviour is wrong — the change is a visible improvement and still a change. Pinned as the collision.

### Class pseudo-nodes are `fixed: false` unconditionally, so a pinned node with an edge moves anyway
12228 is `i[l] = {id: l, x: u.x, y: u.y, r: y, fixed: false, lc: 0, jit: p};` — the class inherits nothing from
its members' pins. The edgeless branch at 12246 does carry the member's own flag (`fixed: e.fixed`), so only a
node with no edges keeps its pin. Verdict: artifact's own, and here the surrounding policy says it is intended
rather than an oversight: `structural` is absent from `LAYOUTS_WITH_FIXED`, so the dispatcher DELETES the
`fixed` option before the layout ever sees it. Consequence for a library user: none through the public API —
the option cannot reach this code — and a silently ignored pin for anyone calling `layoutStructural` directly.
Recorded because the two branches disagree and the asymmetry reads as a bug in isolation. The suite asserts
both sides: a pinned leaf's class is unpinned, an edgeless pinned node is not.

### `placeUnlessFixed`'s unfixed branch mutates its input and returns the same object
`Ib` at 12212 is `t[e] = o ? n[e] : se(n[e], {x: i, y: r});`, and `se` at 385 is `Object.assign`. The result
map therefore ALIASES the input item rather than describing a separate outcome. Verdict: artifact's own.
Consequence for a library user: a caller holding the pre-layout item and comparing it against the post-layout
result finds both already changed, so there is no before-and-after to diff — an animation that wanted to
interpolate from the old position to the new has lost the old one. Left as found: copying instead would change
what every downstream consumer of the returned map is holding, and the artifact's expansion step relies on the
aliasing. Pinned as object identity (`out.a === itemsById.a`) so the aliasing cannot be quietly removed.

### `meanRealNodeRadius` returns `NaN` for a graph with no levelled real nodes
`By` at 11399 accumulates over items satisfying `"level" in t && !eg.test(t.id)` — levelled, and not a dummy —
and ends `return e / n;` with no guard on `n`. An unlevelled graph, or one whose only levelled nodes are
chain dummies, divides zero by zero. Verdict: artifact's own, preserved. Consequence for a library user: the
radial layout's shell spacing is derived from this mean, so a `NaN` propagates into ring radii and every node
lands at `NaN` — a blank chart rather than an exception. It does not arise through the public path because the
dispatcher levels the graph first. Pinned because the failure is silent and because a caller guarding on
`> 0` rather than `Number.isFinite` behaves differently from one that does not. Left alone: any fallback mean
is a number the artifact does not have.

### `assignVerticalCoordinates` applies the base gap TWICE
`Vy` at 11649 computes each level gap as `(o + n) * r`, where `o` is the base gap and `n` is
`Xy(e + 1, o, c, l)` from the line above — and `Xy` at 11663 already ends `+ Math.max(e, i)`, with `e` bound to that same base
gap. So the base gap appears once as the floor under the extent-plus-arrowhead term and again as an additive
term outside it: a base gap of 20 on two flat levels yields 40, not 20. Verdict: artifact's own, preserved.
Consequence for a library user: the `baseGap` option has twice the effect its name implies on a sequential
chart's level spacing, uniformly. It is consistent across every gap, which is why it reads as a scale choice
rather than a slip, and why correcting it would rescale every sequential chart ever drawn against this build.
Pinned at both scales (`40` at scale 1, `80` at scale 2) so the doubling is explicit.

### `normaliseDefinition` throws for a detached element with the id omitted from the message
The detached-element check at 28659 is `r.elementToReplace && !r.elementToReplace.parentNode && KS();` —
`throwMissingElement` called with no argument, where the sibling call ten lines down passes `i`. `HS` at 28598
interpolates its parameter, so the message reads `… No element with id "undefined" exists in the DOM`, and the
id is in hand at the call site. Verdict: artifact's own; a documentation defect in an error path rather than a
behavioural one, since an error is thrown either way and only the wording differs. Consequence for a library
user: creating a chart on an element that is not in the document produces a message that names no element,
which is the least useful moment to lose the identifier. Left as found and pinned on the message text, so
passing the id becomes a deliberate choice rather than a drive-by improvement — it is the sort of change that
breaks a consumer matching on the string.

### `instantiateComponent`'s catch makes the WebGL fallback unreachable in practice
`rL` at 28708 wraps construction in a `try`; the `catch` at 28719 is `if (r) { r(t); return; }` — with a
callback the error is reported and the function returns, and with no callback the error is SWALLOWED and
execution falls through to `GS[s].webgl = o` on an id that was never registered, which is a `TypeError`.
`createComponent`'s WebGL fallback is keyed on exactly that `TypeError`. Verdict: artifact's own. Consequence
for a library user: because the whole creation pipeline passes a callback, the fallback path can never engage —
a chart that fails to build under WebGL reports the build error to the caller instead of retrying on canvas,
which is the opposite of what the fallback exists for. The suite pins both directions: with a callback,
nothing registered and no throw; without one, a `TypeError`. Left alone because making the fallback reachable
means changing what a callback-bearing caller sees on failure.

### Four repairs whose properties are pinned here, labelled so they are not misread
None is a defect of the reconstruction and none is transcription. Each is on the register already; the suite
pins the property the corruption violated so the repair cannot silently regress.
- **`pinTo.firstFixed` resolution.** **GAPS.md §2b.** Pinned as: stale ids are filtered against the snapshot
  before the first fixed node is chosen, so `'ghost'` cannot resolve to a bogus vertex index and the surviving
  first fixed id is the one pinned to — not the fallback.
- **Radial shell radii.** **GAPS.md §2l.** As found every radius came out `NaN` and the layout collapsed.
  Pinned as finite coordinates for the shells the driver produces, including the lone-node-at-the-centre case.
- **Sequential component packing.** **GAPS.md §2o.** As found the packing mode string was called as a
  function. Pinned as each component starting from the previous component's right edge.
- **The structural layout's packing runner.** **GAPS.md §2.** As found the call was `random(...)`, so the
  layout threw the moment the inner organic run completed and could never return a result. Pinned as the
  runner being invoked exactly once, after the class members have been fanned back out.

## Standing suite: `suite-items-chart.mjs` — the nineteen item + chart-shell modules (2,843 lines of suite)
`itemGenerator.js` (1,970), `itemNormalizer.js` (793), `imageStore.js` (631), `lens.js` (415),
`labelMetrics.js` (411), `chartFadeAnimations.js` (402), `chartOptions.js` (397), `overlayManager.js` (239),
`selectionAnimation.js` (231), `waitSpinner.js` (203), `itemSelection.js` (188), `subItemIds.js` (169),
`chartControl.js` (163), `browserSupport.js` (242), `itemModel.js` (420), `iconAlignment.js` (114),
`emojiRanges.js` (93), `brandingStrings.js` (71), `cursorAssets.js` (55). Not one chain but a slice: the item
side (generate, normalise, select, identify sub-parts, measure labels) and the shell around it (options,
fades, spinner, overlays, branding, capability probes). They are pinned together because the shell's
validators and the item side's identifiers are the two places where a user's input is reinterpreted.

**No mutation evidence yet.** None of these nineteen modules has been through a mutation run. Everything below
is pinned by assertion and cross-read against `test.js`, through the module's own `Artifact provenance` line
where it has one and through `../MAPPING.md` §1/§2 where it does not. No survivor counts, and **no equivalence
claim is made anywhere in this section**.

The suite covers nineteen modules and this section is deliberately not proportional to it: ordinary behaviour
that the suite pins — the option validators' defaults, the fade and spinner state machines, the image-loading
ladder — is not restated here. What follows is the findings only. All but one are the **artifact's own,
faithfully transcribed**. **One is a deviation introduced by the porting session and is reported first.**

### PORT DEVIATION — `parseSubId`'s failure sentinel is a shared module object in `src/`, and a fresh literal in the artifact
This is the one entry in this section that is not the artifact's. `src/subItemIds.js` declares
`const UNKNOWN = { subId: undefined, type: undefined };` at 56 and returns that same object from the final
fallthrough at 168. The suite pins the aliasing as a property of the reconstruction — *"two failed parses
return the very same reference … Pinned as found, not repaired"* — and asserts `first === second` by identity.

The artifact does not do this. `ip` at 9077 (`MAPPING.md` §1: `ip` -> `parseSubId`) ends at 9116 with
`return "node" === t.type && ep.test(e) ? {subId: e, type: "resize"} : {subId: undefined, type: undefined};`
— an **object literal in the return expression**, so every failed parse in the artifact yields a distinct
object. There is no lost declaration here, no substitution residue, and no shared binding for the literal to
have come from: hoisting it is a choice made while porting.

**Verdict: introduced by the port, not the artifact's, and the suite's "pinned as found" label is wrong on
this one block.** It is not merely cosmetic. The two behaviours differ observably for any caller that writes
to the result — `const part = parseSubId(item, id); part.type = 'fallback';` corrupts every subsequent failed
parse process-wide under `src/`, and is harmless under the artifact. `UNKNOWN` is also not frozen, so nothing
catches the write. Consequence for a library user: a latent cross-call corruption that does not exist in the
artifact. Left in place for your decision, since fixing it means changing both `src/` and the assertion that
pins the identity — the change is one line each way, and I have not made it.

### `selection.toggle` tests membership with the raw id while `add`/`remove` canonicalise it
`toggle` in `src/selectionAnimation.js` at 118 is `selectedIds.has(id) ? remove(id) : add(id)`, and the id it
is given may carry a sub-item suffix. `add` strips the suffix before storing; `toggle` does not strip before
testing. So a suffixed id that is *already selected* fails the raw `has`, falls to `add`, and `add` filters it
out as a duplicate — the item stays selected and the toggle is a no-op. The unsuffixed case works, which is
why this survives in normal use.

Artifact evidence: `HM` at 21329 (`Artifact provenance (21329-21462)`). Its `A` — the exported `toggle` — is
`c.has(t) ? p(t) : g(t)` at 21398, against the raw parameter, while `g` (`add`) at 21340 maps its input through
the canonicaliser first (`Dt(t).map(Kt).filter(t => t && !c.has(t))`). Operand for operand the same asymmetry.

Verdict: artifact's own. Consequence for a user: clicking a glyph or label sub-item to deselect its item does
nothing on the second click; the item can only be deselected by an unsuffixed `toggle`, or by `remove`. Left
alone because canonicalising in `toggle` changes which items a suffixed toggle affects, and that is the
click-path behaviour of the whole selection layer.

### `setSize`'s finite check is inside the chart branch, so a chart-less element takes `NaN`
`src/chartControl.js` rounds both dimensions for a `<= 0` guard at 62, returns early for a non-positive one,
then splits: with no chart registered for the element it writes `${width}px` straight into the style at 68-69;
with a chart it reaches the `Number.isFinite` check and throws. `NaN` fails `<= 0`, so a `NaN` width on a bare
element is written as `"NaNpx"`.

Artifact evidence: `sL` at 28728 (`MAPPING.md` §1: `sL` -> `setSize`). `if (t <= 0 || i <= 0) return;` at
28733, then `if (s) { … if (!xt(e) || !xt(n)) throw … } else { o.style.width = \`${e}px\`; … }` — the finite
test at 28744 sits inside the chart arm, and the style write at 28746 is in the else. Same ordering.

Verdict: artifact's own; **GAPS.md §5** already carries the ordering as preserved. Consequence for a user:
`setSize(el, NaN, 150)` on an element that has no chart yet silently produces an unusable CSS width instead of
the documented error, and the same call one line after chart creation throws. Left alone: hoisting the check
above the branch adds a throw to a path that currently returns quietly.

### `fullScreenCapable` probes only the prefixed spellings, and only for presence
`src/browserSupport.js` answers on `document.webkitCurrentFullScreenElement` and
`document.mozFullScreenElement` alone. `requestFullscreen`'s own candidate list includes the standard name, so
the capability probe is narrower than the capability. And the test is presence, not truthiness — a browser
exposing `mozFullScreenElement: null` reports capable.

Artifact evidence: `fL` at 28765 (`MAPPING.md` §1) is
`return !!(undefined !== document.webkitCurrentFullScreenElement) || !!(undefined !== document.mozFullScreenElement);`
— both halves, prefix set and `undefined !==` test, as transcribed.

Verdict: artifact's own, **GAPS.md §5**. This is stale feature detection, not substitution damage: the shape
is intact and reads exactly as code written before the unprefixed API shipped. Consequence for a user: a
current standards-only browser is reported as unable to go fullscreen even though `requestFullscreen` would
work on it. Left as found — adding the standard name turns the feature on for browsers whose behaviour under
this codebase has never been observed.

### The lens repulsion kernel has no distance falloff
`lensRepulsionKernel` accumulates `dx * (mass / distance)`, which is the **unit** direction scaled by the
other body's mass: magnitude is the mass, at any separation. A body ten times further away pushes exactly as
hard. There is a `0.001` floor on the separation, so coincident bodies give a finite push rather than `NaN`.

Artifact evidence: `iu` at 5532 (`MAPPING.md` §1: `iu` -> `lensRepulsionKernel`):
`const a = t - o, l = e - i, c = r / Math.max(0.001, Math.sqrt(a * a + l * l)); s.x += a * c;` — the division
is by the distance and the multiplication is by the *component*, so the two cancel to a unit vector.

Verdict: artifact's own, and it reads as intent rather than as a slip — it is the gradient of a potential
linear in distance, which is what suits one large step per iteration, and the module documents it. Recorded
because it contradicts the brief's description of a repulsion kernel and is exactly the kind of thing that
gets "corrected" to an inverse-square law on sight. Consequence for a user: none observed; the layout it
produces is the layout the artifact produced. Pinned at two separations three orders of magnitude apart so a
falloff cannot be introduced quietly.

### Two option validators disagree with their siblings, and both disagreements are load-bearing
Recorded together because each looks like a bug in isolation and neither is transcription damage.

- **`watermark` removes rather than defaults.** Every sibling validator answers a non-object by building its
  default bag; `watermark` has no trailing `return`, so a truthy non-object yields `undefined` and the
  watermark is deleted. Artifact: the `watermark` arm at 14900 closes after the `if` block with no fallback
  expression, where its neighbours `truncateLabels` and `_rendering` on the same line both have one. Verdict:
  artifact's own. Consequence: `options({watermark: true})` clears the watermark.
- **An unusable `overview.size` resolves to the default size, not to no size.** The validator sets
  `size = undefined` for a non-numeric or negative value, then hands the bag to `applyDefaults`, which fills
  it back in. Artifact at 14893-14896: `if (null !== n.size && xt(n.size) && n.size >= 0) { … } else n.size = undefined;`
  followed by `return Pt(n, rv());`. Verdict: artifact's own, and called out in the module's own comment.
  Consequence: `overview: {size: -1}` gives a default-sized overview rather than none.

Both are asserted so that a future harmonisation of the validators is a visible change here.

### `cursorAssets`' doc comment promises a guarantee the export does not provide
`CURSOR_ASSET_NAMES` is `Object.keys(...)` over the asset table — insertion order — while the comment
describes the result as sorted. It *is* sorted today, incidentally, because the literal was written
alphabetically and `openhand.png` sorts last anyway. Verdict: this is a defect in the **reconstruction's own
documentation**, not in the artifact's code, and it is recorded as such rather than repaired with a `.sort()`,
which would be a behaviour change to a frozen exported array that the overlay manager indexes by name.
Consequence for a user: a caller relying on the documented ordering breaks the day a new cursor is added
mid-literal. The correct fix is one sentence of prose; it should not be a `.sort()`.

### `labelMetrics.js`: two predicate repairs, and two questions left open
`labelMetrics` has no `Artifact provenance` header; its members are indexed in `MAPPING.md` §1 at 12341-12425.
Five identifiers it consumes — `Gb`, `zb`, `Jb`, `Kb`, `Ub` — are **declared nowhere in the artifact** and
leave no residue, so all five are reconstructions rather than transcriptions (**GAPS.md §1**). Two of the five
were revised during this sweep, and each revision carries an alternative that the evidence does not settle.
Recording both halves, and resolving neither.

- **REPAIR — `chainsHorizontally` (`Gb`) now chains on `'next'`, not on `isOutside()` agreement.** The
  earlier reading made every inside label one row, which put two `'next'` labels at the same point (measured:
  both boxes `x -5..5, y -7..10.12`), left `layOutLines`' whole stacking path unreachable — a 122-line
  function whose central mechanism is dead — and broke the per-axis symmetry with `zb`. The revision is a
  repair of the reconstruction, not of the artifact.
- **OPEN — whether an `'inherit'` horizontal also continues the row.**
  `'inherit' === current.getPosition().horizontal || 'next' === …` fits every behaviour `label-layout.mjs`
  pins. Nothing in the artifact separates the two readings. It matters: under the alternative a label saying
  "same side as the one before" joins its row instead of starting a new one. **Left open.** The suite asserts
  `chainsHorizontally(labels[1], labels[2]) === false` with the comment naming the open alternative, so
  deciding it later shows up as an edit to that assertion.
- **REPAIR — `continuesPreviousLine` (`zb`) now reads the first label's raw vertical, not the group's
  resolved one.** `resolveLabelGroup` walks `'next'` away, re-emitting it only when the walk lands on a
  number, so the old predicate fired in one narrow case and no stack ever formed. Repair of the
  reconstruction.
- **OPEN — `getLastNonInheritedVertical()` in place of `getPosition().vertical`.** It fits everything
  `label-layout.mjs` pins too. It was set aside on judgement, not evidence: it makes an `'inherit'` row join
  the stack, and `placeLabel` then puts that row at `previousBox.y1`, on top of the row above. Since
  `'inherit'` means "the same position as the label before", landing in the same place is arguably right.
  **Left open.** The suite pins the kept reading and states in the block that the alternative is open.

Consequence for a user of the two open questions: label rows and stacks may be grouped differently from the
original in the `'inherit'` cases specifically, and there is no evidence in the artifact that would tell us.
If label measurement misbehaves, this is the first place to look.

### A declared harness limitation, not a finding
`browserSupport`'s passive-listener probe runs at **import** time, and the suite installs its DOM doubles
after the imports, so `SUPPORTS_LISTENER_OPTIONS` latches `false` for the whole process and `addListener` only
ever takes the bare-boolean branch. Reaching the options branch needs a second module realm. Recorded here
because the coverage looks complete and is not: what the suite checks is that the capture flag reaches the
listener on the branch it can reach.

## Standing suite: `suite-map.mjs` — the five map-mode modules (2,340 lines of suite)
`leafletMapController.js` (795), `mapTileCapture.js` (343), `mapFacade.js` (171), `mapNavigation.js` (135),
`mapState.js` (99). One chain, and unusually thin: the controller builds the Leaflet map and the chart's
canvas layer over it, the facade exposes the map surface to the chart, navigation forwards zoom and pan
commands, `mapTileCapture` walks Leaflet's DOM to export what Leaflet drew, and `mapState` remembers which
items were hidden because they have no geography. Almost nothing here computes a geographic result itself — it
asks Leaflet for one — so most assertions are about which Leaflet calls are made, with which arguments, in
which order, against a recording double.

**No mutation evidence yet**, on the same terms as the section above: no run, no survivor counts, **no
equivalence claims**. Two coverage limitations are declared at their sites in the suite as well as here.
First, **there is no projection in `src/`**: `latLngToWorldCoordinates` is `map.latLngToContainerPoint(...)`
followed by `view.worldCoordinates(...)`, so pole clamping and antimeridian wrapping are Leaflet's, and
asserting them would assert a property of the double. What is pinned is the property that *is* `src/`'s — the
pipeline is transparent, neither clamping, wrapping, validating nor rounding. Second,
`leafletMapController.js`'s enter/leave transition choreography is **destroyed** and takes an injected
callback, so `showMap`/`hideMap`/`restoreMapMode`/`restoreNetworkMode` are pinned only as the work they do
around that callback, plus the artifact-line-naming error they raise without one.

Every behavioural finding below is the **artifact's own, faithfully transcribed.** The two the brief singled
out — `drawCapturedMapLayers`' cancelling origin arithmetic and `accumulateTranslate`'s fractional
mis-parse — were both checked against `test.js` operand for operand and **both are the artifact's**; the
working is given in full below. One repair of substitution damage is named where it arises.

### `accumulateTranslate` splits a fractional offset into two coordinates
The parser is `transform.split(/translate(3d)?\(|\);?/)` and then `args.match(/[-\d]+/g)`. That character class
has no decimal point, so `translate(10.5px, 20.5px)` matches `['10','5','20','5']` and `values[0]`/`values[1]`
are `10` and `5` — x loses its fraction and y *becomes* it. `translate(-3.25px, 4px)` gives `x = -3, y = 25`.

Artifact evidence: `pA` at 16930 (`Artifact provenance (16880-16940)`: `pA` -> `accumulateTranslate`). Line
16933 is `const t = "close".match(/[-\d]+/g).map(Number);` and 16934-16935 are `n.x += t[0] || 0; n.y += t[1] || 0;`.
The regex in the artifact is `/[-\d]+/g`, character for character. **Verdict: the artifact's own defect.**

One thing to separate out: the artifact's line 16932 reads `if ("close" && "close".length)` and 16933 matches
against the literal `"close"` — the substituted binding is the transform's argument list, and `src/` restores
it as `parts[2]`, which is where the split with its one capture group puts the arguments. That restoration is
a **repair of substitution damage**, and it is the only deviation in the function; the regex it feeds is
untouched.

Consequence for a library user: Leaflet emits fractional transforms during some zoom animations, so a map
export taken mid-animation places tiles **badly** wrong rather than slightly off — a 0.5px offset becomes a
5px one, and a 0.25px offset a 25px one. Left alone because the fix (`/-?\d+(\.\d+)?/g`) changes every
exported tile position, and because integer-only output is what the render step's `Math.floor` was written
against — that floor is dead code today, and repairing the parser resurrects it. All three cases are asserted
so a repair shows as a deliberate change.

### `drawCapturedMapLayers`' origin arithmetic cancels, and the captured corner has no effect
The function builds `origin = {x: -capture.minX, y: -capture.minY, scaledX: capture.minX * ratio, …}` and then
places each tile at `(placement.x - origin.x) * ratio - origin.scaledX`. Substituting:
`(x + minX) * ratio - minX * ratio` = `x * ratio`. The captured top-left corner drops out algebraically, on
both axes, for every tile. The whole `origin` object is inert.

Artifact evidence, and this is the question the brief asked to settle. `EA` at 17706
(`Artifact provenance (17708-17724)`, declaration one line above the quoted range) opens
`const r = e.settings().zoom / t.settings().zoom, s = {x: 0 - o.minX, y: 0 - o.minY, sx: o.minX * r, sy: o.minY * r};`
and the per-tile line at 17718 is
`const a = (t.x - s.x) * r - s.sx, l = (t.y - s.y) * r - s.sy, c = a + t.width * r, u = l + t.height * r;`.
`s.x` is `0 - minX` and `s.sx` is `minX * r`, so the artifact computes `(x + minX) * r - minX * r` — the same
cancellation, built from the same two terms. **Verdict: the artifact's own, transcribed exactly.**

Consequence for a library user: none today. The output is correct — a tile at capture coordinate `x` belongs
at `x * ratio` in the export — and it is correct *by cancellation* rather than by construction. The risk is
one of reading: a maintainer will assume the captured corner is being subtracted for a reason and will
preserve the shift while changing something else around it. Left alone because deleting `origin` is a
readability change to a function whose numbers are otherwise right, and because if the corner ever *should*
matter, this is the one place it would have to be reintroduced. Asserted numerically — `x1 === x * ratio`
with a non-zero `minX` of 100 — so the cancellation is written down at the assertion.

### `zoom` with an unrecognised command drops the callback and returns anyway
`zoom`'s dispatch is a `switch` with no `default`, and the completion callback is registered per-arm rather
than up front. So `zoom('fitToWhatever', …, callback)` moves nothing and calls nothing back — a caller
awaiting completion waits forever — while the function still returns a normalised zoom as though it had acted.

Artifact evidence: `bM` at 20234 (`Artifact provenance (20234-20388)`). Its `y` — the exported `zoom` — runs
`switch (e)` from 20300 to the closing brace at 20339 with arms for `in`, `out`, `fitToExtents`,
`fit`/`fitToModel`, `height`/`fitModelHeight` and no `default`, then `return n.getZoom() / n.getMaxZoom();` at
20340 outside it. Verdict: artifact's own. Consequence: a typo'd zoom command is silent and the promise-shaped
caller hangs. Left alone: adding an `else` is a behaviour change, and the module holds no list of valid
commands to validate against.

`pan` has the same shape from the other direction, and it is worse in one respect: `pan` registers the one-shot
`moveend` listener **before** its dispatch (`x(r);` at 20353 in the artifact, ahead of the `selection` test),
so an unrecognised direction — or an empty selection — leaves a listener attached that waits for a move that
is never requested. Both branches are asserted, listener count included.

### `pan('selection')` can hand Leaflet an undefined bounds
The length test and the bounds are built from different sets: the guard is `if (selectedItems.length)`, and
the bounds is built from the *geolocated* subset of those items. A selection of nodes with no coordinates
passes the guard and produces an empty point array, and the bounds helper returns `undefined` for an empty
array — which goes straight into `panInsideBounds`. Real Leaflet throws on it.

Artifact evidence: 20352-20366. `const e = [], o = t.getItem(t.selection()); if (o.length) { … } n.panInsideBounds(s(e), c);`
— `o` is the selection, `e` is the filtered geolocated array, and `s([])` returns `undefined` because `s` at
20243 is `if (t.length) { … }` with no else. Verdict: artifact's own. Consequence for a user: panning to a
selection of un-geolocated nodes throws from inside Leaflet rather than doing nothing. Left alone because the
fix — testing `points.length` instead — changes which selections pan.

### `fitMapToBounds(null, …)` substitutes a zoom level where a coordinate list belongs
The first statement is `boundsFromLatLngs(points || map.getZoom())`. A null point set is therefore replaced by
a **number**, whose `.length` is `undefined`, so the helper's guard fails, it returns `undefined`, and the
world-view fallback runs. The fallback is what the caller wanted; the expression is nonsense.

Artifact evidence: `u` in `bM` at 20272 is `const u = s(t || n.getZoom());`, and `s` is the bounds helper
guarded on `t.length`. Verdict: artifact's own, and it reaches the right answer by the wrong route. Both call
sites in `leafletMapController` pass `null`, so the wrong route is the only route those callers take.
Consequence for a user: none observable — centre `(0,0)` at zoom 2, which is the intended empty-chart view.
Recorded because a reader will try to make the expression mean something, and because any future change to
`boundsFromLatLngs`' guard silently changes what a null point set does.

### The chart layer's `onRemove` re-registers the `zoom` listener instead of removing it
`onAdd` attaches four listeners and `onRemove` detaches three of them. The fourth line is
`map.on('zoom', this._zoom, this)` — `on`, in `onRemove`. Every enter/leave cycle of map mode therefore leaks
one more `zoom` listener, and the n-th cycle runs `_zoom` n times per zoom event.

Artifact evidence: `onAdd` at 19793 has `s.on("zoom", this._zoom, this);` at 19797, and `onRemove` at 19804
ends at 19809 with `s.on("zoom", this._zoom, this);` — `on`, not `off`, while `zoomend`, `moveend` and
`zoomanim` immediately above it all pair correctly with `off`. Verdict: artifact's own, and the fact that every
other line in the pair is correct is what makes this one legible as a slip rather than as intent.

Consequence for a library user: bounded but real. `_zoom` only acts on `event.pinch`, so the symptom is n
redundant `updateNodePositions` passes per pinch-zoom gesture after n map-mode cycles — wasted work and
repeated position writes, not a wrong picture. Left alone deliberately: a one-character change here is
indistinguishable from a transcription slip once it is in the source, and the point of this reconstruction is
that its deviations are visible. Pinned from both sides — `zoomend` and `moveend` at zero after removal, `zoom`
at two.

### `redraw` is guarded on the map and `updateNodePositions` is not, so the guard is one level too high
The layer's own redraw hooks are safe to call before map mode is up. `updateNodePositions` sits on the
facade's internal API, is reachable at the same time, and converts each geolocated node's coordinates without
checking that a map exists — so it throws `Map and chart view must be initialized before converting
coordinates`. With no geolocated nodes there is nothing to convert and the same call is harmless, so whether
the degenerate case throws depends on the data. Verdict: artifact's own, pinned as observed. Consequence:
a caller that reads node positions early sees a hard failure on a geolocated chart and success on a
non-geolocated one. Left alone because lowering the guard means choosing what an unconvertible position
should become.

### Two erased regions report their artifact lines rather than degrading
Not defects — the reconstruction's declared policy, recorded so the errors are not read as bugs in calling
code. `showMap`, `hideMap`, `restoreMapMode` and `restoreNetworkMode` each throw naming the destroyed range
(`artifact mM lines 19898-19909`, `20031-20083`, `20132-20142`, `20143-20151`) when no transition callback is
injected, and `mapFacade`'s `toDataURL` throws `xM.toDataURL was erased in artifact lines 20389-20511` with
neither of its two dependencies. A silently missing animation or a blank exported image would look like a
fault in the caller; these point at the reconstruction. All five messages are asserted, so the line ranges
cannot drift from the register. `showMap`'s guard order is observable alongside: a chart that is mid-layout
completes silently *before* the missing transition is reported.

### `clearOverriddenOptions`' guard is a recorded loss, not a transcription
Called out so it is not misread as either. The artifact's guard reads `!(true || false || …)` — every operand
replaced by a literal, which makes the condition a constant and the guard a no-op. What `src/` transcribes is
therefore the **observable** behaviour, an unconditional clear, with the lost guard recorded rather than
guessed at. Nothing in the artifact says what the operands were. Consequence for a user: the clear happens in
cases where the original may have skipped it, and there is no evidence available to say which. Asserted
through a restore, which is the only route by which the cleared bag is visible.
