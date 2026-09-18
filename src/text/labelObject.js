/**
 * The label object: one item + one label style, wrapped in a closure that can measure itself, resolve
 * its own position, and emit a drawable definition.
 *
 * Artifact provenance, lines 22706-22862:
 *
 *   `II` -> `createLabel`
 *
 * The closure's own bindings, in artifact order. `N`, `X`, `z`, `J`, `Q`, `_`, `et` and `nt` are the
 * eight whose declarations were lost; see note 3.
 *
 *   `l` -> `baseScale`              `f` -> `scale`
 *   `c` -> `cachedAutoFontSize`     `u` -> `cachedSize`        `d` -> `cachedLineWidths`
 *   `h` -> `availableSize`          `g` -> `applyScaleFactor`  `w` -> `setAvailableSize`
 *   `p` -> `isDisjoint`             `m` -> `alignment`         `x` -> `stretchFillsBox`
 *   `v` -> `pushContent`
 *   `M` -> `availableTextWidth`     `I` -> `availableTextHeight`
 *   `E` -> `textRuns`               `k` -> `boundedSize`       `C` -> `naturalTextSize`
 *   `S` -> `getSize`                `L` -> `lineWidths`        `B` -> `wrappedLines`
 *   `T` -> `textBlockHeight`        `R` -> `resolvedFontSize`  `Y` -> `scaledFontSize`
 *   `Z` -> `padding`                `D` -> `getBorderWidth`    `O` -> `isFontIcon`
 *   `P` -> `font`                   `F` -> `text`              `G` -> `toLabelDefinition`
 *   `V` -> `getMargin`              `W` -> `getLayoutSize`     `K` -> `positionResolvingNext`
 *   `H` -> `isOutside`              `q` -> `getLastDefinedHorizontal`
 *   `$` -> `getLastDefinedVertical` `tt` -> `getLastNonInheritedVertical`
 *   `N` -> `getPosition`            `X` -> `getSizeWithMargin` `z` -> `getDisjoint`
 *   `J` -> `getPreviousLabel`       `Q` -> `isAtCompassPoint`  `_` -> `getPushContent`
 *   `et` -> `hasStretchWidth`       `nt` -> `hasStretchHeight`
 *
 * ### Why this shape
 * A label's size and its position are mutually dependent. A label may stretch to fill the space it is
 * given, which means the caller has to hand it an available size *before* it can report its own; but
 * the caller's available size depends on how many labels there are and how they stack. The artifact
 * resolves this by making each label a small stateful object: build it, hand it an available size,
 * then ask it for its size and its definition. `buildLabelWidgets` (`EI`) and the node widget builder
 * (`GI`) both drive it that way, and so does the already-ported `labelMetrics.js`.
 *
 * Everything expensive is memoised on the closure and thrown away by `setAvailableSize` when the size
 * actually changes: the auto-fitted font size, the resolved size, and the per-line widths. Text
 * measurement dominates the cost of laying out a chart, and the same label is measured many times per
 * frame.
 *
 * ### The 19-method interface
 * Kept exactly as the artifact returns it, because three separate consumers destructure it and one of
 * them (`labelMetrics.js`) is already ported against it.
 *
 * ---
 *
 * ## Corruptions and reconstructions
 *
 * ### 1. Signature-7 corruption at artifact 22713 — RECOVERED
 * The artifact declares
 *
 *     y = "rtl" === window.getComputedStyle(t).direction,
 *     b = t * (Math.PI / 180),
 *
 * and then uses both as *position strings*: `y.includes("outside")`, `"centre" === y`,
 * `"middle" === b`. An RTL probe and a degrees-to-radians conversion are both things this bundle
 * genuinely does elsewhere, which is exactly why this signature has to be judged on how a value is
 * *consumed* rather than on how the expression looks.
 *
 * Two independent lines of evidence fix the recovery:
 *
 *  1. `v = AI(m, e.minHeight, b, y, x)`, and `stretchAxis` (`AI`) compares its third argument against
 *     `'middle'` and its fourth against `'left'`/`'right'`. Argument 3 is a vertical, argument 4 a
 *     horizontal.
 *  2. `m = resolveAlignment(...)` is declared immediately before them and returns exactly
 *     `{vertical, horizontal, verticalWasUndefined, horizontalWasUndefined}`.
 *
 * So `b` is `alignment.vertical` and `y` is `alignment.horizontal`. This is the site that made
 * `resolveVertical`'s second parameter get named for effect rather than intent when
 * `labelAlignment.js` was ported.
 *
 * ### 2. The style parameter used as a loop cursor — RECOVERED
 * `getLastDefinedHorizontal`, `getLastDefinedVertical` and `getLastNonInheritedVertical` all read
 *
 *     for (; e && ("next" === t || "inherit" === t);) {
 *       t = e.getPosition().horizontal;
 *       e = null == e ? undefined : e.getPreviousLabel();
 *     }
 *
 * where `e` is `II`'s **second parameter, the label style** — a plain object with neither
 * `getPosition` nor `getPreviousLabel`, and one the closure needs for the rest of its life. As written
 * the first iteration throws, and if it did not it would destroy the style binding permanently.
 *
 * The cursor must be `a`, the previous label. Unambiguous: `getPosition`/`getPreviousLabel` are the
 * label-object interface, `a` is the only label object in scope, and the sibling
 * `positionResolvingNext` two functions earlier walks `a` correctly for the same purpose. Ported with
 * a dedicated cursor variable so nothing is reassigned.
 *
 * ### 3. Eight lost declarations — SEVEN RECOVERED, ONE GUESSED
 * The artifact's returned interface names `N`, `X`, `z`, `J`, `Q`, `_`, `et`, `nt`, none of which is
 * declared anywhere in the function. Each is reconstructed below at its definition, from values
 * already computed in the closure plus the ported consumers.
 *
 * `isAtCompassPoint` is the exception and is flagged there: it has **no surviving consumer anywhere in
 * the bundle**, so there is nothing to check a reconstruction against.
 *
 * ### 4. The stale second operand, a third time
 * `d = t.map(t => wi(i, t, o, !!e, n || r).width)` passes `family || options`, where `options` is the
 * chart options object. `font()` has already folded `options.fontFamily` into the family, so the
 * `|| r` is the same residue seen in `qM` (`h || r`) and in `Yw` at 18384 (`r || r`, corrected there
 * because both operands happened to be the family). Transcribed: dropping it would change behaviour in
 * exactly the case it covers.
 *
 * ### 5. `asOpenCombo` — CORRECTED, and an earlier note here was wrong
 * The third parameter was first named `insideNodeBody`, on the reading that no surviving call site
 * passes `true` and the name therefore had to come from its effects. **That was a mistake**, and porting
 * `GI` (`nodeWidgetBuilder.js`) showed it: `getWidgets` calls `getLabels(node, truncate, open)` with the
 * node's open-combo flag, so the `true` path is taken for every open combo and always was. The earlier
 * survey followed the two direct `II(` call sites and read the literal `false` at each, without
 * following `getLabels`'s own parameter.
 *
 * It also gates a **fourth** thing, which is what settles the name: `labelSpecs(item, asOpenCombo)`
 * reads `item.oc.t` rather than `item.t`. So the flag selects the *combo's* label text, not just how a
 * label behaves. All four effects then say the same thing — "treat this item as an open combo":
 *
 *  - take the label text from `oc`;
 *  - scale the label by the item's own `e`, since a combo's labels shrink with it;
 *  - default an unpositioned label to *outside* the body, because an open combo's box is full of its
 *    children and there is no room inside it;
 *  - allow a stretched label to suppress push-content.
 *
 * ---
 *
 * ## Redundant code, established by mutation testing
 * 91 mutants killed; the six survivors are all provably equivalent, and four of them say something
 * about the artifact rather than about the tests:
 *
 *  - **`stretchFillsBox`'s `outside-*` guard is unreachable in effect.** Its only consumer is
 *    `stretchAxis`, which *already* returns `'none'` for an outside axis at a higher precedence. So
 *    whether this function returns `false` for an outside label cannot be observed.
 *  - **`stretchHeight && stretchWidth` is subsumed by the two single-axis terms.** If both axes
 *    stretch and neither single-axis term fires, then the vertical is `'middle'` and the horizontal
 *    `'centre'` — which makes the *first* term true anyway.
 *  - **`isDisjoint`'s `!isCompassPoint` guard on clause 1 cannot change the outcome.** A compass
 *    position is the string `'ne'`, so `position.horizontal` is `undefined` and never finite. (The
 *    guard on clause *2* is load-bearing and is tested.)
 *  - `minWidth ?? 0` and `minWidth || 0` agree on every reachable input, since a numeric `0` yields
 *    `0` either way and a minimum is never `''` or `false`.
 *
 * All kept in the artifact's form. They are correct, defensive code whose guards would matter again if
 * `stretchAxis`'s precedence or the position vocabulary changed.
 */
