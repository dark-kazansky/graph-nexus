/**
 * The node widget builder: everything needed to draw one node, as retained descriptors.
 *
 * Artifact provenance, lines 23160-23334:
 *
 *   `GI` -> `createNodeWidgetBuilder`
 *
 * The closure's own bindings, in artifact order:
 *
 *   `e` -> `options`               `n` -> `setOptions`        `i` -> `setCanvas`
 *   `o` -> `measureContext`        `s` -> `styleOverItem`     `a` -> `getTransientWidgets`
 *   `l` -> `imageContent`          `c` -> `iconContent`       `u` -> `bodyContent`
 *   `f` -> `autoSizeFromLabels`    `h` -> `showsResizeHandles` `g` -> `styleFor`
 *   `p` -> `donutFor`              `m` -> `getLabels`         `y` -> `isOpenComboIn`
 *   `b` -> `atLeastMinimumSize`    `v` -> `nodeSize`          `M` -> `getWidgets`
 *   `I` -> `selectionOutline`      `k` -> `bubbleFor`
 *   `x` -> `getLabelLayoutInfo`  (declaration lost — reconstructed, see below)
 *
 * ### What it is
 * A factory holding the chart's options and its measuring canvas, returning six methods. `getWidgets`
 * is the one that matters: given a node it produces the body, the glyphs, the labels, the bubble, the
 * donut, the halos and the self-link anchor, all as plain descriptors for the widget cache to keep.
 *
 * The options are copied into a private object by `setOptions` rather than held by reference, and the
 * canvas arrives separately through `setCanvas` because the builder is constructed before the chart has
 * a DOM element to measure in. Every method that measures throws or returns empty without it.
 *
 * ---
 *
 * ## `getLabelLayoutInfo` — a lost declaration, and the witness it supplies
 *
 * The returned interface names `x`, which is **declared nowhere** in the function. Its two consumers
 * are at artifact 12868 and 12951, both in the combo code and both calling it the same way:
 *
 *     s.getLabelLayoutInfo({ ...item, w: 'auto', h: 'auto' }, 'open')
 *
 * and both using the result as a `{width, height}` that a combo's own `oc` size is then grown to fit.
 * So it answers "how much room do this item's labels need". Reconstructed as
 * `atLeastMinimumSize(item, measureLabelBounds(getLabels(item, truncateLabel, isOpenComboIn(item, mode))))`,
 * which is exactly what `autoSizeFromLabels` (`f`) does in its auto branch — except that `f` hard-codes
 * `false` for the combo mode, and this needs the caller's.
 *
 * **This is also the missing witness for `createLabel`'s third parameter.** `GAPS.md` records that
 * every surviving call site passes `false`, so the `true` path was unreachable and the parameter had to
 * be named from its three effects. It is reachable here: the consumers pass `'open'` for a combo, and
 * `isOpenComboIn` turns that into `true`. So a label being laid out *against an open combo's body* is
 * the case that takes the item's own scale, defaults an unpositioned label to below the body, and
 * allows stretch to suppress push-content. The name `insideNodeBody` holds up.
 *
 * Note the mode is converted to a boolean rather than forwarded: `getWidgets` passes
 * `isOpenComboIn(...)` to `getLabels`, and its default is `false`, so the parameter is a boolean
 * everywhere it is visible. Forwarding the string `'open'` would also work — it is truthy — but would
 * make the parameter's type depend on which caller you look at.
 *
 * ---
 *
 * ## Two notions of a node's size, and why both exist
 *
 * `nodeSize` is the node's drawn extent. `atLeastMinimumSize` applies the node's `minWidth`/`minHeight`
 * floors, defaulting to a full default-diameter square. They are separate because the floors apply only
 * on the **auto** path: a node with explicit dimensions is given exactly those, floors and all.
 *
 * ---
 *
 * ## A defect this port found in `nodeShape.js`
 * The artifact inlines `'auto' === t.w || 'number' == typeof t.w && !ht(t.w)` a dozen times. That reads
 * **"is this dimension usable"** — it is true for a fixed size as well as for `'auto'`. `nodeShape.js`
 * had it as `isAutoDimension`, `'auto' === v || (typeof v === 'number' && Number.isNaN(v))`, which is
 * the inverse for every explicitly sized node.
 *
 * It was not only a naming problem. `effectiveScaleFactor`'s default parameter used it, and
 * `interactionController.js` relies on that default, so a node with `w: 100, h: 100, e: 3` was being
 * scaled by 3 where the artifact scales it by 1. Corrected at the source as `hasUsableDimensions`, with
 * `glyphWidgets.js`'s private copy — which had already documented the trap — now importing it.
 *
 * The knock-on is worth knowing when reading this file: because the predicate is true for a fixed size,
 * `resolveNodeShape`'s `restricted` argument is satisfied by any sized node, so **a node with explicit
 * dimensions is a rectangle unless it asks for `sh: 'circle'`**. Only a node with no usable dimensions
 * at all falls back to a circle.
 *
 * ---
 *
 * ## Redundant code, established by mutation testing
 * 36 mutants killed; the three survivors are all provably equivalent:
 *
 *  - **`setOptions`' font-family fallback is redundant.** `createLabel`'s `font()` already ends in
 *    `|| FALLBACK_FONT_FAMILY`, so storing `undefined` here would produce the same text.
 *  - **`hasResolvableSize`'s open-combo arm is unreachable.** Its three call sites — `iconContent`,
 *    `showsResizeHandles` and `donutFor` — are all preceded by an open-combo early return.
 *  - `width ?? 0` and `width || 0` agree on every reachable input, a numeric `0` yielding `0` either way.
 *
 * A fourth near-redundancy is *not* equivalent and is tested: `donutFor`'s open-combo early return looks
 * superfluous, because the shape test after it resolves a combo to a box anyway — but a combo with
 * `sh: 'circle'` slips past that test, and the early return is what stops it drawing a ring.
 *
 * ---
 *
 * `nodeSize`'s open-combo branch is the interesting one. A combo's size comes from its `oc` style, but
 * while it is animating open (`comboScale < 1`) the size is interpolated from the *closed* auto size
 * toward the open one, so the box grows smoothly rather than jumping. `'open'` as an explicit mode
 * forces the scale to 1 — the caller is asking for the fully-open size regardless of the animation.
 */
