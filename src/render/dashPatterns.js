/**
 * Dash, dot and flow stroke patterns.
 *
 * A dashed stroke looks wrong if the pattern is simply repeated and left to fall
 * where it may — the line ends mid-dash, and two lines of different lengths look
 * inconsistent. So instead of fixing the gap and accepting a ragged end, these
 * solvers fix the *dash*, pick a whole number of repeats that roughly fits, and
 * then stretch the gap so the pattern lands exactly on both endpoints.
 *
 * "Flow" is an animated variant: a fixed pattern whose offset advances with time,
 * so the dashes appear to travel along the link.
 *
 * Refactored from the minified bundle:
 *   Zd -> solveDashPattern   Dd -> flowOffset   Od -> solveFlowPattern
 *   Pd -> resolveStrokePattern
 *   Td -> FLOW_SPEED_FACTOR  Rd -> FLOW_GAP_PER_SCALE
 */

import { sign } from '../chart/coreUtils.js';

/** Multiplier turning a flow velocity into pixels per second. */
const FLOW_SPEED_FACTOR = 15;

/** A flow gap is at least this many pixels at scale 1. */
const FLOW_GAP_PER_SCALE = 30;

/** Flow speed ceiling, in pattern lengths per second. */
const MAX_FLOW_PATTERNS_PER_SECOND = 16;

/** A dot is a very short dash; the gap carries the spacing instead. */
const DOT_DASH_LENGTH = 0.5;
const DOT_GAP_PER_WIDTH = 2;

/** Dashes are twice the stroke width, but never shorter than this. */
const MIN_DASH_LENGTH = 2;

/**
 * Fits a dash pattern to an exact length.
 *
 * The dash length is derived from the stroke width — thick lines need long dashes
 * to read as dashed at all — and then the gap absorbs the rounding, so the pattern
 * starts and ends flush.
 *
 * `skipStart` and `skipEnd` say that an end will be covered by something else, such
 * as an arrowhead, so no dash is needed there. Each one removes a dash from the
 * count the gap has to accommodate.
 *
 * @param {number} length distance to cover, in pixels
 * @param {number} strokeWidth
 * @param {string} style `'dotted'`, or anything else for dashed
 * @returns {{dash: number, gap: number}|undefined} undefined when no whole pattern
 *   fits, in which case the caller should draw a solid line
 */
export function solveDashPattern(length, strokeWidth, style, skipStart = false, skipEnd = false) {
  let dash;
  let gap;

  if (style === 'dotted') {
    dash = DOT_DASH_LENGTH;
    gap = DOT_GAP_PER_WIDTH * strokeWidth;
  } else {
    dash = Math.max(MIN_DASH_LENGTH, 2 * strokeWidth);
    gap = dash / 2;
  }

  // A run of n gaps normally needs n+1 dashes, one at each end. Covering an end
  // removes the dash there.
  let endDashes = 1;
  if (skipStart) endDashes--;
  if (skipEnd) endDashes--;

  const repeats = Math.round((length - endDashes * dash) / (dash + gap));
  if (repeats <= 0) return undefined;

  // Re-solve the gap so `(repeats + endDashes) * dash + repeats * gap === length`.
  gap = (length - (repeats + endDashes) * dash) / repeats;
  if (gap <= 0) return undefined;

  return { dash, gap };
}

/**
 * How far a flow pattern has travelled, wrapped into one pattern length.
 *
 * Speed is capped at a number of whole patterns per second. Beyond that the dashes
 * move faster than the eye can follow and the animation reads as noise or, worse,
 * appears to run backwards through aliasing.
 *
 * The sign is taken from the velocity and reapplied after clamping, so reversing
 * the flow direction reverses the travel rather than clamping asymmetrically.
 *
 * @param {number} velocity signed flow velocity
 * @param {number} scale current zoom scale
 * @param {number} patternLength dash + gap
 * @param {number} timeMs animation clock
 */
export function flowOffset(velocity, scale, patternLength, timeMs) {
  const pixelsPerSecond = velocity * FLOW_SPEED_FACTOR * scale;
  const capped =
    sign(velocity) *
    Math.min(MAX_FLOW_PATTERNS_PER_SECOND * patternLength, Math.abs(pixelsPerSecond));
  return ((capped * timeMs) / 1000) % patternLength;
}

/**
 * The animated flow pattern for a stroke.
 *
 * The gap scales with zoom so the pattern stays legible when zoomed out, and with
 * stroke width so a thick line does not read as solid. The dash is twice the gap.
 *
 * `dashOffset` is negative because canvas offsets shift the pattern backwards; the
 * `length / 2` term centres a dash on the midpoint, which keeps the pattern
 * symmetric about the middle of the link rather than about its start.
 *
 * @returns {{dash: number, gap: number, dashOffset: number}}
 */
export function solveFlowPattern(length, strokeWidth, signedVelocity, scale, timeMs) {
  const gap = Math.max(FLOW_GAP_PER_SCALE * scale, 3 * strokeWidth) / 3;
  const dash = 2 * gap;
  const travelled = flowOffset(signedVelocity, scale, dash + gap, timeMs);
  return { dash, gap, dashOffset: -(length / 2 - gap + travelled) };
}

/**
 * Picks the stroke pattern for a line style.
 *
 * The artifact spelled the branch as
 * `if ("flow" === t || "solid" !== t && "flow" !== t)`, which reduces to
 * `t !== "solid"`. Simplified; it is a minifier artifact, not a behaviour.
 *
 * @param {string} style `'solid'`, `'flow'`, `'dotted'`, or dashed
 * @param {number} flowVelocity
 * @param {number} direction +1 or -1, from the sign of the link's offset
 * @param {number} scale zoom scale
 * @param {number} timeMs animation clock
 * @param {number} length distance the stroke covers
 * @param {number} strokeWidth
 * @returns {object|undefined} undefined for a solid stroke
 */
export function resolveStrokePattern(
  style,
  flowVelocity,
  direction,
  scale,
  timeMs,
  length,
  strokeWidth
) {
  if (style === 'solid') return undefined;
  if (style === 'flow') {
    return solveFlowPattern(length, strokeWidth, flowVelocity * direction, scale, timeMs);
  }
  return solveDashPattern(length, strokeWidth, style);
}
