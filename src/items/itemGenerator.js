/**
 * The item generator: turns the model's nodes and links into primitives.
 *
 * Artifact provenance (18802-19499):
 *
 *   `cM` -> `createItemGenerator`   `lM` -> `imageScratch`
 *
 * Every one of `cM`'s inner functions is reconstructed here under a descriptive name:
 *
 *   `f` -> `setSpecialOptions`     `h` -> `editColour`            `p` -> `setOptions`
 *   `b` -> `styleFor`              `x` -> `normaliseLinkShape`     `v` -> `nearestAncestorWidget`
 *   `A` -> `resolveLinkShape`      `w` -> `emitterFor`             `M` -> `repositionLink`
 *   `I` -> `mergeSelectedLinkStyle` `E` -> `generateLink`          `k` -> `emitEndDecoration`
 *   `C` -> `comboScaleChain`       `S` -> `comboScaledPosition`    `L` -> `generateNode`
 *   `B` -> `emitCircleShape`       `T` -> `emitRectShape`          `R` -> `emitImageContent`
 *   `Y` -> `emitArcShape`          `Z` -> `emitTextContent`        `D` -> `emitLabelBacking`
 *   `O` -> `emitLabelOutline`      `P` -> `emitLabelGroup`         `F` -> `emitGlyphShape`
 *   `G` -> `applyEasing`           `z` -> `easeBoxTowardsEdge`     `V` -> `emitNodeBubble`
 *   `X` -> `emitLabels`            `W` -> `emitGlyphs`             `N` -> `emitDecorations`
 *   `U` -> `containedNodeIds`      `K` -> `generate`               `Q` -> `generateHandles`
 *
 * ### What this module is
 * One long-lived closure holding the render options, a reusable label-anchor record and a bag of
 * per-frame state. `generate` walks the dirty set and, per item, works out which layer path it
 * belongs on, classifies it into the shared `flags` record, and hands it to either `generateNode`
 * or one of the two link paths. Nothing here decides *what* a node looks like — that arrives
 * pre-computed as a "widget description" — but everything here decides where it goes, what scale
 * it is drawn at, and which of its parts are emitted.
 *
 * ### Two lost declarations in the returned object
 * `{ animated: j, ..., currentArrowLength: m, ... }` — neither `j` nor `m` is declared anywhere in
 * `cM`. `m` resolves to nothing at all (corruption signature 4); `j` resolves *outward* to the
 * module-level `lineGap` constant, so `animated` is the **number 3** rather than a predicate, which
 * is the same masked-binding shape as `privateGetContainer`/`privateGetElement` recorded in
 * `GAPS.md`.
 *
 * Unlike that case, these two cannot be recovered from their consumers, and the reason is
 * instructive: both consumers use them in a way that constrains almost nothing.
 * `animated()` is called at 14607 as `r = r || i.animated()` and at 22234 as
 * `n.animated() || c && c.rebuildAll || u` — two boolean disjunctions, which tell us it is a
 * zero-argument predicate and nothing more. `currentArrowLength` has **no surviving call site at
 * all**. Guessing bodies for them would be inventing behaviour, so they are injected instead: the
 * factory takes them from its caller, defaulting `animated` to a predicate over this module's own
 * `stillDirty` map, which is the only animation state it owns. That default is a *reconstruction of
 * the most defensible reading*, not a recovery, and it is flagged as such at the parameter.
 *
 * ### A masked binding that makes every rectangular node round
 * Inside `generateNode` the artifact destructures `selectionBorder` into the local name `y`, which
 * shadows the module-level `PrimitiveType` enum — also `y`. Five comparisons in that function then
 * read `y.rect`, which on an array is `undefined`, so `body.type === undefined` is always false and
 * **the rectangle branch is unreachable**: every node body, box or circle, takes the circle path.
 *
 * This one *is* repaired rather than transcribed, on the grounds that transcribing it would mean
 * deliberately writing code whose entire rect branch is dead. The evidence that `PrimitiveType` was
 * intended is direct: the same comparison appears in four sibling functions here — `emitGlyphShape`,
 * `applyEasing`, `emitLabelGroup` and `emitNodeBubble` — none of which declares a local `y`, and in
 * all four it resolves to the enum and works. The local is renamed `selectionBorders` so the shadow
 * cannot come back.
 */
import { emitArcLink, emitLinkHalos } from '../links/arcLinkRendering.js';
import { emitBubble, emitBubbleTail } from '../render/bubbleRendering.js';
import { NAMED_COLORS } from '../core/color.js';
import { ID_SUFFIX_SEPARATOR, PrimitiveType, STYLE } from '../core/constants.js';
import {
  applyDefaults, cloneDeep, forEachValue, idWithoutSuffix, isFiniteNumber,
} from '../chart/coreUtils.js';
import {
  mapNonZero, scaleBox, scaleCircle, scaleDelta, scaleTriangle,
} from '../geometry/geometry.js';
import { ICON_BOX_FACTOR, emitFontIcon, emitGlyphRow } from '../render/glyphRendering.js';
import { roundedRectRegions } from '../draggers/hitRegions.js';
import { withItemLayer } from '../render/itemLayerScope.js';
import { LAYER, SELECTION_BORDER_FOR } from '../render/layerStack.js';
import { maxLabelLength } from './styleProperties.js';
import { accumulateEditRegion } from '../links/linkEndpoints.js';
import { emitLinkLabel } from '../links/linkPrimitives.js';
import { emitBezierLink, emitStraightLink } from '../links/linkRendering.js';
import { createHaloScratch, isOpenCombo, writeHaloBounds } from '../layout-core/nodeShape.js';
import { circleContainsPoint, circleContainsRect } from '../render/primitiveBounds.js';
import { drawHandlesForPrimitive } from '../draggers/selectionHandles.js';
import { truncateAndSplitLines } from '../text/autoFitFontSize.js';
import { DEFAULT_FONT_SIZE, FALLBACK_FONT_FAMILY, measureText } from '../chart/textMeasurement.js';

/** Scratch for image bounds. Module state, so a per-node image costs no allocation. */
const imageScratch = createHaloScratch();

/** Convergence tolerance, reused here as "is this coordinate effectively zero". */
const EPSILON = STYLE.epsilon;

/** How many frames an item with a running animation keeps the chart dirty for. */
const ANIMATION_DIRTY_FRAMES = 2;

/** Extra leading between a link label's lines, before scaling. */
const LABEL_LINE_PADDING = 3;

/**
 * Width limit handed to a link label's fitting loop.
 *
 * The value is meaningless: `shrinkToFit` is hard `false` at this call site, so the limit is never
 * compared against anything. Kept because it is a positional argument and because a future caller
 * that does enable shrinking would need something here.
 */
const UNUSED_LABEL_WIDTH_LIMIT = 99;

/** Half-pixel nudge, matching the one the label backing uses. */
const LABEL_BACKING_INSET = 1.5;

/** Radius of the blank disc drawn where a link has neither label nor glyphs, as a fraction. */
const BLANK_DISC_WIDTH_FRACTION = 0.66;

/** Handle sizes passed to the resize-handle drawer: the visible one and its larger hit target. */
const HANDLE_SCALE_VISIBLE = 1;
const HANDLE_SCALE_HIT = 4;

/** Multiplier on the selection width used as the clip inset for a plain node body. */
const SELECTION_CLIP_FACTOR = 0.75;

/** Divisor applied to the selection width for a tight-mode clip inset. */
const TIGHT_CLIP_DIVISOR = 4;

/** Radius of the decoration disc marking a link end, as a multiple of the link's width. */
const END_DECORATION_RADIUS_FACTOR = 1.5;

/**
 * Whether a node declares both dimensions explicitly, which is what the legacy shape behaviour
 * keys off.
 *
 * Spelt out because the artifact inlines this same seven-term condition in five places, and the
 * duplication is the only reason it reads as complicated. `'auto'` counts as declared — it is an
 * explicit request to size from content — and a `NaN` does not.
 */
function hasExplicitSize(item) {
  const declared = value => 'auto' === value
    || ('number' == typeof value && !Number.isNaN(value));
  return declared(item.w) && declared(item.h);
}

/**
 * Whether an item is sized well enough to take part in containment tests.
 *
 * An open combo always qualifies, whatever its declared size, because its extent is computed from
 * its children. Anything else needs both dimensions declared *and* both actually numeric — `'auto'`
 * passes the first test and fails the second, since there is no box to test against until layout
 * has run.
 */
function hasUsableBox(item) {
  return isOpenCombo(item)
    || (hasExplicitSize(item) && 'number' == typeof item.w && 'number' == typeof item.h);
}

/**
 * Builds the item generator.
 *
 * @param {object} unicode unicode-aware length/truncate helpers, for label truncation
 * @param {{getImage: Function}} imageStore
 * @param {(id: string) => string[]} ancestorIds combo ancestry of an item, outermost first
 * @param {(id: string) => object} firstVisibleNode nearest drawn ancestor of a hidden node
 * @param {object} [injected] the two members whose bodies did not survive; see the module comment
 * @param {() => boolean} [injected.animated]
 * @param {Function} [injected.currentArrowLength]
 */
