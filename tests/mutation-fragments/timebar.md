# Mutation evidence: `suite-timebar.mjs`, modules `timebarOptions.js` and `timebarDrawing.js`

Driver: `node tests/mutate.mjs <target> tests/suite-timebar.mjs <mutants> 'suite-timebar: all assertions passed'`.
Every mutant was hand-authored against the source text. Mutants the driver reported as `SKIP` (a `find`
matching more than once) were re-authored with enough surrounding context to be unique and re-run, so
nothing in the counts below silently tested nothing.

**Totals: 246 mutants run, 237 killed, 9 provably equivalent, 0 genuine gaps.**
86 new assertions were added to `tests/suite-timebar.mjs`; no other file was touched.

| module | run | killed | survived |
| --- | --- | --- | --- |
| `src/timebarOptions.js` | 99 | 98 | 1 |
| `src/timebarDrawing.js` | 147 | 139 | 8 |

---

## `src/timebarOptions.js` — 99 run, 98 killed, 1 equivalent

The option store came out of this in good shape. 97 of the first 99 mutants covered the validator's
per-key branches, the `groups` write-through, the font fallback path, `setOptions`' merge/reject
machinery, every layout constant, the rate ladder's endpoints, both histogram hit points, the
smooth-area emitter's colour cache, the layer definitions and the line-id pattern. 88 of those died on
the suite as it stood.

### Killed by new assertions (10)

- **`formatCenturyLabel` was entirely unobserved.** Dropping the `s` suffix from `"1900s"` survived.
  The ladder's two `year by 100` rungs are the only readers, and nothing dereferenced them. Now both
  rungs are asserted to share one formatter and to render `1900s` / `2000s`.
- **An explicit `hiColours` palette was never supplied.** Only the `null` reset and the darkened
  fallback were exercised, so the `!some(...)` all-or-nothing validation in the `hiColours` branch was
  unreachable from the suite — inverting it survived. Three further mutants authored around that hole
  (empty array accepted, `null` branch not clearing) are also now covered: a supplied palette wins over
  the darkened one, one bad entry rejects the whole array, `[]` is not a palette and not a reset, and
  `null` is.
- **Both hit-point scans had an unasserted edge.** `bars[i + 1].x < x` versus `<= x` only differs for a
  probe landing exactly on a bar boundary, and every probe in the suite was mid-bar. Under `<=` a
  cursor on bar 1's left edge reports bar 1 instead of bar 0 — for the fixture used, the *marked* bar
  instead of the stacked one. Pinned for both `histogramBarHitPoint` and `histogramLineHitPoint`, with
  a note that the two scans must agree or the line and bar hit tests disagree on edges.
- **Every height fixture divided evenly**, so `Math.floor` was indistinguishable from `Math.ceil` in
  both hit points. A `40 * 2/3` fixture now separates them (26px, not 27).
- **The line-id pattern's anchor was unobserved.** `/^_tbLine(.)/` unanchored to `/_tbLine(.)/`
  survived; `x_tbLine0` now asserts to pass through untouched.
- **Nothing read the layer set's structure.** Swapping the creation order of `TIMEBAR` and `OVERLAYS`,
  dropping `setup()` from the rebuild, and dropping the rebuild after `setShadowColourMap` all
  survived, because the suite only checked that `removeAllItems` did not throw. Three assertions now
  read the layer paths off the primitive list itself (`forEach` in layer-callback mode): the order is
  `TIMEBAR, OVERLAYS` and equals the enum order (the watermark goes into `OVERLAYS` and has to land on
  top); two consecutive rebuilds still yield exactly two layers (without `setup()` each rebuild appends
  another copy of both); and installing a shadow colour map empties a list that had a primitive in it.

### Survivor proved equivalent (1)

**`normaliseTimebarLineId`'s falsy guard is redundant.** Dropping `id &&` from
`return id && TIMEBAR_LINE_ID_PATTERN.test(id) ? '_tbLine' : id` is unobservable. `RegExp.test`
coerces its argument, so the guard can only change the outcome for a falsy `id` whose string form
matches `/^_tbLine(.)/`. The complete set of falsy values stringifies to `''`, `'0'`, `'false'`,
`'null'`, `'undefined'` and `'NaN'`; none begins `_tbLine`, so `test` is false for every one of them
and both forms return `id` unchanged. The guard is kept — it states the intent and it is the only thing
standing between a future non-anchored pattern and a coercion bug — but it does no work today.

---

## `src/timebarDrawing.js` — 147 run, 139 killed, 8 equivalent

This is where the suite was weak. The painters were asserted well on *structure* — call sequence,
item ids, path topology, active-last ordering — and the aggregation on *shape* — bar counts, the
one-past-the-end convention, `hasSel` priming. The arithmetic underneath was largely unasserted, and
the smooth-area convolution was almost entirely unasserted: 20 of the 45 mutants in that region
survived the first pass.

### Killed by new assertions (26 survivors closed)

