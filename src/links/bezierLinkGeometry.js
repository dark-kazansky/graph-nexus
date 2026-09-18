/**
 * Bezier link endpoint clipping and control-point trimming.
 *
 * Artifact provenance (18222-18357):
 *   `bw` -> `clipFractionWithProjectionLimit`
 *   `xw` -> `findBezierEndpoint`
 *   `vw` -> `measureBezierMidpoint`
 *   `Aw` -> `trimBezierControlPoints`
 *   `ww` -> `clipBezierToNodes`
 */

import {
  COARSE_QUADRATURE, FINE_QUADRATURE, FINE_SAMPLE_COUNT, splitCubic,
} from '../core/bezierMath.js';
import { endpointClipFractionShrunk } from '../core/linkClipping.js';
import {
  clipShapeBounds, collapseDegenerateHalf, isTooShortForDecoration,
} from './linkGeometry.js';

export function clipFractionWithProjectionLimit(
  boundingRadius, shapes, minProjection, dirX, dirY,
  localX, localY, deltaX, deltaY, segmentLength, sin, cos, node, shrink,
) {
  const fraction = endpointClipFractionShrunk(
    segmentLength, -sin, cos, boundingRadius, shapes,
    node.x + localX, node.y + localY, localX, localY, shrink,
  );
  if (fraction > 1 || 0 === minProjection) return fraction;
  const localProjection = localX * dirX + localY * dirY;
  const segmentProjection = deltaX * dirX + deltaY * dirY;
  return Math.max(fraction, (minProjection - localProjection) / segmentProjection);
}

export function findBezierEndpoint(
  xs, ys, node, nodeRadius, quadrature, arrowRadius,
  minProjection, dirX, dirY, shrink, arrowSlots, cumulativeLengths,
) {
  const bounds = clipShapeBounds(node);
  let deltaX;
  let deltaY;
  let segmentLength;
  let sin;
  let cos;
  let fraction;
  let endpoint;
  let arrowCircle;
  let arrow;
  let findingNodeExit = true;
  let localX = xs[0] - node.x;
  // Forced repair of artifact corruption: `"arrange" - n.y`.
  let localY = ys[0] - node.y;

  const outsideDetailedShapes = () => fraction > 1 || clipFractionWithProjectionLimit(
    0, [bounds], minProjection, dirX, dirY,
    localX, localY, deltaX, deltaY, segmentLength, sin, cos, node, 0,
  ) > 1;
  const outsideRadius = () => fraction > 1;
  const isOutsideNode = node._cl && node._cl.length > 0
    ? outsideDetailedShapes
    : outsideRadius;

  let sample = 0;
  for (; sample < FINE_SAMPLE_COUNT && (findingNodeExit || arrowCircle); sample++) {
    deltaX = quadrature.segmentDelta(sample, xs);
    deltaY = quadrature.segmentDelta(sample, ys);
    segmentLength = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
    sin = deltaY / segmentLength;
    cos = deltaX / segmentLength;

    if (findingNodeExit) {
      fraction = clipFractionWithProjectionLimit(
        node._c, node._cl, minProjection, dirX, dirY,
        localX, localY, deltaX, deltaY, segmentLength, sin, cos, node, shrink,
      );
      if (fraction < 0 && !endpoint && !arrowCircle) fraction = 0;
      if (fraction >= 0 && fraction <= 1) {
        if (arrowRadius > 0) {
          endpoint = undefined;
          arrow = undefined;
          arrowCircle = {
            cx: localX + fraction * deltaX,
            cy: localY + fraction * deltaY,
            r: Math.max(arrowRadius - nodeRadius, (2 * arrowRadius) / 3),
          };
        } else {
          endpoint = {
            x: node.x + localX + fraction * deltaX,
            y: node.y + localY + fraction * deltaY,
            t: (sample + fraction) / quadrature.num,
          };
        }
        if (!isOutsideNode()) findingNodeExit = false;
      }
    }

    if (arrowCircle) {
      fraction = clipFractionWithProjectionLimit(
        0, [arrowCircle], minProjection, dirX, dirY,
        localX, localY, deltaX, deltaY, segmentLength, sin, cos, node, 0,
      );
      if (fraction >= 0 && fraction <= 1) {
        const tipX = node.x + arrowCircle.cx;
        const tipY = node.y + arrowCircle.cy;
        endpoint = {
          x: node.x + localX + fraction * deltaX,
          y: node.y + localY + fraction * deltaY,
          t: (sample + fraction) / quadrature.num,
        };
        arrow = {
          x: tipX,
          y: tipY,
          angle: Math.atan2(tipY - endpoint.y, tipX - endpoint.x),
        };
        arrowCircle = undefined;
      }
    }

    cumulativeLengths[sample + 1] = cumulativeLengths[sample] + segmentLength;
    localX += deltaX;
    localY += deltaY;
  }

  // One slot is always appended, even when no arrow was resolved.
  arrowSlots.push(arrow);
  return endpoint;
}

