# The seven unresolved mutants in `src/crossingSweep.js`

All seven are closed. **Five killed** by three new fixtures in `tests/suite-layered-layout.mjs`; **two proved
equivalent** by a differential sweep of **72,000 randomised layered graphs** plus a proof of the one fact the
guard depends on. Nothing in `src/` changed. The suite exits 0 and its final line is unchanged.

| # | mutant | disposition |
|---|--------|-------------|
| 1 | `countCrossingsBetweenLevels(working, at, …)` → `at + 1` | **killed** — fixture A |
| 2 | `crossings += …` → `crossings -= …` | **killed** — fixture A |
| 3 | `crossings < previousCrossings` → `<=` | **killed** — fixture B |
| 4 | `previousCrossings = crossings` → `previousCrossings = Infinity` | **killed** — fixture B |
| 5 | `at < round + 2` → `at < round + 1` | **killed** — fixture C |
| 6 | `crossings > 0 && edgeCount …` → `>= 0 && …` | **equivalent** — proof + 72,000-graph sweep |
| 7 | `crossings = 0` → `crossings = 1` (accumulator init) | **equivalent** — same argument, same sweep |

Driver, all seven in one batch:

```
node tests/mutate.mjs src/crossingSweep.js tests/suite-layered-layout.mjs '[…]' \
  'suite-layered-layout: all assertions passed'
→ baseline OK; 5 killed, 2 survived (guard-gte0 | init-1)
```

---

## Why the previous session found nothing: the generator, not the reasoning

The recorded 200,000-fixture search reported **zero** hits. The method note guessed the fixtures were all
already settled on arrival. That is close: the earlier generator was restricted to 2–4 levels with every node
linked on both sides, which converges in one or two rounds and leaves the round-to-round bookkeeping with
nothing to disagree about.

The generator used here varies level count 2–7, level width 1–7, link density 0.15–0.9 drawn per fixture,
pinned `col` values on 0–2 nodes, 0–2 `duType` dummy chains on middle levels, unlinked nodes and disconnected
components (a level pair can end up with no links at all), and both directions. On the headline 25,000-graph
run:

```
original reorders: 24,130 / 25,000     scored (snapshot taken): 6,488
```

So **96.5% of fixtures are graphs the sweep actually changes the ordering of**, and 26% reach the scored phase
at all. That is the count the method note asked for, and it is nowhere near zero — the generator is not the
problem this time. Five of the seven fell out immediately.

## The sweep

Copy `src/crossingSweep.js` to `/tmp`, rewrite its relative imports to absolute paths into the repo's `src/`
so the copy links against the *same* dependency instances, apply one mutation, import original and mutant
together, and compare a full observation per fixture: the returned ordering, whether the caller's own array
came back by identity, the caller's array after the call, every item's final `orderPos` and `barycenter`, and
any thrown error. Byte-for-byte on the serialised observation.

| parameter set | observations |
|---|---|
| default, `edgeCount` random 9999/10000 | 2,000 |
| default, `edgeCount` 9999 | 20,000 |
| default, `edgeCount` 9999 | 25,000 |
| every node linked across every gap, `edgeCount` 9999 | 15,000 |
| density 0.9, widths ≤ 4, `edgeCount` 9999 | 10,000 |
| **total** | **72,000** |

**Controls.** Two mutants in the same bookkeeping, both killed by the previous session's four-level fixture,
were carried through every run: `extraPasses = !allSettled` → `= allSettled`, and
`crossings < previousCrossings` → `>`. They diverged in every parameter set — 17,826 and 2,356 on the
25,000-graph run, 12,595 and 5,149 on the fully-covered run. The sweep discriminates.

Divergence counts, 25,000-graph run:

```
acc-at+1              652      CONTROL-extraPasses   17,826
acc-minus           3,543      CONTROL-cond-gt        2,356
cond-lte               81
guard-gte0              0
prev-inf              229
window-round+1        177
init-1                  0
```

---

## Killed — 1 and 2, the accumulator (fixture A)

```js
deepFixture([3, 3, 2], [[0,0,1],[0,1,1],[0,2,0],[0,2,2],[1,0,0],[1,2,1],[1,1,0]])
reduceCrossingsBySweeping(levels, items, 9999, 'ascending')
```

| | middle level | crossings |
|---|---|---|
| original | `n1_0 n1_2 n1_1` | 1 |
| `at + 1` | `n1_0 n1_1 n1_2` | 2 |
| `-=` | `n1_0 n1_1 n1_2` | 2 |

The score decides how many rounds run, and the ordering returned is the snapshot taken at the top of the last
round — so a wrong score lands on a different snapshot. `at + 1` shifts the sum by one gap: the top gap falls
off the end and returns 0, and the gap just above the seed level is never counted. `-=` drives the sum
negative, so every round looks like an improvement. Found by the sweep, then minimised by dropping links while
the divergence survived; all seven links are required. The assertion pins the ordering and the count of 1.

## Killed — 3 and 4, the loop condition (fixture B)

```js
deepFixture([2, 5, 2, 1], [[0,1,1],[0,1,2],[0,0,1],[0,0,3],[0,0,0],
                           [1,2,1],[1,2,0],[1,3,1],[1,0,0],[1,4,1],[2,0,0]])
reduceCrossingsBySweeping(levels, items, 9999, 'ascending')
```

| | top level | middle | crossings |
|---|---|---|---|
| original | `n0_0 n0_1` | `n1_0 n1_1 n1_2 n1_3 n1_4` | 2 |
| `<=` | `n0_1 n0_0` | `n1_0 n1_2 n1_1 n1_3 n1_4` | 2 |
| `previousCrossings = Infinity` | `n0_1 n0_0` | `n1_0 n1_2 n1_1 n1_3 n1_4` | 2 |