import { COMPASS_DIRECTIONS, STYLE } from '../core/constants.js';
import { firstCharacter } from '../chart/coreUtils.js';
import { addPaddingToSize, createSize, growPadding, scalePadding } from '../geometry/geometry.js';
import {
  fittingFontSizeCached, truncateAndSplitLines, wrapLinesCached,
} from './autoFitFontSize.js';
import { hasVisibleBorder, makeBorderDescriptor } from '../items/itemStyleRendering.js';
import {
  marginOffset, resolveAlignment, stackLabelOffsets, stretchAxis,
} from './labelAlignment.js';
import { LABEL_BOX_DEFAULTS } from '../items/styleProperties.js';
import {
  DEFAULT_FONT_SIZE, FALLBACK_FONT_FAMILY, fitFontSizeToDiagonal, measureText,
} from '../chart/textMeasurement.js';

const { defaultBorderWidth, textPaddingFactor } = STYLE;

/**
 * Whether a value was actually supplied.
 *
 * `undefined`, `null` and a `NaN` **number** all count as absent; anything else, including `0` and
 * `''`, counts as present. The artifact inlines this seven-term test rather than calling a helper, so
 * it is de-folded here for legibility. Note it is *not* `coreUtils.isDefined`, which has no `NaN` arm,
 * and *not* the `hasExplicitSize` predicate in `itemGenerator.js`, which additionally accepts
 * `'auto'`. The same three-way test appears at `itemNormalizer.js:253`.
 *
 * The `NaN` arm is what makes it right for a position: a numeric position that failed to parse must be
 * treated as no position at all rather than as a coordinate.
 */
