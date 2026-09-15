# Mutation evidence: `tests/suite-rendering.mjs` — three of its fourteen modules

`src/primitiveLayers.js`, `src/shapeRendering.js`, `src/glyphRendering.js`.

**320 mutants run, 310 killed, 10 provably equivalent.** No mutant survived unexplained.
112 new assertions were added to `tests/suite-rendering.mjs`; nothing in `src/` was changed.

| module | run | killed | equivalent |
|---|---|---|---|
| `src/shapeRendering.js` | 86 | 83 | 3 |
| `src/primitiveLayers.js` | 99 | 95 | 4 |
| `src/glyphRendering.js` | 135 | 132 | 3 |

Two mutants are excluded from the totals as invalid rather than surviving: one whose `find` string
occurred twice (`if (bounds) boxes.push(bounds);`, which appears in both extents walks) and one whose
replacement was accidentally a no-op (`shapeLists.set(...)` rewritten as
`shapeLists.set(...) && 0`, which still calls `set`). The second was re-authored as a line deletion
and killed.

---

## What the mutation run revealed about the suite itself

The suite was not asserting anything *wrongly*. It was asserting **structurally where the module's
contribution is arithmetic**, and that is a distinct failure mode: every one of the 117 first-round
survivors changed a number that no assertion read.

Three patterns account for almost all of them, and each is worth stating because each is a template
for the same mistake elsewhere:

- **Counting segments instead of reading them.** `buildRoundedRectPath` was asserted by run count,
  segment count and segment *type* — "four arcs and four edges, plus the opening move". Twelve mutants
  produced exactly four arcs and four edges in the wrong places: swapping the corner's arrival and
  departure directions, flipping any single component of `CORNER_DIRECTIONS`, building the top-left
  corner at `x2`, reading `radii[2]` for the top-right corner, halving the normal-corner leg. The fix
  is one `deepStrictEqual` against the whole segment list, with **four distinct radii** — equal radii
  make `radii[1]` and `radii[2]` interchangeable and let the wrong-index mutants through regardless of
  how precisely the coordinates are pinned.