`<=` lets a round that merely *matches* the previous score run again, so the loop goes one round further;
`= Infinity` makes every finite score look like an improvement, so the loop runs to `MAX_ROUNDS`. Both leave
the count at 2 — the sweep has converged by then — and differ only in the **ordering**, which is why the
ordering is what is asserted and why a count-only assertion could never have caught them. This is the case
the earlier generator could not produce: it only bites where the scored rounds are *not* all identical.

## Killed — 5, the tolerance window (fixture C)

```js
deepFixture([3, 5, 5, 2], [[0,1,0],[0,0,3],[0,1,4],[0,2,1],[0,0,4],
                           [1,0,3],[1,1,4],[1,3,0],[1,3,3],[1,4,1],[1,3,4],
                           [2,0,0],[2,1,1],[2,4,1]])
reduceCrossingsBySweeping(levels, items, 9999, 'ascending')
```

Original leaves **3** crossings; `at < round + 1` leaves **2**. A mutant that produces a *better* answer, so
only an exact-ordering assertion catches it. The fixture never settles — the caller's own array comes back by
identity — and that is exactly the regime the window decides, which is why the previous session's argument
("once the extra passes go off, `round` has already outgrown the window") is beside the point: the window is
observable in the rounds *before* they go off, on a graph that never gets past them. The 3-to-2 shift matches
the neighbouring-mutant observation the previous session recorded and could not place.

Fixture C also settles the previous session's note that the window is unobservable while `extraPasses` is on
because the permissive upward call is overwritten by a strict call over the same array. That is true of the
*array*, but the permissive call also writes `barycenter` and `orderPos` on the items, and the strict call
bails out at the first node lacking a barycenter rather than overwriting everything. Three gaps and two
five-wide middle levels are the minimum for that residue to survive into the next round.

---

## Equivalent — 6 and 7, and why they are the same mutant

`guard-gte0` (`crossings >= 0`) makes the swap refinement run when the exit score is 0. `init-1`
(`crossings = 1` instead of `0` at the top of a scored round) offsets every scored round's score by exactly
+1: the loop condition compares two consecutive scored rounds, so `(1+a) < (1+b) ≡ a < b` and the round count
is untouched, and the first scored round's `previousCrossings` is `Infinity` either way. The *only* thing the
offset changes is that `crossings > 0` now passes when the true score is 0. **Both mutants differ from the
original on exactly one condition: the exit score is 0 and the swap refinement can still change the returned
arrangement.** One argument closes both.

**Step 1 — refinement is provably a no-op on a crossing-free arrangement.** `refineLevelBySwaps` keeps a swap
only when `before > after`, where `before` is the crossing count over the edges that differ between the pair.
If the arrangement's total is 0 then every such partial count is 0, so `before <= after` for every pair and
every swap is rolled back. `refineAllLevelsBySwaps` then exits on its first round with `improvement === 0`.
No appeal to measurement here; it follows from the code.

**Step 2 — a round's score is the exact total crossing count of the arrangement that round ends with.** In a
scored round `extraPasses` is false, so the upward loop runs `at = length-1 … seedLevel+1`, and iteration `at`
reorders level `at - 1` and then measures gap `at`. Level `at` was last reordered by iteration `at + 1`.
After iteration `at`, only levels `at - 2` and below are touched. So at the moment gap `at` is measured, both
levels bounding it are already in their final state for the round and never change again. The sum over
`at = seedLevel+1 … length-1` is therefore the true total of the round's end state. Gaps at or above
`seedLevel` are excluded, and contribute 0 because every level above `seedLevel` is empty by construction.

Checked directly anyway, by instrumenting the loop to compare the accumulated score against a fresh total
measured at the end of each round: **21,371 scored rounds, 0 mismatches.**

**Step 3 — so a zero exit score means the returned arrangement is crossing-free.** The round's end state is
the next round's snapshot, so `previousCrossings` at any point is the exact crossing count of the snapshot
currently held. The loop exits on `crossings >= previousCrossings`; if `crossings === 0` then
`previousCrossings === 0`, and `previousCrossings` is the count of the arrangement that comes back. By step 1
refinement cannot touch it. Note the exit cannot happen on the first scored round, whose `previousCrossings`
is `Infinity` — so there is always a preceding scored round to supply the snapshot's count.

Corroborated on the sweep: **765 fixtures exited with a score of exactly 0**, and in **0** of them was the
returned arrangement anything other than crossing-free, and in **0** of them did forcing refinement change the
output.

`tests/suite-layered-layout.mjs` now pins the conjunction step 3 establishes — a fixture that is scored, exits
with a zero score, and comes back crossing-free — so that if a future change ever makes a zero-scoring round
return an arrangement with crossings in it, the guard becomes a real bug and there is an assertion sitting on
it. The assertion cannot kill either mutant; that is the point of calling them equivalent.

### The one residual caveat, stated rather than papered over

Step 3 assumes the loop exits through its *condition*. It can also exit through `round++ < MAX_ROUNDS`, and a
cutoff while still improving would leave `crossings === 0` with `previousCrossings > 0` — a dirty snapshot
returned, and both mutants would then diverge. Probed for directly over **32,000** observations including
deliberately deep and sparse parameter sets (up to 25 levels, density 0.06): **0 exits at `MAX_ROUNDS` with a
finite score**, improving or otherwise. Structurally it needs the sweep to stay unsettled for ~95 rounds and
*then* improve for several more, and rounds only stay unsettled while some node has no barycenter at all — a
condition that in this module belongs to permanently isolated nodes, which never settle at any round. Reaching
the hole therefore needs a graph that settles late *and* then shaves crossings one at a time for dozens of
rounds. Not observed, and not proven impossible. If it matters, closing it properly means making the
accumulated score observable, which changes the module's return value.
