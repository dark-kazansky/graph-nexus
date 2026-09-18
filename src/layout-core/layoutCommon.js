/**
 * Shared layout infrastructure: the property-key vocabulary, the random scatter
 * layout, progress counting, and adaptive-group detection.
 *
 * Layouts do not take typed arguments. They receive a *property bag* keyed by
 * the `@@`-prefixed strings in `LayoutProperty`, each value being a per-node
 * property map. That is what lets the same engine run over positions, radii,
 * speeds, group assignments and precomputed metrics without knowing which are
 * present — a layout reads only the keys it needs and supplies defaults for the
 * rest.
 *
 * Refactored from the minified bundle:
 *   Al -> LayoutProperty        Ml -> RANDOM_SCATTER_DEFAULTS
 *   Il -> RandomScatter         Sl -> createRandomScatter
 *   El -> scatterWithinGroup    kl -> scatterAdaptive
 *   Cl -> radiusForGroup        Ll -> findAdaptiveGroups
 *   Tl -> ProgressCounter       Zl -> noopLayout
 *   Bl -> adaptiveExpand        Rl -> layoutSupport
 */

import { ConstantPropertyMap } from '../geometry/vertexArrays.js';
import { INT32_MAX, SMALL_EPSILON, createSeededGenerator, uniform } from '../core/random.js';
import { ORIGIN } from '../geometry/delaunay.js';
import { drainToArray, forEach as forEachIterator } from '../core/lazyIterators.js';
import { mergeAll } from '../core/deepMerge.js';

/**
 * Keys into a layout property bag. The `@@` prefix keeps them from colliding
 * with consumer-supplied data properties.
 */
export const LayoutProperty = Object.freeze({
  position2d: '@@pos2d',
  group: '@@group',
  groupStress: '@@groupStress',
  radius: '@@radius',
  circumcircle: '@@circumcircle',
  boundingCircle: '@@boundingCircle',
  boundingBox: '@@bb',
  degree: '@@degree',
  avgNeighbourDegree: '@@avgDegree',
  kcore: '@@kcore',
  speed: '@@speed',
  groupSpeed: '@@groupSpeed',
  groupCenter: '@@groupCenter',
  vAdaptive: '@@vAdaptive',
  eAdaptive: '@@eAdaptive',
});

/** A layout that does nothing, for when a stage is disabled. */
export const noopLayout = {
  state: () => '<noop>',
  progress: () => 1,
  initialize: () => {},
  run: () => {},
};

/** Counts iterations toward a maximum, reporting fractional progress. */
export class ProgressCounter {
  constructor(maxIterations) {
    this.maxIterations = maxIterations;
    this.iterations = 0;
  }

  /** @param {boolean} finished jump straight to complete */
  increment(finished) {
    if (finished) this.iterations = this.maxIterations;
    else this.iterations++;
  }

  progress() {
    return this.maxIterations === 0 ? 1 : this.iterations / this.maxIterations;
  }
}

/* --------------------------------------------------------- random scatter */

export const RANDOM_SCATTER_DEFAULTS = {
  seed: undefined,
  consistentSeeds: false,
  scale: undefined,
  adaptive: false,
  minGroupSizes: 1,
};

/**
 * Radius that will hold `count` circles of the given mean radius at a target
 * packing density.
 *
 * @param {number} [density] fraction of the disc the circles should occupy
 */
function radiusForGroup(members, radii, density = 0.75) {
  let radiusSum = 0;
  let count = 0;

  forEachIterator(members, node => {
    radiusSum += radii.get(node);
    count++;
  });

  const meanRadius = radiusSum / count;
  return Math.sqrt(count / density) * meanRadius;
}

/**
 * Placement function scattering nodes across a disc around their group's centre.
 *
 * Nodes whose speed is effectively zero are pinned and left alone.
 *
 * @returns {(node: number, dx: number, dy: number) => void} `dx`/`dy` are unit-disc
 *   offsets, scaled here to the group's radius
 */
function scatterWithinGroup(properties, group, scale) {
  const positions = properties[LayoutProperty.position2d];
  const groups = properties[LayoutProperty.group];
  const radii = properties[LayoutProperty.radius];
  const speeds =
    properties[LayoutProperty.speed] ?? ConstantPropertyMap.fromSize(positions.size, 1);

  const centre = properties[LayoutProperty.groupCenter]?.get(group) || ORIGIN;
  const radius = scale === undefined ? radiusForGroup(groups.iterateGroup(group), radii) : scale;

  return (node, dx, dy) => {
    if (speeds.get(node) <= SMALL_EPSILON) return;

    // Positions are mutable point objects, so write through rather than replace.
    const point = positions.get(node);
    point.x = centre.x + dx * radius;
    point.y = centre.y + dy * radius;
  };
}

/**
 * Placement function nudging each node *relative to its current position*, by a
 * fraction of its own radius.
 *
 * Used in adaptive mode, where existing structure should be preserved: nodes
 * already assigned to an adaptive group are skipped entirely.
 */
