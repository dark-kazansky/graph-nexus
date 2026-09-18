/**
 * Where a node's labels go.
 *
 * Artifact provenance (22618-22705):
 *
 *   `nI` -> `COMPASS_ALIGNMENTS`      `iI` -> `positionLabel`
 *   `rI` -> `alignOffset`             `sI` -> `stackLabelOffsets`
 *   `aI` -> `marginOffset`            `fI` -> `labelId`
 *   `hI` -> `indexedLabelId`          `gI` -> `labelSpecs`
 *   `pI` -> `verticalLabelOffset`     `mI` -> `horizontalLabelOffset`
 *   `yI` -> `resolveVertical`         `bI` -> `resolveHorizontal`
 *   `xI` -> `resolveAlignment`        `AI` -> `stretchAxis`
 *   `oI` -> the sub-id separator, already `ID_SUFFIX_SEPARATOR`
 *
 * A label's position can be given three ways, and most of this module exists to reconcile them:
 *
 *  1. **A compass point** — `'n'`, `'se'` and so on. The simplest case: `COMPASS_ALIGNMENTS` maps each
 *     directly to a vertical/horizontal pair and no resolution is needed.
 *  2. **An explicit `{ vertical, horizontal }` pair**, where each side may be a keyword
 *     (`'middle'`, `'outside-top'`, `'next'`, `'inherit'`, `'initial'`…) or a **number**, which acts
 *     as a pixel offset from the left/top edge.
 *  3. **Omitted**, in which case it is inferred from the previous label's position — which is what
 *     `'next'` and `'inherit'` mean, and why `resolveVertical` and `resolveHorizontal` take the
 *     previous label as an argument.
 *
 * The `*WasUndefined` flags threaded through the resolvers are load-bearing: several decisions turn on
 * whether a value was *absent* rather than on what it resolved to. `stretchAxis` is the clearest
 * case — it stretches horizontally only when the vertical was omitted *and* the horizontal was not.
 */

import { COMPASS_DIRECTIONS, ID_SUFFIX_SEPARATOR } from '../core/constants.js';
import { boxAroundCenter, createUniformBox } from '../geometry/geometry.js';
import { isString, toArray } from '../chart/coreUtils.js';
import { LABEL_BOX_DEFAULTS } from '../items/styleProperties.js';

/**
 * Each compass point as a vertical/horizontal alignment pair.
 *
 * Note the asymmetry between the two axes, which is what makes compass placement read correctly:
 * `'n'` is `outside-top` **and** `centre` horizontally, while `'e'` is `middle` vertically and
 * `outside-right`. Corners are outside on both axes. So a compass point always pushes the label
 * clear of the node on at least one axis and centres it on the other.
 */
export const COMPASS_ALIGNMENTS = Object.freeze({
  nw: { vertical: 'outside-top', horizontal: 'outside-left' },
  n: { vertical: 'outside-top', horizontal: 'centre' },
  ne: { vertical: 'outside-top', horizontal: 'outside-right' },
  e: { vertical: 'middle', horizontal: 'outside-right' },
  se: { vertical: 'outside-bottom', horizontal: 'outside-right' },
  s: { vertical: 'outside-bottom', horizontal: 'centre' },
  sw: { vertical: 'outside-bottom', horizontal: 'outside-left' },
  w: { vertical: 'middle', horizontal: 'outside-left' },
});

/**
 * The offset that places an `inner` extent within an `outer` one, along one axis.
 *
 * Returns a **centre-relative** offset: 0 means centred. That is why `'centre'` and `'middle'` return
 * 0 outright and why the two edge cases are symmetric about it.
 *
 * Four cases:
 *  - `'centre'` / `'middle'` — 0. The two spellings exist because the horizontal axis says "centre"
 *    and the vertical says "middle"; both arrive here.
 *  - `'right'` / `'bottom'` — `(outer - inner) / 2 + offset`, i.e. flush to the far edge.
 *  - `'left'` / `'top'` — the fallback: `(inner - outer) / 2 - offset`, the mirror image.
 *  - **a number** — treated as `'left'`/`'top'` *plus* that number. So a numeric alignment is a pixel
 *    nudge from the near edge, not an absolute coordinate.
 *
 * The number case falls into the same branch as `'left'` because `isFinite(t) ? t : 0` contributes the
 * value and any keyword contributes 0. Anything unrecognised therefore behaves as `'left'`, which is
 * the reason there is no validation here.
 *
 * `offset` moves *away* from the chosen edge in both directions — added for the far edge, subtracted
 * for the near one — so a positive `offset` always insets.
 */
