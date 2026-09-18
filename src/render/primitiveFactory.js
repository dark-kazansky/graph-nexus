/**
 * Builders for each primitive type.
 *
 * Every builder is created the same way: `makeXBuilder(emit, allocate)` returns a function
 * that fills in a primitive and hands it to `emit`. The primitive object itself comes from
 * `allocate(id, type)`, not from an object literal — that indirection is what lets the
 * caller recycle primitives across frames instead of allocating thousands per redraw.
 *
 * Every colour is stored twice: once as the CSS string the 2D backend needs, and once
 * pre-converted to RGBA channels for the WebGL backend. Converting at build time rather than
 * at draw time means the per-frame cost is paid only when a colour actually changes.
 *
 * Refactored from the minified bundle:
 *   Rh -> makeArcBuilder      Yh -> makeBezierBuilder   Zh -> makeCircleBuilder
 *   Dh -> makeImageBuilder    Oh -> makeLineBuilder      Ph -> makeRectBuilder
 *   Fh -> makeTextBuilder     Gh -> makeTriangleBuilder
 */

import { PrimitiveType, STYLE } from '../core/constants.js';
import { toRgbaChannelsCached } from '../core/color.js';
import { FALLBACK_FONT_FAMILY } from '../chart/textMeasurement.js';

/** Default stroke style when none is given. */
const DEFAULT_LINE_STYLE = 'solid';

/** Anchor slot a donut arc uses; everything else here is unanchored. */
const DONUT_ANCHOR_SLOT = 0;
const NO_ANCHOR = -1;

/**
 * Resolves the stroke style and animation speed together.
 *
 * A flow descriptor overrides whatever style was asked for, since "flow" *is* the style —
 * and its velocity is only meaningful in that case.
 *
 * @param {string|undefined} lineStyle
 * @param {{velocity: number}|undefined} flow
 */
function resolveFlow(lineStyle, flow) {
  return {
    lineStyle: flow ? 'flow' : lineStyle || DEFAULT_LINE_STYLE,
    flowVelocity: (flow && flow.velocity) || 0,
  };
}

/**
 * Arcs: circular link segments, and donut ring segments.
 *
 * PARAMETER ORDER CORRECTED (see GAPS.md). This was first ported with `strokeWidth` and `colour2`
 * transposed and `id` moved to the end. The artifact's own builder (`Rh`, 8286-8305) assigns in the
 * order `colour, colour2, width, id, lineStyle, isDonut, offset, flow`, and all three call sites
 * agree: 17930 (`_A`'s hidden placeholder), 18698 (a real arc link) and 19108 (a donut segment).
 * The decisive argument is consistency — `line` and `bezier` both take
 * `colour, colour2, strokeWidth, id, lineStyle, flow`, and `arc` only inserts `isDonut` and
 * `offset` before `flow`. The mistaken order would have silently passed a stroke width as a colour.
 */
export function makeArcBuilder(emit, allocate) {
  return function buildArc(
    x,
    y,
    radius,
    startAngle,
    endAngle,
    colour,
    colour2,
    strokeWidth,
    id,
    lineStyle,
    isDonut,
    offset,
    flow
  ) {
    const arc = allocate(id, PrimitiveType.arc);
    arc.x = x;
    arc.y = y;
    arc.r = radius;
    arc.startAngle = startAngle;
    arc.endAngle = endAngle;
    arc.width = strokeWidth;

    const flowState = resolveFlow(lineStyle, flow);
    arc.lineStyle = flowState.lineStyle;
    arc.flowVelocity = flowState.flowVelocity;

    arc.colour = colour;
    arc.webglColour = toRgbaChannelsCached(colour);
    arc.colour2 = colour2;
    arc.webglColour2 = toRgbaChannelsCached(colour2);

    arc.isDonut = isDonut;
    // A donut segment rotates with its node, so it needs the node's anchor; a link arc is
    // positioned absolutely and does not.
    arc.anchorIndex = isDonut ? DONUT_ANCHOR_SLOT : NO_ANCHOR;
    arc.offset = offset;

    emit(arc);
  };
}