- **A scale-free property standing in for a value.** The patterned-circle case asserted that the
  solved dash pattern *tiles the circumference exactly*. It does — and it also tiles half the
  circumference exactly, so `TWO_PI` reduced to `Math.PI` passed. Likewise the accumulated run
  `length` in `buildRoundedRectPath` has no direct observable, only the solved pattern, so five
  separate length errors (dropped edge distance, negated `y` term inside `distance`, arc contribution
  doubled, cursor left on the corner's start, trailing length *subtracted* on rejoin) were invisible
  until the exact `dash`/`gap`/`dashOffset` triples were pinned.
- **A degenerate fixture.** `createUnboundedViewport(1)` is the identity on every axis and reports
  `Infinity` for its size. Against it, `viewport.x` and `viewport.y` are interchangeable, `sw` and `w`
  are interchangeable, `circleScratch[0]` and `[1]` are interchangeable, the emitted `x` and `y` are
  interchangeable, and two of the four culling comparisons can never fire. Six mutants lived in that
  blind spot. The same shape of problem appears in `emitGlyphRow`, where every case used `scale: 1`
  and glyphs of identical size, making `* scale` and the left/right asymmetry of `gapBetween`
  unobservable; and in the along-arc case, where `signf: 1`, `tangent: 0`, `scale: 1` and equal glyphs
  together made **eleven** arc mutants pass a symmetry assertion.

Two coverage gaps the suite had *declared* turned out to be cheaper to close than the declaration
assumed. `emitGlyph`'s text branch was left uncovered because it routes through `emitLinkLabel` and
"the whole label layout stack"; but every argument `emitGlyph` computes is visible in the text
primitive `emitLinkLabel` emits, so driving the real function against the existing emitter double
closes eight mutants without stubbing anything. The declaration is now narrower: the label's own
layout remains out of scope, the glyph's contribution to it does not. Similarly, `emitFontIcon`'s
bold-ness and font family are unobservable through a measured *width* — the measuring double ignores
the font — but entirely observable through the `font` string the measurement assigns, which the
recording context already captures.

One assertion was weak in a way worth naming separately, because it was weak *by construction*
rather than by omission: `assert.strictEqual(context.callsTo('clearRect').length >= 1, true, 'and the
context was cleared first')`. `drawToCanvas` issues a clear of its own, so removing
`drawShadowCanvas`'s `clearCanvas` left the count at one and the comment's claim — *first* — untested.
The stale frame simply stayed underneath. It is now a count of exactly two plus a positional check
against `beginPath`.

---

## `src/shapeRendering.js` — 86 run, 83 killed, 3 equivalent

Killed by new assertions: 36. The new assertions are five blocks pinning `buildRoundedRectPath`
coordinate by coordinate (normal, tight-threshold boundary, square-corner, tight-corner, and the
no-pattern-fits fallback), the `fillRemaining < 4` boundary, and seven blocks on `renderCircle`
driven through a new `skewView` fixture.

### The three equivalences

- **`borderWidth >= 0` relaxed to `> 0`, in two places** (the fade gate in `renderCircle` and the
  dashing gate). Both differ from the original only at `borderWidth === 0`, and that value is
  unreachable at those points. `borderWidth` arrives from one of two expressions: `Math.max(1, w)`
  when `noMinBorderWidth` is set, which is at least 1; or `resolveBorderWidth`, whose every exit is
  `-1`, `Math.max(1, ...)` (at least 1) or `Math.max(MIN_FADED_BORDER, ...)` (at least 0.2). There is
  no path to zero, so the two comparisons are the same function on the reachable domain. Retained
  because `>= 0` states the sentinel test the codebase uses everywhere (`-1` means no border), which
  is the intent, and because a future change to `resolveBorderWidth` that could return 0 would want
  `>= 0`.
- **`opacityScale` defaulted to `1` rather than left `undefined`.** `resolveFillAndStroke` declares
  `opacityScale = 1` as a parameter default, so `undefined` and `1` bind identically; the only other
  read is `opacityScale === 0`, false for both. Byte-identical. The source comment already says as
  much ("Left undefined when no fade applies, so the default of 1 is used downstream"), and `undefined`
  is the more honest value — it says *no fade applies* rather than *a fade of exactly one*.

---

## `src/primitiveLayers.js` — 99 run, 95 killed, 4 equivalent

Killed by new assertions: 21. Twelve new blocks, of which three are worth flagging as findings rather
than as coverage:

- **A layer definition carrying its own `path` overrides the computed one.** The data object is built
  as `Object.assign({ path }, definitions[name])`, so the computed path is the *seed* and the
  definition wins. The layer then lies about where it sits in the tree. Recorded as observed, with an
  assertion, because building the object the other way round is the obvious "tidy-up" and it changes
  behaviour.
- **In `layerCallbackControlsDescent` mode, any truthy return ends the walk.** The linked list does
  `if (jumpTo) node = jumpTo;` and then reads `node._next`, so returning `true` — not a node — leaves
  the cursor as a boolean, `_next` is `undefined`, and the loop terminates *silently*, mid-render. This
  is the other half of the hazard the suite already recorded (that the documented skip is not
  expressible from the callback's `node.data` argument): the callback cannot express a skip, but it can
  very easily express a full stop. It is also the only way the return value is observable at all,
  which is why ignoring it survived every earlier case — all of them returned `false`.
- **The changed-flag object is reused between notifications, and cleared flags are set to `false`
  rather than deleted.** So the second notification of a walk carries *every* flag name, most of them
  false, and a caller that iterates the object's keys sees eight entries where one changed. Pinning the
  set exactly (with a snapshot, since the object is mutated) killed four mutants at once: seeding the
  running flag state empty, never writing back to it, `copyIfChanged` returning `true`
  unconditionally, and starting the flag loop at index 1.

### The four equivalences

- **`skipUnchanged` returning `node.endMarker` instead of `node.endMarker._prev`.** The list's
  `forEach` is `for (node = head; node; node = node._next) { const jumpTo = visit(node); if (jumpTo)
  node = jumpTo; }` — the jump target is assigned and then *advanced past*. Returning `endMarker._prev`
  resumes on `endMarker`; returning `endMarker` resumes on the node after it. The only difference is
  whether `visit(endMarker)` runs, and `visit` on an end marker takes `if (!node.isStart) return
  false` — no callback, no state change, no jump. Identical for a group in the middle of the list and
  identical when the end marker is the tail (`_next` is null either way). The `_prev` form is retained
  because it is the contract the list's own docstring states ("the group tree returns a group's end
  marker to skip its entire subtree"), and because a future `visit` that did something at an end
  marker would depend on it.
- **The flag loop's `<` relaxed to `<=`.** The extra iteration reads `flagNames[flagNames.length]`,
  which is `undefined`, and calls `copyIfChanged(flagState, node.data, undefined)`. That compares
  `flagState[undefined]` against `node.data[undefined]` — both `undefined` on every layer, since
  neither object is ever given an `"undefined"` key — so it returns false, `changedFlags` is not
  touched and `anyChanged` is unaffected. The subsequent clear loop uses `<`, so no stray key is
  written there either. Genuinely inert, but a real defect if a flag name were ever `undefined`.
- **`destroy` not calling `list.clear()`, and not nulling `shadowColourMap`.** Both are unobservable
  *by construction*: the same function then deletes every own member of the returned `api` object, so
  after `destroy` there is no surviving reference through which the closure's `list` or
  `shadowColourMap` can be reached — every access throws `TypeError`, which the suite asserts. Both
  assignments exist for garbage collection, not for behaviour: without them a destroyed chart keeps
  the whole render order and the shadow colour map alive for as long as anything holds the (now empty)
  api object. Kept, and untestable from outside by design.

---

## `src/glyphRendering.js` — 135 run, 132 killed, 3 equivalent

Killed by new assertions: 50 — the largest gap of the three, and almost entirely in two places: the
text branch of `emitGlyph` (declared as partial coverage) and the layout arithmetic of `emitGlyphRow`
(covered, but only at `scale: 1` with identical glyphs).

Fifteen new blocks. The fixture changes carrying most of the weight:

- Every row case is re-driven at **scale 2 with glyphs of different `e`**, and the emitted positions
  and radii are pinned outright rather than compared to each other. That alone killed the dropped
  `* scale`, the dropped `GLYPH_GAP`, `gapBetween` measuring the left glyph twice, the trailing shift
  taken from the first glyph instead of the last, the dropped `GLYPH_LABEL_GAP`, `row[slot]` passed in
  place of the walked glyph, the un-incremented slot, and the dropped sub-id separator.
- The along-arc case is re-driven with **`signf: -1`, `tangent: 0.3`, scale 2 and three
  differently-sized glyphs**, killing eleven mutants that had passed the mirror-symmetry assertion.
- A **fat measuring context** (60px per character instead of 6) makes `GLYPH_TEXT_WIDTH_FACTOR` bind.
  With the shared double, a four-character glyph measures 6px against a 15.3px clamp, so the clamp is
  never reached and the constant is unobservable; at 60px per character the emitted width *is* the
  clamp and the factor is read back directly.
- A **fresh recording context per font assertion**, because `textMeasurement` caches by
  text+bold+family and a cache hit skips the `font` assignment the assertion reads. Each such
  assertion uses a character or family name no other case uses.

### The three equivalences

- **`emitGlyph` and `emitFontIcon` sharing one scratch buffer.** The module docstring says they must
  not: "`emitGlyph` calls `emitFontIcon` while its own buffer still holds the offsets it is about to
  read. Sharing one buffer would corrupt every icon-in-a-filled-glyph." As written, that interleaving
  does not occur. `glyphScratch` is written and read only in the `glyph.u` branches, which do not call
  `emitFontIcon`; the `glyph.fi` branches call `emitFontIcon` and never touch `glyphScratch`. So the
  two buffers are never live at the same time and merging them is byte-identical. **Flagged as a
  latent hazard rather than dead weight**: the separation is exactly the invariant that would be
  violated by adding an image *and* an icon to one glyph, or by hoisting the `writeHaloBounds` call out
  of its branch, and at that point the corruption would be silent and per-frame. The docstring's claim
  about the current code is wrong; its claim about what the separation protects is right. Kept, and
  the docstring left alone since correcting it would read as licence to merge them.
- **`traverse` passing its two glyphs to `advanceX`/`advanceY` in the opposite order.** Both advance
  functions are defined in terms of `gapBetween` or `spanOf`, and both of those are
  `glyphRadius(left, …) + GAP + glyphRadius(right, …)` — symmetric in their arguments. All five
  definitions of the advance pair (default, along-tangent, along-arc) route through one or the other,
  so the swap is a true no-op on every layout. Retained because `(row[index - 1], row[index])` reads
  in row order and the symmetry is incidental, not intended.
- **The empty-row shift becoming scaled.** The `else` branch that shifts `startX` by the radius of a
  *default* glyph runs only when `row.length === 0`, and `traverse` then visits nothing, so `startX` is
  never read. Dead code on that path. The suite already pinned this branch as not throwing and
  emitting nothing; the shift itself has no observable at all, scaled or not. The module's own comment
  flags the missing `* scale` as transcribed-as-found, which is the right disposition: it is a
  discrepancy against every sibling branch, and if the branch ever stops being dead it will matter.