export function alignOffset(alignment, outer, inner, offset) {
  if ('centre' === alignment || 'middle' === alignment) return 0;
  if ('right' === alignment || 'bottom' === alignment) return (outer - inner) / 2 + offset;
  return (Number.isFinite(alignment) ? alignment : 0) + (inner - outer) / 2 - offset;
}

/**
 * Places one label of a stack, relative to the node's centre.
 *
 * The horizontal offset is a plain `alignOffset` against the node's width. The vertical is where the
 * stacking happens, and it has two modes:
 *
 *  - **the first label** is aligned against the node, then shifted down by half the difference between
 *    the label's own height and the line height. That correction is what makes a taller-than-normal
 *    first label sit on the same baseline as a normal one rather than riding up.
 *  - **every later label** ignores alignment entirely and simply sits below its predecessor:
 *    `previousBox.y2 + height / 2`. So alignment applies to the *stack*, not to each label, which is
 *    why `stackLabelOffsets` has to thread the previous box through.
 *
 * @param {{horizontal: *, vertical: *}} alignment
 * @param {{y2: number}} previousBox the box of the label above this one
 * @param {boolean} isFirst
 * @param {{width: number, height: number}} label this label's extent
 * @param {number} lineHeight
 * @param {{width: number, height: number}} node the node's extent
 */
export function positionLabel(
  alignment, previousBox, isFirst, { width, height }, lineHeight, { width: nodeWidth, height: nodeHeight },
) {
  const { horizontal, vertical } = alignment;
  let y;
  if (isFirst) {
    y = alignOffset(vertical, nodeHeight, lineHeight, 0);
    y += (height - lineHeight) / 2;
  } else {
    y = previousBox.y2 + height / 2;
  }
  return { x: alignOffset(horizontal, nodeWidth, width, 0), y };
}

/**
 * The `{ dx, dy }` offset for each label in a stack.
 *
 * Two shortcuts before the real work, both of which matter:
 *
 *  - **no labels** — an empty list.
 *  - **exactly one label, aligned to none of the four edges** — a single `{ dx: 0, dy: 0 }`, skipping
 *    the geometry entirely. The condition is specifically *not* an edge alignment: a lone label that
 *    is centred, or positioned by number, or `outside-*`, needs no offset because there is nothing to
 *    stack it against and the caller centres it anyway. A lone label pinned to `left`/`right`/`top`/
 *    `bottom` does still need the calculation.
 *
 * Otherwise it walks the labels in order, seeding the "previous box" with a **degenerate box at the
 * origin** (`createUniformBox(0)`) so the first label's `previousBox.y2` is 0 — unused, since the
 * first label takes the alignment branch, but it must not be `undefined`.
 *
 * Alignment defaults are applied here rather than in `positionLabel`: a missing horizontal becomes
 * `'centre'` and a missing vertical `'middle'`.
 *
 * @param {{horizontal: *, vertical: *}} [alignment]
 * @param {number[]} widths one per label
 * @param {number} height the common label height
 * @param {number} lineHeight
 * @param {{width: number, height: number}} node
 * @returns {{dx: number, dy: number}[]}
 */
export function stackLabelOffsets(alignment, widths, height, lineHeight, node) {
  const count = widths.length;
  if (0 === count) return [];
  if (1 === count
    && 'left' !== (alignment && alignment.horizontal)
    && 'right' !== (alignment && alignment.horizontal)
    && 'top' !== (alignment && alignment.vertical)
    && 'bottom' !== (alignment && alignment.vertical)) {
    return [{ dx: 0, dy: 0 }];
  }
  const offsets = [];
  let previousBox = createUniformBox(0);
  widths.forEach((width, index) => {
    const { x, y } = positionLabel(
      {
        horizontal: (alignment && alignment.horizontal) || 'centre',
        vertical: (alignment && alignment.vertical) || 'middle',
      },
      previousBox,
      0 === index,
      { width, height },
      lineHeight,
      node,
    );
    previousBox = boxAroundCenter({ x, y, width, height });
    offsets.push({ dx: x, dy: y });
  });
  return offsets;
}

