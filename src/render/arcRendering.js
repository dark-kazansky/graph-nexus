/**
 * Arc link rendering, including two-colour arcs.
 *
 * Canvas can fill a gradient along a straight line but not along a curve, so an
 * arc that fades from one colour to another cannot be drawn in one call. It is
 * instead split into a chain of short sub-arcs, each given a straight gradient
 * between its own two endpoints. Kept short enough — at most a quarter turn — the
 * chord gradient is visually indistinguishable from a true radial sweep.
 *
 * Refactored from the minified bundle:
 *   zd -> renderArc          Vd -> buildArcSegments
 *   Xd -> arcGradient        Wd -> pointOnCircle
 *   Nd -> interpolateColourRamp   Gd -> anchorScratch
 */

import { sign } from '../chart/coreUtils.js';
import { combinedOpacity, parseColorChannels, rgba, toColorAndOpacity } from '../core/color.js';
import { detailForScale } from '../chart/canvasSizing.js';
import { transformPointByAnchor } from '../geometry/anchorTransforms.js';
import { resolveStrokePattern } from './dashPatterns.js';

/**
 * Longest sub-arc given a straight gradient.
 *
 * Beyond a quarter turn the chord departs far enough from the arc that the colour
 * stops visibly drift away from the stroke.
 */
const MAX_GRADIENT_SWEEP = Math.PI / 2;

/**
 * Sub-arcs are extended by this many pixels at each join.
 *
 * Adjacent sub-arcs that merely touch leave a hairline seam, because each edge is
 * antialiased to partial coverage and two partial coverages do not add up to one.
 * Overlapping slightly hides it.
 */
const SEAM_OVERLAP_PX = 0.25;

/**
 * Reused across calls to avoid allocating per arc per frame. Safe because the
 * value is consumed immediately, before any other arc is transformed.
 */
const anchorScratch = new Float32Array(3);

/** A point on a circle at the given angle. */
export function pointOnCircle(centreX, centreY, radius, angle) {
  return {
    x: centreX + radius * Math.cos(angle),
    y: centreY + radius * Math.sin(angle),
  };
}

/**
 * A linear gradient along the chord between two angles on a circle.
 *
 * @param {string[]} colours one per stop
 * @param {number[]} offsets stop positions, 0..1, parallel to `colours`
 */
export function arcGradient(centreX, centreY, radius, startAngle, endAngle, colours, opacity, offsets) {
  return {
    type: 'gradient',
    direction: {
      start: pointOnCircle(centreX, centreY, radius, startAngle),
      end: pointOnCircle(centreX, centreY, radius, endAngle),
    },
    stops: colours.map((colour, at) => ({
      ...toColorAndOpacity(colour, opacity),
      offset: offsets[at],
    })),
  };
}

/**
 * `steps + 1` colours evenly interpolated from `colours[0]` to `colours[1]`.
 *
 * These are the stop colours where consecutive sub-arcs meet: sub-arc `i` runs from
 * ramp entry `i` to entry `i + 1`, so the chain reads as one continuous fade rather
 * than a series of independent gradients.
 *
 * RECONSTRUCTED (GAPS.md §2). The artifact had all four start channels replaced by
 * string literals — `(i[0] - "arrange")` for the per-step delta and
 * `Math.floor("arrange" + t * r)` for each stop, plus `"betweenness"`, `"close"` and
 * `"closeness"` for green, blue and alpha. Those strings are from the same
 * event-name list that corrupted sites elsewhere in the bundle. The intended
 * operands are unambiguous: the delta is `(end - start) / steps` per channel, and
 * each stop is `start + step * delta`, which is the only reading under which the
 * ramp joins `colours[0]` to `colours[1]`.
 *
 * @param {string[]} colours exactly two, start and end
 * @param {number} steps number of sub-arcs
 * @returns {string[]} length `steps + 1`
 */