import { ID_SUFFIX_SEPARATOR, PrimitiveType, STYLE } from '../core/constants.js';
import { NAMED_COLORS } from '../core/color.js';
import { applyDefaults, cloneDeep, forEachValue } from '../chart/coreUtils.js';
import { GLYPH_BORDER_RADIUS_STEPS, glyphRadius } from '../text/glyphSizing.js';
import { describeBubbleGlyphs, describeNodeGlyphs } from '../render/glyphWidgets.js';
import {
  hasVisibleBorder, makeBorderDescriptor, makeCircleDescriptor, makeHaloDescriptors,
  makeRectangleDescriptor,
} from './itemStyleRendering.js';
import { labelSpecs } from '../text/labelAlignment.js';
import { measureLabelBounds } from './labelMetrics.js';
import { createLabel } from '../text/labelObject.js';
import { buildLabelWidgets } from './labelWidgets.js';
import {
  effectiveScaleFactor, hasUsableDimensions, isOpenCombo, NODE_SHAPE, resolveNodeShape,
} from '../layout-core/nodeShape.js';
import { STYLABLE_PROPERTIES, maxLabelLength } from './styleProperties.js';
import { buildBubbleDescriptor } from '../render/bubbleRendering.js';
import { describeDonut } from '../render/donutRing.js';
import { DEFAULT_FONT_SIZE, FALLBACK_FONT_FAMILY } from '../chart/textMeasurement.js';

const { baseRadius, defaultBorderWidth, defaultOpenComboStyle } = STYLE;

/**
 * Whether the node's size can be worked out at all: both dimensions usable, or an open combo.
 *
 * `hasUsableDimensions` is true for a **fixed** size as well as for `'auto'` — see its note in
 * `nodeShape.js`, where reading it the other way round was a defect. So this is "we can resolve a
 * size", not "the size comes from the content". A node failing it has nothing to go on and falls back
 * to a default-diameter circle.
 */