/**
 * The offset contributed by a node's margins, given an alignment.
 *
 * An edge-aligned label is pushed *inward* by that edge's margin; anything else splits the
 * difference, so asymmetric margins shift a centred label rather than being ignored.
 *
 * Note the sign convention: `left` and `top` are positive, `right` and `bottom` negative, because the
 * result is a centre-relative offset and the far edges push back toward the centre.
 */
export function marginOffset(alignment, margins) {
  const horizontal = alignment && alignment.horizontal;
  const vertical = alignment && alignment.vertical;
  const dx = 'left' === horizontal
    ? margins.left
    : 'right' === horizontal ? -margins.right : (margins.left - margins.right) / 2;
  const dy = 'top' === vertical
    ? margins.top
    : 'bottom' === vertical ? -margins.bottom : (margins.top - margins.bottom) / 2;
  return { dx, dy };
}

/** The id of an item's single/primary label. */
export function labelId(itemId) {
  return `${itemId}${ID_SUFFIX_SEPARATOR}t`;
}

/**
 * The id of label `index` in a stack.
 *
 * Note the separator is followed by `t-<index>`, not by the index alone, so an indexed label id can
 * never collide with the primary `t` id however the index is spelled.
 */
export function indexedLabelId(itemId, index) {
  return `${itemId}${ID_SUFFIX_SEPARATOR}t-${index}`;
}

/**
 * An item's labels, normalised to a list of specs.
 *
 * The `t` property is permissive: it may be absent, an empty string, a single string, a single spec
 * object, or a list of either. This flattens all of that to an array of objects, dropping
 * `null`/`undefined` entries.
 *
 * A bare string is expanded to `{ ...LABEL_BOX_DEFAULTS, t: string }`, so a caller who wrote
 * `t: 'hello'` gets the standard margin and padding rather than zero. A spec **object** is passed
 * through untouched and does *not* receive those defaults — so `t: { t: 'hello' }` and `t: 'hello'`
 * are **not** equivalent. Transcribed as found; it means an object spec is expected to be complete.
 *
 * `useOpenCombo` reads `item.oc.t` instead of `item.t`, for a combo's own label while it is open.
 *
 * Both the empty string and a nullish value yield `[]`, so "no label" and "an empty label" are the
 * same thing here.
 */
export function labelSpecs(item, useOpenCombo) {
  const value = useOpenCombo ? item.oc.t : item.t;
  if ('' === value || null === value || undefined === value) return [];
  return toArray(isString(value) ? { ...LABEL_BOX_DEFAULTS, t: value } : value)
    .filter((spec) => !(null === spec || undefined === spec));
}

/**
 * The vertical offset for a label, once its alignment is resolved.
 *
 * `outside-top` and `outside-bottom` place the label wholly clear of the node, at half the combined
 * extent — that is the only place the "outside" keywords are turned into geometry. A numeric value,
 * or one of the in-node keywords, defers to `alignOffset`. Anything else contributes 0.
 *
 * The final `: 0` is reachable: `'next'` and `'inherit'` arrive here unresolved if a caller skips
 * `resolveAlignment`, and both mean "wherever the previous label left off", which is not an offset
 * this function can supply.
 */
export function verticalLabelOffset(vertical, labelExtent, offset, nodeExtent) {
  if ('outside-top' === vertical) return -(nodeExtent + labelExtent) / 2;
  if ('outside-bottom' === vertical) return (nodeExtent + labelExtent) / 2;
  if (Number.isFinite(vertical)
    || 'top' === vertical || 'middle' === vertical || 'bottom' === vertical) {
    return alignOffset(vertical, nodeExtent, labelExtent, offset);
  }
  return 0;
}

