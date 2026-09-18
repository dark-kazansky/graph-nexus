/**
 * Text and triangle rendering, plus the dispatch layer that routes every primitive to
 * its renderer.
 *
 * `renderPrimitive` is the single entry point the draw loop uses. It decides whether a
 * primitive is visible in the current pass, then dispatches on type. The visibility
 * rules are the fiddly part: a shadow pass and a normal pass want almost opposite
 * things, and a shadow configuration can additionally restrict which shapes cast one.
 *
 * Refactored from the minified bundle:
 *   Tf -> renderText    Yf -> renderTriangle    Zf -> createUnboundedViewport
 *   Df -> PRIMITIVE_RENDERERS               Of -> renderPrimitive
 */

import { AreaType, PrimitiveType } from '../core/constants.js';
import { NAMED_COLORS, combinedOpacity, toColorAndOpacity } from '../core/color.js';
import { getBrowserFontState } from '../chart/textMeasurement.js';
import { transformPointByAnchor } from '../geometry/anchorTransforms.js';
import { renderArc } from './arcRendering.js';
import { renderBezier } from './bezierRendering.js';
import { renderCircle, resolveFillAndStroke } from './shapeRendering.js';
import { renderCustomShape, renderImage, renderLine, renderRect } from './rectRendering.js';

/** Font size at or below which adaptive styling starts fading text out. */
const TINY_FONT_SIZE = 5;
/** Font size at which that fade reaches zero. */
const VANISHING_FONT_SIZE = 3;

/** Font size at or below which text is replaced by a solid block. */
const ILLEGIBLE_FONT_SIZE = 3;
/** Opacity of that block — light enough to read as a smudge of text, not a bar. */
const GREEKED_BLOCK_OPACITY = 0.4;

const textScratch = new Float32Array(3);
const triangleScratch = new Float32Array(3);

/**
 * Converts a text primitive into draw commands.
 *
 * Text has three distinct small-size behaviours, and which applies depends on whether
 * adaptive styling is on:
 *
 *   adaptive on   below 5px the text fades out, and below 3px it is dropped entirely.
 *   adaptive off  below 3px, or below the browser's minimum font size, the text is
 *                 replaced by a translucent block the width of the string. Browsers
 *                 refuse to render below their minimum, so without this the text would
 *                 either vanish or jump to a larger size — a block at least preserves
 *                 the impression of text being there.
 *
 * Rotation is honoured only in inline-label mode, where a label follows the angle of
 * the link it sits on.
 *
 * @param {boolean} skipAdaptive bypass both small-size behaviours
 */
