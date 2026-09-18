/**
 * Rectangle, image, line and custom-shape rendering.
 *
 * The recurring problem here is rotation. Everything else in the renderer works in
 * view coordinates, but a rotated rectangle cannot be described by two opposite
 * corners in that space. So `rectBounds` switches representation: when there is a
 * rotation it returns *local* offsets from the anchor plus an origin and angle for the
 * renderer to apply, and only when unrotated does it return plain view coordinates.
 *
 * Refactored from the minified bundle:
 *   If -> rectBounds     Ef -> renderRect
 *   kf -> renderImage    Sf -> renderLine    Lf -> renderCustomShape
 */

import { mapNonZero } from '../geometry/geometry.js';
import { PrimitiveType } from '../core/constants.js';
import { combinedOpacity, toColorAndOpacity } from '../core/color.js';
import { detailForScale } from '../chart/canvasSizing.js';
import { resolveStrokePattern } from './dashPatterns.js';
import {
  isOutsideViewport,
  transformPointByAnchor,
  transformSegmentByAnchor,
} from '../geometry/anchorTransforms.js';
import { buildRoundedRectPath, resolveFillAndStroke } from './shapeRendering.js';

/** The `path` primitive, emitted for a dashed border drawn as explicit runs. */
const PATH_PRIMITIVE = 'path';

/** Below this view size a rect is faded rather than drawn at full strength. */
const TINY_RECT_EXTENT = 5;
/** Extent at which that fade reaches zero. */
const VANISHING_RECT_EXTENT = 3;

/** Largest inflation applied to an image's bounds, in view pixels. */
const MAX_IMAGE_INFLATE = 1;

/** Shared scratch; consumed before any other shape is transformed. */
const rectScratch = new Float32Array(5);
const lineScratch = new Float32Array(5);

/**
 * View bounds for a rectangular shape, inset by `inset`, or undefined if off screen.
 *
 * Two representations, chosen by whether the anchor carries a rotation:
 *
 *   rotated    `x1..y2` are distances in *local* space, and `rotation` gives the
 *              origin and angle the renderer should transform by. Culling has to add
 *              the origin back to test against the viewport.
 *   unrotated  `x1..y2` are ordinary view coordinates and `rotation` is undefined.
 *
 * @param {number} inset shrinks the bounds on all four sides
 * @returns {{x1, y1, x2, y2, rotation?: {origin, angle}}|undefined}
 */
export function rectBounds(shape, viewport, inset, options) {
  // Transforming the origin yields the anchor position in [0],[1] and its angle in [2].
  transformPointByAnchor(rectScratch, 0, 0, shape.itemPrimitives, shape.anchorIndex);

  const angle = (shape.anchorIndex > -1 && rectScratch[2]) || undefined;
  const cull = options._rendering && options._rendering.canvasSkipItemsOutOfView;

  let x1;
  let y1;
  let x2;
  let y2;
  let rotation;

  if (angle) {
    // Scale only, no translation: these stay relative to the anchor.
    x1 = viewport.worldToViewDistance(shape.x1 + inset);
    y1 = viewport.worldToViewDistance(shape.y1 + inset);
    x2 = viewport.worldToViewDistance(shape.x2 - inset);
    y2 = viewport.worldToViewDistance(shape.y2 - inset);

    const originX = viewport.x(rectScratch[0]);
    const originY = viewport.y(rectScratch[1]);

    if (cull) {
      const offScreen =
        x1 + originX > viewport.scale(viewport.width()) ||
        x2 + originX < 0 ||
        y1 + originY > viewport.scale(viewport.height()) ||
        y2 + originY < 0;
      if (offScreen) return undefined;
    }

    rotation = { origin: { x: originX, y: originY }, angle };
  } else {
    transformSegmentByAnchor(
      rectScratch,
      shape.x1,
      shape.y1,
      shape.x2,
      shape.y2,
      shape.itemPrimitives,
      shape.anchorIndex
    );
    x1 = viewport.x(rectScratch[0] + inset);
    y1 = viewport.y(rectScratch[1] + inset);
    x2 = viewport.x(rectScratch[2] - inset);
    y2 = viewport.y(rectScratch[3] - inset);

    if (cull) {
      const offScreen =
        x1 > viewport.scale(viewport.width()) ||
        x2 < 0 ||
        y1 > viewport.scale(viewport.height()) ||
        y2 < 0;
      if (offScreen) return undefined;
    }
  }

  return { x1, y1, x2, y2, rotation };
}

