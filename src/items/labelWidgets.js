/**
 * Lays a node's labels out around it and turns them into drawable rectangles.
 *
 * Artifact provenance, lines 22864-22985:
 *
 *   `EI` -> `buildLabelWidgets`
 *
 * The closure's own bindings, in artifact order:
 *
 *   `r` -> `nodeSize`            `s` -> `boundingSize`      `a` -> `layOutLines`
 *   `l` -> `anchorSize`          `c` -> `placeLabel`        `u` -> `borderAllowance`
 *   `d` -> `positionAllLabels`   `f` -> `shiftForBody`      `h` -> `build`
 *
 * ### Where this sits
 * `createLabel` (`labelObject.js`) knows how one label measures itself. `labelMetrics.js` knows how to
 * group a flat list of labels into *runs* on the same side, then into *lines* that stack. This module
 * is the geometry between them: it walks those lines, gives each label an available size, asks it for
 * its definition, and accumulates the boxes.
 *
 * The order is forced and cannot be rearranged. A label's size may depend on the space it is given, so
 * `setAvailableSize` has to come before `getSize`; and the space available to a label depends on what
 * the labels before it on the same line already consumed, so the walk is strictly left to right with a
 * running budget. That is why this reads as a sequence of mutations rather than a fold.
 *
 * ---
 *
 * ## Corruptions
 *
 * ### 1. A self-referential declaration — RECOVERED
 * The artifact has `const r = r(on(i, zb).map(Fb), [])` inside `positionAllLabels`: a `const` whose
 * initialiser calls itself, which throws on the temporal dead zone. The callee is `layOutLines` (`a`),
 * renamed to `r` by the same pass that named the binding, colliding with the enclosing `nodeSize`
 * (`r`). Forced by the result's use: `r.get(label)` and `Array.from(r.values())` require the
 * label-keyed `Map` that `layOutLines` returns, and nothing else here produces one.
 *
 * The `[]` second argument is dead — `layOutLines` takes one parameter — and is dropped rather than
 * passed, which changes nothing. It looks like residue of a seed argument that was inlined; the
 * function does seed its accumulator with `createUniformBox(0)` internally.
 *
 * ### 2. Three `"arrange"` string literals — RECOVERED
 * `"arrange".getPosition()`, `"arrange".height` and `"arrange".content[0].size` all read properties off
 * a string literal. `"arrange"` is element **0** of the chart-method-name array at artifact line 6, and
 * `GAPS.md` §2 documents the mechanism: a constant-folding pass resolved `X[0]` against that
 * module-level array instead of against the shadowing local of the same name, then inlined the result.
 *
 * So each is `<local>[0]`, and in both functions the local is an array whose element 0 is exactly what
 * the property access needs:
 *
 *  - in `positionAllLabels`, guarded by `1 === labels.length`, so `labels[0]` is *the* label and
 *    `getPosition()` is the label-object interface;
 *  - in `shiftForBody`, `definitions[0].height` and `definitions[0].content[0].size` — a definition
 *    carries the label's size spread over it and `content` is the text-run list, each run with a
 *    `size`.
 *
 * No other value in scope has those properties, so all three are unambiguous.
 *
 * ---
 *
 * ## What porting this revealed about `labelMetrics.js`
 * Two of the five reconstructed grouping predicates were **wrong**, and this function is what showed
 * it: under the old `belongsToSameSide`, two labels with `vertical: 'next'` came back at *identical
 * coordinates*, and every line of the stacking machinery below was unreachable. Both predicates have
 * been revised, with the evidence recorded at their definitions in `labelMetrics.js`.
 *
 * ---
 *
 * ## Redundant code, established by mutation testing
 * 84 mutants killed; the five survivors are all provably equivalent, and four of them describe the
 * artifact rather than the tests:
 *
 *  - **`previousBox.y2 = lowestEdge` is a no-op.** `previousBox` is the first label's box unioned with
 *    each subsequent one, so its `y2` is already the largest `y2` in the row. The assignment writes
 *    back the value it holds. `lowestEdge` earns its keep only by being that value.
 *  - **The `else` between the two body arms cannot matter.** One requires `hasBody`, the other
 *    `!hasBody`; they are mutually exclusive by construction, so `else if` and `if` are the same.
 *  - **`if (dx || dy)` is a pure short-circuit.** Skipping the loop when both are zero is exactly
 *    equivalent to running it and adding zero.
 *  - **Reading `allLabels[0]` versus any other index is unobservable.** Both `*WasUndefined` flags are
 *    guarded by `1 === allLabels.length`, so when the read happens there is only one label.
 *  - `placeLabel`'s `{ ...alignment, horizontal: groupHorizontal }` override is defensive rather than
 *    load-bearing: `horizontalLabelOffset` is reached only for a row's **first** label — labels 2..n
 *    have `horizontal: 'next'` and take the early branch — and a row's first label is exactly the one
 *    `resolveLabelGroup` derived the group's horizontal from.
 *
 * A related redundancy worth knowing: `shiftForBody` computes a **union** of the definitions' boxes,
 * but the arms that read it only run when there is exactly one label, so the union always has exactly
 * one member. `halfLabelHeight - unionHeight / 2` is therefore identically **zero**, and the
 * centre-on-body branch does nothing but hand the label back where it already was.
 *
 * All kept as the artifact has them.
 */