**The bar painter (10).** Six boundary and guard mutants survived:
- The hover box is closed on all four sides; every pointer fixture sat strictly inside it, so all four
  `>=`/`<=` could be tightened to `>`/`<` unnoticed. Each edge is now probed at its exact pixel, plus
  one pixel outside.
- `total > 0` widened to `>= 0` survived because the suite's only zero bar was unmarked, and an
  unmarked zero bar paints nothing either way (its group fraction is `0/0`, i.e. `NaN`, which fails the
  inner guard). A zero-value bar that IS marked separates them: the mark colour must not paint an
  empty bucket.
- `groupFractions[group] > 0` widened to `>= 0` survived for the same reason — no fixture had a live
  bar containing an empty group. One with `[2, 0, 2]` now asserts two rects, not three, and that the
  skipped group still consumes its palette slot.
- The `%` wrap on both group palettes was dropped without effect, because no fixture had more groups
  than palette entries. A three-group bar over a one-colour palette now pins it, highlighted and not.
- `Math.floor` on the bar height, again invisible on evenly-dividing fixtures.
- **The `|| 1` fallback on the eased maximum is subtler than it looks, and the suite was asserting it
  for the wrong reason.** The existing "a zero max still paints" assertion does not depend on the
  fallback at all: with an integer total, dividing by zero gives `Infinity`, and
  `Math.min(maxbarh, Infinity)` clamps to the same height the fallback produces. The fallback only
  becomes observable for a total *below 1* — item weights need not be whole numbers — where dividing by
  the fallback gives a short bar and dividing by zero gives a full-height one. Pinned in all three
  places the idiom appears (`drawHistogramBars`, `drawSmoothAreaHistogram`, `drawSelectionLine`) with
  a comment saying so.

**The overlay painters (8).** The selection area's y coordinates were never read: flipping the sign of
`baseY - Math.max(1, ...)` drew the entire overlay below the bar box and every existing assertion
(path start, path end, monotone x, closed flag, colour, width) still held. Both segment heights and the
one-pixel minimum clamp are now asserted, with an in-box range check. Also newly pinned: the aggregate
area's fill is the line colour at exactly `0.3` alpha (previously only "some other colour"), the 2px
stroke width of the selection segments and the 2px dot border, and floor-not-ceil on both endpoint
heights of a selection segment (a 7-max fixture, since the old `30 * 2/3` divided exactly).

**The aggregation passes (5).**
- `truncateUtcTime(t1, units, by)` with the step replaced by `1` survived because every histogram
  fixture used `by: 1`. A six-hourly config starting at 08:00 now pins the snap to 06:00.
- The `|| []` recycling of `selvalues` survived in both `buildHistogram` and `buildSmoothArea`. Two
  builds against the same accumulator now assert the selection buffer is the *same array* while the bar
  array is replaced — which is the point of the idiom, and also pins that a rebuild does not grow the
  bars.
- The span overlap test is strict at the start as well as the end: a mark span beginning exactly where
  a bar ends does not mark that bar, only the next one.

**The convolution (11), which needed a different kind of assertion.** The surviving mutants were
`start`/`end` delta confusion, `previousIndex` not advancing, the kernel reach rounding and its factor
of 4, `sigma` and the 2 in `2 * sigma^2`, the sample window's centre and stride, which side of the
centre reads the end edge, and the solid term. Two additions close all of them:

1. **An exact sampler assertion.** `sampleSmoothTotals` records three different reductions of the same
   prefix sums, and the suite asserted only `solidValue >= 0`. One item spanning Jan 5 → Jan 7, sampled
   daily, gives three distinguishable series: `startValue` fires once at the start edge, `endValue`
   once at the end edge two samples later, and `solidValue` is high only while the span is open. All
   three are now asserted element by element, plus that each edge is counted exactly once across the
   whole run — which is what `previousIndex = index` buys.
2. **An analytic case and a reference convolution.** The analytic case is one item open across the
   entire padded window: every event index is identical, so every delta is zero and the only
   contribution is `solidValue`, which is 1. Every bar must therefore report exactly `1`, which
   isolates the solid term from the kernel and kills both solid-term mutants outright.
   The reference convolution transcribes the loop over the module's own already-pinned primitives
   (`sampleSmoothTotals` and `buildGaussianKernel`, both asserted directly) and compares value for
   value at four standard deviations. It is a reference construction in the sense used elsewhere in
   these notes: it proves that each named constant and index feeds where the docstring claims
   (`sigma = timeRate * stdDev`, the 2 in `2 * sigma^2`, `ceil(4 * stdDev)` bars of reach, 8 samples
   per bar, the centre at `halfWidth + bar * 8`, `i <= centre` reading the END edge, and the kernel
   indexed by `i - centre + halfWidth`). It does not prove the algorithm is the right one — only the
   artifact can say that, and the doc records the call shape as REPAIRED.
   One detail worth recording: the sweep needs a **small** standard deviation to catch the reach
   rounding. At `stdDev` 1.1 or 2 the outermost ring of samples that `ceil` adds over `floor` holds no
   live edges in this fixture, so the two round identically and the mutant survives. At `stdDev` 0.3
   (`4 * 0.3 = 1.2`, so two bars of reach and not one) the extra ring is live and both the rounding and
   the `4`→`3` mutant die.
   The `finalise` maximum needed its own fixture too: the existing one had its tallest bar in the
   middle, so dropping the `!done` term changed nothing. A rising ramp whose overshoot bar is the
   tallest now pins that the partial bar is excluded from the y-scale.
   Finally, `buildSmoothArea`'s selection pass is now asserted to be fed the *selection's* totals
   rather than the group iterator (its series is strictly below the aggregate at every bar and is not a
   copy of it), and `maxselvalue` is asserted to be reset, by seeding it with a stale `1e9` first.

