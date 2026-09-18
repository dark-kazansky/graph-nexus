/**
 * The canvas render entry point: wires the draw loop to a pair of 2D contexts.
 *
 * Two contexts are used. Background layers accumulate into an offscreen one and are
 * composited onto the main context in a single `drawImage`, which is what makes a static
 * background cheap to keep across frames. `commitBackground` performs that composite and
 * then clears the offscreen canvas ready for the next accumulation.
 *
 * Refactored from the minified bundle:
 *   rh -> CANVAS_2D_HANDLERS   sh -> clearCanvas   ah -> compositeCanvas
 *   lh -> createOffscreenContext                   ch -> drawToCanvas
 */

import { AreaType, PrimitiveType } from '../core/constants.js';
import { drawLayers } from '../core/drawLoop.js';
import {
  drawCircle,
  drawImage,
  drawRect,
  drawText,
  drawTriangle,
  strokeArc,
  strokeBezier,
  strokeLine,
  strokePath,
} from './canvas2dBackend.js';

/** The `path` primitive, produced when a dashed border is decomposed into runs. */
const PATH_PRIMITIVE = 'path';

/** Command type -> the function that draws it on a 2D context. */
export const CANVAS_2D_HANDLERS = {
  [PrimitiveType.arc]: strokeArc,
  [PrimitiveType.circle]: drawCircle,
  [PrimitiveType.image]: drawImage,
  [PrimitiveType.line]: strokeLine,
  [PrimitiveType.rectangle]: drawRect,
  [PrimitiveType.text]: drawText,
  [PrimitiveType.triangle]: drawTriangle,
  [PrimitiveType.bezier]: strokeBezier,
  [PATH_PRIMITIVE]: strokePath,
};

/**
 * Clears a context completely, whatever transform is in force.
 *
 * The transform is reset first because `clearRect` is transformed like any other drawing
 * operation — under a pan or zoom, clearing "the whole canvas" in user space would miss
 * part of it. Saved and restored so the caller's transform survives.
 */
export function clearCanvas(context) {
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  context.restore();
}

/** Composites one canvas onto a context at the given alpha, then restores full alpha. */
export function compositeCanvas(context, sourceCanvas, alpha) {
  context.globalAlpha = alpha;
  context.drawImage(sourceCanvas, 0, 0, sourceCanvas.width, sourceCanvas.height);
  context.globalAlpha = 1;
}

/** A detached 2D context of the given size, for offscreen accumulation. */
export function createOffscreenContext(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d');
}

/**
 * Renders a primitive source onto a 2D context.
 *
 * `customHandlers` lets a caller intercept specific command types — used by the hit-test
 * and export paths, which want to observe commands rather than paint them. A custom
 * handler for a type replaces the built-in one entirely.
 *
 * CORRUPTION FIXED (GAPS.md §2). The overview hook read
 * `overview: a ? () => { r(e, []) } : undefined`, where `r` is the `isShadow` boolean —
 * so taking an overview snapshot threw `r is not a function`. The `X(t, [])` signature is
 * the same one that disabled `graphvizs.create`.
 *
 * The intended callee is pinned by the guard: you only write `a ? () => {…} : undefined`
 * when `a` is the thing being called, and `a` is otherwise unused in the function. The
 * surviving argument `e` is the main context, which is what a snapshot needs. Hence
 * `captureOverview(mainContext)`.
 *
 * @param {object} source primitives, grouped into layers
 * @param {CanvasRenderingContext2D} mainContext
 * @param {CanvasRenderingContext2D|undefined} backgroundContext offscreen accumulator
 * @param {Function|undefined} captureOverview called with the main context at the
 *   overview layer boundary
 * @param {{createImageLookup: Function}|undefined} imageStore
 * @param {Object<string, Function>|undefined} customHandlers
 */
export function drawToCanvas(
  source,
  mainContext,
  backgroundContext,
  viewport,
  options,
  isShadow,
  overviewOnly,
  captureOverview,
  isExport,
  backgroundOpacity,
  glyphOpacity,
  viewSpacePass,
  imageStore,
  customHandlers
) {
  // Built once per render: resolving image URLs is cached for the whole pass.
  const imageLookup = imageStore ? imageStore.createImageLookup() : undefined;

  /** The context currently being drawn into — main or the background accumulator. */
  let target = mainContext;

  function drawPrimitive(command) {
    const type = command.type;
    if (customHandlers && customHandlers[type]) {
      customHandlers[type](target, command);
      return;
    }
    const handler = CANVAS_2D_HANDLERS[type];
    if (handler) handler(target, command, imageLookup);
  }

  function commitBackground() {
    // Nothing to do when there is no separate background canvas.
    if (mainContext === backgroundContext || !(backgroundContext && backgroundContext.canvas)) {
      return;
    }
    compositeCanvas(mainContext, backgroundContext.canvas, backgroundOpacity);
    // Cleared so the next run of background layers starts from empty rather than
    // compositing what has already been committed a second time.
    clearCanvas(backgroundContext);
  }

  function drawToForeground() {
    target = mainContext;
  }

  function drawToBackground() {
    if (backgroundContext) target = backgroundContext;
  }

  const canvasApi = {
    overview: captureOverview ? () => captureOverview(mainContext) : undefined,
    commitBackground,
    drawToForeground,
    drawToBackground,
    drawPrimitive,
  };

  // Start from a clean accumulator; the main context is cleared by the caller, which may
  // want to keep the previous frame for an incremental draw.
  if (backgroundContext) clearCanvas(backgroundContext);

  drawLayers(
    source,
    viewport,
    options,
    isShadow,
    overviewOnly,
    backgroundOpacity,
    glyphOpacity,
    isExport,
    viewSpacePass,
    canvasApi
  );
}