import { STYLE } from '../core/constants.js';
import {
  addPaddingToSize, boxAroundCenter, createPadding, createUniformBox, expandBoxByPadding,
  offsetPointByPadding, unionBoxList,
} from '../core/geometry.js';
import { groupConsecutive } from '../chart/coreUtils.js';
import {
  chainsHorizontally, continuesPreviousLine, remainingHeight, remainingWidth, resolveLabelGroup,
  toLabelLineGroup,
} from './labelMetrics.js';
import {
  horizontalLabelOffset, indexedLabelId, labelId, verticalLabelOffset,
} from '../core/labelAlignment.js';
import { makeRectangleDescriptor } from '../core/itemStyleRendering.js';

const { epsilon, glyphLabelOverLap, lineGap, textPaddingFactor } = STYLE;

/**
 * @param {object} item the node; reads `id`, `t`, `tc`, `w`, `h`, `oc`
 * @param {Array<object>} labels label objects from `createLabel`, in declaration order
 * @param {object} shape the node's resolved shape: `halfWidth`, `halfHeight`, `isRect`,
 *   `isOpenCombo`, `hasBody`, `hasContent`, `bw`, `openCombo`
 * @param {object} options chart options; reads `legacyShapeNodeBehaviour`
 * @param {{right: number, bottom: number}} [glyphBounds] how far the node's glyphs already reach
 * @returns {{labelWidgetDefs: Array<object>, labelExtents: object}}
 */
