/**
 * Measuring how much room a node's labels need, and where.
 *
 * Labels are grouped into runs, each run resolved to a concrete position, and the runs then measured along both
 * axes. The two axes are measured **differently**, which is the key thing to understand here:
 *
 *   - **Widths sum.** Labels in a group sit side by side, so a group's width is the total of its labels'.
 *   - **Heights take the maximum.** Labels in a group are overlaid vertically, so a group's height is the tallest.
 *
 * The two filtering conventions differ to match: width truncates the group at the *last* label matching a predicate
 * (because everything up to it still occupies horizontal space), while height simply *filters* to the matching
 * labels (because a non-matching label contributes no vertical extent).
 *
 * Refactored from the minified bundle:
 *   Ob -> remainingExtent        Zb -> remainingHeight      Db -> remainingWidth
 *   Pb -> resolveLabelGroup      Fb -> toLabelLineGroup     Wb -> groupWidth
 *   Nb -> groupHeight            jb -> verticalAnchorOf     Qb -> horizontalAnchorOf
 *   Hb -> stretchAnchorOf        _b -> centredExtent        tx -> mergeMaxMargins
 *   $b -> measureLabelBounds
 */

import {
  findLastIndex, groupBy, groupConsecutive, isFiniteNumber, maxOf, sumOf, withDefaults,
} from '../chart/coreUtils.js';

/**
 * How much of an extent is left for content, after a fixed position and margins.
 *
 * `primary` wins if it is a number; otherwise `fallback` is tried. Neither being numeric means no position was
 * fixed, so nothing is subtracted for it.
 */
export function remainingExtent(primary, fallback, total, offset, margins) {
  let remaining = total - offset;

  if (isFiniteNumber(primary)) remaining -= primary;
  else if (isFiniteNumber(fallback)) remaining -= fallback;

  return remaining - margins;
}

/** Vertical room left for a label, accounting for top and bottom margins. */
export function remainingHeight(label, fallback, total, offset) {
  const margin = label.getMargin();
  return remainingExtent(
    label.getPosition().vertical, fallback, total, offset, margin.top + margin.bottom,
  );
}

/**
 * Horizontal room left for a label.
 *
 * Note the offset is hard-wired to 0 here while the vertical version takes one — horizontal placement has no
 * equivalent of the vertical offset the caller passes.
 */
export function remainingWidth(label, fallback, total) {
  const margin = label.getMargin();
  return remainingExtent(
    label.getPosition().horizontal, fallback, total, 0, margin.left + margin.right,
  );
}

/**
 * Resolves a run of labels to a single positioned group.
 *
 * A label's vertical position may be `'next'` (stack below the one before) or `'inherit'`, neither of which is a
 * place. Both are resolved by walking **backwards** through the label chain until a label with a concrete vertical
 * position is found.
 *
 * If that walk happened *and* landed on a **number**, the result is reported as `'next'` rather than the number. An
 * absolute coordinate cannot be inherited meaningfully — the continuation belongs below its predecessor, not at the
 * same coordinate — so `'next'` is the honest answer.
 *
 * The `wasUndefined` flags are carried through untouched: callers need to know whether a position was chosen by the
 * user or defaulted, which the resolved value alone no longer says.
 *
 * HAZARD, not corrected. The backward walk has **no cycle guard and no null check**. A label whose chain never
 * reaches a concrete vertical position loops forever, and one whose `getPreviousLabel()` returns null throws a
 * `TypeError`. Whether either is reachable depends on how the chain is built, which is outside this module.
 *
 * @param {Array<object>} labels a run of adjacent labels
 * @returns {{type: string, labels: Array, position: object}}
 */
export function resolveLabelGroup(labels) {
  const first = labels[0];
  const horizontal = first.getLastDefinedHorizontal();

  let { vertical } = first.getPosition();
  const { verticalWasUndefined, horizontalWasUndefined } = first.getPosition();

  let at = first;
  let walked = false;

  while (vertical === 'next' || vertical === 'inherit') {
    walked = true;
    at = at.getPreviousLabel();
    vertical = at.getPosition().vertical;
  }

  // An inherited absolute coordinate becomes a relative "below the previous one".
  if (walked && typeof vertical === 'number') vertical = 'next';

  return {
    type: first.isOutside() ? 'outside' : 'inside',
    labels,
    position: { vertical, horizontal, verticalWasUndefined, horizontalWasUndefined },
  };
}

