# Mutation evidence: `tests/suite-layered-layout.mjs` — three of its fifteen modules

`src/networkSimplex.js`, `src/barycenterOrdering.js`, `src/crossingSweep.js`.

Driver: `node tests/mutate.mjs <target> tests/suite-layered-layout.mjs <mutants> 'suite-layered-layout: all assertions passed'`.
Every mutant was hand-authored against the source text. Mutants the driver reported as `SKIP` (a `find`
matching more than once) were re-authored with enough surrounding context to be unique and re-run, so
nothing in the counts below silently tested nothing.

**170 mutants run, 150 killed, 20 survived.** 74 new assertions were added to
`tests/suite-layered-layout.mjs`; nothing in `src/` was changed.

| module | run | killed | survived | of which proved equivalent | of which genuine gaps |
|---|---|---|---|---|---|
| `src/networkSimplex.js` | 53 | 51 | 2 | 2 | 0 |
| `src/barycenterOrdering.js` | 59 | 53 | 6 | 6 | 0 |
| `src/crossingSweep.js` | 58 | 46 | 12 | 5 | 7 |

The seven genuine gaps are all in one place — `reduceCrossingsBySweeping`'s round-scoring bookkeeping —
and they share one cause, set out under that module below. They are recorded rather than papered over.

---

## What the mutation run revealed about the suite itself

The suite was not asserting anything **wrongly**. Every existing assertion survived unchanged and every
existing expected value was correct. What it was doing was asserting three modules' *outcomes* on inputs
that never reach their interesting code, and the shape of that is worth stating because each case is a
template for the same mistake elsewhere.

- **Three whole regions of code were never entered.** `optimiseLayering`'s exchange loop, and almost all
  of `seedFromExistingDrawing`, ran zero times across the entire suite. Sixteen mutants in those regions
  survived as a block. In the simplex case the reason is a genuine surprise: `buildTightTree`'s
  level-shifting already leaves every fixture in the suite optimal, so `findNegativeCutEdge` returns
  `undefined` on the first call and the loop body is skipped. The suite's own comment on the
  layer-a-component fixture — "simplex pulls `c` down next to its only neighbour" — is *true* but
  attributes the improvement to the wrong phase: the tight-tree builder did it, not the exchange step.
  An exchange has to be provoked by handing `optimiseLayering` a tree directly.
- **Two levels cannot exercise a sweep.** Every `crossingSweep` fixture had exactly one gap between
  levels, which makes the downward and upward passes see the same pair and the extra strict passes
  redundant. `extraPasses`, `allSettled` and the round tolerance window are all invisible at that depth.
  Four levels were needed, and a `deepFixture(widths, links)` helper was added to build them.
- **A helper that makes two distinct fields equal hides which one is read.** `threeParents` set every
  parent's `barycenter` equal to its `orderPos`, so the mutant reading a neighbour's `barycenter` where
  the code reads `orderPos` was byte-identical. One fixture with `orderPos: 2, barycenter: 7` settles it.
  The same pattern applied to `col`: `directionSign` reaches only the `col` tie-break, and no sweep
  fixture pinned a column, so inverting the sign was unobservable — the suite even asserted ascending and
  descending produce the same ordering, which is correct but only because nothing was pinned.
- **A negative example was needed to pin a constant, not just a positive one.** The swap refinement was
  asserted only through fixtures where it happened to be a no-op, so `REFINEMENT_EDGE_LIMIT = 0` survived.
  Asserting `edgeCount` 9999 and 10000 against the *same* arrangement pins both the limit and the strict
  `<`.
- **Return identity is a cheap observable and it was under-used.** `reduceCrossingsBySweeping` returns the
  caller's array or a snapshot. Two mutants that changed nothing else changed exactly that
  (`allSettled = true` after the downward sweep, and the seed-level default). `assert.strictEqual(result,
  levels)` on a fixture that must not be snapshotted turned out to be the only assertion that could see
  them.