/** Beziers: curved links. */
export function makeBezierBuilder(emit, allocate) {
  return function buildBezier(bezier, colour, colour2, strokeWidth, id, lineStyle, flow) {
    const curve = allocate(id, PrimitiveType.bezier);
    curve.bezier = bezier;
    curve.width = strokeWidth;
    curve.anchorIndex = NO_ANCHOR;

    curve.colour = colour;
    curve.webglColour = toRgbaChannelsCached(colour);
    curve.colour2 = colour2;
    curve.webglColour2 = toRgbaChannelsCached(colour2);

    const flowState = resolveFlow(lineStyle, flow);
    curve.lineStyle = flowState.lineStyle;
    curve.flowVelocity = flowState.flowVelocity;

    emit(curve);
  };
}

/** Circles: nodes, glyphs, and the round selection handles. */
export function makeCircleBuilder(emit, allocate) {
  return function buildCircle(
    x,
    y,
    radius,
    borderColour,
    borderWidth,
    fillColour,
    isFilled,
    id,
    anchorIndex,
    borderStyle = DEFAULT_LINE_STYLE,
    noMinBorderWidth
  ) {
    const circle = allocate(id, PrimitiveType.circle);
    circle.x = x;
    circle.y = y;
    circle.r = radius;
    circle.anchorIndex = anchorIndex;
    circle.borderWidth = borderWidth;
    circle.isFilled = isFilled;
    circle.borderStyle = borderStyle;
    // Set for handles and other fixed-size chrome, which must not be thinned under zoom.
    circle.noMinBorderWidth = noMinBorderWidth;

    circle.borderColour = borderColour;
    circle.webglBorderColour = toRgbaChannelsCached(borderColour);
    circle.fillColour = fillColour;
    circle.webglFillColour = toRgbaChannelsCached(fillColour);

    emit(circle);
  };
}

/** Images: node icons and user-supplied bitmaps. */
export function makeImageBuilder(emit, allocate) {
  return function buildImage(
    x1,
    y1,
    x2,
    y2,
    url,
    id,
    anchorIndex,
    specifier,
    imageInflate,
    useHighRes
  ) {
    const image = allocate(id, PrimitiveType.image);
    image.x1 = x1;
    image.y1 = y1;
    image.x2 = x2;
    image.y2 = y2;
    image.anchorIndex = anchorIndex;
    image.url = url;
    image.specifier = specifier;
    image.imageInflate = imageInflate;
    image.useHighRes = useHighRes;

    emit(image);
  };
}

/** Lines: straight links and rules. */
export function makeLineBuilder(emit, allocate) {
  return function buildLine(
    x1,
    y1,
    x2,
    y2,
    colour,
    colour2,
    strokeWidth,
    id,
    lineStyle,
    flow
  ) {
    const line = allocate(id, PrimitiveType.line);
    line.x1 = x1;
    line.y1 = y1;
    line.x2 = x2;
    line.y2 = y2;
    line.anchorIndex = NO_ANCHOR;

    line.colour = colour;
    line.webglColour = toRgbaChannelsCached(colour);
    line.colour2 = colour2;
    line.webglColour2 = toRgbaChannelsCached(colour2);
    line.width = strokeWidth;

    const flowState = resolveFlow(lineStyle, flow);
    line.lineStyle = flowState.lineStyle;
    line.flowVelocity = flowState.flowVelocity;

    emit(line);
  };
}