/** Wraps a run of positioned groups as one stacked unit. */
export function toLabelLineGroup(groups) {
  return { type: groups[0].type, labelLines: groups };
}

/**
 * The horizontal space a group occupies.
 *
 * Widths **sum**, because the labels sit side by side. An optional predicate truncates the group at the **last**
 * matching label rather than filtering: every label up to that point still takes horizontal room, whether it matches
 * or not. With no match the group contributes nothing, since `findLastIndex` returns -1 and the slice is empty.
 *
 * A numeric horizontal position is added on as an offset. For the named `'left'` and `'right'` positions the first
 * label's border width is **subtracted**, because an edge-anchored label overlaps the node's own border rather than
 * sitting outside it.
 */
export function groupWidth(group, matches) {
  let labels = group.labels;

  if (matches) {
    // Truncate, not filter: earlier labels still occupy width.
    labels = labels.slice(0, findLastIndex(labels, matches) + 1);
  }

  const horizontal = group.position.horizontal;
  const offset = typeof horizontal === 'number' ? horizontal : 0;

  let width = sumOf(labels, label => label.getLayoutSize().width) + offset;

  if (horizontal === 'left' || horizontal === 'right') {
    const border = group.labels[0].toLabelDefinition({ x: 0, y: 0 }).border;
    width -= border?.width || 0;
  }

  return width;
}

/**
 * The vertical space a group occupies.
 *
 * Heights take the **maximum**, because the labels are overlaid rather than stacked, and the predicate **filters**
 * rather than truncating — a non-matching label contributes no height at all. Both are the opposite of `groupWidth`,
 * deliberately.
 *
 * An empty result is 0 rather than the offset, so a group with nothing to show does not reserve its offset.
 */
export function groupHeight(group, matches) {
  const labels = matches ? group.labels.filter(matches) : group.labels;

  const vertical = group.position.vertical;
  const offset = typeof vertical === 'number' ? vertical : 0;

  if (!labels.length) return 0;

  return maxOf(labels, label => label.getLayoutSize().height) + offset;
}

/** A group's vertical anchor, with any numeric position reported as `'absolute'`. */
export function verticalAnchorOf(group) {
  const vertical = group.position.vertical;
  return typeof vertical === 'number' ? 'absolute' : vertical;
}

/** A group's horizontal anchor, with any numeric position reported as `'absolute'`. */
export function horizontalAnchorOf(group) {
  const horizontal = group.position.horizontal;
  return typeof horizontal === 'number' ? 'absolute' : horizontal;
}

/** Whether a stacked unit stretches to the node's width, or sits at the top. */
export function stretchAnchorOf(unit) {
  return unit.labelLines[0].labels[0].hasStretchWidth() ? 'stretch' : 'top';
}

/**
 * The extent needed to fit a before / centre / after arrangement, against an absolute floor.
 *
 * Three candidates, of which the largest wins:
 *
 *   1. `absolute` — an explicitly positioned block already reaches this far.
 *   2. `before + centre + after` — everything laid end to end.
 *   3. `centre + 2 * max(before, after)` — only when there is a centre. A centred block has to *stay* centred, so
 *      it needs the **same** room on both sides, which means the larger side sets both. Without this term a wide
 *      left group and a narrow right one would let the centre drift off-centre.
 */
export function centredExtent(absolute, before, centre, after) {
  const widerSide = Math.max(before, after);

  const candidates = [absolute, before + centre + after];
  if (centre !== 0) candidates.push(centre + 2 * widerSide);

  return Math.max(...candidates);
}

/** Merges two margin objects, keeping the larger of each side. */
export function mergeMaxMargins(left, right) {
  return {
    ...right,
    top: Math.max(left.top, right.top),
    right: Math.max(left.right, right.right),
    bottom: Math.max(left.bottom, right.bottom),
    left: Math.max(left.left, right.left),
  };
}