export function interpolateColourRamp(colours, steps) {
  const ramp = [colours[0]];

  const start = parseColorChannels(colours[0]);
  if (start.length === 3) start.push(1);
  const end = parseColorChannels(colours[1]);
  if (end.length === 3) end.push(1);

  const deltaRed = (end[0] - start[0]) / steps;
  const deltaGreen = (end[1] - start[1]) / steps;
  const deltaBlue = (end[2] - start[2]) / steps;
  const deltaAlpha = (end[3] - start[3]) / steps;

  for (let step = 1; step <= steps; step++) {
    ramp.push(
      rgba(
        Math.floor(start[0] + step * deltaRed),
        Math.floor(start[1] + step * deltaGreen),
        Math.floor(start[2] + step * deltaBlue),
        // Alpha is fractional, so unlike the channels it is not floored.
        start[3] + step * deltaAlpha
      )
    );
  }

  return ramp;
}

/**
 * Splits a two-colour arc into drawable segments.
 *
 * `transition` says how much of the arc's sweep is spent blending:
 *
 *   0        a hard edge at the midpoint — one gradient whose two stops sit at the
 *            same position, so there is no visible fade at all
 *   1        the whole arc fades, end to end
 *   0..1     solid at each end with a fade of that fraction across the middle
 *
 * Each segment carries a running `offset`, the arc length before it, so a dash
 * pattern stays continuous across the joins instead of restarting per segment.
 *
 * @param {boolean} reversed swap the colour order, used when the link is drawn
 *   against its natural direction
 * @returns {Array<{startAngle, endAngle, strokeStyle, offset}>}
 */
export function buildArcSegments(
  centreX,
  centreY,
  radius,
  startAngle,
  endAngle,
  colour,
  colour2,
  opacity,
  reversed,
  transition
) {
  const colours = reversed ? [colour2, colour] : [colour, colour2];

  // Both stops at 0.5 gives a step, not a ramp: the colour changes instantly at the
  // midpoint. One segment suffices, so none of the chunking below is needed.
  if (transition === 0) {
    return [
      {
        startAngle,
        endAngle,
        strokeStyle: arcGradient(
          centreX,
          centreY,
          radius,
          startAngle,
          endAngle,
          colours,
          opacity,
          [0.5, 0.5]
        ),
        offset: 0,
      },
    ];
  }

  const segments = [];
  const sweep = endAngle - startAngle;
  /** Sweep held at a solid colour at each end. */
  let solidSweep = 0;
  /** Arc length consumed so far, for dash continuity. */
  let offset = 0;

  if (transition < 1) {
    solidSweep = (sweep * (1 - transition)) / 2;
    segments.push({
      startAngle,
      endAngle: startAngle + solidSweep,
      strokeStyle: { type: 'solid', ...toColorAndOpacity(colours[0], opacity) },
      offset,
    });
    offset += radius * solidSweep;
  }

  const blendSweep = sweep - 2 * solidSweep;
  const chunks = Math.ceil(blendSweep / MAX_GRADIENT_SWEEP);
  const chunkSweep = blendSweep / chunks;
  const chunkLength = radius * chunkSweep;
  const rampStops = interpolateColourRamp(colours, chunks);
  /** Radians per world unit at this radius, so overlaps can be set in pixels. */
  const radiansPerUnit = 1 / radius;
  const overlap = SEAM_OVERLAP_PX * radiansPerUnit;

  for (let at = 0; at < chunks; at++) {
    const blendStart = startAngle + solidSweep;
    // Every chunk starts slightly early, and the last also ends slightly late, so
    // consecutive chunks overlap and the run has no seams or ragged ends.
    const from = blendStart + at * chunkSweep - overlap;
    let to = blendStart + (at + 1) * chunkSweep;
    if (at === chunks - 1) to += overlap;

    segments.push({
      startAngle: from,
      endAngle: to,
      strokeStyle: arcGradient(
        centreX,
        centreY,
        radius,
        from,
        to,
        [rampStops[at], rampStops[at + 1]],
        opacity,
        [0, 1]
      ),
      offset,
    });
    // Advanced by the nominal length, not the overlapped one, so the offsets stay
    // a true measure of distance along the arc.
    offset += chunkLength;
  }

  if (solidSweep > 0) {
    segments.push({
      startAngle: endAngle - solidSweep,
      endAngle,
      strokeStyle: { type: 'solid', ...toColorAndOpacity(colours[1], opacity) },
      offset,
    });
  }

  return segments;
}