const hasResolvableSize = item =>
  (hasUsableDimensions(item.w) && hasUsableDimensions(item.h)) || isOpenCombo(item);

/**
 * @param {object} unicode the unicode-aware length/truncate/grapheme helpers, threaded to every label
 */
export function createNodeWidgetBuilder(unicode) {
  /**
   * The chart options this builder works from — a private copy, not the caller's object.
   *
   * Seeded with the same defaults `setOptions` would produce from an empty chart, so a builder is
   * usable before `setOptions` is called.
   */
  const options = {
    combos: { shape: 'circle' },
    fontFamily: FALLBACK_FONT_FAMILY,
    iconFontFamily: FALLBACK_FONT_FAMILY,
    truncateLabel: false,
    showFullLabelOnHover: true,
    selectedNode: undefined,
    selectionFontColour: NAMED_COLORS.white,
    selectionColour: NAMED_COLORS.edit,
    selfLinks: false,
    legacyShapeNodeBehaviour: false,
  };

  /**
   * Copies the chart's options in.
   *
   * `truncateLabels` arrives as an object and is reduced to a single length by `maxLabelLength`; an
   * absent one becomes `false` rather than `undefined`, so the flag is always a usable value.
   * `showOnHover` defaults to **true** when the whole `truncateLabels` object is missing, which is why
   * the test is `undefined === value` rather than a truthiness check.
   */
  function setOptions(chartOptions) {
    options.combos.shape = chartOptions.combos.shape;
    options.fontFamily = chartOptions.fontFamily || FALLBACK_FONT_FAMILY;
    options.iconFontFamily = chartOptions.iconFontFamily || FALLBACK_FONT_FAMILY;

    const truncate = maxLabelLength(chartOptions.truncateLabels);
    options.truncateLabel = undefined !== truncate && truncate;

    const showOnHover = chartOptions.truncateLabels?.showOnHover;
    options.showFullLabelOnHover = undefined === showOnHover || showOnHover;

    options.selectedNode = chartOptions.selectedNode || undefined;
    options.selectionFontColour = chartOptions.selectionFontColour || NAMED_COLORS.white;
    options.selectionColour = chartOptions.selectionColour || NAMED_COLORS.edit;
    options.selfLinks = chartOptions.selfLinks || false;
    options.legacyShapeNodeBehaviour = chartOptions.legacyShapeNodeBehaviour || false;
  }

  let measureContext;

  /** The 2D context labels and glyphs are measured in. Set once the chart has a canvas. */
  function setCanvas(context) {
    measureContext = context;
  }

  /**
   * A copy of `item` with `overrides`' **stylable** properties laid over it.
   *
   * Only keys in `STYLABLE_PROPERTIES` transfer, so an override cannot introduce geometry or identity —
   * it is a restyle, not a merge.
   *
   * `oc` is the exception: instead of being copied it is **merged**, with the override's own `oc` as the
   * base and the item's filling in whatever the override leaves out. So an override can restyle part of
   * a combo's open appearance without restating the rest. It is the only key that reaches into a
   * sub-object, and the only one where the item can contribute.
   *
   * The clone skips recursing into `d`, the caller's arbitrary data object: it is shared by reference
   * rather than deep-copied, since it can be large or cyclic.
   */
  function styleOverItem(overrides, item) {
    const styled = cloneDeep(item, undefined, cloneDeep.dPropFilter);
    forEachValue(overrides, (value, key) => {
      if (STYLABLE_PROPERTIES.has(key)) styled[key] = value;
      else if ('oc' === key) styled.oc = applyDefaults(overrides.oc, styled.oc || {});
    });
    return styled;
  }

  /**
   * Widgets for a node's transient states: selected, or hovered.
   *
   * A **selected** node is redrawn from a style overlay. With no `selectedNode` option the overlay is
   * just the selection colours; with one, it is that whole style. The selection *border* is only added
   * in the first case — a caller-supplied selected style is taken to include its own.
   *
   * `_noHalos` is carried across only for the default overlay, for the same reason: a caller-supplied
   * style decides its own halos.
   *
   * A **hovered** node is redrawn only to reveal a truncated label, which is why `showFullLabel` is
   * `truncateLabel !== false && showFullLabelOnHover` rather than just the hover flag.
   */
  function getTransientWidgets(item, selected, hovered) {
    if (!selected && !hovered) return undefined;

    const showFullLabel = hovered && false !== options.truncateLabel
      && options.showFullLabelOnHover;

    if (selected) {
      const overlay = styleOverItem(
        options.selectedNode || { fc: options.selectionFontColour, fbc: options.selectionColour },
        item,
      );
      overlay._noHalos = !options.selectedNode && item._noHalos;
      const widgets = getWidgets(overlay, showFullLabel);
      if (widgets) {
        widgets.selectionBorder = options.selectedNode
          ? undefined
          : selectionOutline(item, widgets);
      }
      return widgets;
    }

    return showFullLabel ? getWidgets(item, true) : undefined;
  }

  /** An image fills the node, so it takes the node's own half-extents. */
  function imageContent(url, { ci: cutout }, { height, width }) {
    return { url, cutout, halfWidth: width, halfHeight: height };
  }

  /**
   * A font icon inside the node.
   *
   * Sized to the **smaller** half-extent when the node derives its own size, and to the half-width
   * otherwise. The first case is the safe one: a node sized *from* its icon must not let the icon
   * overflow the narrow axis. An explicitly sized node is the caller's problem, and using the width
   * keeps a wide node's icon proportional to it.
   */
  function iconContent({ c: colour, t: text, ff = options.iconFontFamily }, item, { height, width }) {
    return {
      isFontIcon: true,
      text,
      fontFamily: ff,
      size: hasResolvableSize(item) ? Math.min(width, height) : width,
      colour,
    };
  }

  /**
   * What sits inside the node's body: an image, or a font icon, or nothing.
   *
   * An open combo has neither — it shows its children — so it returns early. An image wins over an
   * icon, and an icon needs a `t` to be worth drawing.
   */
  function bodyContent(item, halfExtents) {
    if (isOpenCombo(item)) return undefined;
    const { u: url, fi: icon } = item;
    if (url) return imageContent(url, item, halfExtents);
    if (icon && icon.t) return iconContent(icon, item, halfExtents);
    return undefined;
  }

  /**
   * The size an auto-sized node takes from its labels.
   *
   * Only the dimensions actually set to `'auto'` are replaced, so a half-auto node keeps its explicit
   * side. A node that is *not* auto on both axes falls through to a plain circle of the default radius
   * scaled by the node's own `e` — this is the fallback for a node with no usable dimensions at all,
   * not the normal explicit-size path, which `nodeSize` handles.
   */
  function autoSizeFromLabels(item) {
    if (hasUsableDimensions(item.w) && hasUsableDimensions(item.h)) {
      let { h: height, w: width } = item;
      if ('auto' === height || 'auto' === width) {
        const fromLabels = atLeastMinimumSize(
          item, measureLabelBounds(getLabels(item, options.truncateLabel, false)),
        );
        if ('auto' === height) height = fromLabels.height;
        if ('auto' === width) width = fromLabels.width;
      }
      return { height, width };
    }
    const diameter = baseRadius * (item.e || 1) * 2;
    return { height: diameter, width: diameter };
  }

  /**
   * Whether the node shows resize handles.
   *
   * An **open combo** shows them only when it is fully open (`comboScale === 1`) and its `oc` style
   * asks for them — handles on a half-open combo would be grabbing a size that is still animating.
   *
   * An ordinary node needs `re` **and**, under `legacyShapeNodeBehaviour`, needs to be a node whose
   * size is its own: auto on both axes, or an open combo. Without the legacy flag no ordinary node
   * shows handles at all, which is the modern default.
   */
  function showsResizeHandles(item, comboMode) {
    if (isOpenCombo(item)) {
      return 1 === item._combo.comboScale
        && applyDefaults(item.oc || {}, defaultOpenComboStyle).re;
    }
    // `hasResolvableSize`'s open-combo arm is dead here: the branch above already returned for one. The
    // artifact spells the disjunction out anyway, and it is kept.
    return Boolean(
      options.legacyShapeNodeBehaviour && hasResolvableSize(item) && item.re,
    );
  }

  /**
   * The style to draw from: the node's own, or its open-combo style.
   *
   * `'closed'` forces the node's own even for a combo that is open — that is how a closing combo is
   * drawn during its animation. Otherwise an open combo, or an explicit `'open'`, takes the `oc` style
   * filled in from the open-combo defaults.
   */
  function styleFor(item, comboMode) {
    if ('closed' === comboMode) return item;
    if (isOpenCombo(item) || 'open' === comboMode) {
      return applyDefaults(item.oc || {}, defaultOpenComboStyle);
    }
    return item;
  }

  /**
   * The node's donut, if it has one and can show it.
   *
   * An open combo never does. A **box** node never does either: the ring is drawn as arcs around a
   * circle, and there is no rectangular equivalent. Note the shape test passes `false` for `forced`
   * and the derived flag for `restricted`, matching how `getWidgets` resolves the shape.
   */
  function donutFor(item) {
    if (isOpenCombo(item)) return undefined;
    const restricted = hasResolvableSize(item);
    if (NODE_SHAPE.box !== resolveNodeShape(item, false, restricted, options.combos.shape)) {
      return item.donut;
    }
    return undefined;
  }

  /**
   * The node's labels, as label objects, chained so each knows the one before it.
   *
   * The chaining is what makes `'next'` and `'inherit'` work: every label after the first is
   * constructed with its predecessor, and the walks in `labelObject.js` follow that chain. Returns
   * empty without a measuring canvas rather than throwing, because a caller may ask for labels before
   * the chart is attached.
   *
   * `asOpenCombo` is threaded to **both** `labelSpecs` and `createLabel`, and it does more than place
   * the label: it selects the text. `true` reads `item.oc.t`, the combo's own label; `false` reads
   * `item.t`. `getWidgets` passes the node's actual open-combo state, which is the witness for
   * `createLabel`'s `true` path — see note 5 in `labelObject.js`.
   */
  function getLabels(item, truncateLabel, asOpenCombo = false) {
    if (!measureContext) return [];
    let previous;
    return labelSpecs(item, asOpenCombo).map((spec) => {
      const label = createLabel(
        item, spec, asOpenCombo, truncateLabel, measureContext, options, unicode, previous,
      );
      previous = label;
      return label;
    });
  }

  /**
   * Whether to treat the node as an open combo.
   *
   * Defaults to its actual state, but an explicit mode overrides it — and **only** for an item that is
   * a combo at all. `'open'` on a plain node changes nothing, so a caller can pass a mode blindly.
   */
  function isOpenComboIn(item, comboMode) {
    let open = isOpenCombo(item);
    if (item._combo && comboMode) open = 'open' === comboMode;
    return open;
  }

  /**
   * Raises a size to the node's minimums, which default to a full default-diameter square.
   *
   * The default matters: an auto-sized node with no labels still comes out as an ordinary node rather
   * than collapsing to nothing.
   */
  function atLeastMinimumSize(item, size) {
    const { minHeight = 2 * baseRadius, minWidth = 2 * baseRadius } = item;
    return {
      height: Math.max(size.height, minHeight),
      width: Math.max(size.width, minWidth),
    };
  }

  /**
   * The node's drawn extent.
   *
   * Four paths, in order:
   *
   *  1. **no usable size at all** — a default-diameter square. Note this ignores the node's `e`, unlike
   *     `autoSizeFromLabels`' equivalent fallback, which scales it. Transcribed as found.
   *  2. **open combo** — the `oc` size, with the height mirroring the width for a circle so it stays
   *     round. While the combo is animating (`comboScale < 1`) this is interpolated from the *closed*
   *     auto size toward the open one, so the box grows smoothly instead of jumping. An explicit
   *     `'open'` mode pins the scale at 1: the caller wants the finished size, not the current frame.
   *  3. **auto on either axis** — that axis comes from the label bounds, floored by the minimums.
   *  4. **explicit** — used as given, with a missing value reading as 0.
   *
   * @param {object} labelBounds the result of `measureLabelBounds`, only read on the auto path
   */
  function nodeSize(item, labelBounds, comboMode) {
    const open = isOpenComboIn(item, comboMode);
    const sizesItself = open || (hasUsableDimensions(item.w) && hasUsableDimensions(item.h));
    const isRect = NODE_SHAPE.box
      === resolveNodeShape(item, open, sizesItself, options.combos.shape);

    if (!sizesItself) {
      return { width: 2 * baseRadius, height: 2 * baseRadius };
    }

    let { w: width, h: height } = item;

    if (open) {
      const comboStyle = applyDefaults(item.oc || {}, defaultOpenComboStyle);
      width = comboStyle.w;
      height = isRect ? comboStyle.h : width;

      const comboScale = 'open' === comboMode ? 1 : item._combo.comboScale;
      if (comboScale < 1) {
        const closed = autoSizeFromLabels(item);
        width = closed.width + comboScale * (width - closed.width);
        height = isRect ? closed.height + comboScale * (height - closed.height) : width;
      }
      return { width, height };
    }

    if ('auto' === width || 'auto' === height) {
      const floored = atLeastMinimumSize(item, labelBounds);
      if ('auto' === height) height = floored.height;
      if ('auto' === width) width = floored.width;
    }

    return { width: width ?? 0, height: height ?? 0 };
  }

  /**
   * RECONSTRUCTED (`x`). How much room the item's labels need.
   *
   * See the note at the top of this file: the declaration was lost and this is rebuilt from its two
   * consumers, both of which use the result to grow a combo's `oc` size until its labels fit.
   *
   * ### The second parameter's role is UNDETERMINED, and it is deliberately unused
   * The obvious reading — thread the mode through to `getLabels` — was tried and **produces a function
   * with no purpose.** With `asOpenCombo` true the labels are placed `outside-bottom`, and
   * `measureLabelBounds` counts only *inside* labels, so the result is always exactly the node
   * minimums: `{width: 54, height: 54}` for every combo whatever its label. Measured, not reasoned:
   * a combo labelled with 80 characters returned the same 54 as one labelled `'a'`.
   *
   * So the label set has to be the closed one, which makes this identical to `autoSizeFromLabels`' auto
   * branch. It is possible that the lost declaration simply *was* `autoSizeFromLabels`, called with a
   * second argument it ignores — that would explain both the useless parameter and why the interface
   * entry names a binding that appears nowhere else.
   *
   * Both consumer call sites are themselves corrupted (artifact 12868 and 12951 have destroyed
   * assignments around them), so there is no way to check the mode's effect against them. The parameter
   * is accepted and ignored, and this is the least certain thing in the file.
   */
  function getLabelLayoutInfo(item, comboMode) {
    void comboMode;
    return atLeastMinimumSize(
      item, measureLabelBounds(getLabels(item, options.truncateLabel, false)),
    );
  }

  /**
   * Everything needed to draw one node.
   *
   * ### Order of derivation, which is forced
   * The border comes first because its width contributes to the body's extent; the labels come next
   * because an auto-sized node takes its size from them; then the size, which the glyphs and the
   * bubble are placed against. Nothing here can be reordered without feeding a value back into its own
   * input.
   *
   * ### The donut overrides the border
   * A node with a donut draws the ring *as* its border: the descriptor's width becomes the ring's own
   * width plus both its border widths, and its colour is dropped unless the ring has a border. The
   * node's own border style is discarded entirely — two concentric rings would read as a mistake.
   *
   * ### A body is drawn only if there is something to draw
   * `hasBody` is a border, a fill, or content. Without any of the three the node is glyphs and labels
   * only, and `describeBubbleGlyphs` lays the glyphs out as a row instead of around a body — which is
   * what the `hasBody ? describeNodeGlyphs : describeBubbleGlyphs` switch selects.
   *
   * ### A circle's radius is the SMALLER half-extent
   * `min(halfWidth, halfHeight)` — so a non-square auto-sized circle is inscribed in its box rather
   * than overflowing the narrow axis.
   *
   * ### The synthesised empty label
   * When a node has no labels at all, one empty label is built anyway and handed to
   * `buildLabelWidgets`. It produces no visible text, but it gives the layout something to measure so
   * the self-link offset and the label extents are defined. `hasLabel` reports the *real* count, so
   * nothing downstream mistakes the placeholder for content.
   *
   * @param {object} item the node
   * @param {boolean} [showFullLabel] suppress truncation, for the hover state
   * @param {'open'|'closed'} [comboMode] override the combo's actual state
   */
  function getWidgets(item, showFullLabel = false, comboMode) {
    if (!measureContext) throw new Error('Failed to create measuring canvas');
    // A dummy node stands in for a hidden end of a link and is never drawn.
    if (item.du) return undefined;

    const open = isOpenComboIn(item, comboMode);
    const sizesItself = hasUsableDimensions(item.w) && hasUsableDimensions(item.h);
    const isRect = NODE_SHAPE.box
      === resolveNodeShape(item, open, sizesItself, options.combos.shape);

    const style = styleFor(item, comboMode);
    const { c: fill } = style;

    let border = makeBorderDescriptor(style);
    let selectionWidth = defaultBorderWidth;

    const donut = donutFor(item);
    const truncateLabel = !showFullLabel && options.truncateLabel;

    if (donut) {
      // The ring replaces the border: no colour unless the ring itself is bordered, and a width that
      // spans the ring plus both of its borders.
      border = {
        colour: donut.bw > 0 ? donut.b : undefined,
        width: donut.w + 2 * donut.bw,
        style: undefined,
      };
      selectionWidth = donut.w;
    } else if (border) {
      border.width = border.width || defaultBorderWidth;
      selectionWidth = border.width;
    }

    const labels = getLabels(item, truncateLabel, open);
    const size = nodeSize(item, measureLabelBounds(labels), comboMode);
    const halfWidth = size.width / 2;
    const halfHeight = size.height / 2;
    const cornerRadii = open ? item.oc.borderRadius : item.borderRadius;
    const content = bodyContent(item, { height: halfHeight, width: halfWidth });
    const hasBody = Boolean(border) || Boolean(fill) || Boolean(content);

    let body;
    if (hasBody) {
      // The border straddles the edge, so the body grows by its full width on each side.
      const borderWidth = border?.width || 0;
      const outerHalfWidth = halfWidth + borderWidth;
      const outerHalfHeight = halfHeight + borderWidth;
      if (isRect) {
        body = makeRectangleDescriptor(
          item.id, -outerHalfWidth, -outerHalfHeight, outerHalfWidth, outerHalfHeight,
          content, border, fill, cornerRadii,
        );
      } else {
        body = makeCircleDescriptor(
          item.id, 0, 0, Math.min(outerHalfWidth, outerHalfHeight), border, fill, content,
        );
      }
    }

    const shape = {
      bw: border?.width,
      halfHeight,
      halfWidth,
      hasBody,
      hasContent: Boolean(content),
      isOpenCombo: open,
      isRect,
      e: item.e ?? 1,
      truncateLabel: !showFullLabel && options.truncateLabel,
      openCombo: open ? {
        halfWidth: item.oc.w / 2,
        halfHeight: item.oc.h / 2,
        meanRadius: (item.oc.w + item.oc.h) / 4,
        comboScale: item._combo.comboScale,
      } : undefined,
    };

    const fontDefaults = { text: options.fontFamily, icon: options.iconFontFamily };
    const { glyphWidgetDefs, glyphBounds, selfLinkInfo } =
      (shape.hasBody ? describeNodeGlyphs : describeBubbleGlyphs)(
        item, shape, measureContext, fontDefaults, options,
      );

    const hasLabel = labels.length > 0;
    const labelsToLayOut = 0 === labels.length
      ? [createLabel(
        item, { t: '' }, false, truncateLabel, measureContext, options, unicode, undefined,
      )]
      : labels;
    const { labelWidgetDefs, labelExtents } = buildLabelWidgets(
      item, labelsToLayOut, shape, options, glyphBounds,
    );

    // Without a self-link anchor from the glyphs, one is synthesised to the LEFT of the first label:
    // half its width, plus a default glyph's radius and the standard gap. That is where a glyph would
    // have sat, so a self-loop leaves from the same place whether or not the node has glyphs.
    let selfLinkX = 0;
    if (!selfLinkInfo && labelWidgetDefs) {
      selfLinkX = -(labelWidgetDefs[0].x2 - labelWidgetDefs[0].x1 || 0) / 2
        - (glyphRadius({}, options) + GLYPH_BORDER_RADIUS_STEPS);
    }
    const selfLink = selfLinkInfo || { w: true, x: selfLinkX, y: 0, e: 1 };

    return {
      body,
      glyphs: glyphWidgetDefs,
      labels: labelWidgetDefs,
      // The bubble is given the label extents only when there is a real label to sit clear of.
      bubble: bubbleFor(item, shape, hasLabel ? labelExtents : undefined),
      donut: donut && describeDonut(item, shape),
      halos: makeHaloDescriptors(item),
      _sl: selfLink,
      resizeHandles: showsResizeHandles(item, comboMode),
      selectionWidth,
      hasLabel,
      nodeSize: size,
      scaleFactorToApply: effectiveScaleFactor(item, open, sizesItself),
    };
  }

  /**
   * The selection highlight, drawn outside the node.
   *
   * Three cases, and the outset differs in each:
   *
   *  - a **rectangle** repeats its own box and corner radii, unfilled, with no outset at all;
   *  - a **circle** grows by `selectionWidth * 3/4` when it has a border and `* 5/4` when it does not,
   *    so the ring sits clear of whatever is already drawn there — but only `selectionWidth / 2` when
   *    there is a donut, because the ring is already outside the node;
   *  - a **bodyless, label-less** node highlights its glyphs instead, each at 1.25 times its radius.
   *
   * A bodyless node *with* a label gets nothing: the label is the visible thing and outlining the
   * glyphs around it would read as noise.
   */
  function selectionOutline(item, widgets) {
    const { body, glyphs, hasLabel, donut, selectionWidth } = widgets;
    const outline = { colour: options.selectionColour, width: selectionWidth };

    if (body) {
      if (PrimitiveType.rectangle === body.type) {
        const { x1, y1, x2, y2, cornerRadii } = body;
        return [makeRectangleDescriptor(
          item.id, x1, y1, x2, y2, undefined, outline, undefined, cornerRadii,
        )];
      }
      let outset = (selectionWidth * (body.border ? 3 : 5)) / 4;
      if (donut) outset = selectionWidth / 2;
      return [makeCircleDescriptor(item.id, 0, 0, body.r + outset, outline)];
    }

    if (glyphs && !hasLabel) {
      return glyphs.map(
        glyph => makeCircleDescriptor(
          item.id, glyph.x, glyph.y, 1.25 * glyph.r, undefined, options.selectionColour,
        ),
      );
    }

    return undefined;
  }

  /**
   * The node's bubble, placed clear of whatever the node already occupies.
   *
   * The vertical offset is the clearance the bubble's tail has to span, and it is chosen from the first
   * of three things that applies:
   *
   *  1. the node **has a body** — clear its half-height;
   *  2. the node has **label extents** — clear the labels, plus a small gap. A `'s'`-prefixed bubble
   *     hangs below, so it measures from the labels' *bottom*; anything else measures from their top;
   *  3. neither — clear one font size, as a rough stand-in for the node's own text.
   *
   * The offset is accumulated as a negative number and the horizontal offset is a fixed 2, which is why
   * this is not symmetric with the other placements: a bubble is always above-or-below and never
   * side-by-side.
   */
  function bubbleFor(item, shape, labelExtents) {
    if (!item.bu || !item.bu.t) return undefined;

    const { halfHeight, hasBody } = shape;
    const bubbleId = `${item.id}${ID_SUFFIX_SEPARATOR}bu`;
    const { bu: bubble } = item;
    const hangsBelow = 's' === bubble.p?.substring(0, 1);
    const x = 2;

    let y = 0;
    if (hasBody) y -= halfHeight;
    else if (labelExtents) y -= (hangsBelow ? labelExtents.y2 : -labelExtents.y1) + 4;
    else y -= item.fs || DEFAULT_FONT_SIZE;

    return buildBubbleDescriptor(
      bubble, bubbleId, x, y, measureContext, unicode, options.truncateLabel,
      { text: options.fontFamily, icon: options.iconFontFamily },
    );
  }

  return {
    getLabels,
    getWidgets,
    getTransientWidgets,
    setCanvas,
    setOptions,
    getLabelLayoutInfo,
  };
}