### Survivors proved equivalent (8)

1. **`value >= maxselvalue` for `value > maxselvalue`** in `recordSelectionValues`, and the identical
   **`total >= maxvalue`** in `buildHistogram`. When the two are equal the guarded statement assigns
   the value the field already holds. The assignment is idempotent, so the extra iteration through it
   cannot be observed by any reader, and no side effect sits alongside it. Note this is only true
   because the `!isTrailingBar` term is `&&`-ed on: dropping *that* term is observable and is killed.
2. **`Math.max(0, centre - halfWidthSamples)` — the lower clamp is dead code.** `centre` is defined two
   lines above as `halfWidthSamples + barCount * SMOOTH_SAMPLES_PER_BAR`, so
   `centre - halfWidthSamples` is `barCount * 8`, and `barCount` starts at 0 and only increments. The
   expression is therefore non-negative on every iteration and the clamp never fires. Its sibling
   `Math.min(samples.length, centre + halfWidthSamples)` is NOT dead — dropping it is killed — because
   the padding is sized for the kernel's reach but the loop runs one bar past the range end, so the
   last bar's window does overrun the sample array. The clamp is kept: it is the symmetric partner of a
   live one, and a future change to how `centre` is derived would make it load-bearing again.
3. **`span.dt1 !== null && span.dt1 !== undefined && span.dt2 !== null && span.dt2 !== undefined`
   flipped to `||`** — which, since a value cannot be both `null` and `undefined`, is a tautology and
   therefore removes the guard entirely. And **the `dt2` half of the guard removed.** Both are
   unobservable: `toUtcTimestamp` returns `undefined` for `null`, `undefined` and anything else
   uncoercible (verified directly), and the body's test is `from < barEnd && to > barStart`. Either
   comparison against `undefined` is false, so the `&&` is false, so a half-open span reports "no
   overlap" whether the guard rejected it up front or the comparisons rejected it after. The guard is
   the honest statement of intent and reads far better than relying on `NaN`-style comparison
   semantics, so it stays. The suite's existing `{ dt1: JAN_01 }` assertion pins the *outcome*, which
   is the part callers depend on.
4. **`!Array.isArray(mark)` dropped from the span/bare discriminator.** With it gone an array mark takes
   the span branch, where `mark.dt1` is `undefined`, the presence guard fails and the result is
   `false`. With it present the array takes the bare branch, where `toUtcTimestamp(array)` is
   `undefined` and `undefined >= barStart` is `false`. Both paths return false for every array, so the
   term cannot be observed. It is kept because the docstring commits to "anything else is treated as
   the bare form, matching the artifact", and that statement should be true of the code as well as of
   the outcome.
5. **`if (activeSelectionIndex !== null)` widened to `!== undefined`**, in both `drawSelectionLines` and
   `drawSelectionAreas`. Under the mutant a `null` active index triggers one extra
   `drawSelectionLine(..., null, ...)` pass, but that call's first statement is
   `if (!histogram.hasSel[selectionIndex]) return`. `hasSel` is an array — it is built by
   `buildHistogram` / `buildSmoothArea` by assigning at integer indices from the selection iterator —
   so `hasSel[null]` is always `undefined`, the guard fires and the extra pass emits nothing. The
   mutant could only be caught by a `hasSel` carrying a literal `'null'` key, which no producer in the
   region can create. Worth flagging: the equivalence rests on the early return in the callee, not on
   the guard's own condition, so a `drawSelectionLine` later rewritten to paint before that check would
   silently start depending on this guard.

### What the run revealed about the suite's existing claims

One assertion was load-bearing for the wrong reason. The comment on

```js
assert.strictEqual(zeroed.calls.length, 3, 'a zero max still paints, clamped to maxbarh');
```

reads as coverage of the `|| 1` fallback, and it is not: with integer totals the fallback and the
divide-by-zero produce the same clamped height, and the mutant that deletes `|| 1` walked straight
through it. The assertion is correct and is kept — the clamping behaviour is real — but the fallback
now has its own fractional-total fixture next to it, and the comment says which is which.

Nothing else in the suite was asserting anything false. The remaining survivors were all absences
rather than errors: the century formatter, the `hiColours` validation path, the layer set's structure,
the selection area's y arithmetic, and essentially all of the convolution's arithmetic.
