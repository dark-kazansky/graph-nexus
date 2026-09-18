/**
 * Straight and cubic-Bezier link emission.
 *
 * Artifact provenance (18015-18221):
 *   `aw` -> `emitStraightLink`   `cw` -> `emitBezierLink`
 *   `uw` -> `buildBezierControlPoints`
 *   `mw` -> `placeBezierAnchors`   `KA` -> `LABEL_FRACTIONS`
 *   `iw`/`lw` -> `ID_SUFFIX_SEPARATOR` (two more copies of the sub-id separator; `constants.js`
 *                                     already holds it, so both fold into the one export)
 */

import { ARROW_AXIS_RATIO, arrowLength, emitArrowhead } from '../render/arrowheads.js';
import {
  evaluateAcrossSplit, evaluateCubic, evaluateCubicDerivative,
  remapThroughMidpoint, splitCubic,
} from '../geometry/bezierMath.js';
import { ID_SUFFIX_SEPARATOR, LinkShape } from '../core/constants.js';
import { clipBezierToNodes } from './bezierLinkGeometry.js';
import {
  backOffForArrowhead, joinPointUnusable, nodeDrawsBorderOrFill,
  tightModeInset, trimLinkEnds, uprightTextAngle,
} from './linkEndpoints.js';
import { emitHiddenLink } from './linkPrimitives.js';
import { isOpenCombo } from '../layout-core/nodeShape.js';
import { DEFAULT_OPEN_COMBO_STYLE } from '../core/constants.js';

/**
 * Where each label position sits along a link, as a fraction of its length.
 *
 * Artifact `KA` at line 17925. `t` is the main label at the midpoint; `t1` and `t2` are the end
 * labels, and they are *not* at 0 and 1 — they are pulled 15% in from each end so they clear the
 * node they belong to and any arrowhead. Exported because the arc emitter shares the same table.
 */
export const LABEL_FRACTIONS = Object.freeze({ t: 0.5, t1: 0.15, t2: 0.85 });
const TIGHT_NODE_OFFSET_FACTOR = 0.25;

function visitLabelPositions(labelItem, visitor) {
  Object.keys(labelItem.pos).forEach((key) => visitor(labelItem.pos[key], key));
}

export function buildBezierControlPoints(startX, startY, endX, endY, orientation, offset) {
  const dx = endX - startX;
  const dy = endY - startY;
  const horizontal = 'horizontal' === orientation
    ? Math.min(0.5 + (45 / Math.abs(dx)) * Math.min(Math.abs(dy) / 80, 1), 1) * dx
    : 0;
  const vertical = 'vertical' === orientation
    ? Math.min(0.5 + (45 / Math.abs(dy)) * Math.min(Math.abs(dx) / 80, 1), 1) * dy
    : 0;
  let xs = [startX, startX + horizontal, endX - horizontal, endX];
  let ys = [startY, startY + vertical, endY - vertical, endY];

  if (0 !== offset) {
    xs = splitCubic(xs, 0.5);
    ys = splitCubic(ys, 0.5);
    const normalX = ys[4] - ys[2];
    const normalY = xs[2] - xs[4];
    const normalLength = Math.sqrt(normalX * normalX + normalY * normalY);
    const unitX = normalX / normalLength;
    const unitY = normalY / normalLength;
    const displacement = 0.45 * offset;
    for (let index = 2; index <= 4; index++) {
      xs[index] += unitX * displacement;
      ys[index] += unitY * displacement;
    }
  }
  return { xs, ys };
}

export function placeBezierAnchors(
  emitter, id, xs, ys, endParameter, midpoint, labelItem, options,
) {
  let anchorIndex = 0;
  visitLabelPositions(labelItem, (position, key) => {
    if ('t' === key || labelItem.present[key]) {
      const parameter = remapThroughMidpoint(endParameter, midpoint, LABEL_FRACTIONS[key]);
      position.lx = evaluateAcrossSplit(evaluateCubic, xs, parameter);
      position.ly = evaluateAcrossSplit(evaluateCubic, ys, parameter);
      let angle = 0;

      if (options.labelAlongLink) {
        const dx = evaluateAcrossSplit(evaluateCubicDerivative, xs, parameter);
        const dy = evaluateAcrossSplit(evaluateCubicDerivative, ys, parameter);
        angle = Math.atan2(dy, dx);
        if (0 !== angle) angle = uprightTextAngle(+angle.toFixed(14));
      } else if (options.glyphsAlongLink) {
        const dx = evaluateAcrossSplit(evaluateCubicDerivative, xs, parameter);
        const dy = evaluateAcrossSplit(evaluateCubicDerivative, ys, parameter);
        const length = Math.sqrt(dx * dx + dy * dy);
        position.tdx = dx / length;
        position.tdy = dy / length;
        position.tangent = Math.atan2(dy, dx);
        position.R = 0;
      }
      emitter.setAnchorPosition(id, position.lx, position.ly, angle, anchorIndex);
    }
    // Slots follow property enumeration, including positions not currently present.
    anchorIndex++;
  });
}

