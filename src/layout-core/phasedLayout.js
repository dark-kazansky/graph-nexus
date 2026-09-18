/**
 * Layout composition and shared per-node derivations.
 *
 * `PhasedLayout` runs a sequence of `[layout, phaseName]` pairs, advancing to the
 * next only when the current one reports complete. Progress is reported across
 * the whole sequence, so a caller can drive a multi-stage layout from one loop
 * and still know which phase it is in. State is collected per phase name, which
 * is how `consistentSeeds` and adaptive reuse survive across runs.
 *
 * Refactored from the minified bundle. Names come from the `mu` layout namespace
 * at line 5700:
 *   Dl -> PhasedLayout   Ol -> nodeSizer
 *   Gl -> boundingBoxFromRadiusProp
 *
 * RECONSTRUCTED (declaration lost, see GAPS.md §1):
 *   zl -> circumcircleFromRadiusProp
 */

import { LayoutProperty } from './layoutCommon.js';
import { buildProperty } from '../core/propertyBags.js';

/**
 * Runs layouts in order, one phase at a time.
 *
 * @param {Array<[object, string]>} layouts `[layout, phaseName]` pairs; the same
 *   phase name may appear more than once
 */
export class PhasedLayout {
  constructor(layouts) {
    this.layouts = layouts;
    this.initialized = false;
    this.index = 0;
    this.currentLayoutProgress = 0;
  }

  /**
   * Fraction complete across every phase, not just the current one.
   *
   * This reports the sequence's own tracked state and does not query the child
   * layouts, so a phase that is already complete still reads 0 until `run()`
   * advances past it. Drive with `run()` rather than polling `progress()` alone.
   */
  progress() {
    return (this.index + this.currentLayoutProgress) / this.layouts.length;
  }

  /** @returns {string|null} the current phase name, or null once finished */
  phase() {
    return this.progress() < 1 ? this.layouts[this.index][1] : null;
  }

  /**
   * Initialises every layout up front, handing each the state saved under its
   * own phase name.
   *
   * @param {Map} [previousState] phase name -> state from an earlier run
   */
  initialize(properties, previousState) {
    this.layouts.forEach(([layout, phaseName]) => {
      if (layout.initialize === undefined) return;
      const saved = previousState && previousState.has(phaseName)
        ? previousState.get(phaseName)
        : undefined;
      layout.initialize(properties, saved);
    });

    this.initialized = true;
  }

  /**
   * Advances by one step of work.
   *
   * Skips past phases that are already complete, then runs exactly one step of
   * the first unfinished one — so a caller can spread a layout across frames.
   */
  run(properties) {
    while (this.progress() < 1) {
      const [layout] = this.layouts[this.index];

      if (layout.progress() < 1) {
        layout.run(properties);
        this.currentLayoutProgress = layout.progress();
        return;
      }

      this.index++;
      this.currentLayoutProgress = 0;
    }
  }

  /**
   * State of every phase up to and including the current one, keyed by phase
   * name. Phases not yet reached are omitted, since they have nothing to save.
   *
   * `argument` is forwarded verbatim to each phase's `state()`. Some phases
   * require it — `LinkRelaxation.state` reads the degree property off it — so
   * pass the property bag rather than calling this with no arguments.
   */
  state(argument) {
    const { layouts, index } = this;
    const lastReached = Math.min(index, layouts.length - 1);
    const collected = new Map();

    for (let at = 0; at <= lastReached; at++) {
      const [layout, phaseName] = layouts[at];
      if (typeof layout.state === 'function') collected.set(phaseName, layout.state(argument));
    }

    return collected;
  }

  /** Every layout registered under a phase name. */
  getPhase(phaseName) {
    return this.layouts.reduce((found, [layout, name]) => {
      if (name === phaseName) found.push(layout);
      return found;
    }, []);
  }
}

/**
 * Builds a size-combining function that shrinks as the graph grows.
 *
 * The `1 / (1 + n^2 * 0.001)` term falls off quickly with vertex count, so small
 * graphs get sizes near `range.max` and large ones near `range.min` — bigger
 * graphs need proportionally smaller nodes to stay legible.
 *
 * The result is `min(primary * factor, blend)` where
 * `blend = b * secondary + (1 - b) * primary` and `b = min(1, 1 - attenuation)`.
 * So:
 *   attenuation 0 -> b = 1, blend = secondary: the secondary caps the result
 *   attenuation 1 -> b = 0, blend = primary: the result collapses to `primary`,
 *                    i.e. scaling is disabled (since factor >= range.min >= 1)
 *                    and the secondary is ignored entirely
 * Higher attenuation therefore means *less* scaling, not more.
 *
 * @param {number} vertexCount
 * @param {number} attenuation 0 lets the secondary cap the size; 1 disables
 *   scaling and ignores the secondary
 * @param {{min: number, max: number}} range
 * @returns {(primary: number, secondary: number) => number}
 */
export function nodeSizer(vertexCount, attenuation, range) {
  let falloff = 1 / (1 + vertexCount * vertexCount * 0.001);
  const factor = range.min + (range.max - range.min) * falloff;

  const blend = Math.min(1, 1 - attenuation);

  // Take the smaller of the scaled primary size and a blend of the two, so the
  // secondary can only ever pull the result down.
  return (primary, secondary) =>
    Math.min(primary * factor, blend * secondary + (1 - blend) * primary);
}

/** Per-node axis-aligned box centred on the origin, sized from the radius. */
export function boundingBoxFromRadiusProp(radii) {
  return buildProperty(radii.size, node => {
    const radius = radii.get(node);
    return { tl: { x: -radius, y: -radius }, br: { x: radius, y: radius } };
  });
}

/**
 * RECONSTRUCTED. Per-node circle centred on the origin, sized from the radius.
 *
 * The declaration was lost, but the layout namespace exports it as
 * `circumcircleFromRadiusProp` beside `boundingBoxFromRadiusProp`, and the disk
 * packing layout inlines exactly this shape as its default for
 * `LayoutProperty.boundingCircle`:
 *
 *   ua(t[Al.radius].size, e => ({x: 0, y: 0, r: t[Al.radius].get(e)}))
 *
 * so the body is not guesswork even though the declaration is gone.
 */
export function circumcircleFromRadiusProp(radii) {
  return buildProperty(radii.size, node => ({ x: 0, y: 0, r: radii.get(node) }));
}

/**
 * Convenience matching the inline default used by the packing layouts: the
 * circle property from a bag, or one derived from the radii.
 */
export function boundingCircleOf(properties) {
  return (
    properties[LayoutProperty.boundingCircle] ??
    circumcircleFromRadiusProp(properties[LayoutProperty.radius])
  );
}
