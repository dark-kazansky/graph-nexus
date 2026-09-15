# The two open alternatives in `src/labelMetrics.js`

Both are **settled, against the alternative**. The current code is correct as it stands, so nothing in
`src/` changed; the assertions and comments that described the questions as open were updated, and the
evidence is now pinned by two new blocks at the end of `tests/label-layout.mjs`.

| # | Question | Verdict |
|---|----------|---------|
| i | should an `'inherit'` horizontal also continue a row (`chainsHorizontally`)? | **No.** Settled by `placeLabel` + `resolveHorizontal` + the item normaliser. |
| ii | should `continuesPreviousLine` read `getLastNonInheritedVertical()`? | **No.** Settled by `placeLabel`'s walked-`'next'` branch against `unitHeight`. |

The two are **linked, in one direction**: every `'inherit'` horizontal is a `vertical: 'next'` label, so
answering (i) "yes" would make `continuesPreviousLine` unreachable and question (ii) moot. Answering (i)
"no" leaves (ii) live. They are not linked the other way.

The decisive move in both cases was line 1 of the brief — the surviving **call sites**. `Gb` and `zb`
are called from exactly two places in the artifact:

```
12403   $b / measureLabelBounds      on(t, Gb).map(Pb)... on(e, zb).map(Fb)
22941   EI's d() / labelWidgets      on(e, Gb).map(Pb),  on(i, zb).map(Fb)
```

Both consumers group with the *same two predicates*, and one of them (`EI`) also **places** the labels.
That is what makes a single invariant bite on both questions:

> **What is reserved is what is drawn.** `measureLabelBounds` exists to tell `nodeWidgetBuilder` how
> large a node must be to contain its labels (`nodeWidgetBuilder.js:303, 494, 565`). `buildLabelWidgets`
> decides where those labels actually go. Both group with `Gb`/`zb`, so a reading of `Gb`/`zb` that makes
> the reserved extent differ from the drawn extent is wrong.

The current code satisfies the invariant exactly, on both inputs below. Each alternative breaks it by a
whole label's width or height. This is the same *kind* of evidence that settled the first two revisions
(a surviving consumer producing a visibly wrong result), not an appeal to symmetry or taste.

---

## (i) `chainsHorizontally` — an `'inherit'` horizontal does NOT continue a row

### Evidence 1: `placeLabel` tests the identical expression

Artifact 22923 (ported at `labelWidgets.js:207`):

```js
s.x = "next" === f ? o.x2 + p : mI({...a, horizontal: i}, t.width, c, u.width, o);
//     ^ raw horizontal        ^ previousBox.x2 + halfWidth   ^ group's horizontal substituted
```

`f` is the label's own resolved horizontal, `i` the *group's*. A label placed **beside its predecessor**
is exactly a label whose raw horizontal is `'next'` — which is exactly what `chainsHorizontally` tests.
An `'inherit'` label can never take that branch: it goes to `horizontalLabelOffset` with the group's
anchor, i.e. to where label 1 of the row already is. So "chained into the row" and "placeable in the
row" would come apart, and the labels overlap.

This is the same failure that condemned the `isOutside()` reading — measured then as two boxes both at
`x -5..5, y -7..10.12`.

### Evidence 2: an `'inherit'` horizontal only ever occurs on a `vertical: 'next'` label

Two surviving facts, neither in dispute:

- `resolveHorizontal`, artifact **22692**: `"next" === e && "next" === i && (i = "inherit")` — the
  horizontal becomes `'inherit'` precisely when the vertical is `'next'`. The port's comment at
  `labelAlignment.js:350` states the purpose: "`'inherit'` is how the rest of the pipeline distinguishes
  them."
- the item normaliser, artifact **1587**: `(xt(o) || ("left" === o || "centre" === o || "right" === o))`
  — a caller can supply a number, `'left'`, `'centre'` or `'right'` and nothing else. Neither `'next'`
  nor `'inherit'` can enter as a horizontal from outside.

Measured (`label-layout.mjs`, new block): a label styled `{ position: { vertical: 'next' } }` comes back
with `horizontal: 'inherit'`. So under the alternative, the *default* stacked caption — the commonest
label arrangement there is — chains horizontally instead, is never a group's first label, and
`continuesPreviousLine` never sees its `'next'`. `layOutLines`' stacking machinery (line index, stack
offset, `previousBox.y2` threading, `labelLines.at(-1)`) becomes dead code again. That was reason 2 for
the original revision; the alternative reinstates it.

### Evidence 3: reserved vs drawn, measured

Input: `[{vertical:'top',horizontal:'centre'}, {vertical:'next'}]`, node `80x40`.

