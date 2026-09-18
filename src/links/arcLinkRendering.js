/**
 * Arc links, self links, and the halo pass shared by all three link shapes.
 *
 * Artifact provenance (18610-18616, 18617-18727, 18785-18801):
 *
 *   `nM` -> `emitArcArrowhead`   `iM` -> `emitArcLink`   `aM` -> `emitLinkHalos`
 *   `tM` -> the sub-id separator   `eM` -> `FULL_TURN`
 *
 * An arc link is a circular sweep between two nodes, bowed out by the link's `off` (offset)
 * property. Two nodes joined by several links use different offsets to fan them apart, and a **self
 * link** — source and target the same node — is the same code path with a synthesised chord.
 *
 * The offset is a *sagitta*: the perpendicular distance from the chord's midpoint to the arc at its
 * furthest. Radius follows from chord and sagitta by the intersecting-chords relation,
 * `R = (chord²/4 + s²) / 2|s|`, which is what makes `off` a directly meaningful visual quantity
 * rather than a curvature.
 *
 * Its **sign** carries the sweep direction, and that propagates everywhere: which endpoint is the
 * sweep's start, which way the arrowheads point, which side of the chord the centre falls on. That
 * is what `isClockwise` and its `±1` companion express throughout.
 */
import { arrowLength, ARROW_AXIS_RATIO, emitArrowhead } from '../core/arrowheads.js';
import {
  DEFAULT_OPEN_COMBO_STYLE, ID_SUFFIX_SEPARATOR, LinkShape, STYLE,
} from '../core/constants.js';
import { forEachValue } from '../chart/coreUtils.js';
import { LAYER } from '../core/layerStack.js';
import { arcEndpointsVisible, circleCircleAngles, trimArcAngleToNode } from './arcLinkGeometry.js';
import { nodeDrawsBorderOrFill, uprightTextAngle } from '../core/linkEndpoints.js';
import { emitHiddenLink } from '../core/linkPrimitives.js';
import { emitBezierLink, emitStraightLink, LABEL_FRACTIONS } from './linkRendering.js';
import { isOpenCombo } from '../core/nodeShape.js';
import { INTERNAL_HALO_KEYS } from '../core/styleProperties.js';

const FULL_TURN = 2 * Math.PI;
const QUARTER_TURN = Math.PI / 2;

/** Base sagitta of a self link, before the node's own self-link scale is applied. */
const SELF_LINK_OFFSET = STYLE.selfLinkOff;

/**
 * Where a self link's chord is aimed, in degrees, depending on the node's `_sl.w` flag.
 *
 * 180 sends it due left; 225 sends it up and to the left. A node whose self link would otherwise
 * collide with something to its left gets the diagonal instead, and `_sl.w` is how the layout says
 * so.
 */
const SELF_LINK_ANGLE_FLAT = 180;
const SELF_LINK_ANGLE_DIAGONAL = 225;

/**
 * Half-separation of a self link's two synthesised endpoints, in pixels.
 *
 * A self link has one node and therefore no chord. One is invented by placing two endpoints a
 * pixel apart, perpendicular to the aim direction — so the arc has something to span. One pixel is
 * as small as it can be while still giving `atan2` a stable direction.
 */
const SELF_LINK_HALF_CHORD = 0.5;

/**
 * Radius beyond which an arc is drawn as a straight line instead.
 *
 * A tiny offset on a long link gives an enormous radius, and a circle that large is
 * indistinguishable from its own chord — while the trigonometry on it loses most of its precision
 * and the arc visibly wobbles as the chart pans. Degrading to a line is both faster and more
 * accurate. The chart is told about it via `useSlowPathRendering` so the renderer can pick a code
 * path that tolerates the switch happening mid-animation.
 */
const MAX_ARC_RADIUS = 1e5;

/** Floor on the squared chord length, so a coincident pair still yields a direction. */
const MIN_CHORD_SQUARED = 0.001;

/** Fraction of the arrowhead's angular allowance actually consumed at an arrowheaded end. */
const ARROW_ANGLE_FRACTION = 0.9;