/**
 * Converts an arc shape into a draw command and hands it to `emit`.
 *
 * Returns without emitting when there is nothing to draw: the arc is off screen, or
 * a shadow pass found no shadow colour.
 *
 * @param {object} shape the arc, in world coordinates
 * @param {object} viewport world-to-view transform and canvas size
 * @param {boolean} isShadow drawing the shadow pass rather than the stroke
 * @param {number} backgroundOpacity opacity of the background layer
 * @param {number} glyphOpacity opacity of the glyph layer
 * @param {Function} emit receives the draw command
 * @param {object} options chart options
 * @param {number} zoomScale for flow animation
 * @param {number} timeMs animation clock
 */
export function renderArc(
  shape,
  viewport,
  isShadow,
  backgroundOpacity,
  glyphOpacity,
  emit,
  options,
  zoomScale,
  timeMs
) {
  transformPointByAnchor(anchorScratch, shape.x, shape.y, shape.itemPrimitives, shape.anchorIndex);

  const centreX = viewport.x(anchorScratch[0]);
  const centreY = viewport.y(anchorScratch[1]);
  const radius = viewport.worldToViewDistance(shape.r);
  const adaptiveStyling = options.zoom && options.zoom.adaptiveStyling;

  let strokeWidth = isShadow ? viewport.sw(shape.width) : viewport.w(shape.width);
  // Adaptive styling floors the width at the zoom's detail level, so links do not
  // vanish when zoomed out; otherwise the floor is one pixel.
  strokeWidth = Math.max(adaptiveStyling ? detailForScale(viewport.getZoomScale()) : 1, strokeWidth);

  if (options._rendering && options._rendering.canvasSkipItemsOutOfView) {
    // The stroke straddles the arc, so the reach is the radius plus the full width.
    const reach = radius + strokeWidth;
    const offScreen =
      centreX + reach < 0 ||
      centreX - reach > viewport.scale(viewport.width()) ||
      centreY + reach < 0 ||
      centreY - reach > viewport.scale(viewport.height());
    if (offScreen) return;
  }

  let strokeStyle;
  let dashing;
  let opacity = 1;

  if (isShadow) {
    // An arc with no colour of its own is not drawn, so it casts no shadow either.
    const shadowColour = shape.colour && shape.shadowColour;
    if (!shadowColour) return;
    strokeStyle = { type: 'solid', ...toColorAndOpacity(shadowColour) };
  } else {
    const combined = combinedOpacity(shape.itemPrimitives, backgroundOpacity, glyphOpacity);
    opacity = combined === null ? 1 : combined;
    strokeStyle = { type: 'solid', ...toColorAndOpacity(shape.colour, opacity) };
    dashing = resolveStrokePattern(
      shape.lineStyle,
      shape.flowVelocity,
      sign(shape.offset),
      zoomScale,
      timeMs,
      // Arc length, which is what a dash pattern has to be fitted to.
      radius * (shape.endAngle - shape.startAngle),
      strokeWidth
    );
  }

  const segments =
    !isShadow && shape.colour2
      ? buildArcSegments(
          centreX,
          centreY,
          radius,
          shape.startAngle,
          shape.endAngle,
          shape.colour,
          shape.colour2,
          opacity,
          shape.offset < 0,
          options.linkStyle.transition
        )
      : [{ strokeStyle, startAngle: shape.startAngle, endAngle: shape.endAngle, offset: 0 }];

  emit({
    type: shape.type,
    x: centreX,
    y: centreY,
    r: radius,
    strokeWidth,
    dashing,
    segments,
  });
}