/* --------------------------------------------------------------------------------------------------------------
 * The five reconstructed grouping predicates.
 *
 * LEAST CERTAIN RECONSTRUCTION IN THE PROJECT (GAPS §1). `measureLabelBounds` below refers to five identifiers —
 * `Gb`, `zb`, `Jb`, `Kb`, `Ub` — that are **declared nowhere in the artifact**. Unlike the other lost declarations
 * these leave no residue at all: no partial expression, no arithmetic, nothing to decode. They are reconstructed
 * purely from how their results are consumed, and each is argued below.
 *
 * Treat every one as a hypothesis. If label measurement misbehaves, start here.
 * -------------------------------------------------------------------------------------------------------------- */

/**
 * `Gb`: chains consecutive labels into one **row**.
 *
 * REVISED. This was `(previous, current) => previous.isOutside() === current.isOutside()`, argued from
 * `resolveLabelGroup` reading `labels[0].isOutside()` for the whole run and therefore needing a run that is
 * homogeneous in that respect. That argument shows a run *ought to be* homogeneous; it does not establish
 * homogeneity as the **criterion**. Porting `EI` (`labelWidgets.js`) gave four independent reasons why it is not:
 *
 *  1. **Two labels with `vertical: 'next'` were drawn exactly on top of each other.** Under the old predicate every
 *     inside label collapses into one run, so a `'next'` label became label 2 of a single row and `placeLabel`'s
 *     not-first branch put it at the same point as label 1. Measured, not inferred: both boxes came back as
 *     `x -5..5, y -7..10.12`.
 *  2. **`EI`'s entire stacking path was unreachable.** `layOutLines` is built around `labelLines` having more than
 *     one entry — the line index, the stacking offset, the `previousBox.y2` threading, `labelLines.at(-1)`. With
 *     every inside label in one run, `labelLines.length` is always 1. A 122-line function cannot have its central
 *     mechanism be dead code.
 *  3. **Symmetry with `zb`.** Rows chain into a stack on `'next'` *vertically*; labels chain into a row on `'next'`
 *     *horizontally*. `'next'` is defined in `labelObject.js` as "continue the one before" on that axis, so this is
 *     one rule applied per axis rather than two unrelated rules.
 *  4. **`placeLabel`'s `'next' === horizontal` branch** places a label at `previousBox.x2 + halfWidth`, directly
 *     right of its predecessor. That is only meaningful between labels in the same row, because `previousBox` is
 *     replaced at each row's first label. So a `'next'` horizontal *is* the same-row relation.
 *
 * The old reading's concern still holds and is worth restating: a chained row is **assumed** homogeneous in
 * `isOutside()`, because a label chaining horizontally inherits its vertical from the label it chains onto. That is
 * an expectation, not an invariant.
 *
 * SETTLED (was undetermined). The alternative — `'inherit' === current.getPosition().horizontal ||
 * 'next' === ...` — is rejected on surviving-consumer evidence, not on taste:
 *
 *  - `placeLabel` (artifact 22923) places a row's later labels with `'next' === horizontal ? previousBox.x2 +
 *    halfWidth : horizontalLabelOffset({...alignment, horizontal: groupHorizontal}, ...)`. It tests the raw
 *    horizontal for **exactly** the value this predicate tests, and an `'inherit'` label can therefore never be
 *    placed beside its predecessor: it goes down the else branch, against the *group's* anchor, which is where
 *    label 1 already is. So a chained `'inherit'` label overlaps — the same measured defect that condemned the
 *    `isOutside()` reading.
 *  - Every `'inherit'` horizontal reaching here is a `vertical: 'next'` label. `resolveHorizontal` (artifact
 *    22692) rewrites `'next'` to `'inherit'` precisely when the vertical is `'next'`, and the item normaliser
 *    (artifact 1587) accepts only a number, `'left'`, `'centre'` or `'right'` from a caller — neither `'next'`
 *    nor `'inherit'` can be supplied. Chaining those labels makes them non-first members of a group, so
 *    `continuesPreviousLine` never sees their `'next'` and no stack forms: `layOutLines`' stacking path is dead
 *    again.
 *  - Measured in `label-layout.mjs`: under the alternative the reserved width is double the drawn width and the
 *    reserved height one line where two are drawn.
 */