/**
 * Angular allowance applied at a *non*-arrowheaded end in tight mode, as a multiple of the
 * arrowhead allowance.
 *
 * Negative, so it moves the sweep **outward** rather than inward: without an arrowhead there is
 * nothing occupying the space at the node's edge, and tight routing wants the arc to reach a little
 * further in so it meets the outline rather than stopping short of it.
 */
const TIGHT_NON_ARROW_FRACTION = -0.25;

/** Line style used for halos. Halos are never dashed, whatever the link they surround does. */
const HALO_LINE_STYLE = 'solid';

/**
 * Emits an arc link's arrowhead, aimed along the arc rather than along the chord.
 *
 * The construction is neat and worth spelling out. Draw a circle of the arrowhead's own length
 * around the tip; where it crosses the link's circle is where the arrowhead's base must sit if the
 * head is to lie along the curve. `circleCircleAngles` returns the direction from the tip to each of
 * those two crossings, and the arrowhead points *away* from the base — hence the half turn.
 *
 * Which of the two crossings to use is the sweep direction: one is the base going forwards along the
 * arc, the other going backwards.
 *
 * When the two circles do not meet — the arrowhead is longer than the whole arc, or the radius is
 * degenerate — there is no valid direction, and rather than guess one this emits a **zero-sized
 * triangle marked hidden**. That keeps the arrowhead's primitive and its id in the list at a stable
 * index, which is what lets the renderer diff frames instead of rebuilding; dropping it would make
 * the arrowhead lose its identity every time a link shrank past this threshold.
 *
 * @param {object} emitter primitive emitter
 * @param {number} centreX arc circle's centre
 * @param {number} centreY arc circle's centre
 * @param {number} radius arc circle's radius
 * @param {number} tipX
 * @param {number} tipY
 * @param {boolean} isClockwise the sweep's direction
 * @param {number} width link width
 * @param {number} scale
 * @param {string} colour
 * @param {string} id arrowhead's own id
 * @param {number} unzoom
 * @param {object} options reads `arrows`
 */
export function emitArcArrowhead(
  emitter, centreX, centreY, radius, tipX, tipY, isClockwise,
  width, scale, colour, id, unzoom, options,
) {
  const baseAngles = circleCircleAngles(
    tipX, tipY, ARROW_AXIS_RATIO * arrowLength(width, scale, unzoom, options.arrows),
    centreX, centreY, radius,
  );
  if (2 === baseAngles.length) {
    emitArrowhead(
      emitter, tipX, tipY, width, scale,
      (isClockwise ? baseAngles[0] : baseAngles[1]) - Math.PI,
      colour, id, LinkShape.Arc, unzoom, options,
    );
  } else {
    emitter.triangle(
      0, 0, 0, 0, 0, 0, colour, -1, colour, true, id, -1, LinkShape.Arc, true,
    );
  }
}

/**
 * Emits an arc link — including every self link, whatever its configured shape.
 *
 * Returns `false` when the geometry was rejected and a hidden placeholder was emitted instead.
 *
 * ### Self links
 * With one node there is no chord, so one is manufactured: the node's `_sl` record supplies an
 * offset (`x`, `y`), a scale (`e`) and the aim flag (`w`), and two endpoints are placed a pixel
 * apart perpendicular to the aim. The sagitta is grown by `selfLinkOff * _sl.e`, and the chord's
 * midpoint pushed back along the aim by half that — so the loop hangs off the node rather than
 * being centred on it.
 *
 * ### Where the two bounds come from
 * Four things narrow the sweep, in this order, and each is a separate concern:
 *
 * 1. **`b1`/`b2`** — the link's own fractional bounds, from the data. These are the caller's
 *    request to draw only part of the arc and are applied as fractions of the *untrimmed* sweep.
 * 2. **Node outlines**, via `trimArcAngleToNode`. The source end is trimmed first and the target
 *    trim then runs from the *already trimmed* start rather than the original — so a node that
 *    covers the arc's beginning cannot also be picked up as a candidate for its end.
 * 3. **Visibility**, via `arcEndpointsVisible`. If either node swallows both trimmed endpoints the
 *    sweep is collapsed to a zero-length one (both bounds set to `FULL_TURN`) rather than returned
 *    early — which is how it then loses to the `min`/`max` against the fractional bounds and comes
 *    out empty. A self link skips this test entirely: its endpoints are inside its own node by
 *    construction.
 * 4. **Arrowheads and tight-mode insets**, applied last, once per end.
 *
 * ### The 1/D written the long way
 * The per-pixel angle for open-combo insets is computed as `sweep / (sweep * radius)`. That is
 * exactly `1 / radius`, and it is the angle subtended by one pixel at the arc's radius — which is
 * what converts an open combo's border width, a distance, into the angle to back off by. Left in its
 * original form: the sweep is guaranteed non-zero by the check above it, so the apparent `0/0` is
 * unreachable, and rewriting it would erase the evidence of how it was derived.
 *
 * ### A masked binding, as in `emitStraightLink`
 * The open-combo fallback reads `DEFAULT_OPEN_COMBO_STYLE.bw`. In the artifact the expression is
 * `P.bw`, and `P` here is a **local boolean** holding the sweep direction, so `P.bw` is `undefined`
 * and the fallback collapses to `0`. Same shadowing, same decision as in the straight emitter: the
 * constant is used and the discrepancy recorded rather than reproduced.
 *
 * @returns {boolean} whether a visible arc was emitted
 */