function scatterAdaptive(properties, scale = 0.5) {
  const positions = properties[LayoutProperty.position2d];
  const radii = properties[LayoutProperty.radius];
  const speeds =
    properties[LayoutProperty.speed] ?? ConstantPropertyMap.fromSize(positions.size, 1);
  const adaptive = properties[LayoutProperty.vAdaptive];

  return (node, dx, dy) => {
    const pinned = speeds.get(node) <= SMALL_EPSILON;
    const alreadyPlaced = adaptive && adaptive.get(node) !== adaptive.emptyValue;
    if (pinned || alreadyPlaced) return;

    const reach = radii.get(node) * scale;
    const point = positions.get(node);
    point.x += dx * reach;
    point.y += dy * reach;
  };
}

/**
 * Scatters nodes at random, group by group. Used as a starting configuration for
 * the iterative layouts.
 *
 * With `consistentSeeds`, each group's generator state is recorded the first time
 * it is laid out and restored on later runs, so a group that has not changed
 * scatters identically even as other groups come and go.
 */
export class RandomScatter {
  constructor(rng, opts) {
    this.rng = rng;
    this.opts = opts;
    this.groupSeeds = new Map();
    this.done = false;
    this.progress = () => (this.done ? 1 : 0);
  }

  state() {
    return this.groupSeeds;
  }

  /**
   * Adopts seeds from a previous run, keyed by adaptive-group identity rather
   * than group index, so they survive renumbering.
   *
   * @param {Map} [previousSeeds]
   */
  initialize(properties, previousSeeds) {
    const opts = this.opts;
    const adaptive = properties[LayoutProperty.vAdaptive];

    if (!opts.consistentSeeds || previousSeeds === undefined || adaptive === undefined) return;

    const groups = properties[LayoutProperty.group];
    forEachIterator(groups.iterateGroups(), group => {
      const identity = adaptive.get(group);
      if (previousSeeds.has(identity) && groups.groupSize(group) >= opts.minGroupSizes) {
        this.groupSeeds.set(group, previousSeeds.get(identity));
      }
    });
  }

  run(properties) {
    this.done = true;

    const { opts, groupSeeds } = this;
    const groups = properties[LayoutProperty.group];
    const random = uniform(0, 1, this.rng);

    forEachIterator(groups.iterateGroups(), group => {
      const bigEnough = groups.groupSize(group) >= opts.minGroupSizes;
      const scale = bigEnough ? opts.scale : undefined;

      const place = opts.adaptive
        ? scatterAdaptive(properties, scale)
        : scatterWithinGroup(properties, group, scale);

      if (opts.consistentSeeds && bigEnough) {
        if (groupSeeds.has(group)) random.rng.reset(groupSeeds.get(group));
        else groupSeeds.set(group, random.rng.state());
      }

      forEachIterator(groups.iterateGroup(group), node => {
        // Uniform over the disc: sqrt on the radius, or points bunch at the
        // centre.
        const angle = random() * Math.PI * 2;
        const radius = Math.sqrt(random());
        place(node, Math.cos(angle) * radius, Math.sin(angle) * radius);
      });
    });
  }
}

export function createRandomScatter(opts) {
  const settings = mergeAll({}, opts, RANDOM_SCATTER_DEFAULTS);
  const seed = settings.seed > 0 ? settings.seed : (INT32_MAX * Math.random()) | 0;
  return new RandomScatter(createSeededGenerator(seed), settings);
}

/* ------------------------------------------------------- adaptive groups */

/**
 * Labels of the groups that must be re-laid out.
 *
 * A group is stable if every one of its members came from the same part in the
 * previous layout. As soon as two members trace back to different parts, the
 * group has merged something and its labels are collected for expansion.
 *
 * @param {{labels: object, parts: object}} previous
 * @param {{labels: object, parts: object}} current
 * @returns {Array} labels of the unstable groups, flattened
 */
export function findAdaptiveGroups(previous, current) {
  const unstable = [];
  const groups = current.parts.iterateGroups();

  for (let groupStep = groups.next(); groupStep.done === false; groupStep = groups.next()) {
    let firstPart = -1;
    const members = current.parts.iterateGroup(groupStep.value);

    for (let step = members.next(); step.done === false; step = members.next()) {
      const label = current.labels.get(step.value);
      const previousNode = previous.labels.getUniqueInverse(label);
      if (previousNode === undefined) continue;

      const part = previous.parts.get(previousNode);

      if (firstPart < 0) {
        firstPart = part;
      } else if (firstPart !== part) {
        // Members disagree, so this group is new: collect all its labels.
        drainToArray(
          current.parts.iterateGroup(groupStep.value),
          node => current.labels.get(node),
          unstable
        );
        break;
      }
    }
  }

  return unstable;
}

/** Namespace matching the bundle's `Bl`. */
export const adaptiveExpand = { __proto__: null, findAdaptiveGroups };

/** Namespace matching the bundle's `Rl`. */
export const layoutSupport = { __proto__: null, adaptiveExpand, ProgressCounter };
