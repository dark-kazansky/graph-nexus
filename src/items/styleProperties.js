/**
 * Item style property taxonomy, per-property defaults, and propagation of
 * boolean flags through combo links.
 *
 * The key sets classify the short property names used on nodes and links so
 * the normalizer can coerce each group appropriately. Group names follow the
 * categories the normalizer itself uses (`numbers`, `negatives`, `strings`,
 * `colours`, `booleans`, `stringValues`, `mapPos`, `halos`, `reserved`,
 * `numOrString`).
 *
 * Refactored from the minified bundle:
 *   Yi -> NON_NEGATIVE_PROPERTIES   Zi -> NUMERIC_PROPERTIES
 *   Di -> STRING_PROPERTIES         Oi -> COLOUR_PROPERTIES
 *   Pi -> NUMBER_OR_STRING_PROPERTIES
 *   Fi -> BOOLEAN_PROPERTIES        Gi -> GLYPH_PROPERTIES
 *   zi -> POSITION_PROPERTIES       Vi -> MAP_POSITION_PROPERTIES
 *   Xi -> ENUM_PROPERTY_VALUES      Wi -> PUBLIC_HALO_KEYS
 *   Ni -> INTERNAL_HALO_KEYS        Ui -> ALL_HALO_KEYS
 *   ji -> RESERVED_HALO_KEYS        Ki -> STYLABLE_PROPERTIES
 *   Hi -> DONUT_DEFAULTS            Qi -> defaultForProperty
 *   Ji -> LABEL_BOX_DEFAULTS        $i -> maxLabelLength
 *   tr -> propagateFlagThroughCombos
 *   nr -> flagLinksTouchingFlaggedNodes
 *   er -> resolveComboLinkFlags
 */

import { DEFAULT_OPEN_COMBO_STYLE, STYLE } from '../core/constants.js';
import { NAMED_COLORS, fade } from '../core/color.js';
import { DEFAULT_FONT_SIZE } from '../chart/textMeasurement.js';
import { cloneDeep, forEachValue, isFiniteNumber, mergeInto } from '../chart/coreUtils.js';

const asLookup = keys => Object.freeze(Object.fromEntries(keys.map(key => [key, true])));

/** Properties that must not go negative: sizes, offsets and coordinates. */
export const NON_NEGATIVE_PROPERTIES = asLookup(['w', 'x', 'y', 'bw', 'b1', 'b2']);

/** Properties parsed as numbers. */
export const NUMERIC_PROPERTIES = asLookup([
  'b1', 'b2', 'bw', 'e', 'fs', 'h', 'off', 'w', 'x', 'y',
]);

/** Properties kept as free-form strings. */
export const STRING_PROPERTIES = asLookup([
  'bs', 'ff', 'id1', 'id2', 'id', 'ls', 'sh', 'u',
]);

/** Properties parsed as colours. */
export const COLOUR_PROPERTIES = asLookup(['b', 'c2', 'c', 'fbc', 'fc']);

/** Properties accepting either a number or a string. */
export const NUMBER_OR_STRING_PROPERTIES = asLookup(['p']);

/** Properties coerced to booleans. */
export const BOOLEAN_PROPERTIES = asLookup([
  'hi', 'bg', 'ci', 'du', 'fb', 'a1', 'a2', 're', 'tc', 'a',
]);

export const GLYPH_PROPERTIES = asLookup(['gh']);
export const POSITION_PROPERTIES = asLookup(['pos']);

/** Coordinate properties, including geographic ones used in map mode. */
export const MAP_POSITION_PROPERTIES = asLookup(['x', 'y', 'off', 'lat', 'lng']);

/** Properties restricted to a fixed set of string values. */
export const ENUM_PROPERTY_VALUES = Object.freeze({
  ls: asLookup(['solid', 'dashed', 'dotted']), // line style
  bs: asLookup(['solid', 'dashed']), // border style
});

/** Halo slots available to consumers. */
export const PUBLIC_HALO_KEYS = Object.freeze(
  Array.from({ length: 10 }, (_unused, index) => `ha${index}`)
);

/** Halo slots reserved for internal use (selection, hover and similar). */
export const INTERNAL_HALO_KEYS = Object.freeze(
  Array.from({ length: 5 }, (_unused, index) => `_ha${index}`)
);

export const ALL_HALO_KEYS = Object.freeze([...INTERNAL_HALO_KEYS, ...PUBLIC_HALO_KEYS]);

export const RESERVED_HALO_KEYS = asLookup(ALL_HALO_KEYS);

/** Every property that participates in styling and style animation. */
export const STYLABLE_PROPERTIES = new Set([
  'b', 'bs', 'bw', 'c', 'e', 'fb', 'fbc', 'fc', 'ff', 'fi', 'fs', 're', 'tc', 'u',
  ...PUBLIC_HALO_KEYS,
]);