export function emitArcLink(
  emitter, id, sourceNode, targetNode, hasSourceArrow, hasTargetArrow,
  minSourceFraction, minTargetFraction, offset, colour, colour2, width, scale, lineStyle,
  selectedState, flow, labelItem, viewOptions, options,
  emitArrows = true, clippingWidth = width,
) {
  const isSelfLink = sourceNode === targetNode;
  let startX = sourceNode._sx;
  let startY = sourceNode._sy;
  let endX = targetNode._sx;
  let endY = targetNode._sy;
  const sourceFraction = minSourceFraction || 0;
  const targetFraction = minTargetFraction || 0;
  let sagitta = +(offset || 0) * scale;

  if (isSelfLink) {
    const selfLink = sourceNode._sl;
    sagitta += SELF_LINK_OFFSET * selfLink.e * scale;
    const aim = (selfLink.w ? SELF_LINK_ANGLE_FLAT : SELF_LINK_ANGLE_DIAGONAL) * (Math.PI / 180);
    const aimX = Math.cos(aim);
    const aimY = Math.sin(aim);
    startX += selfLink.x * scale;
    startY += selfLink.y * scale;
    endX = startX;
    endY = startY;
    // Back the chord's midpoint off along the aim by half the loop's own size, so the loop hangs
    // outside the node instead of straddling it.
    const recede = (-selfLink.e * SELF_LINK_OFFSET * scale) / 2;
    startX += aimX * recede + aimY * SELF_LINK_HALF_CHORD;
    startY += aimY * recede - aimX * SELF_LINK_HALF_CHORD;
    endX += aimX * recede - aimY * SELF_LINK_HALF_CHORD;
    endY += aimY * recede + aimX * SELF_LINK_HALF_CHORD;
  }

  const midX = (startX + endX) / 2;
  const midY = (startY + endY) / 2;
  const chordX = endX - startX;
  const chordY = endY - startY;
  const chordSquared = Math.max(MIN_CHORD_SQUARED, chordY * chordY + chordX * chordX);
  const chordLength = Math.sqrt(chordSquared);
  // Intersecting chords: R = (chord²/4 + sagitta²) / 2|sagitta|.
  const radius = +(chordSquared / 4 + sagitta * sagitta) / (2 * Math.abs(sagitta));
  // How far the centre sits from the chord's midpoint, on the far side from the bow.
  const centreOffset = radius - Math.abs(sagitta);

  if (radius > MAX_ARC_RADIUS) {
    viewOptions.useSlowPathRendering = true;
    viewOptions.useSlowPathRenderingLastTime = true;
    return emitStraightLink(
      emitter, id, sourceNode, targetNode, hasSourceArrow, hasTargetArrow,
      sourceFraction, targetFraction, 0, colour, colour2, width, scale, lineStyle,
      selectedState, flow, labelItem, viewOptions, options,
    );
  }

  const isClockwise = sagitta > 0;
  const direction = isClockwise ? 1 : -1;
  const centreX = midX - (chordY * direction * centreOffset) / chordLength;
  const centreY = midY + (chordX * direction * centreOffset) / chordLength;
  const sourceAngle = Math.atan2(startY - centreY, startX - centreX);
  const targetAngle = Math.atan2(endY - centreY, endX - centreX);
  const sweepStart = isClockwise ? sourceAngle : targetAngle;
  let sweepEnd = isClockwise ? targetAngle : sourceAngle;
  if (sweepStart > sweepEnd) sweepEnd += FULL_TURN;

  const sweep = sweepEnd - sweepStart;
  const fractionalStart = sweepStart + (isClockwise ? sourceFraction : targetFraction) * sweep;
  const fractionalEnd = sweepStart
    + (isClockwise ? 1 - targetFraction : 1 - sourceFraction) * sweep;
  // The leading node in sweep order is the source when bowing one way and the target the other.
  const leadingNode = sagitta > 0 ? sourceNode : targetNode;
  const trailingNode = sagitta > 0 ? targetNode : sourceNode;
  const trimmedStart = trimArcAngleToNode(
    centreX, centreY, radius, sweepStart, sweepEnd, leadingNode, true,
  );
  // Deliberately bounded below by `trimmedStart`, not `sweepStart`.
  const trimmedEnd = trimArcAngleToNode(
    centreX, centreY, radius, trimmedStart, sweepEnd, trailingNode, false,
  );

  const arcBounds = { startangle: 0, endangle: 0 };
  if (isSelfLink
    || (arcEndpointsVisible(centreX, centreY, radius, trimmedStart, trimmedEnd, sourceNode)
      && arcEndpointsVisible(centreX, centreY, radius, trimmedStart, trimmedEnd, targetNode))) {
    arcBounds.startangle = trimmedStart;
    arcBounds.endangle = trimmedEnd;
  } else {
    // Equal bounds, so the sweep is empty and the `min`/`max` below cannot revive it.
    arcBounds.startangle = FULL_TURN;
    arcBounds.endangle = FULL_TURN;
  }
  arcBounds.startangle = Math.max(fractionalStart, arcBounds.startangle);
  arcBounds.endangle = Math.min(fractionalEnd, arcBounds.endangle);

  if (arcBounds.startangle >= arcBounds.endangle) {
    emitHiddenLink(
      emitter, id, hasSourceArrow, hasTargetArrow, sourceNode, targetNode,
      colour, colour2, width, 'arc', lineStyle, sagitta, flow, labelItem,
    );
    return false;
  }

  let sourceTipAngle;
  let sourceTipX;
  let sourceTipY;
  let targetTipAngle;
  let targetTipX;
  let targetTipY;
  let arrowAngle = 0;
  if (hasSourceArrow || hasTargetArrow) {
    arrowAngle = (ARROW_ANGLE_FRACTION
      * (ARROW_AXIS_RATIO * arrowLength(width, scale, viewOptions.unzoom, options.arrows)))
      / radius;
  }

  let anglePerPixel;
  let comboBorderWidth;
  let comboAngle;
  if (options.tight && (!hasSourceArrow || !hasTargetArrow)) {
    if (isOpenCombo(sourceNode) || isOpenCombo(targetNode)) {
      const trimmedSweep = arcBounds.endangle - arcBounds.startangle;
      // Exactly `1 / radius`; see the module note.
      anglePerPixel = trimmedSweep / (trimmedSweep * radius);
    }
    if (nodeDrawsBorderOrFill(sourceNode, selectedState, options)
      || nodeDrawsBorderOrFill(targetNode, selectedState, options)) {
      // Re-measured against the clipping width rather than the drawn width.
      arrowAngle = (ARROW_ANGLE_FRACTION
        * (ARROW_AXIS_RATIO
          * arrowLength(clippingWidth, scale, viewOptions.unzoom, options.arrows)))
        / radius;
    }
  }

  const drawSourceArrow = emitArrows && hasSourceArrow;
  const drawTargetArrow = emitArrows && hasTargetArrow;

  if (hasSourceArrow) {
    sourceTipAngle = isClockwise ? arcBounds.startangle : arcBounds.endangle;
    sourceTipX = centreX + radius * Math.cos(sourceTipAngle);
    sourceTipY = centreY + radius * Math.sin(sourceTipAngle);
    if (isClockwise) arcBounds.startangle += arrowAngle;
    else arcBounds.endangle -= arrowAngle;
  } else if (options.tight) {
    if (nodeDrawsBorderOrFill(sourceNode, selectedState, options)) {
      if (isClockwise) arcBounds.startangle += TIGHT_NON_ARROW_FRACTION * arrowAngle;
      else arcBounds.endangle -= TIGHT_NON_ARROW_FRACTION * arrowAngle;
    } else if (isOpenCombo(sourceNode)) {
      comboBorderWidth = (sourceNode.oc
        && (undefined === sourceNode.oc.bw
          ? DEFAULT_OPEN_COMBO_STYLE.bw
          : sourceNode.oc.bw)) || 0;
      if (comboBorderWidth) {
        comboAngle = comboBorderWidth * anglePerPixel;
        if (isClockwise) arcBounds.startangle -= comboAngle;
        else arcBounds.endangle += comboAngle;
      }
    }
  }

  if (hasTargetArrow) {
    targetTipAngle = isClockwise ? arcBounds.endangle : arcBounds.startangle;
    targetTipX = centreX + radius * Math.cos(targetTipAngle);
    targetTipY = centreY + radius * Math.sin(targetTipAngle);
    if (isClockwise) arcBounds.endangle -= arrowAngle;
    else arcBounds.startangle += arrowAngle;
  } else if (options.tight) {
    if (nodeDrawsBorderOrFill(targetNode, selectedState, options)) {
      if (isClockwise) arcBounds.endangle -= TIGHT_NON_ARROW_FRACTION * arrowAngle;
      else arcBounds.startangle += TIGHT_NON_ARROW_FRACTION * arrowAngle;
    } else if (isOpenCombo(targetNode)) {
      comboBorderWidth = (targetNode.oc
        && (undefined === targetNode.oc.bw
          ? DEFAULT_OPEN_COMBO_STYLE.bw
          : targetNode.oc.bw)) || 0;
      if (comboBorderWidth) {
        comboAngle = comboBorderWidth * anglePerPixel;
        if (isClockwise) arcBounds.endangle += comboAngle;
        else arcBounds.startangle -= comboAngle;
      }
    }
  }

  if (arcBounds.startangle >= arcBounds.endangle) {
    emitHiddenLink(
      emitter, id, hasSourceArrow, hasTargetArrow, sourceNode, targetNode,
      colour, colour2, width, 'arc', lineStyle, sagitta, flow, labelItem,
    );
    return false;
  }

  emitter.arc(
    centreX, centreY, radius, arcBounds.startangle, arcBounds.endangle,
    colour, colour2, width, id, lineStyle, false, sagitta, flow,
  );
  if (drawSourceArrow) {
    emitArcArrowhead(
      emitter, centreX, centreY, radius, sourceTipX, sourceTipY, isClockwise,
      width, scale, colour, `${id + ID_SUFFIX_SEPARATOR}a1`, viewOptions.unzoom, options,
    );
  }
  if (drawTargetArrow) {
    emitArcArrowhead(
      emitter, centreX, centreY, radius, targetTipX, targetTipY, !isClockwise,
      width, scale, colour2 || colour, `${id + ID_SUFFIX_SEPARATOR}a2`,
      viewOptions.unzoom, options,
    );
  }

  if (labelItem) {
    let anchorIndex = 0;
    let labelAngle = 0;
    forEachValue(labelItem.pos, (position, key) => {
      if ('t' === key || labelItem.present[key]) {
        // Anticlockwise sweeps read their fractions from the far end, so a label at 0.15 is
        // 15% along the direction the link is *drawn* rather than 15% round the circle.
        const from = direction > 0 ? arcBounds.startangle : arcBounds.endangle;
        const to = direction > 0 ? arcBounds.endangle : arcBounds.startangle;
        let angle = from + (to - from) * LABEL_FRACTIONS[key];
        position.lx = centreX + radius * Math.cos(angle);
        position.ly = centreY + radius * Math.sin(angle);
        if (options.glyphsAlongLink) {
          // The tangent, and the radius the glyph row is bent around.
          position.tdx = -direction * Math.sin(angle);
          position.tdy = direction * Math.cos(angle);
          position.tangent = angle;
          position.R = radius;
          position.signf = direction;
        }
        if (options.labelAlongLink) {
          if (angle > FULL_TURN) angle %= FULL_TURN;
          labelAngle = uprightTextAngle(+((angle - QUARTER_TURN) * direction).toFixed(14));
        }
        // `direction` again: the angle was already signed above, so an anticlockwise arc has it
        // applied twice and comes out with the original sign. Transcribed as found.
        emitter.setAnchorPosition(id, position.lx, position.ly, labelAngle * direction, anchorIndex);
      }
      anchorIndex++;
    });
  }
  return true;
}