export const chainsHorizontally = (previous, current) => 'next' === current.getPosition().horizontal;

/**
 * `zb`: joins consecutive rows into one vertical **stack**.
 *
 * REVISED. This was `current.position.vertical === 'next'`, reading the group's *resolved* position. That cannot be
 * right, because `resolveLabelGroup` **walks `'next'` away**: it follows the chain back to a concrete vertical and
 * only re-emits `'next'` when the walk happened to land on a *number*. So the old predicate fired in that one narrow
 * case and essentially never otherwise, which is why no stack ever formed.
 *
 * The first label's **raw** vertical carries the intent, and it is still reachable through the group. The old
 * argument — that `resolveLabelGroup` would not bother producing `'next'` unless something examined it — is
 * satisfied either way, since `layOutLines` reads `position.vertical` when sizing a row.
 *
 * SETTLED (was undetermined). The `getLastNonInheritedVertical()` alternative differs only for a line whose first
 * label's raw vertical is `'inherit'` and whose walk reaches a `'next'` — when the raw vertical *is* `'next'` the
 * walk stops there and the two agree. On that one input the alternative is wrong, and measurably:
 *
 *  - `placeLabel` draws such a line at `previousBox.y1 + halfHeight` — **overlaid** on the line above, not below
 *    it. That branch (artifact 22927) is the artifact's own answer to "is this line stacked?", and it says no.
 *  - `unitHeight` **sums** a unit's lines. Folding an overlaid line into the unit therefore reserves a whole line
 *    of height that nothing occupies: measured at 51.36 reserved against 34.24 drawn, over by exactly the overlaid
 *    line's 17.12. The raw reading reserves 34.24 — the drawn extent exactly.
 *  - What is reserved is what `nodeWidgetBuilder` sizes the node to, so the alternative is visible as a node with a
 *    blank line's worth of space at the bottom.
 *
 * Note also that `getLastNonInheritedVertical` is **not** dead in the artifact — `placeLabel` calls it at 22927 —
 * so the dead-function argument that corroborated `Jb`/`Kb` gives no support to the alternative here.
 */
export const continuesPreviousLine = (previous, current) =>
  'next' === current.labels[0].getPosition().vertical;

/**
 * `Jb`: the horizontal bucket of a stacked unit.
 *
 * Its results are fed to `withDefaults(['absolute', 'left', 'centre', 'right'], ...)`, which fixes the key set
 * exactly. `horizontalAnchorOf` is the only function producing precisely those four values, and a unit's position
 * lives on its first line.
 *
 * CORROBORATED INDEPENDENTLY (see GAPS section 7). `horizontalAnchorOf` (`Qb`) is **never referenced anywhere in
 * the artifact** — `npm run audit:deadfns` reports it dead. A function that exists but is called from nowhere had
 * its call site lost, and the only lost declarations in this file are these buckets. So `Jb` must be what called
 * `Qb`, which is precisely this reconstruction, reached by a completely different line of reasoning than the
 * key-set argument above. Two independent arguments converging is much stronger than either alone.
 */
export const horizontalBucketOf = unit => horizontalAnchorOf(unit.labelLines[0]);

/**
 * `Kb`: the vertical bucket of a stacked unit.
 *
 * Same argument as `Jb`, against `withDefaults(['absolute', 'top', 'middle', 'bottom'], ...)` and
 * `verticalAnchorOf` — and corroborated the same way, since `verticalAnchorOf` (`jb`) is likewise dead in the
 * artifact and has nothing but `Kb` that could have called it.
 */
export const verticalBucketOf = unit => verticalAnchorOf(unit.labelLines[0]);

/**
 * `Ub`: the height of a stacked unit.
 *
 * Used under `maxOf` in the branch that produces the overall **height**, so it must return a vertical extent. Lines
 * in a unit are stacked — that is what makes it a unit — so they sum, whereas the labels *within* a line are
 * overlaid and take a maximum. The nearby `'middle'` special case measures its lines with `groupHeight`
 * individually, which corroborates `groupHeight` as the per-line measure.
 */
export const unitHeight = unit => sumOf(unit.labelLines, line => groupHeight(line));