/**
 * Converts a rectangle into draw commands.
 *
 * A dashed border cannot be stroked in the same call as the fill, because the dash
 * pattern has to be fitted per edge around the corners. So a dashed rect is emitted as
 * a fill (if any) followed by a series of `path` commands from
 * `buildRoundedRectPath`. When there is no fill either, the fill command is skipped
 * entirely and only the paths are emitted.
 *
 * The bounds are inset by half the border width so the stroke sits inside the shape's
 * declared extent rather than straddling it, and the corner radii are reduced by the
 * same amount so they stay concentric.
 *
 * @param {boolean} skipAdaptive bypass the small-rect fade
 */
export function renderRect(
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
  const inset = Math.max(0, shape.borderWidth / 2) + (shape.selectionMargin || 0);
  const bounds = rectBounds(shape, viewport, inset, options);
  if (!bounds) return;

  const { x1, y1, x2, y2 } = bounds;
  const width = x2 - x1;
  // A label backing is measured by its text, not its box, so the fade below reacts to
  // the text becoming illegible rather than the box becoming small.
  const height =
    shape.textHeight && shape.textHeight > 0
      ? viewport.worldToViewDistance(shape.textHeight)
      : y2 - y1;

  const borderWidth = isShadow ? viewport.sw(shape.borderWidth) : viewport.w(shape.borderWidth);

  const adaptiveStyling = options.zoom && options.zoom.adaptiveStyling;
  const fadeTiny =
    !skipAdaptive &&
    adaptiveStyling &&
    (shape.isLabelBacking || borderWidth > 0) &&
    Math.min(height, width) <= TINY_RECT_EXTENT;
  const opacityScale = fadeTiny ? Math.max(0, height - VANISHING_RECT_EXTENT) / 2 : undefined;

  const style = resolveFillAndStroke(
    shape,
    borderWidth,
    isShadow,
    backgroundOpacity,
    glyphOpacity,
    opacityScale
  );

  const hasGradient = shape.gradientStops && shape.gradientStops.length !== 0;
  if (!style && !hasGradient) return;

  let fill;
  if (shape.gradientStops) {
    // A vertical gradient: same x, top to bottom.
    fill = {
      type: 'gradient',
      direction: { start: { x: x1, y: y1 }, end: { x: x1, y: y2 } },
      stops: shape.gradientStops,
    };
  } else if (style && style.fill) {
    fill = { type: 'solid', ...style.fill };
  }

  const isPatternedBorder =
    !isShadow &&
    borderWidth >= 0 &&
    shape.borderColour !== undefined &&
    shape.borderStyle !== 'solid' &&
    shape.borderStyle !== 'flow';

  // Radii shrink with the inset so they stay concentric with the stroked outline.
  // `mapNonZero` leaves exact zeros alone, keeping square corners square.
  const cornerRadii = mapNonZero(shape.cornerRadii, radius =>
    Math.max(0, viewport.worldToViewDistance(radius - inset))
  );

  // Nothing to fill and the border is being drawn as paths, so this command would be
  // empty.
  if (fill || !isPatternedBorder) {
    emit({
      type: shape.type,
      ...bounds,
      stroke: isPatternedBorder || !style ? undefined : style.stroke,
      fill,
      cornerRadii,
    });
  }

  if (isPatternedBorder && style && style.stroke) {
    const strokeColour = {
      type: 'solid',
      colour: style.stroke.colour,
      opacity: style.stroke.opacity,
    };
    buildRoundedRectPath(
      bounds,
      ({ segments, isClosed, dashing }) => {
        emit({
          type: PATH_PRIMITIVE,
          stroke: { width: borderWidth, ...strokeColour },
          dashing,
          segments,
          isClosed,
        });
      },
      borderWidth,
      cornerRadii
    );
  }
}

/**
 * Converts an image into a draw command.
 *
 * `imageInflate` grows the bounds slightly to hide the seam where adjacent images
 * meet, capped at one pixel — beyond that the overlap becomes visible as a doubled
 * edge rather than hiding a gap.
 *
 * A shadow is drawn as a solid rectangle, since the image's own transparency is not
 * available to the shadow pass.
 */
export function renderImage(
  shape,
  viewport,
  isShadow,
  backgroundOpacity,
  glyphOpacity,
  emit,
  options
) {
  const bounds = rectBounds(shape, viewport, 0, options);
  if (!bounds) return;

  if (shape.imageInflate) {
    const inflate = viewport.w(shape.imageInflate);
    const amount = Math.min(inflate / 2, MAX_IMAGE_INFLATE);
    bounds.x1 -= amount;
    bounds.y1 -= amount;
    bounds.x2 += amount;
    bounds.y2 += amount;
  }

  if (isShadow) {
    if (!shape.shadowColour) return;
    emit({
      type: PrimitiveType.rectangle,
      ...bounds,
      stroke: undefined,
      fill: { type: 'solid', ...toColorAndOpacity(shape.shadowColour) },
    });
    return;
  }

  const combined = combinedOpacity(shape.itemPrimitives, backgroundOpacity, glyphOpacity);
  emit({
    type: shape.type,
    ...bounds,
    src: { type: 'url', url: shape.url },
    specifier: shape.specifier,
    alpha: combined === null ? 1 : combined,
  });
}