/**
 * Emits a link's halos — the soft coloured bands drawn behind it.
 *
 * A halo is just the link again, drawn wider and in the halo's own colour, into the dedicated
 * `HALOS` layer so every halo sits behind every link. There are up to five, held on the link under
 * private `_ha0`..`_ha4` keys, and they are drawn in key order so `_ha0` ends up innermost.
 *
 * Records `_noHalos` on the link when none were found, which lets the caller skip this whole call
 * next frame.
 *
 * ### `curveDirection` does double duty
 * It selects the emitter — a link with a curve direction is a Bezier, otherwise an offset or a self
 * link means an arc and anything else a straight line — *and* it is passed on as the Bezier
 * emitter's orientation argument. One value, two jobs, because "is this link curved" and "which way
 * does it curve" are the same question. The other two emitters accept the extra argument and ignore
 * it.
 *
 * ### Everything is drawn without arrowheads or labels
 * `hasSourceArrow` and `hasTargetArrow` are hard `false`, `flow` and `labelItem` are `undefined`,
 * and `emitArrows` is `false`. A halo traces the link's body only: an outlined arrowhead behind a
 * filled one would show as a coloured fringe, and a second copy of every label would be worse.
 *
 * ### The clipping width is the *link's* width, not the halo's
 * `clippingWidth` comes from the caller and is the link's own width, while `width` is the halo's.
 * Without the split a wide halo would be trimmed as though the link were that wide and would start
 * well outside the node, leaving a visible gap between halo and node.
 *
 * @param {object} emitter primitive emitter
 * @param {string} id owning link
 * @param {object} sourceNode
 * @param {object} targetNode
 * @param {object} link the link item; halo styles live on it, and `_noHalos` is written back
 * @param {number} scale
 * @param {boolean} selectedState
 * @param {object} viewOptions
 * @param {object} options
 * @param {number} clippingWidth the link's own width
 * @param {string} [curveDirection] `'horizontal'` or `'vertical'` for a curved link
 */
export function emitLinkHalos(
  emitter, id, sourceNode, targetNode, link, scale, selectedState,
  viewOptions, options, clippingWidth, curveDirection,
) {
  const previousLayer = emitter.getLayer();
  emitter.setLayer(LAYER.HALOS);
  let noHalos = true;
  for (let index = 0; index < INTERNAL_HALO_KEYS.length; index++) {
    const halo = link[INTERNAL_HALO_KEYS[index]];
    if (halo) {
      noHalos = false;
      const emit = curveDirection
        ? emitBezierLink
        : link.off || sourceNode === targetNode
          ? emitArcLink
          : emitStraightLink;
      emit(
        emitter, id, sourceNode, targetNode, false, false,
        link.b1 || 0, link.b2 || 0, link.off || 0,
        halo.c, undefined, halo.w, scale, HALO_LINE_STYLE, selectedState,
        undefined, undefined, viewOptions, options, false, clippingWidth, curveDirection,
      );
    }
  }
  link._noHalos = noHalos;
  emitter.setLayer(previousLayer);
}