/** Default donut style. The 12-colour ramp is ColorBrewer Paired. */
export const DONUT_DEFAULTS = Object.freeze({
  b: 'rgb(255, 255, 255)',
  bw: 2,
  c: Object.freeze([
    '#a6cee3', '#1f78b4', '#b2df8a', '#33a02c', '#fb9a99', '#e31a1c',
    '#fdbf6f', '#ff7f00', '#cab2d6', '#6a3d9a', '#ffff99', '#b15928',
  ]),
  w: 10,
});

export const LABEL_BOX_DEFAULTS = Object.freeze({
  margin: STYLE.defaultLabelMargin,
  padding: STYLE.defaultLabelPadding,
});

/**
 * Baseline value for a property, used when an update clears it.
 *
 * `existing` supplies colours to fade to fully transparent, so a removed
 * element animates out rather than disappearing.
 *
 * @returns {*} the default, or undefined when the property has none
 */
export function defaultForProperty(property, existing) {
  switch (property) {
    case 'e': // scale
    case 'w': // width
    case 'h': // height
      return 1;

    case 'fs': // font size
      return DEFAULT_FONT_SIZE;

    case 'off': // offset
    case 'b1': // end-1 arrow size
    case 'b2': // end-2 arrow size
    case 'x':
    case 'y':
      return 0;

    case 'bw': // border width
      return STYLE.defaultBorderWidth;

    case 'donut': {
      const donut = mergeInto({ v: [] }, cloneDeep(DONUT_DEFAULTS));
      if (existing) {
        if (existing.b) donut.b = fade(existing.b, 0);
        if (Array.isArray(existing.c)) {
          existing.c.forEach((colour, index) => {
            donut.c[index] = fade(colour, 0);
          });
        }
      }
      return donut;
    }

    case 'fi': // font icon
      return { c: 'black', t: '' };

    case 'oc': // open combo
      return DEFAULT_OPEN_COMBO_STYLE;

    case 'c': // colour
    case 'b': // border colour
      return NAMED_COLORS.midgrey;

    case 'fc': // font colour
      return NAMED_COLORS.black;

    case 'fbc': // font background colour
      return NAMED_COLORS.textback;

    default:
      // Halo slots fade to transparent and collapse to zero size.
      if (PUBLIC_HALO_KEYS.includes(property)) {
        return {
          c: existing && existing.c ? fade(existing.c, 0) : 'rgba(0, 0, 0, 0)',
          r: 0,
          w: 0,
        };
      }
      return undefined;
  }
}

/** A positive, finite `maxLength`, or undefined when unset or invalid. */
export function maxLabelLength(options) {
  if (options && isFiniteNumber(options.maxLength) && options.maxLength > 0) {
    return options.maxLength;
  }
  return undefined;
}

/* ------------------------------------------------- combo flag propagation */

/**
 * Spreads a boolean flag (selection, hover, filtering) from nodes onto the
 * links that touch them, then reconciles the combo links that aggregate those
 * links.
 *
 * @param {Record<string, object>} nodes
 * @param {Record<string, object>} links
 * @param {string} flag              property name being propagated
 * @param {Set<string>} [changed]    accumulates the ids that were modified
 * @returns {Set<string>} `changed`
 */
export function propagateFlagThroughCombos(nodes, links, flag, changed = new Set()) {
  const comboParentsToRecheck = {};
  flagLinksTouchingFlaggedNodes(flag, nodes, links, comboParentsToRecheck, changed);
  resolveComboLinkFlags(comboParentsToRecheck, flag, links, changed);
  return changed;
}

/** Sets the flag on any link whose either endpoint carries it. */
function flagLinksTouchingFlaggedNodes(flag, nodes, links, comboParentsToRecheck, changed) {
  forEachValue(links, (link, key) => {
    const touchesFlaggedNode = nodes[link.id1][flag] === true || nodes[link.id2][flag] === true;
    if (!touchesFlaggedNode || link[flag] === true) return;

    link[flag] = true;
    const { parentId } = link;
    if (parentId && links[parentId]) comboParentsToRecheck[parentId] = true;
    changed.add(key);
  });
}

/**
 * A combo link carries the flag only when *every* link it aggregates does;
 * otherwise the flag is removed.
 */
function resolveComboLinkFlags(comboParentsToRecheck, flag, links, changed) {
  Object.keys(comboParentsToRecheck).forEach(comboId => {
    const comboLink = links[comboId];

    if (comboLink._combo.linkIds.every(linkId => links[linkId][flag])) {
      comboLink[flag] = true;
      changed.add(comboId);
    } else if (comboLink[flag] !== undefined) {
      delete comboLink[flag];
      changed.add(comboId);
    }
  });
}