/**
 * Emits a straight link: one line primitive, up to two arrowheads, and the label anchors.
 *
 * Returns `false` when the geometry was rejected and a hidden placeholder was emitted instead, so
 * the caller knows the link is not on screen without re-deriving why.
 *
 * ### The ninth parameter is accepted and ignored
 * `offset` is the arc offset. This function has no use for it — a straight link is not offset —
 * but it sits in position 9 because all three link emitters (`emitStraightLink`,
 * `emitBezierLink`, `emitArcLink`) are called through the *same* positional shape, chosen by a
 * conditional at the call site:
 *
 *     (isBezier ? emitBezierLink : style.off || source === target ? emitArcLink : emitStraightLink)(...)
 *
 * Dropping it here would silently shift `colour` into the offset slot for every straight link.
 * `emitArcLink` also calls this function directly, passing a literal `0`, when its computed radius
 * overflows and it degrades to a straight line. So the slot is load-bearing even though the body
 * never reads it, and it is kept rather than tidied away.
 *
 * ### `clippingWidth` versus `width`
 * `clippingWidth` (defaulting to `width`) is the thickness used for **trimming and tight-mode
 * insets**; `width` is what gets drawn and what sizes the arrowheads. Halo passes exploit the
 * split: a halo is drawn much wider than the link it surrounds but must be clipped as though it
 * were the link, or it would start inside the node.
 *
 * ### A masked binding, transcribed as found
 * The open-combo branches read `DEFAULT_OPEN_COMBO_STYLE.bw` for a combo that does not override
 * its border width. In the artifact that expression is `P.bw`, and inside this function `P` is a
 * **local** holding the arrowhead axis length — a number — so `P.bw` is `undefined` and the
 * fallback silently yields `0` rather than the default border width of 1. See `GAPS.md`: the same
 * shadowing occurs in the arc emitter, while `tightModeInset` (which has no such local) reads the
 * real constant. Reproducing the shadow would mean writing code that is wrong on purpose; the
 * constant is used here and the one-pixel difference is recorded instead.
 */