export function renderText(
  shape,
  viewport,
  isShadow,
  backgroundOpacity,
  glyphOpacity,
  emit,
  options,
  zoomScale,
  timeMs,
  skipAdaptive
) {
  transformPointByAnchor(textScratch, 0, 0, shape.itemPrimitives, shape.anchorIndex);

  const originX = viewport.x(textScratch[0]);
  const originY = viewport.y(textScratch[1]);

  // Backing-box extents, as distances from the anchor.
  const boxX1 = viewport.worldToViewDistance(shape.x1);
  const boxY1 = viewport.worldToViewDistance(shape.y1);
  const boxX2 = viewport.worldToViewDistance(shape.x2);
  const boxY2 = viewport.worldToViewDistance(shape.y2);

  const isInline = options.linkStyle && options.linkStyle.inline;
  const angle = (isInline && textScratch[2]) || undefined;

  if (options._rendering && options._rendering.canvasSkipItemsOutOfView) {
    // A single conservative radius, so the test holds whatever the rotation.
    const reach = Math.max(
      Math.abs(boxX1),
      Math.abs(boxY1),
      Math.abs(boxX2),
      Math.abs(boxY2)
    );
    const offScreen =
      originX - reach > viewport.scale(viewport.width()) ||
      originX + reach < 0 ||
      originY - reach > viewport.scale(viewport.height()) ||
      originY + reach < 0;
    if (offScreen) return;
  }

  const rotation = angle ? { origin: { x: originX, y: originY }, angle } : undefined;
  // Rotated primitives are emitted in local space, so the origin is applied by the
  // renderer rather than baked into the coordinates.
  const offset = angle ? { x: 0, y: 0 } : { x: originX, y: originY };

  /** A backing rectangle behind the text. */
  const backingRect = (x1, y1, x2, y2, style) => ({
    type: PrimitiveType.rectangle,
    x1: x1 + offset.x,
    y1: y1 + offset.y,
    x2: x2 + offset.x,
    y2: y2 + offset.y,
    rotation,
    stroke: undefined,
    fill: { type: 'solid', ...style },
  });

  if (isShadow) {
    if (!shape.shadowColour) return;
    // Only the backing casts a shadow; glyphs themselves do not.
    if (shape.back) {
      const padding = viewport.worldToViewDistance(shape.fontSize) * shape.paddingFactor;
      emit(backingRect(boxX1, boxY1, boxX2, boxY2 + padding, toColorAndOpacity(shape.shadowColour)));
    }
    return;
  }

  let textX = viewport.worldToViewDistance(shape.x);
  let textY = viewport.worldToViewDistance(shape.y);
  // An inline label is already positioned along its link, so the vertical nudge that
  // separates a label from its node does not apply.
  if (!isInline) textY += viewport.worldToViewDistance(shape.yOffset);

  const fontSize = viewport.worldToViewDistance(shape.fontSize);
  // A font icon is a single glyph sized to its box, so it needs no padding.
  const padding = shape.isFontIcon ? 0 : fontSize * shape.paddingFactor;

  const combined = combinedOpacity(shape.itemPrimitives, backgroundOpacity, glyphOpacity);
  const layerOpacity = combined === null ? 1 : combined;
  const textStyle = toColorAndOpacity(shape.fontColour, layerOpacity);

  let fadeScale = 1;

  if (!skipAdaptive) {
    if (options.zoom && options.zoom.adaptiveStyling) {
      // Icons are meaningful at any size, so they are exempt.
      if (!shape.isFontIcon && fontSize <= TINY_FONT_SIZE) {
        fadeScale = Math.max(0, fontSize - VANISHING_FONT_SIZE) / 2;
        if (fadeScale === 0) return;
        textStyle.opacity *= fadeScale;
      }
    } else if (
      shape.textWidth &&
      (fontSize <= ILLEGIBLE_FONT_SIZE ||
        fontSize < getBrowserFontState().browserMinimumFontSize)
    ) {
      const textWidth = viewport.worldToViewDistance(shape.textWidth);
      // DEAD ASSIGNMENT, PRESERVED (GAPS.md §5): `textX` is adjusted for centring here
      // but this branch emits only rectangles and returns, so it is never used.
      if (shape.isCentred) textX -= Math.floor(textWidth / 2);

      // The default text backing would be indistinguishable from the block, so it is
      // skipped unless the caller chose a different colour.
      if (shape.back && shape.backColour !== NAMED_COLORS.textback) {
        emit(
          backingRect(boxX1, boxY1, boxX2, boxY2 + padding, toColorAndOpacity(shape.backColour, layerOpacity))
        );
      }
      emit(
        backingRect(
          boxX1,
          boxY1,
          boxX2,
          boxY2 + padding,
          toColorAndOpacity(shape.fontColour, GREEKED_BLOCK_OPACITY * layerOpacity)
        )
      );
      return;
    }
  }

  if (shape.back) {
    emit(
      backingRect(
        boxX1,
        boxY1,
        boxX2,
        boxY2 + padding,
        toColorAndOpacity(shape.backColour, layerOpacity * fadeScale)
      )
    );
  }

  emit({
    type: shape.type,
    rotation,
    x: textX + offset.x,
    y: textY + offset.y,
    text: shape.text,
    colour: textStyle,
    size: fontSize,
    isBold: shape.isBold,
    isFontIcon: shape.isFontIcon,
    fontFamily: shape.fontFamily,
    textAlign: shape.isCentred ? 'center' : 'left',
  });
}