And one substantive fact about `networkSimplex` that the mutants forced into the open, now pinned in the
suite: **`buildTightTree` does not build a tree of tight edges.** Both absorb branches read
`(headIsInside || leastSlack === 0)`, and the first disjunct absorbs the chosen edge at *any* slack. Two
fixtures now demonstrate it — one where a tree edge ends up spanning five levels, one where it spans zero
— and in both cases requiring tightness instead makes the recursion non-terminating, so the looseness is
load-bearing rather than incidental.

---

## `src/networkSimplex.js` — 53 run, 51 killed, 2 survived

Killed across every helper: `slackOf` (constant, sign, dropped `Math.abs`), `setInTree`'s `eMap`
indirection, `addBothEnds`, `growTightTree`'s tightness test / endpoint selection / recursion /
already-in-tree branch, `seedTightTree`'s seed predicate and leftover-candidate filter,
`buildTightTree`'s spanning test, least-slack selection, tie handling, shift direction and all four
filter branches, `cutValueAndTailSegment`'s tree-edge restriction, visited guard, both signed counts and
the `reachedHead` abandonment, `findNegativeCutEdge`'s scan and sign, `normaliseLevels`' min/max/rebase
and inclusive bound, and `optimiseLayering`'s crossing test, entering-slack guard, `Math.min`, shift sign,
tightness test and tree-membership swap.

Nine assertion blocks were added. The ones that did the most work:

- **A two-hop chain and a diamond for `growTightTree`.** The existing fixture had every tight edge
  incident to the root, so removing the recursion entirely was byte-identical, and the
  `visited && inTreeVertices[other]` branch — the branch that makes the tree *maximal* rather than merely
  spanning — was never taken. The diamond `a->b, a->c, b->d, c->d` with `b` and `c` on one level reaches
  `c` through `d` and finds `a->c` closing back; that edge is only recorded by the branch in question.
- **A seed fixture with one tight component and one slack edge.** `seedTightTree`'s predicate is "has a
  tight edge"; inverting it is invisible whenever the whole graph is one tight component, because a
  depth-first walk from any vertex then reaches the same tree. With `a-b` tight and `c-d` slack, seeding
  on the wrong predicate lands on `c` and returns an *empty* vertex set.
- **A tie whose two edges touch the tree from opposite ends.** `a->c` (tail inside) and `d->b` (head
  inside), both at slack 1. The code takes `headIsInside` from the *first* of the tie; keeping only the
  last takes its flag too and shifts the tree the other way, ending with `d` at level 5 instead of 3. The
  `inTree` array is identical in both cases, so only the exact levels distinguish them.
- **An actual simplex exchange.** `x1 a->b` as the sole tree edge with two edges running back into `a`;
  the cut value is `-1`, the entering edge is the one with slack to give, and the tail segment `{a}` moves
  down by 2. Six mutants died on this one fixture. Both halves are asserted: levels alone cannot tell
  "the entering edge joined the tree" from "it was ignored", and `inTree` alone cannot tell the shift's
  direction or size.

### Survivor 1 — `if (leastSlack > 0)` → `>= 0`. Proved equivalent.

At `leastSlack === 0` the shift is `headIsInside ? -0 : 0`, and the loop body is `levels[vertex] += shift`.
Adding `+0` or `-0` to any number is the identity: `x + 0 === x` and `x + -0 === x` for every finite `x`,
and the only value for which the *sign* of zero could survive is `-0` itself, which cannot arise because
levels enter the function as integers from `assignLevelsByPeeling` and are only ever changed by integer
addition. The mutant therefore executes an extra loop that writes each level back unchanged. The
`leastSlack === Infinity` path (the documented disconnected case) satisfies both forms of the guard.

### Survivor 2 — `entering.length = 0` removed. Empirically equivalent; argument below.

`leastSlack` is redeclared inside the loop, so the only thing a stale `entering` list can affect is the
`entering.forEach` at the end of the round, which re-tests each edge for tightness and, if tight, adds it
to the tree. A round-1 entering edge is therefore only observable in round 2 if it is *not* tight at the
end of round 1 but *is* tight at the end of round 2, while also not qualifying for round 2's own entering
list. That is a narrow conjunction and it may well be unsatisfiable, but the proof is not clean enough to
assert, so it was tested instead.