| | reserved | drawn |
|---|---|---|
| current | width 14, height 34.24 | width 14, height 34.24 |
| alternative (one row) | width 28, height 17.12 | width 14, height 17.12 (labels overlap) |

The alternative reserves double the width for a single column and one line of height for two lines of
labels. Both halves of the invariant break at once.

**Implemented answer:** unchanged —
`export const chainsHorizontally = (previous, current) => 'next' === current.getPosition().horizontal;`

---

## (ii) `continuesPreviousLine` — the raw vertical, not `getLastNonInheritedVertical()`

### Where the two readings differ at all

`getLastNonInheritedVertical` walks past `'inherit'` and **stops at `'next'`** (artifact 22854). So the
readings agree whenever the first label's raw vertical is `'next'`, and can only differ when it is
`'inherit'` *and* the walk reaches a `'next'`. For that label to be a group's first label it must not
chain horizontally, i.e. it must name a horizontal explicitly. The smallest such input:

```js
[{ vertical: 'top', horizontal: 'centre' },   // line 1
 { vertical: 'next' },                        // line 2, stacks below
 { vertical: 'inherit', horizontal: 'left' }] // line 3: raw 'inherit', walk -> 'next'
```

Grouping: raw reading gives units `[2, 1]`; the alternative gives `[3]`. Reachable through the normal
API — `'inherit'` *is* an accepted vertical (normaliser, artifact 1586) — so this is not a hypothetical.

### The artifact places line 3 overlaid, not stacked

Artifact 22925-22929, the first-label branch (`r` is `0 === e`, i.e. is-first-in-line):

```js
if (r) if ("next" === d) s.y = o.y2 + m;            // raw 'next': BELOW the previous box
       else { const e = n.getLastNonInheritedVertical();
              s.y = "next" === e ? o.y1 + m : pI(e, ...); }   // walked 'next': the previous box's TOP
```

The artifact distinguishes the two cases itself, and gives the walked-`'next'` line `previousBox.y1` —
the same top edge as the line above. Measured: line 3 comes back at `y1 -1.32, y2 15.80`, byte-identical
to line 2. It is **overlaid**, not stacked. `labelMetrics`' own convention, stated in its header and
implemented in `groupWidth`/`groupHeight`, is that overlaid things take a maximum and stacked things sum.
`unitHeight` sums a unit's lines. Therefore an overlaid line must not be a unit member — which is the raw
reading.

### Reserved vs drawn, measured

| | reserved height | drawn height |
|---|---|---|
| current (raw vertical) | 34.24 | 34.24 |
| alternative (`getLastNonInheritedVertical`) | 51.36 | 34.24 |

51.36 − 34.24 = 17.12, exactly the overlaid line's height. Through `nodeWidgetBuilder` that is a node
one blank line taller than its contents, with the extra space at the bottom.

### Why the dead-function argument does not help the alternative

`Jb`/`Kb` were corroborated by the fact that the functions they call (`Qb`, `jb`) are referenced nowhere
else in the artifact, so a lost declaration must have called them. That argument was checked here and
does **not** apply: `getLastNonInheritedVertical` occurs twice in `test.js` — once in the returned method
table (22862) and once as a live call from `placeLabel` (22927). It has a surviving caller, so `zb` is not
needed to explain its existence.

**Implemented answer:** unchanged —
`export const continuesPreviousLine = (previous, current) => 'next' === current.labels[0].getPosition().vertical;`

---

## Honest limits of the above

- Both arguments lean on `unitHeight` (`Ub`), itself a reconstruction — the sum. If `Ub` were a maximum
  rather than a sum, the reserved-vs-drawn arithmetic in (ii) would change. `Ub`'s sum is corroborated
  separately by the `'middle'` special case in `measureLabelBounds`, which measures its lines with
  `groupHeight` individually and doubles all but the first; that only makes sense against a sum. It is not
  in the same bracket as the two questions settled here.
- Neither predicate's *declaration* has been recovered. What is established is that one of the two
  candidate readings makes a surviving consumer produce a wrong result, and the other does not. That is
  the standard the earlier revisions were held to.
- The reserved-vs-drawn invariant is itself an inference about intent — that `measureLabelBounds` is
  meant to bound the drawn labels. It is stated in `nodeWidgetBuilder.js:478` and is what auto node
  sizing needs to be true, so it is a weaker premise than a transcription but a much stronger one than
  symmetry.

## What would overturn this

A `Gb`/`zb` declaration recovered from another build, or a second artifact call site of either predicate
whose arithmetic requires the other reading. Nothing in the 28,824-line artifact currently does: the two
call sites listed at the top are all there are.