export function emitStraightLink(
  emitter, id, sourceNode, targetNode, hasSourceArrow, hasTargetArrow,
  minSourceTrim, minTargetTrim, offset, colour, colour2, width, scale, lineStyle,
  selectedState, flow, labelItem, viewOptions, options,
  emitArrows = true, clippingWidth = width,
) {
  const clipped = trimLinkEnds(
    sourceNode._sx, sourceNode._sy, targetNode._sx, targetNode._sy,
    clippingWidth, scale, sourceNode, targetNode,
    hasSourceArrow, hasTargetArrow, minSourceTrim, minTargetTrim, viewOptions, options,
  );
  if (clipped.skip) {
    emitHiddenLink(
      emitter, id, hasSourceArrow, hasTargetArrow, sourceNode, targetNode,
      colour, colour2, width, 'straight', lineStyle, 0, flow, labelItem,
    );
    return false;
  }

  let startX = clipped.cx1;
  let startY = clipped.cy1;
  let endX = clipped.cx2;
  let endY = clipped.cy2;
  const dx = endX - startX;
  const dy = endY - startY;
  let sourceAngle = 0;
  let targetAngle = 0;
  let sourceTipX = 0;
  let sourceTipY = 0;
  let targetTipX = 0;
  let targetTipY = 0;
  let arrowAxisLength = 0;
  if (hasSourceArrow || hasTargetArrow) {
    arrowAxisLength = ARROW_AXIS_RATIO * arrowLength(width, scale, viewOptions.unzoom, options.arrows);
  }

  let directionX = 0;
  let directionY = 0;
  let tightOffset = 0;
  let sourcePaints = false;
  let targetPaints = false;
  let sourceOpen = false;
  let targetOpen = false;
  if (options.tight) {
    if (!hasSourceArrow) {
      sourcePaints = nodeDrawsBorderOrFill(sourceNode, selectedState, options);
      sourceOpen = isOpenCombo(sourceNode);
    }
    if (!hasTargetArrow) {
      targetPaints = nodeDrawsBorderOrFill(targetNode, selectedState, options);
      targetOpen = isOpenCombo(targetNode);
    }
    if (sourcePaints || targetPaints || sourceOpen || targetOpen) {
      const length = Math.sqrt(Math.max(0.001, dx * dx + dy * dy));
      directionX = dx / length;
      directionY = dy / length;
      tightOffset = TIGHT_NODE_OFFSET_FACTOR * clippingWidth;
    }
  }

  if (hasSourceArrow) {
    sourceAngle = Math.atan2(dy, dx);
    sourceTipX = startX;
    sourceTipY = startY;
    ({ x: startX, y: startY } = backOffForArrowhead(
      startX, startY, endX, endY, arrowAxisLength, width,
    ));
  } else if (options.tight && sourcePaints) {
    startX -= tightOffset * directionX;
    startY -= tightOffset * directionY;
  } else if (options.tight && sourceOpen) {
    const borderWidth = (sourceNode.oc
      && (undefined === sourceNode.oc.bw ? DEFAULT_OPEN_COMBO_STYLE.bw : sourceNode.oc.bw)) || 0;
    startX -= directionX * borderWidth;
    startY -= directionY * borderWidth;
  }

  if (hasTargetArrow) {
    targetAngle = Math.atan2(dy, dx);
    targetTipX = endX;
    targetTipY = endY;
    ({ x: endX, y: endY } = backOffForArrowhead(
      endX, endY, startX, startY, arrowAxisLength, width,
    ));
  } else if (options.tight && targetPaints) {
    endX += tightOffset * directionX;
    endY += tightOffset * directionY;
  } else if (options.tight && targetOpen) {
    const borderWidth = (targetNode.oc
      && (undefined === targetNode.oc.bw ? DEFAULT_OPEN_COMBO_STYLE.bw : targetNode.oc.bw)) || 0;
    endX += directionX * borderWidth;
    endY += directionY * borderWidth;
  }

  emitter.line(startX, startY, endX, endY, colour, colour2, width, id, lineStyle, flow);
  if (emitArrows && hasSourceArrow) {
    emitArrowhead(
      emitter, sourceTipX, sourceTipY, width, scale, sourceAngle + Math.PI, colour,
      `${id + ID_SUFFIX_SEPARATOR}a1`, LinkShape.Line, viewOptions.unzoom, options,
    );
  }
  if (emitArrows && hasTargetArrow) {
    emitArrowhead(
      emitter, targetTipX, targetTipY, width, scale, targetAngle, colour2 || colour,
      `${id + ID_SUFFIX_SEPARATOR}a2`, LinkShape.Line, viewOptions.unzoom, options,
    );
  }

  if (labelItem) {
    let anchorIndex = 0;
    let labelAngle = 0;
    if (options.labelAlongLink) {
      labelAngle = uprightTextAngle(+Math.atan2(
        targetNode.y - sourceNode.y, targetNode.x - sourceNode.x,
      ).toFixed(14));
    }
    visitLabelPositions(labelItem, (position, key) => {
      if ('t' === key || labelItem.present[key]) {
        const fraction = LABEL_FRACTIONS[key];
        position.lx = startX + fraction * (endX - startX);
        position.ly = startY + fraction * (endY - startY);
        if (options.glyphsAlongLink) {
          let glyphDx = targetNode._sx - sourceNode._sx;
          let glyphDy = targetNode._sy - sourceNode._sy;
          if (0 === glyphDx && 0 === glyphDy) {
            glyphDx = 1;
            glyphDy = -1;
          }
          const length = Math.max(0.0001, Math.sqrt(glyphDx * glyphDx + glyphDy * glyphDy));
          position.tdx = glyphDx / length;
          position.tdy = glyphDy / length;
          position.tangent = Math.atan2(glyphDy, glyphDx);
          position.R = 0;
        }
        emitter.setAnchorPosition(id, position.lx, position.ly, labelAngle, anchorIndex);
      }
      anchorIndex++;
    });
  }
  return true;
}