A sweep of 400,000 randomised graphs over 3–6 vertices with random hand-built `inTree` masks was run
against instrumented copies of the module, keeping only the **3,198 observations in which
`optimiseLayering` actually performed more than one exchange** (up to 8 rounds; single-round runs cannot
discriminate). Byte-identical on all 3,198. A control mutant in the same harness and the same 3,198
observations — `Math.min` → `Math.max` on `leastSlack` — diverges on **all 3,198**, so the sweep does
discriminate. Recorded as an empirical equivalence, not a proof.

---

## `src/barycenterOrdering.js` — 59 run, 53 killed, 6 survived

Killed across the whole module: `NO_BARYCENTER`, both weighting rules and their guards, the default
weight, the strict-mode bail and its `break`, the unusable-neighbour `continue`, the weighted mean and
both accumulator seeds, the first-node pin (index and value), the anchor flag in all three directions,
`gapLength` in both directions, the previous-anchor lookup, `Math.min`/`Math.abs` in the interpolation,
the step divisor and its `Infinity` fallback, both ends of the interpolation loop, the interpolated value,
`lastAnchor`'s advance, all four `col` tiers including the counter-intuitive polarity, the incremental
context tier and both of its `newNodes` tests, the barycenter comparator, `compactOrderPositions`, the
return value, and sorting a copy instead of in place.

Three assertion blocks were added: the `orderPos`-versus-`barycenter` fixture described above; a
strict-mode fixture asserting that the bail leaves *both* nodes untouched (the return value is `false`
either way, so it cannot show that the `break` abandons the whole level); and a descending pair of
interpolation anchors (9 at the front, 0 at the back), which is the only arrangement in which the
interpolation loop's start index is observable — see below.

### Survivor 1 — `Math.abs(parent.level - child.level)` → `Math.abs(child.level - parent.level)`. Proved equivalent.

`Math.abs(x - y) === Math.abs(y - x)` for all numeric `x, y`, including the `NaN` case (both sides `NaN`)
and the orphaned-chain case where `parent === child` (both sides `0`, hence weight `Infinity` either way,
which the suite already pins).

### Survivor 2 — `let lastAnchor = -1` → `0`. Proved equivalent.

`lastAnchor` is only read as `at - lastAnchor - 1` and `ids[lastAnchor]`, both inside `if (gapLength > 0)`,
and both only after at least one anchor has been recorded. Index 0 is *always* an anchor: `isAnchor`
starts `true` and the only assignment to `false` sits in the final `else`, which requires `at !== 0`
(the `at === 0` branch catches that case first). So either the loop `break`s at index 0 — in which case
`lastAnchor` is never read at all — or `lastAnchor === 0` after the first iteration under both versions.
Its initial value is unreachable. (Note in passing: this is also why the `-1` cannot cause the
`ids[-1]` lookup it looks like it might.)

### Survivors 3–6 — the stable tie-break is redundant code. Proved, and recorded rather than removed.

Four mutants, all of the same thing:

- `originalIndex[id] = at` → `= 0`
- moving `originalIndex[id] = at` to after the strict-mode bail
- `return originalIndex[leftId] - originalIndex[rightId]` → `return 0`
- deleting the `originalIndex` bookkeeping entirely

`Array.prototype.sort` has been **required to be stable** since ES2019, so elements the comparator calls
equal retain their relative input order — which is precisely their `originalIndex` order. The explicit
tie-break therefore computes an ordering the sort would have produced anyway. Removing it is not
detectable; *reversing* it is, which is why `originalIndex[rightId] - originalIndex[leftId]` was killed.

Evidence to the same standard as the `handlerRegistry` note: **20,000 randomised observations** —
1–4 parents at deliberately duplicated positions, 1–6 children with random degree, random `col` pins,
random carried barycenters, both modes of `allowUncomputed`, both direction signs, with and without an
incremental context — comparing the returned flag, the sorted id list, every barycenter and every
`orderPos`. All four mutants are byte-identical **individually and applied all at once**; the control
(reversing the tie-break) diverges on 1,153 of the 20,000.

