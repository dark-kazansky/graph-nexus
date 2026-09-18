/**
 * Organic layout: the default general-purpose graph layout.
 *
 * Pure composition — it wires the already-built layouts into a five-phase
 * sequence and adds nothing of its own:
 *
 *   0  random scatter        rough initial positions
 *   1  link relaxation       constraint pass to establish sensible edge lengths
 *   2  force-directed        the main physics simulation
 *   3  overlap removal       separate nodes that ended up on top of each other
 *   4  pack                  arrange the separate groups, then pin the result
 *
 * Phases 0 and 1 are skipped when `initialization` is `"none"`, which is what an
 * incremental relayout of an existing arrangement wants: it keeps the current
 * positions and goes straight to the physics.
 *
 * Refactored from the minified bundle. Names come from the `mu` layout namespace
 * at line 5700 (`organic: tu`):
 *   qc -> OrganicLayout   $c -> createOrganic   tu -> organic
 *   Jc -> INITIALISATION_MODES   _c -> ORGANIC_DEFAULTS
 */

import { PhasedLayout } from '../../layout-core/phasedLayout.js';
import { createRandomScatter } from '../../layout-core/layoutCommon.js';
import { createLinkRelaxation } from './linkRelaxation.js';
import { createForceDirected } from './forceDirected.js';
import { removeOverlaps } from '../../packing-core/diskPacking.js';
import { createPack } from '../packing/pack.js';
import { oneOf } from '../../chart/coreUtils.js';
import { mergeAll } from '../../core/deepMerge.js';

/** Phase indices, so callers do not depend on the literal numbers. */
export const OrganicPhase = Object.freeze({
  scatter: 0,
  linkRelaxation: 1,
  forceDirected: 2,
  overlapRemoval: 3,
  pack: 4,
});

export const INITIALISATION_MODES = ['random', 'none'];

export const ORGANIC_DEFAULTS = {
  initialization: 'random',
  initializationOptions: { minGroupSize: 2 },
};

/** Adds a typed accessor for the force-directed phase, which callers tune live. */
export class OrganicLayout extends PhasedLayout {
  /** @returns {object} the force-directed layout driving phase 2 */
  fd() {
    return this.getPhase(OrganicPhase.forceDirected)[0];
  }
}

export function createOrganic(graph, opts) {
  const settings = mergeAll({}, opts, ORGANIC_DEFAULTS);
  const phases = [];

  const mode = oneOf(INITIALISATION_MODES, settings.initialization, ORGANIC_DEFAULTS.initialization);

  if (mode === 'random') {
    // The initialisation phases inherit only `adaptive`; everything else comes
    // from `initializationOptions`.
    const initOptions = mergeAll({}, settings.initializationOptions, {
      adaptive: settings.adaptive,
    });
    phases.push(
      [createRandomScatter(initOptions), OrganicPhase.scatter],
      [createLinkRelaxation(graph, initOptions), OrganicPhase.linkRelaxation]
    );
  }

  // Overlap removal takes only the scale attenuation; its own padding defaults
  // apply. Note this is read with optional chaining, so a missing `scale` is fine.
  const overlapOptions = { scale: { attenuation: settings.scale?.attenuation } };

  phases.push(
    [createForceDirected(graph, settings), OrganicPhase.forceDirected],
    [removeOverlaps(overlapOptions), OrganicPhase.overlapRemoval],
    // An adaptive run packs adaptively too, so existing groups keep their places.
    [createPack(settings, settings.adaptive ? 'adaptive' : undefined), OrganicPhase.pack]
  );

  return new OrganicLayout(phases);
}

/** Namespace matching the bundle's `tu`. */
export const organic = { __proto__: null, Impl: OrganicLayout, create: createOrganic };