const isSpecified = value =>
  !(('number' == typeof value && Number.isNaN(value)) || null === value || undefined === value);

/**
 * Whether this label is drawn as its own detached box rather than as part of the item's box.
 *
 * Two ways to become disjoint, and the second is what makes a stack of labels behave as a unit:
 *
 *  1. **positioned by number on either axis** — an explicit coordinate detaches the label outright.
 *     Guarded by `!isCompassPoint`, since a compass placement is a position but not a coordinate.
 *  2. **the label does not pin itself down, and the label before it is disjoint** — no position at
 *     all, or an inherited vertical, or one axis left unspecified. Such a label continues whatever
 *     block precedes it, so it inherits that block's detachment.
 *
 * The short-circuit order matters and is not incidental: `!isSpecified(position)` is the *first*
 * operand of clause 2's disjunction, which is what stops `position.vertical` from being read when
 * `position` is `undefined`. A label with no position at all is the common case — `EI` synthesises
 * `{t: ''}` — so getting this the other way round would throw on almost every node.
 */
function isDisjoint(position, previousLabel) {
  const isCompassPoint = COMPASS_DIRECTIONS.includes(position);

  if (isSpecified(position) && !isCompassPoint
    && (Number.isFinite(position.horizontal) || Number.isFinite(position.vertical))) {
    return true;
  }

  const continuesPrevious = !isSpecified(position)
    || (!isCompassPoint
      && ('inherit' === position.vertical
        || !isSpecified(position.vertical)
        || !isSpecified(position.horizontal)));

  return Boolean(continuesPrevious && previousLabel?.getDisjoint());
}

/**
 * Whether a stretched label fills its box completely, in which case it pushes no content.
 *
 * False for anything placed `outside-*` — a label clear of the node has no box to fill. Otherwise true
 * when the label covers both axes: either it is dead centre, or both minimums are `'stretch'`, or one
 * is `'stretch'` and the other axis is not the one that would have centred it.
 *
 * Only ever consulted for an open combo's own label; `asOpenCombo` gates the whole thing.
 */