All four are kept. The *guarantee* is real and stays asserted — the suite's "ties fall back to the
original index, so the sort is stable" block is a contract callers depend on — it simply comes from the
language, not from this expression. Worth flagging loudly for the same reason as `handlers.slice()`: a
future rewrite to a sort that is not stable would silently start depending on this line.

---

## `src/crossingSweep.js` — 58 run, 46 killed, 12 survived

Killed: `MAX_ROUNDS`, the refinement limit and both halves of its guard, `directionSign`, the seed-level
search and its `break`, the early return and its bound, the busiest-node sort, the incremental-context
branch, the `allSettled` scoring guard, the deep clone, both sweep loop bounds, the strict/permissive
flags and neighbour sides of all four barycenter calls, `allSettled = settled`, the unsettled flag,
`extraPasses = !allSettled`, the loop's `crossings === Infinity` disjunct and its direction, the round
counter, the snapshot guard and its adoption, the final return value, and — after nine new blocks — the
whole of `seedFromExistingDrawing`: the dummy guard and its `return`, the level fraction in three
different wrong forms, both collapse rules and their order, the interpolation ends, the whole-group test,
the new-or-group guard, the existing-neighbour test, the parents-before-children search order and its
`break`, and the per-level sort by coordinate.

Nine assertion blocks were added, including a four-level fixture asserting the sweep alone gets 10
crossings down to 2, a fixture whose caller's own array must come back by identity, the 9999/10000
refinement pair, a `col`-pinned ascending/descending pair, and four `seedFromExistingDrawing` fixtures
(chain interpolation, both collapse rules, a new dummy, an orphaned chain, a new node borrowing from an
existing neighbour, a partly-new group, and a three-sibling level ordered purely by coordinate).

### Survivors proved equivalent — 5

- **`barycenter = 0` → `1` and → `-5` on the seed node.** The pin exists to make the seed node *have* a
  barycenter rather than `NO_BARYCENTER`; the value is discarded almost immediately. The first pass that
  orders the seed level finds that node at index 0 with no settled neighbours, so `weightTotal` is 0 and
  the `at === 0` branch overwrites the carried value with 0 — under both versions. Consistent with this,
  the control that pins `Infinity` instead of a finite value diverges on **8,000 of 8,000** randomised
  multi-level fixtures while `1` and `-5` diverge on none.
- **`orderPos = 0` → `1` on the seed node.** The first read of the seed level's `orderPos` values happens
  in the first downward pass, at which point every node on the seed level *except* the pinned one still
  has `barycenter === NO_BARYCENTER` and is skipped by the neighbour loop. The pinned node is therefore
  the sole contributor to every one of its children, so each child's barycenter is exactly that constant —
  the same constant for all of them. They tie under any value, and the ordering is unchanged. Every later
  pass reads positions that `compactOrderPositions` has since rewritten. Deleting the assignment outright
  is likewise byte-identical over 8,000 observations, which is the same argument seen from the other side.
- **`let crossings = Infinity` → `0` before the loop.** The pre-loop value is read exactly once, as
  round 1's `previousCrossings`. `allSettled` is initialised `false`, so round 1 takes the
  `crossings = Infinity` branch, and the loop condition's first disjunct `crossings === Infinity`
  short-circuits before `previousCrossings` is consulted. From round 2 on, `previousCrossings` holds
  round 1's value. The initial value never influences a decision.
- **`const childLevel = child.level || 0` → `|| 1`.** Reached only when `child.level` is falsy. For a
  well-formed chain the child end is strictly *below* the parent end, so its level is at least 1; the one
  way the branch is entered with equal levels is an orphaned chain, where `parent` and `child` are the
  same object and `towardsChild * x + (1 - towardsChild) * x === x` for any fraction. The suite now pins
  that case (`orphan.x` stays 42).
- **`let towardsChild = 0.5` → `0`.** The same-level fallback, by the same argument: with a well-formed
  chain the guard's else branch is only entered for an orphaned chain, where the fraction cancels out. It
  is observable only on a chain whose two real ends sit on one level, which the dummy-insertion phase
  cannot produce, and no assertion was invented for input the artifact never handles.