export function emitBezierLink(
  emitter, id, sourceNode, targetNode, hasSourceArrow, hasTargetArrow,
  sourceProjectionFraction, targetProjectionFraction, offset,
  colour, colour2, width, scale, lineStyle, selectedState, flow,
  labelItem, viewOptions, options, emitArrows = true, clippingWidth = width, orientation,
) {
  const startX = sourceNode._sx;
  const startY = sourceNode._sy;
  const endX = targetNode._sx;
  const endY = targetNode._sy;
  const centreDistance = Math.sqrt(
    (targetNode.x - sourceNode.x) ** 2 + (targetNode.y - sourceNode.y) ** 2,
  );
  const nodeRadius = clippingWidth + 1;
  const scaledOffset = +(offset || 0) * scale;

  if (trimLinkEnds(
    startX, startY, endX, endY, clippingWidth, scale, sourceNode, targetNode,
    false, false, 0, 0, viewOptions, options,
  ).skip || sourceProjectionFraction + targetProjectionFraction > 1) {
    emitHiddenLink(
      emitter, id, hasSourceArrow, hasTargetArrow, sourceNode, targetNode,
      colour, colour2, width, 'bezier', lineStyle, scaledOffset, flow, labelItem,
    );
    return false;
  }

  const { xs, ys } = buildBezierControlPoints(
    startX, startY, endX, endY, orientation, scaledOffset,
  );
  const dirX = sourceProjectionFraction || targetProjectionFraction
    ? (targetNode.x - sourceNode.x) / centreDistance : 0;
  const dirY = sourceProjectionFraction || targetProjectionFraction
    ? (targetNode.y - sourceNode.y) / centreDistance : 0;
  const sourceProjection = Math.max(sourceProjectionFraction * centreDistance - 0.5 * nodeRadius, 0);
  const targetProjection = Math.max(targetProjectionFraction * centreDistance - 0.5 * nodeRadius, 0);

  if (7 === xs.length) {
    if (joinPointUnusable(
      xs[3], ys[3], sourceNode, nodeRadius, sourceProjection, dirX, dirY,
    )) {
      xs.splice(0, 3);
      ys.splice(0, 3);
    } else if (joinPointUnusable(
      xs[3], ys[3], targetNode, nodeRadius, targetProjection, -dirX, -dirY,
    )) {
      xs.splice(4, 3);
      ys.splice(4, 3);
    }
  }

  const arrowSlots = [];
  const clipped = clipBezierToNodes(
    xs, ys, sourceNode, targetNode, hasSourceArrow, hasTargetArrow,
    emitArrows ? ARROW_AXIS_RATIO * arrowLength(width, scale, viewOptions.unzoom, options.arrows) : 0,
    sourceProjection, targetProjection, dirX, dirY, centreDistance, nodeRadius,
    tightModeInset(options, sourceNode, hasSourceArrow, selectedState, nodeRadius),
    tightModeInset(options, targetNode, hasTargetArrow, selectedState, nodeRadius),
    arrowSlots,
  );
  if (!clipped) {
    emitHiddenLink(
      emitter, id, hasSourceArrow, hasTargetArrow, sourceNode, targetNode,
      colour, colour2, width, 'bezier', lineStyle, scaledOffset, flow, labelItem,
    );
    return false;
  }

  const curve = {
    xs, ys, midpoint: clipped.midpoint, joinFraction: clipped.joinFraction,
  };
  emitter.bezier(curve, colour, colour2, width, id, lineStyle, flow);
  if (arrowSlots[0]) {
    emitArrowhead(
      emitter, arrowSlots[0].x, arrowSlots[0].y, width, scale, arrowSlots[0].angle,
      colour, `${id + ID_SUFFIX_SEPARATOR}a1`, LinkShape.Bezier, viewOptions.unzoom, options,
    );
  }
  if (arrowSlots[1]) {
    emitArrowhead(
      emitter, arrowSlots[1].x, arrowSlots[1].y, width, scale, arrowSlots[1].angle,
      colour2 || colour, `${id + ID_SUFFIX_SEPARATOR}a2`, LinkShape.Bezier,
      viewOptions.unzoom, options,
    );
  }
  if (labelItem) {
    placeBezierAnchors(
      emitter, id, xs, ys, 4 === xs.length ? 1 : 2,
      clipped.midpoint, labelItem, options,
    );
  }
  return true;
}