function stretchFillsBox(asOpenCombo, style, vertical, horizontal) {
  if (!asOpenCombo) return false;

  const outside = value => 'string' == typeof value && value.includes('outside');
  if (outside(horizontal) || outside(vertical)) return false;

  const stretchWidth = 'stretch' === style.minWidth;
  const stretchHeight = 'stretch' === style.minHeight;

  return ('middle' === vertical && 'centre' === horizontal)
    || (stretchHeight && stretchWidth)
    || (stretchWidth && 'middle' !== vertical)
    || (stretchHeight && 'centre' !== horizontal);
}

/**
 * Builds a label object.
 *
 * @param {object} item the node or link the label belongs to; reads `e`, `fs`, `fb`, `fc`, `ff`, `fbc`
 * @param {object} style the label's own style; reads `position`, `t`, `fs`, `fb`, `fc`, `ff`, `fi`,
 *   `bw`, `fbc`, `padding`, `margin`, `borderRadius`, `minWidth`, `maxWidth`, `minHeight`,
 *   `maxHeight`, `textWrap`, `textAlignment`
 * @param {boolean} asOpenCombo treat the item as an open combo — see note 5 above
 * @param {number|false} maxLabelLength truncation limit, or `false`
 * @param {object} measureContext canvas-like context for measurement
 * @param {object} options chart options; reads `fontFamily` and `iconFontFamily`
 * @param {object} unicode the unicode-aware length/truncate/grapheme helpers
 * @param {object} [previousLabel] the label above this one in the stack
 */