/** Rectangles: node boxes, label backings, selection borders, square handles. */
export function makeRectBuilder(emit, allocate) {
  return function buildRect(
    x1,
    y1,
    x2,
    y2,
    borderColour,
    borderWidth,
    fillColour,
    isFilled,
    id,
    anchorIndex,
    cornerRadii,
    borderStyle = DEFAULT_LINE_STYLE,
    selectionMargin,
    isSelectionBorder = false,
    isLabelBacking = false,
    textHeight
  ) {
    const rect = allocate(id, PrimitiveType.rectangle);
    rect.x1 = x1;
    rect.y1 = y1;
    rect.x2 = x2;
    rect.y2 = y2;
    rect.cornerRadii = cornerRadii;
    rect.borderWidth = borderWidth;
    rect.isFilled = isFilled;
    rect.borderStyle = borderStyle;
    rect.selectionMargin = selectionMargin;
    rect.anchorIndex = anchorIndex;
    rect.isSelectionBorder = isSelectionBorder;

    rect.borderColour = borderColour;
    rect.webglBorderColour = toRgbaChannelsCached(borderColour);
    rect.fillColour = fillColour;
    rect.webglFillColour = toRgbaChannelsCached(fillColour);

    rect.isLabelBacking = isLabelBacking;
    // Carried so the renderer can fade a backing on the legibility of its *text* rather
    // than on the size of its box.
    rect.textHeight = textHeight;

    emit(rect);
  };
}

/** Text: labels, and font-icon glyphs. */
export function makeTextBuilder(emit, allocate) {
  return function buildText(
    x,
    y,
    text,
    fontColour,
    fontSize,
    isBold,
    id,
    anchorIndex,
    fontFamily,
    isCentred,
    textWidth,
    isFontIcon,
    hasBacking,
    x1,
    y1,
    x2,
    y2,
    backColour,
    wmargin,
    yOffset
  ) {
    const label = allocate(id, PrimitiveType.text);
    label.x = x;
    label.y = y;
    // Truncated to an integer: a fractional vertical offset blurs the glyphs, and this is
    // the only positional value that is nudged rather than computed.
    label.yOffset = (yOffset || 0) | 0;
    label.text = text;
    label.anchorIndex = anchorIndex;
    label.fontSize = fontSize;
    label.isBold = isBold;
    label.fontFamily = fontFamily || FALLBACK_FONT_FAMILY;
    label.wmargin = wmargin || 0;
    label.isCentred = isCentred;
    label.textWidth = textWidth;
    label.isFontIcon = isFontIcon;

    label.fontColour = fontColour;
    label.webglFontColour = toRgbaChannelsCached(fontColour);

    // The backing box, which is larger than the glyph run.
    label.x1 = x1;
    label.y1 = y1;
    label.x2 = x2;
    label.y2 = y2;
    label.back = hasBacking;
    // Left undefined rather than stored-and-ignored when there is no backing, so a stale
    // colour cannot be picked up if `back` is later flipped on.
    label.backColour = hasBacking ? backColour : undefined;
    label.webglBackColour = hasBacking ? toRgbaChannelsCached(backColour) : undefined;

    label.paddingFactor = STYLE.textPaddingFactor;

    emit(label);
  };
}

/** Triangles: arrowheads and bubble tails. */
export function makeTriangleBuilder(emit, allocate) {
  return function buildTriangle(
    x1,
    y1,
    x2,
    y2,
    x3,
    y3,
    borderColour,
    borderWidth,
    fillColour,
    isFilled,
    id,
    anchorIndex,
    arrowhead,
    hiddenByGenerator = false
  ) {
    const triangle = allocate(id, PrimitiveType.triangle);
    triangle.x1 = x1;
    triangle.y1 = y1;
    triangle.x2 = x2;
    triangle.y2 = y2;
    triangle.x3 = x3;
    triangle.y3 = y3;
    triangle.anchorIndex = anchorIndex;
    triangle.borderWidth = borderWidth;
    triangle.isFilled = isFilled;
    triangle.arrowhead = arrowhead;

    triangle.borderColour = borderColour;
    triangle.webglBorderColour = toRgbaChannelsCached(borderColour);
    triangle.fillColour = fillColour;
    triangle.webglFillColour = toRgbaChannelsCached(fillColour);

    // Triangles are never dashed: an arrowhead is too small to carry a pattern.
    triangle.borderStyle = DEFAULT_LINE_STYLE;

    // PRESERVED (GAPS.md §5): set on the primitive, but every consumer reads
    // `hiddenByGenerator` from `itemPrimitives`, not from the primitive itself. So this
    // has no effect. Kept because the argument is part of the builder's signature.
    triangle.hiddenByGenerator = hiddenByGenerator;

    emit(triangle);
  };
}