/**
 * Converts a straight line into a draw command.
 *
 * A two-colour line is simple compared with the arc and Bezier cases: the gradient
 * runs straight along the line, so `transition` only has to position the two stops
 * symmetrically about the midpoint.
 */
export function renderLine(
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
  transformSegmentByAnchor(
    lineScratch,
    shape.x1,
    shape.y1,
    shape.x2,
    shape.y2,
    shape.itemPrimitives,
    shape.anchorIndex
  );

  const startX = viewport.x(lineScratch[0]);
  const startY = viewport.y(lineScratch[1]);
  const endX = viewport.x(lineScratch[2]);
  const endY = viewport.y(lineScratch[3]);

  let strokeWidth = isShadow ? viewport.sw(shape.width) : viewport.w(shape.width);
  if (!skipAdaptive) {
    const floor =
      options.zoom && options.zoom.adaptiveStyling ? detailForScale(viewport.getZoomScale()) : 1;
    strokeWidth = Math.max(floor, strokeWidth);
  }

  if (
    options._rendering &&
    options._rendering.canvasSkipItemsOutOfView &&
    isOutsideViewport(startX, startY, endX, endY, strokeWidth, viewport)
  ) {
    return;
  }

  const start = { x: startX, y: startY };
  const end = { x: endX, y: endY };

  let strokeStyle;
  let dashing;

  if (isShadow) {
    // PRESERVED DEFECT (GAPS.md §5): the guard tests only `shadowColour`, but the
    // colour used is `colour && shadowColour`. For a line with no colour of its own
    // that is `undefined`, and the command is emitted anyway with a colour of
    // `rgb(undefined,undefined,undefined)`. `renderArc` and `renderBezier` both guard
    // on the combination and return early.
    if (!shape.shadowColour) return;
    strokeStyle = { type: 'solid', ...toColorAndOpacity(shape.colour && shape.shadowColour) };
  } else {
    const combined = combinedOpacity(shape.itemPrimitives, backgroundOpacity, glyphOpacity);
    const opacity = combined === null ? 1 : combined;

    if (shape.colour2) {
      const transition = options.linkStyle.transition;
      strokeStyle = {
        type: 'gradient',
        direction: { start, end },
        stops: [
          { ...toColorAndOpacity(shape.colour, opacity), offset: (1 - transition) / 2 },
          { ...toColorAndOpacity(shape.colour2, opacity), offset: (1 + transition) / 2 },
        ],
      };
    } else {
      strokeStyle = { type: 'solid', ...toColorAndOpacity(shape.colour, opacity) };
    }

    const length = Math.sqrt(
      (endX - startX) * (endX - startX) + (endY - startY) * (endY - startY)
    );
    dashing = resolveStrokePattern(
      shape.lineStyle,
      shape.flowVelocity,
      1,
      zoomScale,
      timeMs,
      length,
      strokeWidth
    );
  }

  emit({ type: shape.type, start, end, strokeWidth, strokeStyle, offset: 0, dashing });
}

/**
 * Converts a caller-supplied custom shape into a draw command.
 *
 * The geometry comes straight from `shape.custom` and is not interpreted here — only
 * the stroke and fill are resolved. Line width is floored at one pixel so a custom
 * shape cannot become invisible under zoom.
 */
export function renderCustomShape(
  shape,
  viewport,
  isShadow,
  backgroundOpacity,
  glyphOpacity,
  emit
) {
  let stroke;
  let fill;

  if (isShadow) {
    if (!shape.shadowColour) return;
    // Same shape as `renderLine`'s shadow path, and the same defect: an uncoloured
    // line or fill yields `undefined` here rather than being skipped.
    stroke = {
      ...toColorAndOpacity(shape.lineColour && shape.shadowColour),
      width: Math.max(1, viewport.sw(shape.lineWidth)),
    };
    fill = shape.fillColour
      ? toColorAndOpacity(shape.fillColour && shape.shadowColour)
      : undefined;
  } else {
    const combined = combinedOpacity(shape.itemPrimitives, backgroundOpacity, glyphOpacity);
    const opacity = combined === null ? 1 : combined;
    stroke = {
      ...toColorAndOpacity(shape.lineColour, opacity),
      width: Math.max(1, viewport.w(shape.lineWidth)),
    };
    // PRESERVED (GAPS.md §5): the fill ignores `opacity` here, unlike the stroke
    // beside it and unlike every other renderer. Consistent within the function, so
    // left as found.
    fill = shape.fillColour ? toColorAndOpacity(shape.fillColour) : undefined;
  }

  emit({ type: shape.type, ...shape.custom, stroke, fill });
}