/**
 * The horizontal offset for a label, once its alignment is resolved.
 *
 * `outside-left` / `outside-right` push the label clear of the node, mirroring
 * `verticalLabelOffset` — **except** for one special case: an outside-aligned label whose vertical is
 * `'next'` *and* was originally undefined is instead centred on the supplied box. That is the
 * "continue the previous label's column" behaviour, and it needs the box rather than the node extent
 * because the column may not be centred on the node.
 *
 * That is why `verticalWasUndefined` is threaded this far down. `'next'` alone is not enough — an
 * explicitly requested `'next'` still gets the ordinary outside placement.
 */
export function horizontalLabelOffset(
  { horizontal, vertical, verticalWasUndefined }, labelExtent, offset, nodeExtent, box,
) {
  if ('outside-left' === horizontal || 'outside-right' === horizontal) {
    if ('next' === vertical && verticalWasUndefined) {
      const { x1, x2 } = box;
      return (x1 + x2) / 2;
    }
    const half = (nodeExtent + labelExtent) / 2;
    return horizontal.endsWith('left') ? -half : half;
  }
  if ('number' == typeof horizontal
    || 'left' === horizontal || 'centre' === horizontal || 'right' === horizontal) {
    return alignOffset(horizontal, nodeExtent, labelExtent, offset);
  }
  return 0;
}

/**
 * Resolves the vertical half of a label's alignment.
 *
 * Returns the resolved value plus **whether it was originally absent**, which later stages need.
 *
 * The chain, once `'initial'` has been substituted for an absent value:
 *  - **no previous label** — `outside-bottom` when `placeBelowWhenUnpositioned` is set *and* no
 *    horizontal was named, which is the default place for a caption; `middle` otherwise, because a
 *    caller that named a side placement should not have the label dropped below as well.
 *  - **a previous label exists** — `middle` if this label names a horizontal and the previous label is
 *    outside the node, otherwise `next`, continuing the stack.
 *  - `'inherit'` with no previous label collapses to `'initial'` first, since there is nothing to
 *    inherit from.
 *
 * The `wasUndefined` test is deliberately narrow: a *numeric* vertical counts as **defined** only if
 * it is not `NaN`, and a compass point counts as defined because the whole alignment is then taken
 * from the compass table.
 *
 * NAMING NOTE. The second parameter is named for what it **does** here, not for what its caller means
 * by it. Its one call site (`II`, artifact 22713) is among the most corrupted lines in the bundle — it
 * contains a signature-7 radians substitution and a `.includes()` applied to a number — so the
 * caller's intent cannot be read off it with any confidence. The value is a flag that, when set and no
 * horizontal is given, places a first label below the item; the surrounding code (`n && item.e || 1`)
 * is consistent with it meaning "is a node", but that is an inference and is not asserted here.
 */
export function resolveVertical(position, placeBelowWhenUnpositioned, previousLabel) {
  const requested = position && position.vertical;
  // "Usable" means present AND not a NaN number. The artifact writes this as a nest of double
  // negations; expanded, it is `!(isNumber(v) && isNaN(v)) && !(v == null)`. **A NaN counts as
  // undefined**, which is the point: a caller who computed an alignment and got NaN gets the
  // inferred placement rather than a label positioned at NaN. Verified case by case against the
  // artifact expression, because an earlier transcription of mine had the NaN arm inverted and
  // every other input agreed — so nothing but NaN would have caught it.
  const requestedUsable = !(('number' == typeof requested) && Number.isNaN(requested))
    && !(null === requested || undefined === requested);
  const wasUndefined = !(
    COMPASS_DIRECTIONS.includes(position) || (null != position && requestedUsable)
  );
  let value = null === requested || undefined === requested ? 'initial' : requested;
  const noPrevious = null === previousLabel || undefined === previousLabel;
  if (noPrevious && 'inherit' === value) value = 'initial';
  let vertical;
  if ('initial' === value) {
    if (noPrevious) {
      const positionHorizontal = position && position.horizontal;
      vertical = placeBelowWhenUnpositioned
        && (null === positionHorizontal || undefined === positionHorizontal)
        ? 'outside-bottom'
        : 'middle';
    } else {
      vertical = (position && position.horizontal) && previousLabel.isOutside()
        ? 'middle'
        : 'next';
    }
  } else {
    vertical = value;
  }
  return { vertical, verticalWasUndefined: wasUndefined };
}