export function createLabel(
  item, style, asOpenCombo, maxLabelLength, measureContext, options, unicode, previousLabel,
) {
  // A combo's labels scale with it; a plain node's do not. Captured once as the base, because
  // `applyScaleFactor` multiplies *this* rather than compounding.
  const baseScale = (asOpenCombo && item.e) || 1;

  let cachedAutoFontSize;
  let cachedSize;
  let cachedLineWidths;
  // The artifact evaluates the same expression twice here, once into a const and once into this let.
  // Identical by construction, so it is written as one.
  let scale = baseScale;
  // Unbounded until the caller says otherwise, so an unconstrained label reports its natural size.
  let availableSize = createSize(Number.POSITIVE_INFINITY);

  const disjoint = isDisjoint(style.position, previousLabel);
  const alignment = resolveAlignment(style.position, asOpenCombo, previousLabel);
  // RECOVERED, note 1: the artifact has an RTL probe and a radians conversion here.
  const { vertical: resolvedVertical, horizontal: resolvedHorizontal } = alignment;
  const fillsBox = stretchFillsBox(asOpenCombo, style, resolvedVertical, resolvedHorizontal);
  const pushContent = stretchAxis(
    alignment, style.minHeight, resolvedVertical, resolvedHorizontal, fillsBox,
  );

  /** Multiplies the item's own scale. Returns the result, which several callers use directly. */
  function applyScaleFactor(factor) {
    scale = baseScale * factor;
    return scale;
  }

  /**
   * Records the space the label has to work in, discarding everything derived from the old space.
   *
   * The equality test is on width and height rather than on object identity: callers rebuild the size
   * object every frame, so identity would invalidate the caches on every call and defeat them.
   */
  function setAvailableSize(size) {
    if (size.width !== availableSize.width || size.height !== availableSize.height) {
      cachedAutoFontSize = undefined;
      cachedSize = undefined;
      cachedLineWidths = undefined;
      availableSize = size;
    }
  }

  /**
   * Width available to the *text*, after the box's own padding.
   *
   * `'stretch'` reads as 0 for the minimum: a stretching label has no intrinsic width to defend, so
   * the bound comes entirely from `maxWidth` and the available space. Clamped at 0 so padding wider
   * than the available space yields no width rather than a negative one.
   */
  function availableTextWidth() {
    const { minWidth = 0, maxWidth = Number.POSITIVE_INFINITY } = style;
    const boxPadding = padding();
    return Math.max(
      Math.max('stretch' === minWidth ? 0 : minWidth, Math.min(maxWidth, availableSize.width))
        - boxPadding.left - boxPadding.right,
      0,
    );
  }

  /** Height available to the text, after padding. Mirror of `availableTextWidth`. */
  function availableTextHeight() {
    const { minHeight = 0, maxHeight = Number.POSITIVE_INFINITY } = style;
    const boxPadding = padding();
    return Math.max(
      0,
      Math.max('stretch' === minHeight ? 0 : minHeight, Math.min(maxHeight, availableSize.height))
        - boxPadding.top - boxPadding.bottom,
    );
  }

  /**
   * One drawable text run per wrapped line, each with its own offset from the label's centre.
   *
   * The `-textPaddingFactor * fontSize / 2` in `dy` is the other half of the padding that
   * `textBlockHeight` adds to every line: the block is measured with the padding included, so each
   * line has to be lifted by half of it to sit in the middle of its own slot rather than at the
   * bottom.
   */
  function textRuns() {
    const labelSize = getSize();
    const fontSize = scaledFontSize();
    const lines = wrappedLines();
    const lineHeight = fontSize * (1 + textPaddingFactor);
    const widths = lineWidths(lines);
    const blockHeight = textBlockHeight(lines);
    // Positional: argument 3 is the per-line height, argument 4 the whole block's.
    const offsets = stackLabelOffsets(
      style.textAlignment, widths, lineHeight, blockHeight, labelSize,
    );
    const { dx: marginDx, dy: marginDy } = marginOffset(style.textAlignment, padding());
    const { bold, colour, family } = font();

    return offsets.map(({ dx, dy }, index) => ({
      bold,
      colour,
      dx: dx + marginDx,
      dy: dy + marginDy - (textPaddingFactor * fontSize) / 2,
      fontFamily: family,
      isFontIcon: isFontIcon(),
      size: fontSize,
      text: lines[index],
      width: widths[index],
      wmargin: 0,
    }));
  }

  /**
   * The size the minimums ask for, given what the content naturally needs.
   *
   * A `'stretch'` minimum takes the padded content size; a numeric one takes itself; a missing one
   * takes 0. The two `Number.isFinite` guards are the stretch mechanism: when an axis is actually
   * bounded, the content size is raised to the available size on that axis, so a stretching label
   * fills it. When the axis is unbounded there is nothing to fill and the content size stands.
   */
  function boundedSize({ minWidth, minHeight }, contentSize, boxPadding) {
    const padded = addPaddingToSize(contentSize, boxPadding);
    if (Number.isFinite(availableTextWidth())) {
      padded.width = Math.max(availableSize.width, padded.width);
    }
    if (Number.isFinite(availableTextHeight())) {
      padded.height = Math.max(availableSize.height, padded.height);
    }
    return {
      width: 'stretch' === minWidth ? padded.width : (minWidth ?? 0),
      height: 'stretch' === minHeight ? padded.height : (minHeight ?? 0),
    };
  }

  /** What the text needs, ignoring padding: the widest line by the block's height. */
  function naturalTextSize() {
    const lines = wrappedLines();
    return { width: Math.max(...lineWidths(lines)), height: textBlockHeight(lines) };
  }

  /**
   * The label's box size.
   *
   * Content and minimums are combined by taking the larger, then padded — except on a `'stretch'`
   * axis, where the minimum's own value wins outright. That asymmetry is the point of stretching: the
   * label takes the space it was given rather than the space its text needs.
   *
   * The `* scale` inside the maxima applies the item's scale to the *content* only, so a scaled label
   * grows with its text without its explicit minimums being scaled too.
   */
  function getSize() {
    if (undefined !== cachedSize) return cachedSize;

    const boxPadding = padding();
    const content = naturalTextSize();
    const { width: boundedWidth, height: boundedHeight } = boundedSize(style, content, boxPadding);
    const padded = addPaddingToSize(
      {
        width: Math.max(content.width, boundedWidth * scale),
        height: Math.max(content.height, boundedHeight * scale),
      },
      boxPadding,
    );

    cachedSize = {
      height: 'stretch' === style.minHeight ? boundedHeight : padded.height,
      width: 'stretch' === style.minWidth ? boundedWidth : padded.width,
    };
    return cachedSize;
  }

  /**
   * Measured width of each line.
   *
   * Note the cache ignores the argument: once populated it returns the same widths whatever lines are
   * passed. Safe only because every caller passes `wrappedLines()` and `setAvailableSize` clears this
   * alongside the wrap inputs. Transcribed as found.
   */
  function lineWidths(lines) {
    if (null != cachedLineWidths) return cachedLineWidths;
    const { bold, family } = font();
    const fontSize = scaledFontSize();
    // `family || options` — the stale second operand, note 4.
    cachedLineWidths = lines.map(
      line => measureText(measureContext, line, fontSize, !!bold, family || options).width,
    );
    return cachedLineWidths;
  }

  /** The text, truncated then wrapped to the width available. */
  function wrappedLines() {
    const { textWrap } = style;
    const maxWidth = availableTextWidth();
    const { bold, family } = font();
    return wrapLinesCached(
      truncateAndSplitLines(item, text(), maxLabelLength, null, unicode),
      measureContext, scaledFontSize(), !!bold, family, textWrap, maxWidth,
    );
  }

  /** Total height of a wrapped block, each line carrying its share of the text padding. */
  function textBlockHeight(lines) {
    return lines.length * (scaledFontSize() * (1 + textPaddingFactor));
  }

  /**
   * The font size before the item's scale: the style's, the item's, or auto-fitted to the box.
   *
   * `'auto'` needs a box to fit into. When **neither** axis is bounded there is nothing to fit
   * against, so it falls back to the item's size rather than looping — that early return is what keeps
   * an unconstrained auto label from being measured at all.
   */
  function resolvedFontSize() {
    const itemFontSize = item.fs ?? DEFAULT_FONT_SIZE;
    const { fs = itemFontSize } = style;
    if ('auto' !== fs) return fs;

    const width = availableTextWidth();
    const height = availableTextHeight();
    if (!Number.isFinite(width) && !Number.isFinite(height)) return itemFontSize;
    if (undefined !== cachedAutoFontSize) return cachedAutoFontSize;

    cachedAutoFontSize = fittingFontSizeCached(
      truncateAndSplitLines(item, text(), maxLabelLength, null, unicode),
      { width, height }, measureContext, font(), itemFontSize, style.textWrap,
    );
    return cachedAutoFontSize;
  }

  /**
   * The font size actually drawn at.
   *
   * A font icon is re-fitted to the glyph's *diagonal* first, because an icon is a single glyph that
   * has to sit inside a circular badge; the box-fitting used for text would let it overflow the
   * corners. Then the item's scale is applied, last, so it multiplies whichever size was chosen.
   */
  function scaledFontSize() {
    let size = resolvedFontSize();
    if (isFontIcon()) {
      const iconText = text();
      const { family } = font();
      if (undefined !== iconText) {
        size = fitFontSizeToDiagonal(measureContext, iconText, size, family);
      }
    }
    return size * scale;
  }

  /**
   * The box's padding, scaled.
   *
   * A visible border **grows** the padding by its own width rather than replacing it, so text does not
   * sit under the stroke. Applied before scaling, so the border allowance scales with everything else.
   */
  function padding() {
    const { bw = defaultBorderWidth } = style;
    let boxPadding = style.padding ?? LABEL_BOX_DEFAULTS.padding;
    if (hasVisibleBorder(style)) boxPadding = growPadding(boxPadding, bw);
    return scalePadding(boxPadding, scale);
  }

  /** The border width, or 0 when the border is not actually visible. */
  function getBorderWidth() {
    const { bw = defaultBorderWidth } = style;
    return hasVisibleBorder(style) ? bw : 0;
  }

  /** Whether this label renders a font icon rather than text. */
  function isFontIcon() {
    return null != style.fi?.t;
  }

  /**
   * Bold, colour and family, resolved through label then item then chart.
   *
   * Bold uses `??` so an explicit `fb: false` on the label beats a bold item, while colour and family
   * use `||` and therefore treat an empty string as absent. Both transcribed as found.
   *
   * A font icon overrides colour and family from `fi`, and falls back to the chart's *icon* family
   * rather than its text family — but only after the label's own `ff`, so an explicit family still
   * wins over the icon default.
   */
  function font() {
    const bold = style.fb ?? item.fb;
    let colour = style.fc || item.fc;
    let family = style.ff || item.ff || options.fontFamily || FALLBACK_FONT_FAMILY;

    if (isFontIcon()) {
      colour = style.fi?.c || colour;
      family = style.fi?.ff || style.ff || options.iconFontFamily || family;
    }

    return { family, bold: !!bold, colour };
  }

  /** The string to draw: a font icon's first grapheme, or the label's text. */
  function text() {
    return isFontIcon() ? firstCharacter(style.fi?.t, unicode) : style.t;
  }

  /**
   * The drawable definition, merged over whatever placement the caller has worked out.
   *
   * `extra` comes first in the spread so the label's own size overrides any width/height in it; the
   * caller supplies position, the label supplies extent.
   */
  function toLabelDefinition(extra) {
    const { fbc = item.fbc, borderRadius } = style;
    return {
      ...extra,
      ...getSize(),
      border: makeBorderDescriptor(style),
      fill: fbc,
      content: textRuns(),
      cornerRadii: borderRadius,
      disjoint,
    };
  }

  /** The label's own margin, scaled. Outside the box, unlike padding. */
  function getMargin() {
    const { margin = LABEL_BOX_DEFAULTS.margin } = style;
    return scalePadding(margin, scale);
  }

  /**
   * The space the label occupies for layout purposes: its box plus its margin.
   *
   * An **empty** label collapses on whichever axis is stretching. Without this a blank label would
   * still claim the full stretched extent and push its neighbours around, which is the wrong answer
   * for a label with nothing in it. Note the emptiness test is on the joined wrapped lines, so a label
   * of pure whitespace counts as empty too.
   */
  function getLayoutSize() {
    const size = addPaddingToSize(getSize(), getMargin());
    if (0 === wrappedLines().join('').trim().length) {
      if ('stretch' === style.minWidth) size.width = 0;
      if ('stretch' === style.minHeight) size.height = 0;
    }
    return size;
  }

  /**
   * The alignment with `'next'` replaced by the previous label's own value on that axis.
   *
   * `'next'` means "continue the one before", so it is not a placement until the previous label is
   * consulted. Only one step back, unlike the `getLastDefined*` walks below: those chase a chain,
   * this resolves a single reference.
   *
   * DEFECT IN THE ORIGINAL, transcribed: with no previous label, `'next'` resolves to `undefined`, and
   * `isOutside` immediately calls `.includes` on it. A first label positioned `'next'` therefore
   * throws. Left as-is, since the alternative readings (treat as `'middle'`? as `'top'`? skip the
   * test?) are not recoverable from the artifact.
   */
  function positionResolvingNext() {
    let { vertical, horizontal } = alignment;
    const previousVertical = previousLabel?.getPosition().vertical;
    const previousHorizontal = previousLabel?.getPosition().horizontal;
    vertical = 'next' === vertical ? previousVertical : vertical;
    horizontal = 'next' === horizontal ? previousHorizontal : horizontal;
    return { vertical, horizontal };
  }

  /**
   * Whether the label sits clear of the item rather than inside it.
   *
   * Three ways to be outside, and the last two are about inheritance: a `'next'` label is outside if
   * the label it follows is outside, **or** if that label is `'bottom'`-aligned — because stacking
   * below a bottom-aligned label puts you past the item's edge. The numeric guards let a coordinate
   * position through without `.includes` being called on a number.
   */
  function isOutside() {
    const { vertical, horizontal } = positionResolvingNext();
    return ('number' != typeof vertical && vertical.includes('outside'))
      || ('number' != typeof horizontal && horizontal.includes('outside'))
      || ('string' == typeof alignment.vertical && 'next' === alignment.vertical
        && Boolean(previousLabel?.isOutside()))
      || ('string' == typeof alignment.vertical && 'next' === alignment.vertical
        && 'bottom' === previousLabel?.getPosition().vertical);
  }

  /**
   * Walks back up the stack until a horizontal that is neither `'next'` nor `'inherit'`.
   *
   * RECOVERED, note 2: the artifact walks the *style* parameter and reassigns it.
   */
  function getLastDefinedHorizontal() {
    let value = alignment.horizontal;
    let cursor = previousLabel;
    while (cursor && ('next' === value || 'inherit' === value)) {
      value = cursor.getPosition().horizontal;
      cursor = cursor.getPreviousLabel();
    }
    return value;
  }

  /** Vertical counterpart of `getLastDefinedHorizontal`. Same recovery. */
  function getLastDefinedVertical() {
    let value = alignment.vertical;
    let cursor = previousLabel;
    while (cursor && ('next' === value || 'inherit' === value)) {
      value = cursor.getPosition().vertical;
      cursor = cursor.getPreviousLabel();
    }
    return value;
  }

  /**
   * Walks back until a vertical that is not `'inherit'` — **`'next'` stops the walk here**.
   *
   * That single-value difference from `getLastDefinedVertical` is the whole reason both exist.
   * `'inherit'` means "whatever the one before says", so it must be chased; `'next'` is a real
   * placement ("below the one before") and is an answer in its own right. `buildLabelWidgets` uses
   * this one where it needs to know whether to stack, and the other where it needs a concrete edge.
   */
  function getLastNonInheritedVertical() {
    let value = alignment.vertical;
    let cursor = previousLabel;
    while (cursor && 'inherit' === value) {
      value = cursor.getPosition().vertical;
      cursor = cursor.getPreviousLabel();
    }
    return value;
  }

  return {
    applyScaleFactor,

    /**
     * RECONSTRUCTED (`N`). The resolved alignment.
     *
     * Consumers destructure `{vertical, horizontal, verticalWasUndefined, horizontalWasUndefined}`,
     * which is exactly what `resolveAlignment` returns and the only object in the closure with that
     * shape. `positionResolvingNext`, `isOutside` and all three walks read `alignment` directly, so
     * the closure and its consumers agree.
     */
    getPosition: () => alignment,

    getMargin,
    getSize,

    /**
     * RECONSTRUCTED (`X`). The box plus its margin.
     *
     * From the name, and from `getLayoutSize` (`W`) being the same computation plus the empty-label
     * collapse. Two methods differing only by a special case is a normal shape; the plain one is the
     * primitive the special case is built on.
     */
    getSizeWithMargin: () => addPaddingToSize(getSize(), getMargin()),

    getBorderWidth,
    getLayoutSize,

    /**
     * RECONSTRUCTED (`z`). The disjoint flag.
     *
     * `disjoint` is computed at 22713 and read nowhere else in the closure except
     * `toLabelDefinition`, which already emits it as `disjoint`. `isDisjoint` consults
     * `previousLabel.getDisjoint()`, so the getter has to expose precisely this value for the chain to
     * work — the reconstruction is forced by the function's own recursion.
     */
    getDisjoint: () => disjoint,

    /**
     * RECONSTRUCTED (`J`). The label above this one.
     *
     * The three `getLastDefined*` walks call `getPreviousLabel()` on the chain, and the eighth
     * parameter is the only previous label in scope.
     */
    getPreviousLabel: () => previousLabel,

    isOutside,

    /**
     * RECONSTRUCTED (`Q`) — **and this one is a guess.**
     *
     * `isAtCompassPoint` has **no consumer anywhere in the artifact**: the interface line is its only
     * mention, so its call site was lost with the declaration and there is nothing to check a
     * reconstruction against. The only compass test in the function is `COMPASS_DIRECTIONS.includes`
     * inside the disjoint expression, which makes this the obvious candidate — but "obvious" is all it
     * is. Same bracket as the five reconstructed predicates in `labelMetrics.js`.
     */
    isAtCompassPoint: () => COMPASS_DIRECTIONS.includes(style.position),

    /**
     * RECONSTRUCTED (`_`). Which axis, if any, this label pushes the item's content along.
     *
     * `stretchAxis` returns exactly `'none' | 'vertical' | 'horizontal'`, and `measureLabelBounds` in
     * `labelMetrics.js` tests `getPushContent() === 'horizontal'` and `=== 'vertical'`. Its result is
     * stored in the closure and otherwise unused, so this is the only thing it can be for.
     */
    getPushContent: () => pushContent,

    setAvailableSize,
    toLabelDefinition,
    getLastDefinedHorizontal,
    getLastDefinedVertical,
    getLastNonInheritedVertical,

    /**
     * RECONSTRUCTED (`et`). Whether the width stretches.
     *
     * `labelMetrics.js` uses it to choose `'stretch'` over `'top'` as a vertical anchor, so it must
     * report the `'stretch'` minimum. `'stretch' === style.minWidth` is the test the rest of this
     * closure uses for that condition, five times over.
     */
    hasStretchWidth: () => 'stretch' === style.minWidth,

    /**
     * RECONSTRUCTED (`nt`). Whether the height stretches.
     *
     * By symmetry with `hasStretchWidth`. No consumer survives for this one either, but unlike
     * `isAtCompassPoint` it has a sibling with a known consumer to be symmetric *with*.
     */
    hasStretchHeight: () => 'stretch' === style.minHeight,
  };
}