/** Converts a triangle into a draw command. Used for arrowheads and bubble tails. */
export function renderTriangle(
  shape,
  viewport,
  isShadow,
  backgroundOpacity,
  glyphOpacity,
  emit,
  options
) {
  transformPointByAnchor(triangleScratch, 0, 0, shape.itemPrimitives, shape.anchorIndex);

  const x1 = viewport.worldToViewDistance(shape.x1);
  const y1 = viewport.worldToViewDistance(shape.y1);
  const x2 = viewport.worldToViewDistance(shape.x2);
  const y2 = viewport.worldToViewDistance(shape.y2);
  const x3 = viewport.worldToViewDistance(shape.x3);
  const y3 = viewport.worldToViewDistance(shape.y3);

  // `|| 0` because an unanchored triangle leaves the scratch untouched.
  const originX = viewport.x(triangleScratch[0]) || 0;
  const originY = viewport.y(triangleScratch[1]) || 0;
  const angle = (shape.anchorIndex > -1 && triangleScratch[2]) || undefined;
  const rotation = angle ? { origin: { x: originX, y: originY }, angle } : undefined;
  const offset = angle ? { x: 0, y: 0 } : { x: originX, y: originY };

  if (options._rendering && options._rendering.canvasSkipItemsOutOfView) {
    const minX = Math.min(x1, Math.min(x2, x3));
    const minY = Math.min(y1, Math.min(y2, y3));
    const maxX = Math.max(x1, Math.max(x2, x3));
    const maxY = Math.max(y1, Math.max(y2, y3));
    const offScreen =
      minX + originX > viewport.scale(viewport.width()) ||
      maxX + originX < 0 ||
      minY + originY > viewport.scale(viewport.height()) ||
      maxY + originY < 0;
    if (offScreen) return;
  }

  const borderWidth = isShadow ? viewport.sw(shape.borderWidth) : viewport.w(shape.borderWidth);
  const style = resolveFillAndStroke(
    shape,
    borderWidth,
    isShadow,
    backgroundOpacity,
    glyphOpacity
  );
  if (!style) return;

  emit({
    type: shape.type,
    x1: x1 + offset.x,
    y1: y1 + offset.y,
    x2: x2 + offset.x,
    y2: y2 + offset.y,
    x3: x3 + offset.x,
    y3: y3 + offset.y,
    ...style,
    rotation,
  });
}

/**
 * A viewport with no bounds, used for offscreen and export rendering.
 *
 * `width` and `height` are `Infinity` so every culling test fails to exclude anything —
 * an export must contain the whole graph, not just what happened to be on screen. World
 * and view coordinates differ only by `scale`, with no pan.
 */
export function createUnboundedViewport(scale) {
  const scaled = value => value * scale;
  return {
    getZoomScale: () => scale,
    height: () => Infinity,
    width: () => Infinity,
    scale: scaled,
    sw: scaled,
    w: scaled,
    x: scaled,
    y: scaled,
    worldToViewDistance: scaled,
    viewToWorldDistance: value => value / scale,
  };
}

/** Primitive type -> renderer. */
export const PRIMITIVE_RENDERERS = {
  [PrimitiveType.arc]: renderArc,
  [PrimitiveType.circle]: renderCircle,
  [PrimitiveType.image]: renderImage,
  [PrimitiveType.line]: renderLine,
  [PrimitiveType.rectangle]: renderRect,
  [PrimitiveType.text]: renderText,
  [PrimitiveType.triangle]: renderTriangle,
  [PrimitiveType.bezier]: renderBezier,
  [AreaType.smoothArea]: renderCustomShape,
};

/**
 * Renders one primitive, if it should appear in this pass.
 *
 * Visibility depends on the pass and on the shadow configuration:
 *
 *   with a shadow config, shadow pass    the shape needs a shadow colour, must be
 *                                        hit-tested, and the configured `shadowType`
 *                                        must not exclude it
 *   with a shadow config, normal pass    drawn unless `shadowType` says shadows only
 *   without a config, shadow pass        the shape needs a shadow colour and must be
 *                                        hit-tested
 *   without a config, normal pass        always drawn
 *
 * `isHitTested` doubles as the test here because a shape excluded from hit testing is
 * decoration, and decoration casting a shadow would imply depth it does not have.
 *
 * Layer opacities are passed through only for the layers the shape actually belongs to;
 * the others arrive as 1 so they cannot dim it.
 *
 * @param {object|undefined} shadowConfig `{shadowType}`, or undefined
 */
export function renderPrimitive(
  shape,
  viewport,
  isShadow,
  shadowConfig,
  backgroundOpacity,
  glyphOpacity,
  emit,
  options,
  zoomScale,
  timeMs,
  skipAdaptive
) {
  const primitives = shape.itemPrimitives;
  if (primitives.hiddenByGenerator) return;

  let visible;
  if (shadowConfig) {
    const shadowType = shadowConfig.shadowType;
    visible = isShadow
      ? shape.shadowColour && (!shadowType || shadowType > -1) && primitives && primitives.isHitTested
      : !shadowType || shadowType < 1;
  } else {
    visible = !isShadow || (shape.shadowColour && primitives && primitives.isHitTested);
  }
  if (!visible) return;

  const render = PRIMITIVE_RENDERERS[shape.type];
  if (!render) return;

  render(
    shape,
    viewport,
    isShadow,
    primitives.bg ? backgroundOpacity : 1,
    primitives.gh ? glyphOpacity : 1,
    emit,
    options,
    zoomScale,
    timeMs,
    skipAdaptive
  );
}
