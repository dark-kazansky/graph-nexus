/**
 * Packing strategy dispatcher.
 *
 * `createPack` builds a two-phase layout: a packing strategy chosen by name,
 * followed by a pin phase that anchors the result. Composing them here means
 * callers pick a strategy with a string rather than wiring the phases up.
 *
 * Refactored from the minified bundle. Names come from the `mu` layout namespace
 * at line 5700 (`pack: pc`):
 *   hc -> createPackingStrategy   gc -> createPack   pc -> pack
 *   uc -> PACKING_STRATEGIES      dc -> PACK_DEFAULTS
 *   fc -> ADAPTIVE_PACKING_OVERRIDES
 */

import { PhasedLayout } from '../../layout-core/phasedLayout.js';
import { noopLayout } from '../../layout-core/layoutCommon.js';
import { createGroupPacking } from '../../packing-core/diskPacking.js';
import { createRectPacking } from './rectPacking.js';
import { createPin } from './rectPacking.js';
import { oneOf } from '../../chart/coreUtils.js';
import { mergeAll } from '../../core/deepMerge.js';

/** Recognised packing strategies. Anything else falls back to the caller's default. */
export const PACKING_STRATEGIES = ['rectangle', 'circle', 'adaptive', 'none'];

export const PACK_DEFAULTS = {
  packing: undefined,
  packingOptions: {},
};

/**
 * Overrides that turn circle packing into its adaptive variant: it starts from
 * the existing arrangement, seeds around whatever is already pinned, and runs a
 * shorter, faster schedule since it is refining rather than building.
 */
export const ADAPTIVE_PACKING_OVERRIDES = {
  adaptive: true,
  initialize: 2,
  iterations: { min: 2, max: 60 },
  speed: 0.5,
};

/**
 * Builds the packing layout named by `opts.packing`.
 *
 * @param {string} fallback strategy to use when `opts.packing` is unset or
 *   unrecognised
 *
 * NOTE: the adaptive branch merges into `opts.packingOptions` in place, because
 * `mergeAll` mutates its target. Faithful to the artifact, but it means a caller
 * reusing the same options object across calls will see it gain the adaptive
 * settings. Pass a fresh object per call if that matters.
 */
export function createPackingStrategy(opts, fallback) {
  switch (oneOf(PACKING_STRATEGIES, opts.packing, fallback)) {
    case 'circle':
      return createGroupPacking(opts.packingOptions);
    case 'adaptive':
      return createGroupPacking(mergeAll(opts.packingOptions, ADAPTIVE_PACKING_OVERRIDES));
    case 'rectangle':
      return createRectPacking(opts.packingOptions);
    case 'none':
      return noopLayout;
    default:
      return undefined;
  }
}

/**
 * Packing followed by pinning, as a two-phase layout.
 *
 * The phases are numbered `0` and `1` rather than named, which is what the
 * surrounding code uses as its phase keys.
 */
export function createPack(opts = {}, fallback = 'circle') {
  const settings = mergeAll({}, opts, PACK_DEFAULTS);

  return new PhasedLayout([
    [createPackingStrategy(settings, fallback), 0],
    [createPin(settings), 1],
  ]);
}

/** Namespace matching the bundle's `pc`. */
export const pack = { __proto__: null, create: createPack };