### Survivors that are genuine gaps — 7

All seven live in the round-scoring bookkeeping: the accumulator `crossings += countCrossingsBetweenLevels(working, at, itemsById)`,
the loop condition `crossings < previousCrossings`, the refinement guard `crossings > 0`, and the
tolerance window `at < round + 2`.

- `crossings += ...` → counting the gap below instead (`at + 1`)
- `crossings += ...` → `crossings -= ...`
- `crossings < previousCrossings` → `<=`
- `crossings > 0 && ...` → `>= 0 && ...`
- `previousCrossings = crossings` → `previousCrossings = Infinity`
- `at < round + 2` → `at < round + 1`

**Why they survive, as far as it can be established.** Two facts constrain them, both measured rather
than assumed:

1. **The accumulator only runs after the sweep has settled, and a settled arrangement is a fixed point.**
   Successive rounds then produce the identical ordering and the identical score, so mutants that only
   change *how many* fixed-point rounds run, or *which* gaps the score sums, cannot change the ordering
   the snapshot holds. This covers the `<=`, the `previousCrossings = Infinity`, the `at + 1` and the
   `-=` mutants. It does not cover a mutant that changes whether the settled phase is reached at all,
   which is exactly why `MAX_ROUNDS = 0/1` and `crossings > previousCrossings` were killed.
2. **By the time a round is scored, the swap refinement has nothing left to do.** A search over
   **200,000** randomised fully-covered fixtures (2–4 levels, every node linked on both sides, both
   directions) looked for a single case that is both *scored* (a snapshot exists, so the accumulator ran)
   and *improvable by the refinement* (`edgeCount` 9999 and 10000 give different orderings). **Zero
   hits.** So when the `crossings > 0` guard is reached with a finite value, refinement is a no-op, and
   `>= 0` versus `> 0` cannot matter; likewise the accumulator's sign cannot matter through that guard.

A further **40,000 scored observations** (fixtures filtered to those where a snapshot was taken, so the
branch is definitely live) found no divergence for any of the six, while two mutants in the same batch and
the same observations — `extraPasses = allSettled` and `crossings > previousCrossings` — diverge on 181
each and were subsequently killed by a new four-level fixture. The harness discriminates; these six are
simply not discriminated by it.

**This is recorded as a gap, not an equivalence.** The arguments above rest on "a settled sweep is a fixed
point" and on an exhaustive-in-practice search, neither of which is a proof, and one earlier hit found
during the search showed `extraPasses` — a neighbour of these in the same bookkeeping — changing the
final crossing count from 3 to 2. The honest position is that the scoring bookkeeping is
under-constrained: the suite pins what the sweep *produces* and, now, that scoring happens at all, but it
does not pin the score itself. Fixing that properly needs the accumulated `crossings` to become
observable, which would mean changing the module's return value — a behaviour change, so not done here.

The `at < round + 2` mutant deserves its own note. In every round where `extraPasses` is true the
permissive upward call is immediately followed by a strict call over the *same* array, which overwrites
its result — so the window's width is unobservable for exactly as long as the extra passes are on. Once
they go off, `round` has already passed the settling round and the window admits everything either way.
That is close to an argument; it is left with the gaps because the "already passed" step is not proven.

---

## Reproducing

```
node tests/mutate.mjs src/networkSimplex.js      tests/suite-layered-layout.mjs '<mutants>' 'suite-layered-layout: all assertions passed'
node tests/mutate.mjs src/barycenterOrdering.js  tests/suite-layered-layout.mjs '<mutants>' 'suite-layered-layout: all assertions passed'
node tests/mutate.mjs src/crossingSweep.js       tests/suite-layered-layout.mjs '<mutants>' 'suite-layered-layout: all assertions passed'
```

Batches of ten. Several `networkSimplex` mutants turn `buildTightTree`'s or `optimiseLayering`'s
recursion unbounded and are reported killed by the driver's 20s timeout or by a `RangeError`, which is
correct but slow — expect a batch containing one of those to take a couple of minutes.