/**
 * Measures the space a node's labels need on every side.
 *
 * Only **inside** labels contribute: outside labels are drawn beyond the node and do not enlarge it.
 *
 * `left`/`right`/`top`/`bottom` are the push-out distances, taken only from labels that declare themselves as
 * pushing content on that axis. `width`/`height` are the total extents the node must have to contain its labels,
 * each computed by bucketing the stacked units by anchor and combining them with `centredExtent`.
 *
 * The `'middle'` height is a special case: rather than the plain unit height, the first line is measured on its own
 * and the remaining lines are **doubled**, because a middle-anchored stack grows in both directions from its first
 * line and so needs matching room above and below.
 *
 * SEE THE BLOCK COMMENT ABOVE. This function depends on five reconstructed predicates. Two of them
 * (`horizontalBucketOf`, `verticalBucketOf`) have since been corroborated by independent evidence — the functions
 * they call are dead in the artifact, so something lost must have called them. The other three
 * (`chainsHorizontally`, `continuesPreviousLine`, `unitHeight`) remain reconstructed from consumption alone.
 * `chainsHorizontally` and `continuesPreviousLine` were both **revised** when `EI` was ported — see their
 * definitions for the evidence — so treat the shape of a label stack as the least settled thing in this file.
 *
 * @param {Array<object>} labels every label on the node
 * @returns {{left: number, right: number, bottom: number, top: number, width: number, height: number}}
 */
export function measureLabelBounds(labels) {
  const insideGroups = groupConsecutive(labels, chainsHorizontally)
    .map(resolveLabelGroup)
    .filter(group => group.type === 'inside');

  const pushesHorizontally = label => label.getPushContent() === 'horizontal';
  const pushesVertically = label => label.getPushContent() === 'vertical';

  const left = maxOf(
    insideGroups.filter(group => group.position.horizontal === 'left'),
    group => groupWidth(group, pushesHorizontally),
  );
  const right = maxOf(
    insideGroups.filter(group => group.position.horizontal === 'right'),
    group => groupWidth(group, pushesHorizontally),
  );

  const units = groupConsecutive(insideGroups, continuesPreviousLine).map(toLabelLineGroup);

  const top = maxOf(units, unit => sumOf(
    unit.labelLines.filter(line => line.position.vertical === 'top'),
    line => groupHeight(line, pushesVertically),
  ));
  const bottom = maxOf(units, unit => sumOf(
    unit.labelLines.filter(line => line.position.vertical === 'bottom'),
    line => groupHeight(line, pushesVertically),
  ));

  // Width: bucket by stretch behaviour, then by horizontal anchor within each.
  const widthPerStretchGroup = Object.values(groupBy(units, stretchAnchorOf)).map((group) => {
    const byHorizontal = groupBy(group, horizontalBucketOf);

    const widths = {};
    Object.entries(byHorizontal).forEach(([anchor, bucket]) => {
      widths[anchor] = maxOf(bucket, unit => maxOf(unit.labelLines, groupWidth));
    });

    const filled = withDefaults(['absolute', 'left', 'centre', 'right'], widths, 0);
    return centredExtent(filled.absolute, filled.left, filled.centre, filled.right);
  });

  const width = maxOf(widthPerStretchGroup);

  // Height: bucket by vertical anchor.
  const byVertical = groupBy(units, verticalBucketOf);

  const heights = {};
  Object.entries(byVertical).forEach(([anchor, bucket]) => {
    heights[anchor] = maxOf(Object.values(groupBy(bucket, horizontalBucketOf)),
      () => maxOf(bucket, unitHeight));
  });

  const {
    absolute, top: topHeight, middle, bottom: bottomHeight,
  } = withDefaults(['absolute', 'top', 'middle', 'bottom'], heights, 0);

  let middleHeight = middle;
  if (middle !== 0) {
    // A middle stack grows both ways from its first line, so the rest counts twice.
    middleHeight = maxOf(byVertical.middle, (unit) => {
      const [firstLine, ...rest] = unit.labelLines;
      return groupHeight(firstLine) + 2 * sumOf(rest, line => groupHeight(line));
    });
  }

  return {
    left,
    right,
    bottom,
    top,
    width,
    height: centredExtent(absolute, topHeight, middleHeight, bottomHeight),
  };
}