export function measureBezierMidpoint(
  xs, ys, quadrature, targetLengths, sourceLengths, targetT, sourceT,
) {
  const missingTargetSamples = FINE_SAMPLE_COUNT + 1 - sourceLengths.length;
  let sample = targetLengths.length - 1;
  for (; sample < missingTargetSamples; sample++) {
    const dx = quadrature.segmentDelta(sample, xs);
    const dy = quadrature.segmentDelta(sample, ys);
    targetLengths.push(targetLengths[sample] + Math.sqrt(dx * dx + dy * dy));
  }

  let sourceIndex = sourceLengths.length - 1;
  const totalLength = targetLengths[sample] + sourceLengths[sourceIndex--];
  for (; sourceIndex >= 0; sourceIndex--) {
    targetLengths.push(totalLength - sourceLengths[sourceIndex]);
  }

  const targetIndex = (targetT * quadrature.num) | 0;
  const targetRemainder = targetT * quadrature.num - targetIndex;
  const targetLength = targetLengths[targetIndex]
    + targetRemainder * (targetLengths[targetIndex + 1] - targetLengths[targetIndex]);
  const sourceIndexFromTarget = (FINE_SAMPLE_COUNT - sourceT * quadrature.num) | 0;
  const sourceRemainder = FINE_SAMPLE_COUNT - sourceT * quadrature.num - sourceIndexFromTarget;
  const sourceLength = sourceIndexFromTarget < FINE_SAMPLE_COUNT
    ? targetLengths[sourceIndexFromTarget]
      + sourceRemainder * (targetLengths[sourceIndexFromTarget + 1] - targetLengths[sourceIndexFromTarget])
    : targetLengths[FINE_SAMPLE_COUNT];
  const halfLength = 0.5 * (sourceLength - targetLength) + targetLength;

  sample = 0.5 * FINE_SAMPLE_COUNT;
  while (targetLengths[sample] > halfLength) sample--;
  while (targetLengths[sample] < halfLength) sample++;
  const interpolation = (targetLengths[sample] - halfLength)
    / (targetLengths[sample] - targetLengths[sample - 1]);
  const joinFraction = targetIndex <= quadrature.num && sourceIndexFromTarget > quadrature.num
    ? (targetLengths[quadrature.num] - targetLength) / (sourceLength - targetLength)
    : 0;
  return { midpoint: (sample - interpolation) / quadrature.num, joinFraction };
}