/**
 * Resolves the horizontal half of a label's alignment.
 *
 * Only computed when the horizontal was **absent**; an explicit value passes straight through. In the
 * absent case it becomes `'next'` when this label can genuinely continue the previous one's column —
 * which requires a previous label whose own vertical matches this one's — and `'centre'` otherwise.
 *
 * Then the final adjustment: `'next'` horizontal alongside `'next'` vertical becomes `'inherit'`.
 * Both axes saying "carry on from the last one" is a different instruction from one axis doing so, and
 * `'inherit'` is how the rest of the pipeline distinguishes them.
 */
export function resolveHorizontal(position, vertical, previousLabel) {
  // Same expansion as in `resolveVertical`: a NaN horizontal counts as undefined.
  const requested = position && position.horizontal;
  const requestedUsable = !(('number' == typeof requested) && Number.isNaN(requested))
    && !(null === requested || undefined === requested);
  const wasUndefined = !(
    COMPASS_DIRECTIONS.includes(position) || (null != position && requestedUsable)
  );
  let horizontal;
  if (wasUndefined) {
    const noPrevious = null === previousLabel || undefined === previousLabel;
    horizontal = noPrevious
      || ('next' !== vertical && 'inherit' !== vertical
        && vertical !== previousLabel.getPosition().vertical)
      ? 'centre'
      : 'next';
  } else {
    horizontal = position.horizontal;
  }
  if ('next' === vertical && 'next' === horizontal) horizontal = 'inherit';
  return { horizontal, horizontalWasUndefined: wasUndefined };
}

/**
 * A label's full alignment.
 *
 * A compass point short-circuits to the table — no resolution, and **no `*WasUndefined` flags**, which
 * is correct: nothing about a compass placement was inferred, so nothing downstream should treat it as
 * defaulted. Callers that read those flags must cope with their absence.
 *
 * Otherwise the vertical is resolved first and fed into the horizontal, because
 * `resolveHorizontal`'s "can I continue the previous column" test depends on it.
 */
export function resolveAlignment(position, placeBelowWhenUnpositioned, previousLabel) {
  if (COMPASS_DIRECTIONS.includes(position)) return COMPASS_ALIGNMENTS[position];
  const { vertical, verticalWasUndefined } = resolveVertical(
    position, placeBelowWhenUnpositioned, previousLabel,
  );
  const { horizontal, horizontalWasUndefined } = resolveHorizontal(position, vertical, previousLabel);
  return { vertical, horizontal, verticalWasUndefined, horizontalWasUndefined };
}

/**
 * Which axis a label may stretch along to fill the space it was given.
 *
 * `'none'`, `'horizontal'` or `'vertical'`, in this order of precedence:
 *
 *  1. `suppressed` — `'none'`. An explicit override from the caller.
 *  2. **no alignment at all** — `'vertical'`. The default for a label with no position.
 *  3. **either axis is `outside-*`** — `'none'`. A label placed clear of the node has no box to fill.
 *  4. **the vertical was omitted but the horizontal was not**, or the fit mode is `'stretch'` —
 *     `'horizontal'`. This is where the `*WasUndefined` flags earn their keep: the caller named a side
 *     placement and left the vertical to be inferred, so the label spreads across instead of down.
 *  5. **a middle-aligned label pinned left or right** — `'horizontal'`; anything else `'vertical'`.
 *
 * Step 4 is the one that cannot be reconstructed from the resolved values alone, since an inferred
 * `'middle'` and an explicit `'middle'` are indistinguishable by then.
 */
export function stretchAxis(alignment, fitMode, resolvedVertical, resolvedHorizontal, suppressed) {
  if (suppressed) return 'none';
  if (undefined === alignment) return 'vertical';
  const { vertical, horizontal, verticalWasUndefined, horizontalWasUndefined } = alignment;
  if (('string' == typeof vertical && vertical.includes('outside'))
    || ('string' == typeof horizontal && horizontal.includes('outside'))) {
    return 'none';
  }
  if ((!horizontalWasUndefined && verticalWasUndefined) || 'stretch' === fitMode) {
    return 'horizontal';
  }
  if ('middle' !== resolvedVertical
    || ('left' !== resolvedHorizontal && 'right' !== resolvedHorizontal)) {
    return 'vertical';
  }
  return 'horizontal';
}