export function buildLabelWidgets(item, labels, shape, options, glyphBounds) {
  /** The node's full extent. */
  function nodeSize() {
    const { halfHeight, halfWidth } = shape;
    return { height: 2 * halfHeight, width: 2 * halfWidth };
  }

  /**
   * The space a label may occupy: the largest square that fits **inside** the shape.
   *
   * A rectangle is its own box. Anything round gets `max(halfWidth, halfHeight) * sqrt(2)` on both
   * sides, which is the side of the square **inscribed** in a circle of that radius — smaller than the
   * diameter, because text has to stay within the arc rather than reach its extremes.
   *
   * This feeds the *available size* handed to each label, not its position; `anchorSize` does
   * positions. Two different notions of "the node's extent", and conflating them is easy: a stretching
   * label on a 30-radius circle gets 42.43 of width while an edge-anchored one is still placed at -30.
   *
   * Derived from the *larger* half-extent, so an ellipse is budgeted by its major axis in both
   * directions — generous across the minor axis. Transcribed; the artifact makes no distinction.
   */
  function boundingSize() {
    const { halfHeight, halfWidth, isRect } = shape;
    if (isRect) return nodeSize();
    const side = Math.max(halfHeight, halfWidth) * Math.SQRT2;
    return { height: side, width: side };
  }

  /** The border width the layout allows for, falling back to the line gap when there is none. */
  function borderAllowance() {
    const { bw } = shape;
    return bw || lineGap;
  }

  /**
   * The extent a single label positions itself against.
   *
   * `nodeSize`, not `boundingSize` — so an edge-anchored label sits at the node's real edge whatever
   * its shape. An **outside** label instead measures against the node grown by a border's worth of
   * padding on every side, so it clears the stroke rather than abutting it.
   *
   * The `sqrt(2)` division applies only when a non-rectangular node is outside on **both** axes: a
   * corner placement. It converts the node's bounding box into the inscribed square, which pulls the
   * label diagonally in toward the arc — out at 45 degrees the box overshoots the curve by exactly that
   * factor. On a single axis the bounding box is the right reference and is left alone.
   *
   * Both `getLastDefined*` values are required to be strings before any of this: a numeric coordinate
   * is absolute and has no notion of inside or outside.
   */
  function anchorSize(label) {
    let size = nodeSize();
    const horizontal = label.getLastDefinedHorizontal();
    const vertical = label.getLastDefinedVertical();

    if ('string' == typeof vertical && 'string' == typeof horizontal
      && (vertical.includes('outside') || horizontal.includes('outside'))) {
      size = addPaddingToSize(size, createPadding(borderAllowance()));
      if (!shape.isRect && vertical.includes('outside') && horizontal.includes('outside')) {
        size.width /= Math.SQRT2;
        size.height /= Math.SQRT2;
      }
    }

    return size;
  }

  /**
   * Where one label's centre goes.
   *
   * ### Horizontal
   * `'next'` means "immediately right of the previous label", so it is a straight `previousBox.x2` plus
   * this label's half-width. Everything else goes through `horizontalLabelOffset` — with the label's
   * own horizontal **replaced by the group's**, because a run of labels shares one side and an
   * individual label's `'inherit'` or `'next'` must not be re-derived here.
   *
   * ### Vertical, and why it splits on `isFirst`
   * The **first** label of a line establishes where the line sits, so it resolves against the node:
   * `'next'` stacks below the previous line, otherwise `verticalLabelOffset` places it against the
   * node's edge. It reads `getLastNonInheritedVertical` — the walk that stops at `'next'` — because a
   * `'next'` inherited through a chain of `'inherit'`s still means "below", and needs the
   * `previousBox.y1` treatment rather than an edge.
   *
   * Every **later** label on the line is aligned within the line the first one established, so it uses
   * `getLastDefinedVertical` (which chases `'next'` to a concrete edge) and picks a point on
   * `previousBox` directly. The two walks differing over `'next'` is exactly what this distinction
   * needs, and is why both exist.
   *
   * Finally the point is nudged by the label's own asymmetric margin.
   */
  function placeLabel(sizeWithMargin, margin, label, previousBox, groupHorizontal, isFirst) {
    const point = { x: 0, y: 0 };
    const alignment = label.getPosition();
    const border = label.getBorderWidth();
    const anchor = anchorSize(label);
    const { vertical, horizontal } = alignment;
    const halfWidth = sizeWithMargin.width / 2;
    const halfHeight = sizeWithMargin.height / 2;

    point.x = 'next' === horizontal
      ? previousBox.x2 + halfWidth
      : horizontalLabelOffset(
        { ...alignment, horizontal: groupHorizontal },
        sizeWithMargin.width, border, anchor.width, previousBox,
      );

    if (isFirst) {
      if ('next' === vertical) {
        point.y = previousBox.y2 + halfHeight;
      } else {
        const nonInherited = label.getLastNonInheritedVertical();
        point.y = 'next' === nonInherited
          ? previousBox.y1 + halfHeight
          : verticalLabelOffset(nonInherited, sizeWithMargin.height, border, anchor.height);
      }
    } else {
      const defined = label.getLastDefinedVertical();
      if ('middle' === defined) point.y = (previousBox.y1 + previousBox.y2) / 2;
      else if ('bottom' === defined) point.y = previousBox.y2 - halfHeight;
      else point.y = previousBox.y1 + halfHeight;
    }

    return offsetPointByPadding(point, margin);
  }

  /**
   * Walks the stacked lines, sizing and placing every label. Returns a `Map` from label object to its
   * definition, which is how the caller re-associates a definition with the label that produced it.
   *
   * ### The two budgets
   * `widthBudget` starts as the room the line has horizontally and is **decremented** by each label's
   * consumed width, so later labels on a line see only what is left. When it runs out it is reset to
   * `Infinity` rather than to zero — a label given zero space would collapse, and the artifact's choice
   * is to let an overflowing line overflow rather than to hide labels. Same reasoning for the height
   * budget being raised to `Infinity` when it comes out at or below `epsilon`.
   *
   * ### The running box
   * `previousBox` threads through everything, and it is **not** a simple accumulation. Within a line it
   * unions each label's box in — except at the *first* label, where it is replaced outright, discarding
   * the previous line's box. The vertical offset for a later line was already taken from `.y2` before
   * the loop began, so the discard is safe; and after each line `.y2` is forced to the largest `y2`
   * seen, so the next line stacks below the tallest label rather than the last one.
   *
   * ### The horizontal shift, applied after the fact
   * A line's labels are laid out left to right from the anchor, then the whole line is shifted by the
   * total width of every label *after the first*: half of it for `'centre'`, all of it for `'right'`
   * and for `'outside-left'`. The first label is excluded because it was already placed against the
   * node; the shift only has to make room for the ones that followed it.
   *
   * `'outside-left'` shifting like `'right'` is correct and looks wrong: a label outside the node's
   * left edge grows *away* from the node, i.e. leftwards, which is the same direction a right-anchored
   * label grows.
   *
   * The scale factor comes from the open combo's `comboScale` and defaults to 1, so labels on an open
   * combo shrink with it.
   */
  function layOutLines(units) {
    const { width: lineWidth, height: lineHeight } = boundingSize();
    const entries = [];
    let previousBox = createUniformBox(0);

    units.forEach((unit) => {
      // The unit's height allowance spans the border of its first and last lines, since those are the
      // two that touch the node.
      const heightAllowance = lineHeight
        + unit.labelLines[0].labels[0].getBorderWidth()
        + unit.labelLines.at(-1).labels[0].getBorderWidth();

      unit.labelLines.forEach((line, lineIndex) => {
        const { position, labels: lineLabels } = line;
        const placed = [];
        const { horizontal } = position;
        const stackOffset = 0 === lineIndex ? 0 : lineHeight / 2 + previousBox.y2;
        const widthAllowance = lineWidth
          + line.labels[0].getBorderWidth()
          + line.labels.at(-1).getBorderWidth();

        let widthBudget = remainingWidth(line.labels[0], horizontal, widthAllowance);
        let heightBudget = remainingHeight(
          line.labels[0], position.vertical, heightAllowance, stackOffset,
        );
        if (heightBudget <= epsilon) heightBudget = Number.POSITIVE_INFINITY;

        let lowestEdge = Number.NEGATIVE_INFINITY;
        let widthAfterFirst = 0;

        lineLabels.forEach((label, index) => {
          const isFirst = 0 === index;
          const comboScale = shape.openCombo?.comboScale ?? 1;
          label.applyScaleFactor(comboScale);

          label.setAvailableSize({
            width: Math.min(widthBudget, widthAllowance),
            height: Math.min(heightBudget, heightAllowance),
          });

          const size = label.getSize();
          const margin = label.getMargin();
          const sizeWithMargin = addPaddingToSize(size, margin);
          const point = placeLabel(
            sizeWithMargin, margin, label, previousBox, horizontal, isFirst,
          );
          placed.push([label, label.toLabelDefinition(point)]);

          widthBudget -= sizeWithMargin.width;
          if (widthBudget <= 0) widthBudget = Number.POSITIVE_INFINITY;
          if (!isFirst) widthAfterFirst += sizeWithMargin.width;

          // The box of the label *including* its margin, so the next one clears it.
          const box = expandBoxByPadding(boxAroundCenter({ ...point, ...size }), margin);
          lowestEdge = Math.max(lowestEdge, box.y2);
          previousBox = isFirst ? box : {
            x1: Math.min(box.x1, previousBox.x1),
            x2: Math.max(box.x2, previousBox.x2),
            y1: Math.min(box.y1, previousBox.y1),
            y2: Math.max(box.y2, previousBox.y2),
          };
        });

        let shift = 0;
        if ('centre' === horizontal) shift = -widthAfterFirst / 2;
        else if ('right' === horizontal || 'outside-left' === horizontal) shift = -widthAfterFirst;
        placed.forEach(([, definition]) => {
          definition.x += shift;
        });

        previousBox.y2 = lowestEdge;
        entries.push(...placed);
      });
    });

    return new Map(entries);
  }

  /**
   * Nudges every label to account for the node's own body and glyphs.
   *
   * Only ever applied when the caller left an axis unpositioned — a label with an explicit position
   * gets exactly what was asked for. That is what `verticalWasUndefined` / `horizontalWasUndefined`
   * carry, and why they have to survive from `resolveAlignment` all the way to here.
   *
   * ### `placeBelowBody`, reconstructed from effect
   * `item.tc` is a boolean node property with **exactly one use site in the whole bundle** — this one —
   * so its meaning is read off what it does rather than from any other consumer. It selects between the
   * two vertical treatments:
   *
   *  - **below the body**: `halfHeight + halfLabelHeight + border`, clearing the node entirely, and
   *    then raised further if the glyphs already reach lower;
   *  - **centred on the body**: `halfLabelHeight - unionHeight / 2`, which centres a *stack* of labels
   *    on the node rather than the first one.
   *
   * `tc` false forces the first, `tc` true or an open combo forces the second, and an **absent** `tc`
   * falls back to `hasContent || legacyAutoSize`: a node with an image or icon in it puts its label
   * below, an empty one centres it. "Text contained" is the reading that makes all four arms coherent,
   * and it is a reading, not a recovered name.
   *
   * ### The horizontal arm
   * Reached only when there is **no body** — a glyph-only node. The label is pushed clear of the
   * glyphs' right edge, then pulled back by `glyphLabelOverLap` so it tucks against them instead of
   * floating. Note the vertical and horizontal arms are mutually exclusive (`else if`): a node cannot
   * both have a body and not have one.
   *
   * ### The trailing single-pixel nudge
   * Applied to any non-combo node whose `t` is a string or absent, i.e. an ordinary text label. One
   * pixel down, plus half a line's text padding when the label is centred on the body. The padding term
   * exists because `textRuns` lifts every line by that same half-padding; adding it back here re-centres
   * a label that is *inside* the node, while a label below the node keeps the lift.
   */
  function shiftForBody(definitions, horizontalWasUndefined, verticalWasUndefined) {
    // Wrapped rather than passed directly: `map` supplies the index as a second argument, which
    // `boxAroundCenter` would take as an x offset.
    const union = unionBoxList(definitions.map(d => boxAroundCenter(d))) || createUniformBox();
    const { isOpenCombo, halfHeight, bw, hasContent, hasBody } = shape;

    const contained = !!isOpenCombo || item.tc;
    const legacyAutoSize = true === options.legacyShapeNodeBehaviour
      && (('auto' === item.w || ('number' == typeof item.w && !Number.isNaN(item.w)))
        && ('auto' === item.h || ('number' == typeof item.h && !Number.isNaN(item.h))));
    const placeBelowBody = undefined !== contained ? !contained : hasContent || legacyAutoSize;

    const hasGlyphBounds = !(null === glyphBounds?.bottom || undefined === glyphBounds?.bottom)
      || !(null === glyphBounds?.right || undefined === glyphBounds?.right);

    let dy = 0;
    let dx = 0;

    if (hasBody && verticalWasUndefined) {
      const halfLabelHeight = definitions[0].height / 2;
      if (placeBelowBody) {
        dy = halfHeight + halfLabelHeight + (bw || lineGap);
        if (undefined !== glyphBounds?.bottom) {
          dy = Math.max(dy, glyphBounds.bottom + lineGap + halfLabelHeight);
        }
      } else {
        dy = halfLabelHeight - (union.y2 - union.y1) / 2;
      }
    } else if (hasGlyphBounds && !hasBody && horizontalWasUndefined) {
      dx += (glyphBounds?.right || 0) + (union.x2 - union.x1) / 2;
      dx -= glyphLabelOverLap;
    }

    if (!isOpenCombo && (null == item.t || 'string' == typeof item.t)) {
      dy += 1;
      if (!placeBelowBody) {
        dy += (definitions[0].content[0].size * textPaddingFactor) / 2;
      }
    }

    if (dx || dy) {
      definitions.forEach((definition) => {
        definition.x += dx;
        definition.y += dy;
      });
    }
  }

  /**
   * Groups the labels, lays them out, and applies the body shift to the **inside** ones.
   *
   * Outside labels are excluded from the shift and from the `flatMap` that feeds it: the shift is about
   * clearing the node's body and glyphs, which a label already drawn clear of the node does not need.
   * They are still laid out and still returned — only the nudge skips them.
   *
   * The `*WasUndefined` flags are read from the **single** label when there is exactly one, and are
   * `false` otherwise. With two or more labels there is a stack whose placement is relative, and
   * shifting it as though one label had been left unpositioned would move the whole stack.
   *
   * The final `+1` on every definition for an open combo with a string or absent `oc.t` is a
   * one-pixel optical correction, applied after everything else and to outside labels too — unlike the
   * body shift.
   */
  function positionAllLabels(allLabels) {
    const groups = groupConsecutive(allLabels, chainsHorizontally).map(resolveLabelGroup);
    // RECOVERED, corruption 1: the artifact writes `const r = r(..., [])`.
    const definitionByLabel = layOutLines(
      groupConsecutive(groups, continuesPreviousLine).map(toLabelLineGroup),
    );

    const insideLabels = groups.flatMap(
      ({ type, labels: groupLabels }) => ('outside' === type ? [] : groupLabels),
    );
    const insideDefinitions = insideLabels.map(label => definitionByLabel.get(label));

    // RECOVERED, corruption 2: the artifact reads these off the string literal `"arrange"`.
    const verticalWasUndefined = 1 === allLabels.length
      && allLabels[0].getPosition().verticalWasUndefined;
    const horizontalWasUndefined = 1 === allLabels.length
      && allLabels[0].getPosition().horizontalWasUndefined;

    if (insideDefinitions.length > 0) {
      shiftForBody(insideDefinitions, horizontalWasUndefined, verticalWasUndefined);
    }

    if (shape.isOpenCombo && (null == item.oc?.t || 'string' == typeof item.oc?.t)) {
      definitionByLabel.forEach((definition) => {
        definition.y += 1;
      });
    }

    return Array.from(definitionByLabel.values());
  }

  /**
   * Turns each positioned definition into a rectangle descriptor and reports the union of their boxes.
   *
   * A lone label gets the plain label id; two or more get indexed ids. That means adding a second label
   * **renames the first**, which matters to anything holding an id across an update — but it is what
   * the artifact does, and the ids are how hit-testing finds a label.
   *
   * `disjoint` is re-attached after the descriptor is built, because `makeRectangleDescriptor` has no
   * parameter for it and it is not geometry: it tells the renderer whether the label is its own box or
   * part of the node's.
   */
  function build() {
    const idFor = 1 === labels.length ? labelId : indexedLabelId;
    const definitions = positionAllLabels(labels);
    const widgetDefs = [];
    const boxes = [];

    definitions.forEach((definition, index) => {
      const id = idFor(item.id, index);
      const { fill, content, border, cornerRadii, disjoint } = definition;
      const box = boxAroundCenter(definition);
      const descriptor = makeRectangleDescriptor(
        id, box.x1, box.y1, box.x2, box.y2, content, border, fill, cornerRadii,
      );
      widgetDefs.push({ ...descriptor, disjoint });
      boxes.push(box);
    });

    return {
      labelWidgetDefs: widgetDefs,
      labelExtents: unionBoxList(boxes) || createUniformBox(),
    };
  }

  return build();
}