export function trimBezierControlPoints(xs, ys, targetT, sourceT, midpoint) {
  let end = 4 === xs.length ? 1 : 2;
  let mappedMidpoint = midpoint;
  let target = targetT;
  let source = sourceT;

  if (target > 1) {
    xs.splice(0, 3);
    ys.splice(0, 3);
    end = 1;
    target -= 1;
    mappedMidpoint -= 1;
  }

  let splitXs = splitCubic(xs, target);
  let splitYs = splitCubic(ys, target);
  for (let index = 0; index < 4; index++) {
    xs[index] = splitXs[index + 3];
    ys[index] = splitYs[index + 3];
  }
  xs.reverse();
  ys.reverse();
  mappedMidpoint = end - mappedMidpoint;

  if (1 === end) {
    source /= 1 - target;
    mappedMidpoint /= 1 - target;
  } else if (mappedMidpoint > 1) {
    mappedMidpoint = 1 + (mappedMidpoint - 1) / (1 - target);
  }

  if (source > 1) {
    xs.splice(0, 3);
    ys.splice(0, 3);
    end = 1;
    mappedMidpoint -= 1;
    source = (source - 1) / (1 - target);
  }

  splitXs = splitCubic(xs, source);
  splitYs = splitCubic(ys, source);
  for (let index = 0; index < 4; index++) {
    xs[index] = splitXs[index + 3];
    ys[index] = splitYs[index + 3];
  }
  if (mappedMidpoint < 1) mappedMidpoint = (mappedMidpoint - source) / (1 - source);

  if (2 === end) {
    const removedHalf = collapseDegenerateHalf(xs, ys);
    if (removedHalf) {
      mappedMidpoint = 1 === removedHalf
        ? Math.max(0, mappedMidpoint - 1)
        : Math.min(1, mappedMidpoint);
    }
  }
  return mappedMidpoint;
}

export function clipBezierToNodes(
  xs, ys, sourceNode, targetNode, hasSourceArrow, hasTargetArrow,
  arrowAxisLength, sourceProjection, targetProjection, dirX, dirY,
  centreDistance, nodeRadius, sourceInset, targetInset, arrowSlots,
) {
  const quadrature = 4 === xs.length ? FINE_QUADRATURE : COARSE_QUADRATURE;
  const targetArrowRadius = hasTargetArrow ? arrowAxisLength : 0;
  const sourceLengths = [0];
  const targetLengths = [0];
  const source = findBezierEndpoint(
    xs, ys, sourceNode, nodeRadius, quadrature,
    hasSourceArrow ? arrowAxisLength : 0,
    sourceProjection, dirX, dirY, sourceInset, arrowSlots, sourceLengths,
  );
  // Deliberately mutates both arrays. They remain target-first until trimming reverses them back.
  const target = source ? findBezierEndpoint(
    xs.reverse(), ys.reverse(), targetNode, nodeRadius, quadrature,
    targetArrowRadius, targetProjection, -dirX, -dirY, targetInset, arrowSlots, targetLengths,
  ) : undefined;

  if (!target || !source || target.t + source.t >= FINE_SAMPLE_COUNT / quadrature.num) return undefined;

  const { midpoint, joinFraction } = measureBezierMidpoint(
    xs, ys, quadrature, targetLengths, sourceLengths, target.t, source.t,
  );
  const trimmedMidpoint = trimBezierControlPoints(xs, ys, target.t, source.t, midpoint);
  const hasBothArrows = hasSourceArrow && hasTargetArrow;

  if (hasBothArrows
    || !isTooShortForDecoration(source.x, source.y, target.x, target.y, centreDistance, nodeRadius)) {
    if (hasSourceArrow || hasTargetArrow) {
      const sourceClearance = arrowSlots[0] || source;
      const targetClearance = arrowSlots[1] || target;
      const required = hasBothArrows ? 1.5 * arrowAxisLength : arrowAxisLength;
      const clearance = Math.sqrt(
        (targetClearance.x - sourceClearance.x) ** 2 + (targetClearance.y - sourceClearance.y) ** 2,
      );
      if (required > clearance) return undefined;
    }
    xs[0] = source.x;
    ys[0] = source.y;
    xs.splice(-1, 1, target.x);
    ys.splice(-1, 1, target.y);
    return { joinFraction: 1 - joinFraction, midpoint: trimmedMidpoint };
  }
  return undefined;
}