export function createItemGenerator(
  unicode, imageStore, ancestorIds, firstVisibleNode, injected = {},
) {
  const defaultFontSize = DEFAULT_FONT_SIZE;

  /** Style bag reused for a selected link, so selection styling allocates nothing per frame. */
  const selectedLinkStyle = {
    b1: 0, b2: 0, c: '', c2: undefined, fb: false, fbc: '', fc: '', ff: '',
    flow: undefined, fs: 0, t1: undefined, t2: undefined, w: 0,
  };

  const options = {
    arrows: 'normal',
    combos: { shape: 'circle' },
    allowNonDefaultLinkShapes: true,
    fontFamily: FALLBACK_FONT_FAMILY,
    glyphsAlongLink: false,
    iconFontFamily: undefined,
    editcolour: undefined,
    tight: false,
    avoidLabels: false,
    selectionFontColour: undefined,
    selectedLink: null,
    isLinkSelStyle: false,
    labelOffset: 0,
    truncateLabel: false,
    labelAlongLink: false,
  };

  /** Resolved link shape per link id, so the fast reposition path need not recompute it. */
  const linkShapeCache = {};

  /** Options set through `setSpecialOptions`, which bypass the normal options merge. */
  const specialOptions = {};

  /**
   * The single label-anchor record, **shared by every item in turn**.
   *
   * Reused rather than allocated per link, which is why `generateLink` copies the midpoint out into
   * `link._x`/`link._y` immediately after emitting: by the time the next link is generated these
   * values belong to that link instead.
   */
  const labelItem = {
    present: { t: true, t1: false, t2: false },
    pos: {
      t: { lx: 0, ly: 0, tdx: 1, tdy: 0, tangent: 0, R: 0, signf: 1 },
      t1: { lx: 0, ly: 0, tdx: 1, tdy: 0, tangent: 0, R: 0, signf: 1 },
      t2: { lx: 0, ly: 0, tdx: 1, tdy: 0, tangent: 0, R: 0, signf: 1 },
    },
  };

  /** Per-frame state, read by the emitters and written back to the caller. */
  const viewState = {
    unzoom: 1,
    easingValue: 0,
    resizeRect: null,
    stillDirty: new Map(),
    useSlowPathRendering: false,
    useSlowPathRenderingLastTime: false,
  };

  const setSpecialOptions = (name, value) => {
    specialOptions[name] = value;
  };

  /** The selection colour, falling back to the palette's. `??`, so an explicit empty string wins. */
  const editColour = () => options.editcolour ?? NAMED_COLORS.edit;

  /**
   * Folds the chart's public options into this module's flatter internal shape.
   *
   * Mostly mechanical. Four entries are not:
   *
   * - **`isLinkSelStyle`** asks "is `selectedLink` a style object rather than a colour?", and has to
   *   exclude `Date` and `Array` explicitly because both are objects and neither is a style. A
   *   truthy `selectedLink` that fails this test is a colour, handled elsewhere.
   * - **`glyphsAlongLink`** requires `inline` to be *off*. Inline labels already rotate to the link,
   *   and rotating the glyphs as well would stack two rotations on the same anchor.
   * - **`tight`** is the inverse of a `'loose'` spacing setting, so any unrecognised value reads as
   *   tight. That is the safer default: tight routing degrades to a small gap, while loose routing
   *   on a dense graph leaves links visibly detached.
   * - **`legacyGlyphAndLabelOrdering`** defaults to **true** when absent, unlike every other legacy
   *   flag here. The artifact writes `null === x || undefined === x || x`, so only an explicit
   *   `false` turns it off — it is a bug-compatibility switch that has to stay on by default.
   */
  function setOptions(next, allowNonDefaultLinkShapes) {
    options.arrows = next.arrows;
    options.combos = next.combos;
    if (isFiniteNumber(next.labelOffset)) options.labelOffset = next.labelOffset;
    const maxLength = maxLabelLength(next.truncateLabels);
    options.truncateLabel = undefined !== maxLength && maxLength;
    options.editcolour = next.selectionColour;
    options.fontFamily = next.fontFamily || FALLBACK_FONT_FAMILY;
    options.glyphsAlongLink = !next.linkStyle.inline && 'along' === next.linkStyle.glyphs;
    options.iconFontFamily = next.iconFontFamily;
    options.avoidLabels = !!next.linkEnds.avoidLabels;
    options.tight = 'loose' !== next.linkEnds.spacing;
    options.selectionFontColour = next.selectionFontColour;
    options.selectedLink = next.selectedLink || null;
    options.isLinkSelStyle = !('object' != typeof next.selectedLink
      || null === next.selectedLink
      || next.selectedLink instanceof Date
      || Array.isArray(next.selectedLink));
    options.labelAlongLink = !!next.linkStyle.inline;
    options.allowNonDefaultLinkShapes = allowNonDefaultLinkShapes;
    options.linkStylePath = 'horizontal' === next.linkStyle.path
      || 'vertical' === next.linkStyle.path
      ? { direction: next.linkStyle.path, shape: 'curved' }
      : undefined;
    options.legacyShapeNodeBehaviour = next.legacyShapeNodeBehaviour ?? false;
    // Note the asymmetry: absent means ON here.
    options.legacyGlyphAndLabelOrdering = next.legacyGlyphAndLabelOrdering ?? true;
  }

  /**
   * Overlays the chart's `selectedLink` style onto a link's own, into the shared bag.
   *
   * Every property takes the selected style's value when truthy and the link's otherwise, except
   * `b1`/`b2` — the fractional link bounds — which take the selected value whenever it is
   * **non-negative**. That is deliberate: `0` is a meaningful bound and a truthiness test would
   * discard it, so a selected style asking for a bound of zero would silently inherit the link's.
   * A *negative* value is the escape hatch meaning "do not override".
   */
  function mergeSelectedLinkStyle(target, selected, link) {
    target.b1 = (selected.b1 || 0) >= 0 ? selected.b1 : link.b1;
    target.b2 = (selected.b2 || 0) >= 0 ? selected.b2 : link.b2;
    target.c = selected.c || link.c;
    target.c2 = selected.c2 || link.c2;
    target.fb = selected.fb || link.fb;
    target.fbc = selected.fbc || link.fbc;
    target.fc = selected.fc || link.fc;
    target.flow = selected.flow || link.flow;
    target.ff = selected.ff || link.ff;
    target.fs = selected.fs || link.fs;
    target.t1 = selected.t1 || link.t1;
    target.t2 = selected.t2 || link.t2;
    target.ls = selected.ls || link.ls;
    target.w = selected.w || link.w;
  }

  /** The style a link should be drawn with: its own, or the selection overlay. */
  function styleFor(link, isSelected) {
    if (isSelected && options.isLinkSelStyle) {
      mergeSelectedLinkStyle(selectedLinkStyle, options.selectedLink, link);
      return selectedLinkStyle;
    }
    return link;
  }

  /**
   * Reads a curved-link request off a combo's link-appearance style.
   *
   * `left`/`right` orientations bend horizontally and everything else vertically, which is the
   * combo's *layout* direction rather than the link's — a combo laid out left-to-right wants its
   * links to leave horizontally.
   *
   * Returns `undefined` for anything that is not explicitly `'curved'`, so a combo with no opinion
   * falls through to the chart-wide setting.
   */
  function normaliseLinkShape(style) {
    if (style && 'curved' === style.linkShape) {
      const direction = 'left' === style.orientation || 'right' === style.orientation
        ? 'horizontal'
        : 'vertical';
      return { shape: style.linkShape, direction };
    }
    return undefined;
  }

  /**
   * The innermost combo ancestor of an item that has a widget description.
   *
   * Walks the ancestry from the **inside out** — the loop runs backwards over an outermost-first
   * list — so the nearest enclosing combo wins. That is what makes a nested combo's link style
   * override its parent's rather than the other way round.
   */
  function nearestAncestorWidget(item, widgets) {
    const chain = ancestorIds(item.id);
    for (let index = chain.length - 1; index >= 0; index--) {
      const widget = widgets[chain[index]];
      if (widget) return widget;
    }
    return undefined;
  }

  /**
   * Which shape a link should take, in precedence order.
   *
   * 1. the nearest enclosing combo's link appearance;
   * 2. an explicit `linkShape` on the style passed in for this frame;
   * 3. the chart-wide `linkStyle.path`, but **never for a self link** — a self link is always an arc,
   *    and a curved self link has no chord to curve across.
   *
   * The whole thing is switched off by `allowNonDefaultLinkShapes`, which is how a chart that only
   * ever draws straight links skips the ancestry walk.
   *
   * Note step 2 tests `'linkShape' in style`, not its truthiness, so a style can explicitly ask for
   * a non-curved shape and stop the chart-wide setting applying.
   */
  function resolveLinkShape(link, widgets, flags, explicitStyle) {
    if (!options.allowNonDefaultLinkShapes) return undefined;
    const ancestor = nearestAncestorWidget(link, widgets);
    if (ancestor) return normaliseLinkShape(ancestor.oc?.la);
    if (undefined !== explicitStyle && 'linkShape' in explicitStyle) {
      return normaliseLinkShape(explicitStyle);
    }
    if (!flags.isSelfLink && options.linkStylePath) return options.linkStylePath;
    return undefined;
  }

  /**
   * Picks the emitter for a link.
   *
   * A self link is an arc whatever else is asked for; then a curve request wins; then an offset
   * forces an arc; otherwise it is a straight line. Note the ordering means a **curved link with an
   * offset** is drawn as a Bezier and its offset is used to bow the curve, while an offset without a
   * curve request gives an arc.
   */
  function emitterFor(link, shape, sourceNode, targetNode) {
    if (sourceNode === targetNode) return emitArcLink;
    if ('curved' === shape?.shape) return emitBezierLink;
    return link.off ? emitArcLink : emitStraightLink;
  }

  /**
   * The cumulative scale an item inherits from its combo ancestry.
   *
   * Recursive rather than iterative because each level's `comboScale` multiplies the one above, and
   * the chain is at most a handful deep. An id with no entry contributes nothing, which is how a
   * partially built model does not blow up mid-frame.
   */
  function comboScaleChain(scale, parentId, nodes) {
    let result = scale;
    const parent = nodes[parentId];
    if (parent) {
      result *= parent._combo.comboScale;
      if (parent.parentId) result = comboScaleChain(result, parent.parentId, nodes);
    }
    return result;
  }

  /**
   * An item's position after every enclosing combo's scaling has been applied.
   *
   * Each level contracts the child towards the combo's own centre, so the walk is outward and each
   * step re-expresses the point relative to the next parent. Iterative here, unlike
   * `comboScaleChain`, because the point has to be transformed at each level rather than
   * accumulated.
   */
  function comboScaledPosition(item, nodes) {
    let current = item;
    let x = current.x;
    let y = current.y;
    while (current.parentId) {
      current = nodes[current.parentId];
      const scale = current._combo.comboScale;
      x = current.x + (x - current.x) * scale;
      y = current.y + (y - current.y) * scale;
    }
    return { x, y };
  }

  /* --------------------------------------------------------- shape emitters */

  /**
   * Emits a circular part of a widget description.
   *
   * The radius is reduced by **half** the border width, because a stroke straddles its path: drawing
   * at the nominal radius would push half the border outside the shape's declared extent and make a
   * bordered circle measurably larger than an unbordered one.
   *
   * `withBorder` and `withFill` let the same part be emitted twice — once for its fill and once for
   * its border — which is how a node draws its content *between* the two. When `withBorder` is off
   * the border width becomes `-1`, this codebase's "no stroke" sentinel, rather than 0: a zero-width
   * stroke is still a stroke to a canvas and renders as a hairline.
   */
  function emitCircleShape(emitter, part, scale, withBorder = true, withFill = true) {
    const { x, y, r } = scaleCircle(part, scale);
    const { border, fill, id } = part;
    const borderWidth = (border?.width || 0) * scale;
    emitter.circle(
      x, y, r - borderWidth / 2,
      withBorder ? border?.colour : undefined,
      withBorder ? borderWidth : -1,
      withFill ? fill : undefined,
      withFill && !!fill,
      id, 0,
      withBorder ? border?.style : undefined,
      false,
    );
  }

  /**
   * Emits a rectangular part of a widget description, optionally inflated.
   *
   * `inflate` grows the box on every side and grows each corner radius to match, which keeps a
   * rounded selection border concentric with the shape it surrounds rather than tightening at the
   * corners.
   *
   * The `isSelectionBorder` flag suppresses the selection margin — passing `0` in its place — because
   * a selection border *is* the margin and would otherwise be offset by its own width.
   */
  function emitRectShape(
    emitter, part, inflate, scale, selectionMargin = 0,
    withBorder = true, withFill = true, isSelectionBorder = false,
  ) {
    const { x1, x2, y1, y2 } = scaleBox(part, scale);
    const { border, fill, id, cornerRadii } = part;
    const scaledRadii = mapNonZero(cornerRadii, () => cornerRadii * scale);
    const borderWidth = border?.colour ? border.width * scale : -1;
    emitter.rect(
      x1 - inflate, y1 - inflate, x2 + inflate, y2 + inflate,
      withBorder ? border?.colour : undefined,
      borderWidth,
      withFill ? fill : undefined,
      withFill && !!fill,
      id, 0,
      mapNonZero(scaledRadii, radius => radius + inflate),
      border?.style,
      isSelectionBorder ? 0 : selectionMargin,
      isSelectionBorder,
    );
  }

  /**
   * Emits an image part, positioned through the shared halo-bounds scratch.
   *
   * `writeHaloBounds` is reused because an image record carries the same `dx`/`dy`/`e` triple a halo
   * does, so the same function centres and scales both. With no record for the URL it writes the
   * plain half-extents and zero offsets, which is exactly "draw it where it was asked for".
   *
   * A `cutout` image is tagged `'ci'` — the circular-cutout variant held on the image record — so the
   * renderer picks the pre-masked canvas rather than clipping per frame.
   */
  function emitImageContent(emitter, content, target, scale, imageInflate = 0) {
    const { halfWidth, halfHeight, url, cutout } = content;
    const { x, y, id } = target;
    const specifier = cutout ? 'ci' : null;
    const record = imageStore.getImage(url);
    writeHaloBounds(imageScratch, record, halfWidth * scale, halfHeight * scale);
    emitter.image(
      x + imageScratch[0], y + imageScratch[1],
      x + imageScratch[2], y + imageScratch[3],
      url, id, 0, specifier, imageInflate, false,
    );
  }

  /**
   * Emits an arc part — a donut ring segment.
   *
   * The radius is pulled in by half the stroke width for the same reason `emitCircleShape` does it,
   * and `isDonut` is `true`, which is what makes the primitive take the node's anchor: a donut
   * segment moves and rotates with its node, unlike a link arc which is positioned absolutely.
   */
  function emitArcShape(emitter, part, scale) {
    const { x, y, r } = scaleCircle(part, scale);
    const { id, startAngle, endAngle, fill, width } = part;
    emitter.arc(
      x, y, r - (width * scale) / 2, startAngle, endAngle,
      fill, undefined, width * scale, id, undefined, true, 0, undefined,
    );
  }

  /**
   * Emits a text part.
   *
   * The default box is derived from the text's own measured width and size, padded horizontally by
   * `wmargin` on both sides; a caller that already knows the box — a label inside a group, say —
   * supplies it and overrides that. Note the vertical extent is one font size regardless of the
   * text, matching `emitLinkLabel`'s box.
   *
   * `backColour` doing double duty as the "has backing" flag is the artifact's shape and is kept: the
   * primitive builder itself treats a falsy backing colour as no backing, so the two can never
   * disagree.
   */
  function emitTextContent(
    emitter, part, scale, id, position, layout, defaultColour, box, backColour,
  ) {
    const {
      text, fontFamily, size, colour, bold, width, wmargin, isFontIcon,
    } = part;
    const scaledSize = size * scale;
    const scaledWidth = width * scale;
    const scaledMargin = wmargin ? wmargin * scale : undefined;
    const { x, y } = position;
    const resolvedBox = box || {
      x1: x - scaledWidth / 2 - (scaledMargin || 0),
      y1: y - scaledSize / 2,
      x2: x + scaledWidth / 2 + (scaledMargin || 0),
      y2: y + scaledSize / 2,
    };
    emitter.text(
      x, y, text, colour || defaultColour, scaledSize, !!bold, id, 0, fontFamily,
      layout.centred, scaledWidth, !!isFontIcon, !!backColour,
      resolvedBox.x1, resolvedBox.y1, resolvedBox.x2, resolvedBox.y2,
      backColour, scaledMargin, layout.yOffset,
    );
  }

  /** A label's filled backing box. Filled, unbordered, and flagged as a label backing. */
  function emitLabelBacking(emitter, box, id, borderWidth, fill, cornerRadii, textHeight) {
    emitter.rect(
      box.x1, box.y1, box.x2, box.y2, undefined, borderWidth, fill, true, id, 0,
      cornerRadii, undefined, 0, false, true, textHeight,
    );
  }

  /** A label's outline, emitted as a second unfilled rect over its backing. */
  function emitLabelOutline(emitter, box, id, colour, borderWidth, cornerRadii, textHeight) {
    emitter.rect(
      box.x1, box.y1, box.x2, box.y2, colour, borderWidth || 0, undefined, false, id, 0,
      cornerRadii, undefined, 0, false, true, textHeight,
    );
  }

  /**
   * Emits a group of text parts sharing one backing box.
   *
   * ### Why the tallest part is measured first
   * The backing is given a `textHeight` so the renderer can fade it on the legibility of its text
   * rather than on the size of its box, and for a group that has to be the *largest* part's height —
   * a group fades out when its biggest text becomes unreadable, not its smallest. Empty parts are
   * skipped, so a placeholder does not hold the whole group visible.
   *
   * A font icon's height is divided by `ICON_BOX_FACTOR` rather than taken directly, recovering the
   * box the icon was fitted into from the font size it ended up with. That is the inverse of what
   * `emitFontIcon` does, and it is why the constant is shared between the two modules instead of
   * being written out twice.
   *
   * ### Each part gets its own box, centred on the group's
   * Parts carry `dx`/`dy` offsets from the group centre, and each is given a box exactly its own
   * size. So the group's box provides the backing and the origin, and nothing else.
   */
  function emitLabelGroup(
    emitter, parts, scale, id, layout, defaultColour, box, fill, border, cornerRadii,
  ) {
    const borderWidth = (border?.width || 0) * scale;
    let tallest;
    parts.forEach((part) => {
      if ('' === part.text) return;
      const { size, isFontIcon } = part;
      const height = isFontIcon ? (size * scale) / ICON_BOX_FACTOR : size * scale;
      if (undefined === tallest || height > tallest) tallest = height;
    });
    emitLabelBacking(emitter, box, id, borderWidth, fill, cornerRadii, tallest);
    if (border) {
      emitLabelOutline(emitter, box, id, border?.colour, borderWidth, cornerRadii, tallest);
    }

    const centre = { x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 };
    parts.forEach((part) => {
      const { dx, dy, size, width, isFontIcon } = part;
      let halfHeight;
      let halfWidth;
      if (isFontIcon) {
        halfHeight = (size * scale) / (2 * ICON_BOX_FACTOR);
        halfWidth = halfHeight;
      } else {
        halfHeight = (size * scale) / 2;
        halfWidth = (width * scale) / 2;
      }
      const x = centre.x + dx * scale;
      const y = centre.y + dy * scale;
      emitTextContent(
        emitter, part, scale, id, { x, y }, layout, defaultColour,
        { x1: x - halfWidth, y1: y - halfHeight, x2: x + halfWidth, y2: y + halfHeight },
      );
    });
  }

  /**
   * Scales a box towards whichever vertical edge it is already on.
   *
   * Used by the easing pass on a widget that is growing into place. Vertically it eases towards its
   * own centre, which is unremarkable; horizontally it eases towards the **near edge** rather than the
   * centre, so a label to the right of a node grows rightwards out of the node instead of sliding
   * across it.
   *
   * The three cases are: centre right of the origin, so anchor on the left edge; centre effectively
   * at the origin, so anchor on the centre; otherwise anchor on the right edge. "Effectively at the
   * origin" uses the shared epsilon, which is what keeps a box straddling zero from flipping between
   * the two outer cases as it moves.
   *
   * ### A self-referential corner radius, transcribed
   * The radii are remapped with `radius => part.cornerRadii * easing` — reading the property rather
   * than the mapped value, so every corner ends up the same. For a `cornerRadii` that is a plain
   * number this is harmless and correct; for the four-element array the type nominally is, it
   * produces `NaN`. `mapNonZero` preserves zeroes either way. Left as found — it is the same shape as
   * the `cornerRadii * scale` expression in `emitRectShape` and reads as one consistent assumption
   * that the property is a scalar.
   */
  function easeBoxTowardsEdge(part, easing) {
    const { x1, x2, y1, y2 } = part;
    const halfHeight = (y2 - y1) / 2;
    const centreY = (y1 + y2) / 2;
    let anchorX;
    if ((x1 + x2) / 2 > EPSILON) anchorX = x1 + halfHeight;
    else if (Math.abs(x1 + x2) <= EPSILON) anchorX = (x2 + x1) / 2;
    else anchorX = x2 - halfHeight;

    part.x1 = (x1 - anchorX) * easing + anchorX;
    part.x2 = (x2 - anchorX) * easing + anchorX;
    part.y1 = (y1 - centreY) * easing + centreY;
    part.y2 = (y2 - centreY) * easing + centreY;
    if (part.cornerRadii) {
      part.cornerRadii = mapNonZero(part.cornerRadii, () => part.cornerRadii * easing);
    }
  }

  /**
   * Scales a widget part in place by the frame's easing value.
   *
   * **Mutates the part**, which is safe only because the caller deep-clones first — see the `isEasing`
   * branch in `emitGlyphShape`. Every dimension is scaled, including the border width and the
   * content's own size, so an easing-in glyph grows as one piece rather than having a full-size icon
   * appear inside a tiny disc.
   *
   * Note the horizontal half-extent is used for the vertical anchor offset in `easeBoxTowardsEdge`;
   * see that function.
   */
  function applyEasing(part) {
    const easing = viewState.easingValue;
    if (part.type === PrimitiveType.rectangle) easeBoxTowardsEdge(part, easing);
    else part.r *= easing;
    if (part.border) part.border.width *= easing;
    if (part.content) {
      if (!Array.isArray(part.content)
        && Object.prototype.hasOwnProperty.call(part.content, 'url')) {
        part.content.halfHeight *= easing;
        part.content.halfWidth *= easing;
      } else {
        part.content.size *= easing;
        if (part.content.width) part.content.width *= easing;
        if (part.content.wmargin) part.content.wmargin *= easing;
      }
    }
  }

  /**
   * Emits one glyph shape from a widget description, and extends the node's clip outline to cover it.
   *
   * ### It contributes to link clipping
   * When a `node` is supplied and the glyph's id carries no dash, the glyph's outline is **pushed onto
   * the node's `_cl` list**, so links stop outside the badge rather than running under it. A
   * rectangular glyph is approximated as a stadium — two end caps plus the box between them — which is
   * both cheaper to clip against than a rounded rect and a closer fit than the bare box.
   *
   * The dash test is what distinguishes a node's own glyphs from a *label's* glyphs, whose ids carry a
   * `-<labelKey>` suffix. Only the node's own glyphs enlarge its clip region; a label's glyphs float
   * beside the label and must not push links away from the node.
   *
   * ### The easing branch clones first
   * `applyEasing` mutates, so an easing glyph is deep-cloned before being scaled. That is the only
   * reason a clone happens here — and it is also why the same path marks the item dirty for two more
   * frames, since an easing glyph is by definition mid-animation.
   *
   * ### Text content is positioned half a pixel low
   * `centreY += 0.5` before the text is emitted. An odd-height glyph centred exactly leaves the text's
   * baseline between two device pixels; the nudge is an optical correction and is applied whatever the
   * glyph's size, so it is a constant rather than a fraction of the scale.
   */
  function emitGlyphShape(emitter, glyphPart, scale, measureContext, node, isEasing = false) {
    let part = glyphPart;
    if (isEasing) {
      part = cloneDeep(glyphPart);
      applyEasing(part);
    }
    const { id, fill, content } = part;
    const isOwnGlyph = -1 === id.indexOf('-');
    let centreX;
    let centreY;

    if (part.type === PrimitiveType.rectangle) {
      const { x1, x2, y1, y2 } = scaleBox(part, scale);
      centreX = (x1 + x2) / 2;
      centreY = (y1 + y2) / 2;
      const capRadius = (y2 - y1) / 2;
      if (isOwnGlyph && node) {
        node._cl.push({ cx: x1 + capRadius, cy: centreY, r: capRadius });
        node._cl.push({ cx: x2 - capRadius, cy: centreY, r: capRadius });
        node._cl.push({ x1: x1 + capRadius, y1, x2: x2 - capRadius, y2 });
      }
      emitRectShape(emitter, part, 0, scale);
    } else {
      const { x, y, r } = scaleCircle(part, scale);
      centreX = x;
      centreY = y;
      if (isOwnGlyph && node) node._cl.push({ cx: centreX, cy: centreY, r });
      if (fill) emitCircleShape(emitter, part, scale);
      if (content) {
        if (!Array.isArray(content) && Object.prototype.hasOwnProperty.call(content, 'url')) {
          emitImageContent(emitter, content, { x, y, id }, scale);
        } else if (content.isFontIcon) {
          emitFontIcon(
            emitter, options, measureContext, id, 0, x, y, content.size * scale,
            content.text, content.colour || NAMED_COLORS.black, content.fontFamily, imageStore,
          );
        }
      }
    }

    const isImage = content
      && !Array.isArray(content)
      && Object.prototype.hasOwnProperty.call(content, 'url');
    if (content && !isImage && !content.isFontIcon) {
      centreY += 0.5;
      emitTextContent(
        emitter, content, scale, id, { x: centreX, y: centreY },
        { centred: true }, NAMED_COLORS.white,
      );
    }
    if (isEasing) viewState.stillDirty.set(idWithoutSuffix(id), ANIMATION_DIRTY_FRAMES);
  }

  /**
   * Emits a node's bubble, which arrives fully laid out as a widget description.
   *
   * Deliberately unlike `emitBubble`, which lays a *link's* bubble out live from its text. A node's
   * bubble is measured during widget construction, so all this does is place the parts. The two share
   * only the tail geometry, via `emitBubbleTail`.
   *
   * Text parts are positioned from their box's **top-left plus half a font size**, which is the
   * baseline-ish anchor the text primitive expects, and given a box inset 1.5px on the left to match
   * the padding the layout reserved.
   */
  function emitNodeBubble(emitter, bubble, scale, measureContext, keepLayer, isEasing) {
    const previousLayer = emitter.getLayer();
    if (!keepLayer) emitter.setLayer(LAYER.BUBBLES);
    const {
      id, border, fill, textContent, glyphContent, triangle, outline,
    } = bubble;
    const borderWidth = border.width * scale;
    emitRectShape(emitter, bubble, 0, scale);
    if (glyphContent) {
      emitGlyphShape(emitter, glyphContent, scale, measureContext, undefined, isEasing);
    }
    textContent.forEach((part) => {
      const { x1, y1, x2, y2 } = scaleBox(part, scale);
      const { content } = part;
      const size = content.size * scale;
      emitTextContent(
        emitter, content, scale, id, { x: x1, y: y1 + size / 2 },
        { centred: false }, NAMED_COLORS.black,
        { x1: x1 - LABEL_BACKING_INSET, y1, x2, y2 },
      );
    });
    emitBubbleTail(
      emitter, scaleTriangle(triangle, scale), scaleDelta(outline, scale),
      border.colour, borderWidth, fill, id, 0,
    );
    emitter.setLayer(previousLayer);
  }

  /**
   * Emits a node's labels and records their edit regions.
   *
   * Two things happen per label and they are independent: the visible group is emitted only when the
   * widget says the node `hasLabel`, while the **edit region is recorded either way** unless the label
   * is `disjoint`. That asymmetry is the point — clicking where a label would be has to start an edit
   * even when nothing is drawn there, or a node with an empty label could never be labelled.
   *
   * `disjoint` marks a label that is not adjacent to its node, which is excluded because the label
   * avoidance and caret placement that consume these regions both assume adjacency.
   *
   * The font size handed to the region is the **first** part's, not the largest. A multi-part label at
   * mixed sizes therefore reports whichever part came first; nothing downstream reads it for sizing
   * (the caret is sized from the box) but it is a trap for anything that starts to.
   *
   * ### The `flags` parameter is shadowed and therefore dead
   * The artifact's loop counter reuses the parameter's name, so what reaches `accumulateEditRegion`
   * as its index is the **label's position in the list**, not the flags object the caller passed. That
   * is almost certainly what was meant — regions are indexed per label — so it is transcribed as the
   * loop index and the parameter is simply unused. Kept in the signature to preserve the call shape.
   */
  function emitLabels(emitter, widget, item, _unusedFlags, scale) {
    const { labels, hasLabel } = widget;
    if (!labels) return;
    for (let index = 0; index < labels.length; index++) {
      const label = labels[index];
      const { x1, y1, x2, y2 } = scaleBox(label, scale);
      const { content, disjoint = false } = label;
      if (hasLabel) {
        emitLabelGroup(
          emitter, content, scale, label.id,
          { centred: true, yOffset: options.labelOffset }, NAMED_COLORS.black,
          { x1, y1, x2, y2 }, label.fill || NAMED_COLORS.textback, label.border,
          mapNonZero(label.cornerRadii, () => label.cornerRadii * scale),
        );
      }
      const fontSize = content[0].size;
      if (!disjoint) {
        accumulateEditRegion(item, { x1, y1, x2, y2 }, fontSize, hasLabel, options, index);
      }
    }
  }

  /**
   * Emits a node's glyphs.
   *
   * The model's own glyph array is consulted only for each glyph's `a` (animating) flag; every
   * dimension comes from the widget description. An open combo reads that array from `oc.g` instead of
   * `g`, because an open combo's glyphs are configured on its open-combo style rather than on the
   * node.
   */
  function emitGlyphs(emitter, widget, item, flags, scale, measureContext) {
    const { glyphs } = widget;
    if (!glyphs) return;
    const modelGlyphs = flags.isOpenCombo ? item.oc?.g : item.g;
    for (let index = 0; index < glyphs.length; index++) {
      emitGlyphShape(
        emitter, glyphs[index], scale, measureContext, item, modelGlyphs[index].a,
      );
    }
  }

  /**
   * Emits everything a node carries besides its body: glyphs, labels, halos and bubble.
   *
   * ### Why the order is configurable
   * `legacyGlyphAndLabelOrdering` swaps glyphs and labels. Whichever goes second paints on top, so
   * the flag decides what a glyph overlapping a label looks like. It defaults **on**, so the legacy
   * order (glyphs first, labels over them) is what an unconfigured chart gets — changing the default
   * would silently restack existing charts.
   *
   * Halos each go through `withItemLayer` rather than a single layer switch around the loop, because
   * that helper also handles the transient/revealed variants of the halo layer and those can differ
   * per halo.
   */
  function emitDecorations(emitter, widget, measureContext, item, flags, scale) {
    const { bubble, halos } = widget;
    if (options.legacyGlyphAndLabelOrdering) {
      emitGlyphs(emitter, widget, item, flags, scale, measureContext);
      emitLabels(emitter, widget, item, flags, scale);
    } else {
      emitLabels(emitter, widget, item, flags, scale);
      emitGlyphs(emitter, widget, item, flags, scale, measureContext);
    }
    if (halos) {
      halos.forEach((halo) => {
        withItemLayer(emitter, LAYER.HALOS, flags, () => {
          emitCircleShape(emitter, halo, scale);
        });
      });
    }
    if (bubble) {
      emitNodeBubble(
        emitter, bubble, scale, measureContext, flags.isOpenCombo, item.bu?.g?.a,
      );
    }
  }

  /**
   * Generates a node: its anchor, its clip outline, its body, and its decorations.
   *
   * Returns early in two places, and the difference matters. A hidden node (`hi`) produces nothing at
   * all. A node with **no widget description** still gets its anchor set and then stops — so links
   * attached to it can still find it, and its labels and glyphs stay where they were, but nothing is
   * drawn. That is the state a node is in between being added to the model and being measured.
   *
   * ### The scale
   * Three factors multiply: the widget's own `scaleFactorToApply`, the chart's `unzoom` — skipped for
   * an open combo, whose contents are already in chart space — and the combo ancestry's cumulative
   * scale.
   *
   * ### The clip outline is what links stop at, and it is built here
   * `_c` (a bounding radius) and `_cl` (a shape list) are reset and rebuilt every frame. A circular
   * body writes `_c`; a rectangular one pushes onto `_cl`, decomposed by `roundedRectRegions` when it
   * has corner radii so a link approaching a corner stops on the arc rather than on the missing square.
   * Glyphs then add to `_cl` in `emitGlyphShape`.
   *
   * The inset `clipInset` is what makes links stop *outside* whatever the node paints, and it has four
   * cases:
   *   - tight routing: nothing, unless the body has neither fill nor border, in which case a quarter of
   *     the selection width — enough to clear the selection ring on an otherwise invisible node;
   *   - a donut: half the selection width, since the ring sits outside the body;
   *   - a bordered body, or any rectangle: the selection clip;
   *   - anything else: the selection clip plus half the selection width.
   *
   * ### Draw order within the body
   * Fill, then content, then border — not fill-and-border together. Drawing the border last puts it
   * over the content's edge, which is what lets an image fill a node right to its outline without
   * covering it. The selection border and resize handles go first, into the selection layer for the
   * current layer, so they sit behind the body.
   *
   * ### `PrimitiveType.rectangle`, not the artifact's `y.rect`
   * See the module comment: `y` is shadowed here by the destructured `selectionBorder`, so every one of
   * these comparisons is against `undefined` in the artifact and the rect branch is dead. Repaired.
   */
  function generateNode(measureContext, flags, emitter, node, widget, nodes) {
    if (node.hi) return;
    const id = node.id;
    const { x, y } = node.parentId ? comboScaledPosition(node, nodes) : node;
    emitter.setNodeAnchorPosition(node, x, y);
    if (!widget) return;

    const {
      body, glyphs, donut, _sl: selfLink, selectionWidth,
      selectionBorder: selectionBorders, resizeHandles, scaleFactorToApply,
    } = widget;
    const scale = scaleFactorToApply
      * (flags.isOpenCombo ? 1 : viewState.unzoom)
      * (node.parentId ? comboScaleChain(1, node.parentId, nodes) : 1);

    node._c = 0;
    node._cl = [];
    node._edit = [];
    node._sl = {
      e: selfLink.e * scale,
      w: selfLink.w,
      x: selfLink.x * scale,
      y: selfLink.y * scale,
    };

    if (body) {
      const { fill, border, content } = body;
      const scaledSelectionWidth = selectionWidth * scale;
      const scaledBorderWidth = (border ? border.width : 0) * scale;
      let clipInset = 0;
      let selectionClip = 0;
      if (donut) {
        selectionClip = scaledBorderWidth / 2;
      } else {
        selectionClip = scaledSelectionWidth * SELECTION_CLIP_FACTOR;
        if (body.type === PrimitiveType.rectangle && !border) {
          selectionClip += scaledSelectionWidth / 2;
        }
      }
      if (options.tight) {
        if (!body.fill && !border) clipInset = scaledSelectionWidth / TIGHT_CLIP_DIVISOR;
      } else if (donut) {
        clipInset = scaledSelectionWidth / 2;
      } else if (border || body.type === PrimitiveType.rectangle) {
        clipInset = selectionClip;
      } else {
        clipInset = selectionClip + scaledSelectionWidth / 2;
      }
      const selectedInflate = flags.isSelected && selectionBorders ? selectionClip : 0;

      if (body.type === PrimitiveType.rectangle) {
        const { x1, y1, x2, y2 } = scaleBox(body, scale);
        const radii = mapNonZero(body.cornerRadii, () => body.cornerRadii * scale);
        if (undefined === radii) {
          node._cl.push({
            x1: x1 - clipInset, y1: y1 - clipInset,
            x2: x2 + clipInset, y2: y2 + clipInset,
          });
        } else {
          node._cl.push(...roundedRectRegions(
            x1 - clipInset, y1 - clipInset, x2 + clipInset, y2 + clipInset,
            mapNonZero(radii, radius => radius + clipInset),
          ));
        }
      } else {
        node._c = scaleCircle(body, scale).r + clipInset;
      }

      if (flags.isSelected) {
        const selectionLayer = SELECTION_BORDER_FOR[emitter.getLayer()];
        withItemLayer(emitter, selectionLayer, flags, () => {
          if (selectionBorders) {
            selectionBorders.forEach((part) => {
              if (part.type === PrimitiveType.rectangle) {
                emitRectShape(emitter, part, selectionClip, scale, undefined, true, false, true);
              } else {
                emitCircleShape(emitter, part, scale);
              }
            });
          }
          if (resizeHandles && body) {
            let shape;
            let halfWidth;
            let halfHeight;
            if (body.type === PrimitiveType.rectangle) {
              const { x1, y1, x2, y2 } = scaleBox(body, scale);
              halfWidth = (x2 - x1) / 2 + selectionClip;
              halfHeight = (y2 - y1) / 2 + selectionClip;
              shape = 'box';
            } else {
              const { r } = scaleCircle(body, scale);
              // A bordered circle's handles sit inside the stroke, not outside it.
              const inset = selectionClip - (body.border ? scaledSelectionWidth / 2 : 0);
              halfWidth = r + inset;
              halfHeight = r + inset;
              shape = 'circle';
            }
            viewState.resizeRect = emitter.createDummyShapePrimitive(
              id, halfWidth, halfHeight, shape,
            );
          }
        });
      }

      if (fill) {
        if (body.type === PrimitiveType.rectangle) {
          emitRectShape(emitter, body, selectedInflate, scale, selectedInflate, false);
        } else {
          emitCircleShape(emitter, body, scale, false);
        }
      }
      if (content) {
        if (!Array.isArray(content) && Object.prototype.hasOwnProperty.call(content, 'url')) {
          emitImageContent(
            emitter, content, { x: 0, y: 0, id }, scale, scaledBorderWidth,
          );
        } else {
          emitFontIcon(
            emitter, options, measureContext, id, 0, 0, 0, content.size * scale,
            content.text, content.colour || NAMED_COLORS.black,
            content.fontFamily || options.iconFontFamily, imageStore,
          );
        }
      }
      // `undefined !== border.colour`, not truthiness: an explicit empty colour still draws.
      if (border && undefined !== border.colour) {
        if (body.type === PrimitiveType.rectangle) {
          emitRectShape(emitter, body, selectedInflate, scale, selectedInflate, true, false);
        } else {
          emitCircleShape(emitter, body, scale, true, false);
        }
      }
    } else if (glyphs && flags.isSelected) {
      // A bodyless node that is selected still shows its selection ring, so a glyph-only node can
      // be seen to be selected.
      const selectionLayer = SELECTION_BORDER_FOR[emitter.getLayer()];
      withItemLayer(emitter, selectionLayer, flags, () => {
        if (selectionBorders) {
          selectionBorders.forEach((part) => emitCircleShape(emitter, part, scale));
        }
      });
    }

    if (donut) {
      for (let index = 0; index < donut.length; index++) {
        const segment = donut[index];
        if (PrimitiveType.circle === segment.type) emitCircleShape(emitter, segment, scale);
        else emitArcShape(emitter, segment, scale);
      }
    }

    emitDecorations(emitter, widget, measureContext, node, flags, scale);
  }

  /**
   * The ids of every node wholly inside a given shape.
   *
   * Public API surface: this is what a lasso or a programmatic region query calls. The shape is
   * defaulted to a box at the origin, so a caller may pass a bare `{w, h}`.
   *
   * ### Containment is strict for sized nodes and loose for unsized ones
   * A node with a usable box must fit **entirely** inside the region — every comparison is a strict
   * inequality on its extents. A node without one is tested on its **centre point** alone, with
   * non-strict comparisons, since there is no extent to test. So an unmeasured node counts as inside
   * as soon as its centre is, which is the only answer available before layout has run.
   *
   * ### A warning rather than a throw
   * A region whose `w`/`h` are present but not numeric produces a console warning and an empty list.
   * Left as found: this is a public entry point, and returning nothing for a malformed region is
   * kinder than throwing from inside a render pass.
   */
  function containedNodeIds(shape, nodes) {
    const found = [];
    const region = applyDefaults(shape, { sh: 'box', x: 0, y: 0 });
    const add = (isInside, id) => {
      if (isInside) found.push(id);
    };

    if (hasUsableBox(region)) {
      if ('circle' === region.sh) {
        const radius = Math.min(region.w, region.h) / 2;
        forEachValue(nodes, (node) => {
          if (hasUsableBox(node)) {
            const { w, h } = node;
            if ('circle' === node.sh) {
              add(circleContainsPoint(
                region.x, region.y, radius, node.x, node.y, Math.min(w, h) / 2,
              ), node.id);
            } else {
              add(circleContainsRect(
                region.x, region.y, radius,
                node.x - w / 2, node.y - h / 2, node.x + w / 2, node.y + h / 2,
              ), node.id);
            }
          } else {
            add(circleContainsPoint(region.x, region.y, radius, node.x, node.y), node.id);
          }
        });
      } else {
        const box = {
          x1: region.x - region.w / 2, y1: region.y - region.h / 2,
          x2: region.x + region.w / 2, y2: region.y + region.h / 2,
        };
        forEachValue(nodes, (node) => {
          if (hasUsableBox(node)) {
            const { w, h } = node;
            if ('circle' === node.sh) {
              const radius = Math.min(w, h) / 2;
              add(
                box.x1 < node.x - radius && node.x + radius < box.x2
                && box.y1 < node.y - radius && node.y + radius < box.y2,
                node.id,
              );
            } else {
              add(
                box.x1 < node.x - w / 2 && node.x + w / 2 < box.x2
                && box.y1 < node.y - h / 2 && node.y + h / 2 < box.y2,
                node.id,
              );
            }
          } else {
            add(
              box.x1 <= node.x && node.x <= box.x2 && box.y1 <= node.y && node.y <= box.y2,
              node.id,
            );
          }
        });
      }
    } else if (shape.h || shape.w) {
      console.warn(
        'Given shape has h or w property that is not a number. '
        + 'Both must be a number to find containing node ids',
      );
    }
    return found;
  }

  /* ------------------------------------------------------------ link paths */

  /**
   * Emits the small ringed dot marking a link end whose node is not itself drawn.
   *
   * `du` on an endpoint means the link runs to something not present as a real node — an aggregate's
   * hidden member, typically — so the end gets a marker instead of touching anything. The marker's id
   * is the link's id plus `id1`/`id2`, which is what lets it be hit-tested as belonging to that end.
   *
   * When the link itself was not drawn the border width collapses to **0** and the radius with it, so
   * the dot disappears rather than being left floating without its link. It is still emitted, at zero
   * size, for the usual frame-diffing reason.
   *
   * The anchor index is `-1`: the dot is positioned absolutely from the endpoint's own anchor, which
   * is read back out of the emitter here rather than recomputed.
   */
  function emitEndDecoration(node, endSuffix, linkId, emitter, width, colour, isLinkVisible) {
    const borderWidth = isLinkVisible ? width : 0;
    const anchor = emitter.getAnchorPosition(node.id, 0);
    emitter.circle(
      anchor.x, anchor.y, END_DECORATION_RADIUS_FACTOR * borderWidth,
      colour, borderWidth, NAMED_COLORS.white, true,
      linkId + ID_SUFFIX_SEPARATOR + endSuffix, -1, undefined, false,
    );
  }

  /**
   * Re-emits a link's geometry only, reusing the shape decided on its last full generation.
   *
   * This is the "everything moved but nothing changed" path: it redraws the line and its arrowheads and
   * refreshes the label *anchor positions*, but emits no labels, no glyphs, no bubble, no halos and no
   * end decorations. Those are all anchored, so moving the anchor moves them without re-emitting.
   *
   * It takes the link's shape straight from `linkShapeCache` rather than resolving it. That is the
   * whole saving — resolving a shape walks the combo ancestry — and it is also the coupling to watch:
   * a link that has never been through `generateLink` has no cached entry and is drawn straight.
   *
   * ### The offset is divided by the combo scale for a revealed link
   * A revealed link is drawn at chart scale while its offset was computed in combo space, so the
   * offset has to be divided back out or the arc would bow far too wide. Self links are excluded
   * because their offset is regenerated from `_sl` rather than inherited.
   */
  function repositionLink(emitter, link, nodes, sourceNode, targetNode, extraLabel, flags) {
    if (link._parentAggregate) return;
    const isSelected = flags.isSelected;
    let scale = 1;
    link._edit = [];
    const style = styleFor(link, isSelected);
    const unscaleOffset = flags.isRevealed ? !flags.isSelfLink : false;
    if (sourceNode.parentId) scale = comboScaleChain(1, sourceNode.parentId, nodes);
    if (targetNode.parentId) {
      scale = Math.min(scale, comboScaleChain(1, targetNode.parentId, nodes));
    }
    const width = (style.w || 1) * scale * viewState.unzoom;
    const colour = style.c || NAMED_COLORS.midgrey;
    labelItem.present.t = !!(link.t || (link.g && link.g.length) || extraLabel);
    labelItem.present.t1 = !!link.t1;
    labelItem.present.t2 = !!link.t2;

    const shape = linkShapeCache[link.id];
    const emit = emitterFor(link, shape, sourceNode, targetNode);
    let offset = link.off || 0;
    if (unscaleOffset) offset /= scale;
    emit(
      emitter, link.id, sourceNode, targetNode, !!link.a1, !!link.a2,
      style.b1 || 0, style.b2 || 0, offset, colour, style.c2, width, scale, style.ls,
      isSelected, style.flow, labelItem, viewState, options, true, width, shape?.direction,
    );
    link._x = labelItem.pos.t.lx;
    link._y = labelItem.pos.t.ly;
  }

  /**
   * Generates a link in full: geometry, labels, glyphs, bubble, end decorations and halos.
   *
   * Returns nothing; the interesting outputs are written onto the link (`_x`, `_y`, `_edit`, `_du`,
   * `_noHalos`) and into the emitter.
   *
   * ### `isColourSelection` drives three separate behaviours
   * When the link is selected *and* `selectedLink` is a plain colour rather than a style object, three
   * things change at once: label text is recoloured to the selection colours, glyph rows draw backing
   * discs, and — if nothing at all would have been drawn on the link — a blank marker disc is emitted
   * so the selection is still visible. All three are the same idea: a colour-only selection has to
   * express itself through the label, because it has no style to apply.
   *
   * ### The blank marker disc
   * `showBlankMarker` starts equal to `isColourSelection` and is cleared the moment any label line is
   * actually emitted or any glyph row is drawn. If it survives, a disc is drawn at the link's midpoint
   * sized as the larger of two thirds the link's width and half its font size — the first term keeps
   * the marker visible on a thick link, the second keeps it visible on a thin one.
   *
   * ### DEFECT IN THE ORIGINAL, transcribed as-written
   * Each label's per-line widths are measured as
   * `lines.map(line => measureText(context, lines, ...))` — the **array**, not the line. This is the
   * same slip as in `emitBubble`, and it has the same consequence: every line of a multi-line link
   * label is assigned the width of all lines joined by commas, so the label's backing is far too wide
   * and its glyph row is offset from the wrong half-width. Single-line labels, which is nearly all of
   * them, come out correct.
   *
   * Deliberately not fixed. Two independent occurrences of the same mistake is evidence about how the
   * original behaved, not noise, and correcting it here would narrow every multi-line link label in
   * every existing chart.
   *
   * ### The label anchor index advances on every position, drawn or not
   * `anchorIndex++` runs outside the `present` test, so `t`, `t1` and `t2` keep slots 0, 1 and 2
   * whether or not they are shown. That is what lets a label appear and disappear without its anchor
   * being reassigned to a different position.
   */
  function generateLink(
    measureContext, emitter, link, nodes, sourceNode, targetNode,
    extraLabel, flags, explicitStyle,
  ) {
    if (link._parentAggregate) return;
    const isSelected = flags.isSelected;
    let scale = 1;
    link._edit = [];
    const linkId = link.id;
    const isColourSelection = isSelected && !options.isLinkSelStyle;
    let showBlankMarker = isColourSelection;
    const style = styleFor(link, isSelected);
    const unscaleOffset = flags.isRevealed ? !flags.isSelfLink : false;
    if (sourceNode.parentId) scale = comboScaleChain(1, sourceNode.parentId, nodes);
    if (targetNode.parentId) {
      scale = Math.min(scale, comboScaleChain(1, targetNode.parentId, nodes));
    }
    const width = (style.w || 1) * scale * viewState.unzoom;
    const colour = style.c || NAMED_COLORS.midgrey;
    let labelBlockHeight = 0;

    labelItem.present.t = !!(link.t || (link.g && link.g.length) || extraLabel);
    labelItem.present.t1 = !!link.t1;
    labelItem.present.t2 = !!link.t2;
    const hasAnyLabel = labelItem.present.t
      || labelItem.present.t1
      || labelItem.present.t2;

    const shape = resolveLinkShape(link, nodes, flags, explicitStyle);
    linkShapeCache[link.id] = shape;
    const emit = emitterFor(link, shape, sourceNode, targetNode);
    let offset = link.off || 0;
    if (unscaleOffset) offset /= scale;
    const isVisible = emit(
      emitter, linkId, sourceNode, targetNode, !!link.a1, !!link.a2,
      style.b1 || 0, style.b2 || 0, offset, colour, style.c2, width, scale, style.ls,
      isSelected, style.flow, labelItem, viewState, options, true, width, shape?.direction,
    );
    link._x = labelItem.pos.t.lx;
    link._y = labelItem.pos.t.ly;

    if (hasAnyLabel) {
      let anchorIndex = 0;
      forEachValue(labelItem.pos, (position, key) => {
        if (labelItem.present[key]) {
          let bold;
          let backColour;
          let fontColour;
          let fontFamily;
          let fontSize;
          let rawText;
          let labelStyle = null;
          if ('t' === key || 'string' == typeof link[key]) {
            rawText = link[key];
          } else {
            // An end label may be overridden by the selection style; the model's own object still
            // supplies anything the override leaves out.
            labelStyle = 't1' === key ? style.t1 : 't2' === key ? style.t2 : link[key];
            const own = link[key];
            rawText = labelStyle.t ? labelStyle.t : own.t;
            bold = labelStyle.fb ? labelStyle.fb : own.fb;
            backColour = labelStyle.fbc ? labelStyle.fbc : own.fbc;
            fontColour = labelStyle.fc ? labelStyle.fc : own.fc;
            fontFamily = labelStyle.ff ? labelStyle.ff : own.ff;
            fontSize = labelStyle.fs ? labelStyle.fs : own.fs;
          }

          let emittedAny = false;
          fontSize = +(fontSize || style.fs || defaultFontSize) * viewState.unzoom;
          rawText = rawText || '';
          const text = String(rawText);
          fontFamily = fontFamily || style.ff || options.fontFamily;
          let textColour = fontColour || style.fc || NAMED_COLORS.black;
          let backingColour = backColour || style.fbc || NAMED_COLORS.textback;
          // `undefined !== bold`, so an explicit `fb: false` on the label beats the link's `fb`.
          const isBold = !!(undefined !== bold ? bold : style.fb);
          if (isColourSelection) {
            textColour = options.selectionFontColour || NAMED_COLORS.white;
            backingColour = editColour();
          }

          const lines = truncateAndSplitLines(
            link, text, options.truncateLabel, specialOptions.showFullLabel || null, unicode,
          );
          // DEFECT, as documented above: `lines` is measured rather than the line.
          const lineWidths = lines
            .map(() => measureText(
              measureContext, lines, fontSize, isBold, fontFamily || options.fontFamily,
            ).width)
            .map(lineWidth => lineWidth * scale);
          fontSize *= scale;
          const linePitch = fontSize + LABEL_LINE_PADDING * viewState.unzoom * scale;
          labelBlockHeight = linePitch * lines.length;

          let glyphX = 0;
          let glyphY = 0;
          if (lines.length > 0) glyphX -= lineWidths[0] / 2;
          // Scaled a second time, as in the artifact; `linePitch` already carries `scale`.
          let lineY = (-((lines.length - 1) * linePitch) * scale) / 2;
          for (let index = 0; index < lines.length; index++) {
            if (0 === index) glyphY = lineY;
            const line = lines[index];
            const drawn = emitLinkLabel(
              measureContext, emitter, line, 0, lineY, linkId, true,
              textColour, backingColour, isBold, link, false, true,
              UNUSED_LABEL_WIDTH_LIMIT, lineWidths[index], isColourSelection,
              fontSize, fontFamily, key, viewState.unzoom * scale, options, anchorIndex,
            );
            // A link that is not drawn but has text still gets an edit region, so its label can be
            // edited back into existence.
            if (line.length > 0 && !isVisible && 't' === key) {
              link._edit[0] = { hib: true };
            }
            emittedAny = emittedAny || drawn;
            lineY += linePitch;
          }
          if (emittedAny) showBlankMarker = false;

          const glyphs = 't' === key ? link.g : labelStyle && labelStyle.g;
          if (glyphs && glyphs.length > 0 && Array.isArray(glyphs)) {
            emitGlyphRow(
              emitter, measureContext, glyphs, glyphX, glyphY, scale,
              !emittedAny, isColourSelection, linkId, 't' === key ? null : key,
              position, editColour, viewState, options, anchorIndex, imageStore,
            );
            showBlankMarker = false;
          }
        }
        anchorIndex++;
      });
    }

    if (showBlankMarker) {
      const radius = Math.max(
        BLANK_DISC_WIDTH_FRACTION * (style.w || 0),
        (+(style.fs || defaultFontSize) * viewState.unzoom) / 2,
      );
      emitter.circle(
        0, 0, radius, NAMED_COLORS.white, -1, editColour(), true, linkId, 0, undefined, false,
      );
    }

    if (link.bu) {
      emitBubble(
        emitter, measureContext, linkId, labelBlockHeight / 2 + 4 * scale, scale, link.bu,
        false, viewState, options, specialOptions, unicode, defaultFontSize, 0, imageStore,
      );
    }
    if (sourceNode.du) {
      link._du = true;
      emitEndDecoration(sourceNode, 'id1', linkId, emitter, width, colour, isVisible);
    }
    if (targetNode.du) {
      link._du = true;
      emitEndDecoration(targetNode, 'id2', linkId, emitter, width, colour, isVisible);
    }
    if (!link._noHalos) {
      emitLinkHalos(
        emitter, linkId, sourceNode, targetNode, link, scale, isSelected,
        viewState, options, width, shape?.direction,
      );
    }
    if (!isVisible) {
      if (!link._edit) link._edit = [];
      link._edit[0] = { hib: true };
    }
  }

  /* ------------------------------------------------------ the frame itself */

  /**
   * A term of the reveal test that did not survive.
   *
   * ### What was lost
   * Five places in `generate` read a disjunction of the form
   *
   *     revealedIds.has(id) || <LOST>(id, ...) || <another reveal test>
   *
   * where the middle term is, in the artifact, `ARROW_AXIS_RATIO * arrowLength(id, item, unzoom,
   * options.arrows)` — the arrowhead-length expression with an **id string** passed as a link width.
   * That is the corruption catalogue's "call replaced by an unrelated expression" signature, and the
   * substituted expression always evaluates to `NaN`, which is falsy. So in the artifact the term
   * contributes nothing at any of the five sites, and the surviving logic is well defined.
   *
   * ### Why it is definitely a lost call and not merely odd code
   * At the site inside the transient-chain test the substituted expression reads `options.arrows` off a
   * binding named `a` that is declared *in the same `const` statement*, so it is in its temporal dead
   * zone. That function therefore throws `ReferenceError` on every invocation in the artifact, which
   * means the shipped code cannot have looked like this — something was replaced.
   *
   * ### What it is reconstructed as, and what is not claimed
   * A named no-op returning `undefined`. That reproduces the artifact's *observable* behaviour exactly
   * — a falsy middle term — while declining to invent the predicate that was there. Its shape is
   * constrained (a per-id boolean test, consulted alongside two other reveal tests) but its content is
   * not, and there is no consumer disagreement to recover it from as there was for
   * `privateGetContainer`. Recorded in `GAPS.md` rather than guessed.
   *
   * The one behavioural deviation from the artifact is the dead-zone crash, which is not reproduced:
   * transcribing a guaranteed `ReferenceError` would make the whole generator unrunnable and hide
   * every other finding behind it.
   */
  const lostRevealTerm = () => undefined;

  /**
   * Emits one frame's worth of primitives.
   *
   * @param {object} nodes id -> node
   * @param {object} cachedWidgets id -> widget description, previous frame's
   * @param {object} widgets id -> widget description, this frame's; takes precedence
   * @param {object} links id -> link
   * @param {{allDirty: boolean, dirtyMap: Map, allLinksDirty: boolean, allLinksMoved: boolean}} dirty
   * @param {object} layers the layer builder
   * @param {object} measureContext canvas-like context for text measurement
   * @param {{getUnzoom: Function}} viewport
   * @param {object} explicitLinkStyle a per-frame link style override, or undefined
   * @param {(id: string) => boolean} isSelected
   * @param {Set<string>} revealedIds
   * @param {(id: string) => boolean} isTransferring an item being dragged between combos
   * @param {*} _unusedParam accepted and never read; see below
   * @param {(link: object) => boolean} isSelfLink
   * @param {*} extraLabel forces the main label position present even with no text
   * @param {boolean} allowFastPath
   * @returns {{stillDirty: Map, rebuildAll: boolean}}
   *
   * ### A dead parameter
   * The thirteenth argument is never read. It sits between the transfer predicate and the self-link
   * predicate, both of which *are* used, so it is a genuine positional slot rather than a trailing
   * accident — most likely the second half of a predicate pair whose consumer was one of the five lost
   * reveal terms above. Kept so the call shape stays intact.
   *
   * ### `rebuildAll` is the inverse of "everything was recycled"
   * `allRecycled` starts true only when a fast path was permitted, and any item that actually gets
   * generated clears it. So the returned `rebuildAll` says "something changed structurally, the
   * renderer cannot reuse its buffers" — and the slow-path flag forces it regardless.
   *
   * ### The easing value is a frame clock, not a per-item one
   * `easingValue` is recomputed once per frame from the wall clock modulo one second, mapped through
   * `atan` so it eases in and out rather than running linearly. Every animating item this frame shares
   * it, which is what keeps a group of glyphs growing in step.
   */
  function generate(
    nodes, cachedWidgets, widgets, links, dirty, layers, measureContext, viewport,
    explicitLinkStyle, isSelected, revealedIds, isTransferring, _unusedParam,
    isSelfLink, extraLabel, allowFastPath,
  ) {
    let index;
    let count;
    let linkIds;
    let nodeIds;
    const flags = {
      isSelected: false,
      isOpenCombo: false,
      isInCombo: false,
      isInBackground: false,
      isTransient: false,
      isParentTransient: false,
      isRevealed: false,
      isParentRevealed: false,
      isSelfLink: false,
    };

    viewState.useSlowPathRendering = viewState.useSlowPathRenderingLastTime;
    viewState.useSlowPathRenderingLastTime = false;
    let allRecycled = allowFastPath
      && !viewState.useSlowPathRendering
      && !dirty.allDirty;

    /**
     * Nodes that must be revealed because a revealed link needs them.
     *
     * A revealed link has to attach to something drawn, so both its endpoints are pulled into the
     * revealed set — except any endpoint that is an *open* combo, which is already drawn in place and
     * would be duplicated.
     */
    const revealedEndpoints = new Set();
    revealedIds.forEach((id) => {
      const link = links[id];
      if (link) {
        const source = firstVisibleNode(link.id1);
        const target = firstVisibleNode(link.id2);
        if (!source || !(source._combo && source._combo.open)) {
          if (source) revealedEndpoints.add(source.id);
        }
        if (!target || !(target._combo && target._combo.open)) {
          if (target) revealedEndpoints.add(target.id);
        }
      }
    });

    // A resize rectangle survives only as long as its item is untouched; once that item is dirty the
    // handles have to be rebuilt from the new geometry.
    if (viewState.resizeRect) {
      const level = dirty.dirtyMap.get(viewState.resizeRect.id);
      if (dirty.allDirty || 2 === level) viewState.resizeRect = null;
    }

    /**
     * Whether an item should be drawn into the transient layer.
     *
     * True when the item, or any combo ancestor, is being dragged or transferred and is not itself
     * revealed. The recursion up the parent chain is what makes a whole combo's contents go transient
     * together rather than the combo alone.
     */
    function isTransientChain(item, isLink) {
      let parentId = item.parentId;
      let parentIsTransient = false;
      if (parentId) {
        if ((!isLink && isSelected(parentId)) || isTransferring(parentId)) return true;
        const parent = nodes[parentId] || links[parentId];
        if (parent && parent.parentId) parentIsTransient = isTransientChain(parent, false);
      }
      const id = item.id;
      const isRevealedHere = (isLink && revealedIds.has(id))
        || revealedEndpoints.has(id)
        || lostRevealTerm(id, item);
      const selectedHere = !isLink && isSelected(id);
      const transferringHere = !isLink && isTransferring(id);
      return parentIsTransient || (!isRevealedHere && (selectedHere || transferringHere));
    }

    /** Builds a node's layer path, classifies it, and generates it. */
    function generateNodeAt(node) {
      allRecycled = false;
      const path = [];
      let parentTransient;
      let parentRevealed;
      let isTransient = false;
      const isOpenComboNode = !!node._combo && node._combo.open;
      const inCombo = !(!node.parentId && !isOpenComboNode);
      flags.isOpenCombo = isOpenComboNode;
      flags.isInBackground = !!node.bg;
      flags.isSelected = isSelected(node.id);
      flags.isInCombo = !!node.parentId;

      if (revealedEndpoints.has(node.id) || lostRevealTerm(node.id) || node.du) {
        flags.isRevealed = true;
        revealedEndpoints.add(node.id);
        path.push(LAYER.REVEALED);
      } else {
        flags.isRevealed = false;
      }

      if (inCombo) {
        const chain = ancestorIds(node.id);
        path.push(LAYER.COMBOS);
        parentTransient = false;
        // The last entry is the node itself, hence `length - 1`.
        for (let step = 0; step < chain.length - 1; step++) {
          const ancestorId = chain[step];
          path.push(layers.createComboSegment(ancestorId));
          const ancestor = nodes[ancestorId];
          if (!parentTransient) {
            parentTransient = ancestor
              && ancestor._combo
              && isTransientChain(ancestor, false);
          }
          if (!flags.isRevealed && !parentRevealed) {
            parentRevealed = revealedEndpoints.has(ancestorId) || lostRevealTerm(ancestorId);
            if (parentRevealed) {
              flags.isRevealed = true;
              revealedEndpoints.add(node.id);
              // `unshift`, not `push`: REVEALED has to be the outermost segment.
              path.unshift(LAYER.REVEALED);
            }
          }
        }
        flags.isParentTransient = !!parentTransient;
        flags.isParentRevealed = !!parentRevealed;
        if (isOpenComboNode) path.push(layers.createComboSegment(node.id));
      } else {
        path.push(LAYER.MAIN);
        flags.isParentTransient = false;
        flags.isParentRevealed = false;
      }

      if (!flags.isRevealed) {
        const isLegacyShape = options.legacyShapeNodeBehaviour
          && (hasExplicitSize(node) || isOpenCombo(node));
        isTransient = isTransientChain(node, false) && (!isLegacyShape || inCombo);
        if (isTransient) path.unshift(LAYER.TRANSIENT);
      }
      flags.isTransient = isTransient;

      layers.startGeneratingFor(node, allRecycled, flags.isInCombo || flags.isOpenCombo);

      let bodyLayer;
      if (isOpenComboNode) {
        bodyLayer = LAYER.COMBO_CONTAINER;
      } else {
        bodyLayer = isOpenCombo(node)
          || (hasUsableBox(node) && options.legacyShapeNodeBehaviour)
          ? LAYER.SHAPES
          : LAYER.NODES;
        path.push(node.bg ? LAYER.BG : LAYER.FG);
      }
      if (inCombo && !layers.hasPath(path)) layers.createItemLayersAt(path);
      layers.setLayerPath(path);
      layers.setLayer(bodyLayer);

      const widget = widgets[node.id] || cachedWidgets[node.id];
      generateNode(measureContext, flags, layers, node, widget, nodes);
    }

    /** Builds a link's layer path, classifies it, and generates it in full. */
    function generateLinkAt(link) {
      if (link._parentAggregate) return;
      allRecycled = false;
      let path = [];
      let parentTransient = false;
      let isTransient;
      const inCombo = link.parentId && (link._combo || nodes[link.parentId]);
      const parentIsLink = link.parentId && links[link.parentId];

      flags.isInBackground = !!link.bg;
      flags.isSelected = isSelected(link.id);
      flags.isInCombo = !!link.parentId;
      flags.isSelfLink = isSelfLink(link);

      /**
       * A link is revealed if it was asked for, if its parent combo is, or if **any** of the
       * aggregate members it stands for is. The recursion through `_aggregateChildren` is what makes
       * revealing one member of an aggregate reveal the aggregate edge that represents it.
       */
      const isLinkRevealed = (candidate) => revealedIds.has(candidate.id)
        || !!lostRevealTerm(candidate.id)
        || revealedEndpoints.has(candidate.parentId)
        || !!candidate._du
        || !!candidate._aggregateChildren?.some((childId) => {
          const child = links[childId];
          return child && isLinkRevealed(child);
        })
        || false;
      flags.isRevealed = isLinkRevealed(link);

      if (!flags.isRevealed) {
        isTransient = isTransientChain(link, true);
        if (isTransient) {
          path.push(LAYER.TRANSIENT);
          flags.isTransient = true;
        } else {
          flags.isTransient = false;
        }
      }

      layers.startGeneratingFor(link, allRecycled, !!inCombo);

      let sourceNode = nodes[link.id1];
      let targetNode = nodes[link.id2];
      if (flags.isRevealed) {
        sourceNode = firstVisibleNode(link.id1);
        targetNode = firstVisibleNode(link.id2);
        // A revealed link whose two ends collapse onto one *substitute* node is dropped: it would be
        // a self link on a node that is not really its endpoint. Collapsing onto a genuine shared
        // endpoint is fine, hence the second test.
        if (!sourceNode || !targetNode
          || (sourceNode === targetNode && sourceNode !== nodes[link.id1])) return;
        path.push(LAYER.REVEALED);
      }

      if (sourceNode && targetNode) {
        if (inCombo) {
          const chain = ancestorIds(link.id);
          const segments = [];
          // A link parented to another link stops one level higher than one parented to a combo.
          const trim = parentIsLink ? 2 : 1;
          for (let step = 0; step < chain.length - trim; step++) {
            const ancestorId = chain[step];
            segments.push(layers.createComboSegment(ancestorId));
            if (!isTransient) {
              const ancestor = nodes[ancestorId];
              if (!parentTransient && !flags.isRevealed) {
                parentTransient = (ancestor
                  && ancestor._combo
                  && isTransientChain(ancestor, false)) || false;
              }
              if (parentTransient) path.unshift(LAYER.TRANSIENT);
            }
          }
          flags.isParentTransient = parentTransient;
          if (segments.length > 0) {
            path.push(LAYER.COMBOS);
            path = path.concat(segments);
            if (!layers.hasPath(path)) layers.createItemLayersAt(path);
          } else {
            path.push(LAYER.MAIN);
          }
        } else {
          path.push(LAYER.MAIN);
        }
        path.push(link.bg ? LAYER.BG : LAYER.FG);
        layers.setLayerPath(path);
        layers.setLayer(LAYER.LINKS);
        generateLink(
          measureContext, layers, link, nodes, sourceNode, targetNode,
          extraLabel, flags, explicitLinkStyle,
        );
      }
    }

    /**
     * Re-emits a link's geometry only.
     *
     * Note it does **not** touch the layer path — a repositioned link stays on whatever layer it was
     * already on, which is the assumption that makes this cheap and also the reason it is only valid
     * when nothing structural has changed.
     */
    function repositionLinkAt(link) {
      let isTransient;
      flags.isInBackground = !!link.bg;
      flags.isSelected = isSelected(link.id);
      flags.isInCombo = !!link.parentId;
      flags.isRevealed = revealedIds.has(link.id)
        || !!lostRevealTerm(link.id, link)
        || revealedEndpoints.has(link.parentId);
      if (!flags.isRevealed) {
        isTransient = isTransientChain(link, true);
        flags.isTransient = isTransient;
      }
      const inCombo = link.parentId && (link._combo || nodes[link.parentId]);
      // `true`, unconditionally: this path exists precisely to recycle.
      layers.startGeneratingFor(link, true, !!inCombo);

      let sourceNode = nodes[link.id1];
      let targetNode = nodes[link.id2];
      if (flags.isRevealed) {
        sourceNode = firstVisibleNode(link.id1);
        targetNode = firstVisibleNode(link.id2);
        if (!sourceNode || !targetNode
          || (sourceNode === targetNode && sourceNode !== nodes[link.id1])) return;
      }
      repositionLink(layers, link, nodes, sourceNode, targetNode, extraLabel, flags);
    }

    viewState.stillDirty.clear();
    // Eases in and out over one second: `atan` around the midpoint, normalised to 0..1.
    viewState.easingValue = Math.atan(((Date.now() % 1e3) / 1e3) - 0.5)
      / (2 * Math.atan(0.5)) + 0.5;
    viewState.unzoom = viewport.getUnzoom();

    /**
     * Chooses between the cheap and the full link path.
     *
     * A link takes the *full* path when it is part of a combo or an aggregate, when glyphs are drawn
     * along it, or when it carries a decoration — in every one of those cases the label anchors alone
     * are not enough, because the glyph row's curvature or the combo's scale may have changed. Plain
     * links get the reposition path.
     */
    function generateOrReposition(linkId) {
      const link = links[linkId];
      const needsFullPass = link._isAggregate
        || link.parentId
        || (options.glyphsAlongLink && (
          !!(link.g && link.g.length > 0 && Array.isArray(link.g))
          || !!(link.t1 && link.t1.g && link.t1.g.length > 0 && Array.isArray(link.t1.g))
          || !!(link.t2 && link.t2.g && link.t2.g.length > 0 && Array.isArray(link.t2.g))
        ))
        || !!link._du;
      if (needsFullPass) generateLinkAt(link);
      else repositionLinkAt(link);
    }

    if (dirty.allDirty) {
      layers.removeAllItems();
      nodeIds = Object.keys(nodes);
      linkIds = Object.keys(links);
      for (index = 0, count = nodeIds.length; index < count; index++) {
        generateNodeAt(nodes[nodeIds[index]]);
      }
      for (index = 0, count = linkIds.length; index < count; index++) {
        generateLinkAt(links[linkIds[index]]);
      }
    } else {
      const dirtyLinks = [];
      const movedLinks = [];
      dirty.dirtyMap.forEach((level, id) => {
        const node = nodes[id];
        if (node) {
          if (node.parentId || node._combo) {
            // A combo member's position depends on its ancestry's scale, so it is always regenerated.
            generateNodeAt(node);
          } else if (1 === level) {
            // Level 1 is "moved only": the anchor is enough.
            if (node.parentId) {
              const position = comboScaledPosition(node, nodes);
              layers.setNodeAnchorPosition(node, position.x, position.y);
            } else {
              layers.setNodeAnchorPosition(node, node.x, node.y);
            }
          } else {
            generateNodeAt(node);
          }
        } else if (links[id]) {
          if (2 === level) dirtyLinks.push(id);
          else movedLinks.push(id);
        } else {
          // An id in the dirty map that is in neither collection has been removed.
          allRecycled = false;
          layers.removeItem(id);
        }
      });

      if (dirty.allLinksMoved) {
        linkIds = Object.keys(links);
        for (index = 0, count = linkIds.length; index < count; index++) {
          generateOrReposition(linkIds[index]);
        }
      } else if (dirty.allLinksDirty) {
        linkIds = Object.keys(links);
        for (index = 0, count = linkIds.length; index < count; index++) {
          generateLinkAt(links[linkIds[index]]);
        }
      } else {
        dirtyLinks.forEach((id) => generateLinkAt(links[id]));
        movedLinks.forEach(generateOrReposition);
      }
    }

    return {
      stillDirty: viewState.stillDirty,
      rebuildAll: viewState.useSlowPathRendering || !allRecycled,
    };
  }

  /**
   * Emits the resize handles for a single-selection.
   *
   * Two passes over the same rectangle: a visible set in the selection colour, and a second at four
   * times the size in `transparent`. The second is the hit target — a 4px handle is unusable with a
   * mouse and impossible with a finger — and being transparent it costs nothing visually while giving
   * the hit tester something to find.
   *
   * Only ever drawn for exactly one selected item, because handles for two items would have to resize
   * both and there is no defined meaning for that.
   *
   * Runs with the layer path cleared and inside `startGeneratingForExtras`, so the handles live outside
   * the item hierarchy and are not diffed against any item's primitives.
   */
  function generateHandles(emitter, viewport, selection) {
    const previousPath = emitter.getLayerPath();
    emitter.setLayerPath(null);
    emitter.startGeneratingForExtras();
    emitter.setLayer(LAYER.HANDLES);
    if (viewState.resizeRect && 1 === selection.size) {
      drawHandlesForPrimitive(
        emitter, viewport, viewState.resizeRect, HANDLE_SCALE_VISIBLE,
        viewState.resizeRect.id, editColour(), ID_SUFFIX_SEPARATOR,
      );
      drawHandlesForPrimitive(
        emitter, viewport, viewState.resizeRect, HANDLE_SCALE_HIT,
        viewState.resizeRect.id, NAMED_COLORS.transparent, ID_SUFFIX_SEPARATOR,
      );
    }
    emitter.setLayerPath(previousPath);
  }

  /**
   * `animated` and `currentArrowLength` are supplied by the caller.
   *
   * See the module comment: neither survived, and neither is recoverable from its consumers. The
   * `animated` default reports whether anything asked to stay dirty this frame, which is the only
   * animation state this module owns and is consistent with both surviving call sites treating it as a
   * boolean; it is a reconstruction, not a recovery. `currentArrowLength` has no default at all,
   * because it has no surviving call site to constrain even its arity.
   */
  return {
    animated: injected.animated || (() => viewState.stillDirty.size > 0),
    contains: containedNodeIds,
    currentArrowLength: injected.currentArrowLength,
    editColour,
    fontSize: defaultFontSize,
    generate,
    generateHandles,
    setOptions,
    setSpecialOptions,
  };
}
