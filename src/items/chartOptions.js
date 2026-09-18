/**
 * Chart option defaults, validation, and working out what a change requires.
 *
 * Setting options does two jobs at once. Each incoming value is **validated and normalised** — a bad value degrades
 * to its default rather than throwing — and each *changed* option contributes to a set of **side effects** the caller
 * must perform: redraw, rebuild the overlays, reset link offsets, and so on. That set is why this is not just a
 * merge: the caller cannot know which changes need which work without this table.
 *
 * A recurring shape throughout: `isPlainObject(value) ? applyDefaults(value, defaults()) : defaults()`. A partial
 * object is filled in, and anything that is not an object at all is discarded entirely rather than coerced.
 *
 * Refactored from the minified bundle:
 *   jx -> COLOUR_OPTIONS           Kx -> OPTIONS_NEEDING_REDRAW   Hx -> OPTIONS_NEEDING_OVERLAY_UPDATE
 *   Qx -> DEFAULT_CONTROL_COLOUR   Jx -> DEFAULT_AGGREGATE_LINKS
 *   _x -> defaultBand              qx -> defaultBands             $x -> defaultCombos
 *   tv -> defaultDrag              ev -> defaultRendering         nv -> defaultLinkStyle
 *   ov -> defaultLogo              iv -> defaultNavigation        rv -> defaultOverview
 *   sv -> defaultTruncateLabels    av -> createChartOptions
 */

import {
  applyDefaults, cloneDeep, deepEqual, forEachValue, isFiniteNumber, toArray,
} from '../chart/coreUtils.js';
import { NAMED_COLORS, parseColorChannels } from '../core/color.js';
import { FALLBACK_FONT_FAMILY, primaryFontFamily } from '../chart/textMeasurement.js';
import { ARROW_SIZES } from '../render/arrowheads.js';

/** True for a plain object — not null, not a Date, not an array. */
const isPlainObject = value => !(typeof value !== 'object'
  || value === null
  || value instanceof Date
  || Array.isArray(value));

/**
 * Options that are only accepted when they parse as a colour.
 *
 * An unparseable colour is **ignored**, leaving the previous value, rather than falling back to a default. Silently
 * resetting a colour the caller had deliberately set would be worse than keeping it.
 */
export const COLOUR_OPTIONS = new Set([
  'backColour', 'selectionColour', 'selectionFontColour', 'controlColour',
]);

/** Changing any of these requires a full redraw. */
export const OPTIONS_NEEDING_REDRAW = new Set([
  'arrows', 'backgroundAlpha', 'combos', 'fontFamily', 'iconFontFamily', 'imageAlignment',
  'labelOffset', 'linkStyle', 'linkEnds', 'maxItemZoom', 'selectedLink', 'selectedNode',
  'selectionColour', 'selectionFontColour', 'truncateLabels', '_rendering',
]);

/** Changing any of these requires the overlays to be rebuilt. */
export const OPTIONS_NEEDING_OVERLAY_UPDATE = new Set([
  'backColour', 'bands', 'controlColour', 'controlTheme', 'navigation', 'logo', 'overview',
  'watermark', 'fontFamily',
]);

/** Named side effects for options that need something specific done. */
export const SIDE_EFFECTS_BY_OPTION = {
  controlColour: 'updateControlColour',
  controlTheme: 'updateControlColour',
  imageAlignment: 'updateAlignmentRecords',
  handMode: 'handMode',
  _showShadowCanvas: 'toggleShadowCanvas',
};

export const DEFAULT_CONTROL_COLOUR = NAMED_COLORS.midgrey;
export const DEFAULT_AGGREGATE_LINKS = false;

/* ------------------------------------------------------------------ default factories */

/** One background band. `x`/`w` are a percentage span across the chart. */
export const defaultBand = () => ({ fb: false, fc: 'lightgrey', x: 0, w: 100 });

/** Bands are drawn at the top by default, so they read as a header rather than a footer. */
export const defaultBands = () => ({ bands: [], bottom: false, top: true });

export const defaultCombos = () => ({ shape: 'circle' });

/** Link dragging is off by default; boundary panning is on. */
export const defaultDrag = () => ({ links: false, panAtBoundary: true });

/** Renderer diagnostics, all off except the view-culling optimisation. */
export const defaultRendering = () => ({
  showTextAtlas: false,
  showFontIconAtlas: false,
  showImageAtlas: false,
  canvasSkipItemsOutOfView: true,
  disableFloatTexture: false,
});

export const defaultLinkStyle = () => ({
  glyphs: 'horizontal',
  transition: 0.75,
  inline: false,
  path: 'direct',
});

/** `u` is the image URL, left undefined so "no logo" is distinguishable from a blank one. */
export const defaultLogo = () => ({ p: 'ne', u: undefined, x: 0, y: 0 });

export const defaultNavigation = (shown = true) => ({ shown, p: 'nw', x: 0, y: 0 });

/** The overview is hidden by default but its icon is shown, so it can be opened. */
export const defaultOverview = (icon = true) => ({ icon, p: 'se', shown: false, size: 100 });

export const defaultTruncateLabels = () => ({ maxLength: 30, showOnHover: true });

/** Every chart option, at its default. */
function defaultChartOptions() {
  return {
    aggregateLinks: DEFAULT_AGGREGATE_LINKS,
    arrows: 'normal',
    backColour: undefined,
    backgroundAlpha: 0.2,
    bands: defaultBands(),
    combos: defaultCombos(),
    controlColour: DEFAULT_CONTROL_COLOUR,
    controlTheme: 'light',
    defaultStyles: undefined,
    drag: defaultDrag(),
    dragPan: true,
    fontFamily: FALLBACK_FONT_FAMILY,
    gradient: undefined,
    handMode: false,
    hover: 150,
    iconFontFamily: FALLBACK_FONT_FAMILY,
    imageAlignment: {},
    labelOffset: 0,
    linkEnds: { spacing: 'tight', avoidLabels: true },
    _linkSelection: true,
    linkStyle: defaultLinkStyle(),
    logo: undefined,
    marqueeLinkSelection: 'centre',
    maxItemZoom: undefined,
    minZoom: 0.05,
    navigation: defaultNavigation(),
    overview: defaultOverview(),
    _rendering: defaultRendering(),
    selectedLink: undefined,
    selectedNode: undefined,
    selectionColour: undefined,
    selectionFontColour: undefined,
    selfLinks: false,
    _showShadowCanvas: false,
    zoom: { adaptiveStyling: true },
    truncateLabels: undefined,
    watermark: { fb: true },
    gestures: true,
  };
}

/**
 * Creates the option store.
 *
 * @param {(style: object) => void} validateStyle called on style-shaped options, which it normalises in place
 * @param {() => number} maxOverviewSize the largest overview size the current chart can take
 */
export function createChartOptions(validateStyle, maxOverviewSize) {
  const options = defaultChartOptions();

  /** Validates a style-shaped option in place, then keeps it. */
  const asStyle = (value) => {
    if (isPlainObject(value)) validateStyle(value);
    return value;
  };

  /** Truthy when the value names at least one usable colour. */
  const isColour = value => !!parseColorChannels(value).length;

  const validators = {
    /**
     * Either a boolean, or an object naming what to aggregate by. Unknown keys are dropped
     * rather than passed through, so a typo cannot reach the aggregation code.
     */
    aggregateLinks: (value) => {
      if (typeof value === 'boolean') return value;
      if (!isPlainObject(value)) return DEFAULT_AGGREGATE_LINKS;

      const accepted = {};
      if ('aggregateBy' in value && typeof value.aggregateBy === 'string') {
        accepted.aggregateBy = value.aggregateBy;
      }
      if ('aggregateByDirection' in value && typeof value.aggregateByDirection === 'boolean') {
        accepted.aggregateByDirection = value.aggregateByDirection;
      }
      return accepted;
    },

    // A known arrow style, identified by having a size defined for it.
    arrows: value => (isFiniteNumber(ARROW_SIZES[value]) ? value : 'normal'),

    backgroundAlpha: value => (
      isFiniteNumber(value) && value >= 0 && value <= 1 ? value : 0.2
    ),

    bands: (value) => {
      if (!isPlainObject(value)) return defaultBands();

      const merged = applyDefaults(value, defaultBands());
      if (merged.bands) {
        merged.bands = toArray(merged.bands);
        for (let at = 0; at < merged.bands.length; at++) {
          merged.bands[at] = applyDefaults(merged.bands[at], defaultBand());
        }
      }
      return merged;
    },

    combos: (value) => {
      if (!isPlainObject(value)) return defaultCombos();

      const merged = applyDefaults(value, defaultCombos());
      if (['circle', 'rectangle'].indexOf(merged.shape) === -1) {
        merged.shape = defaultCombos().shape;
      }
      return merged;
    },

    // Any truthy value is taken as given; the colour check happens in the setter.
    controlColour: value => value || DEFAULT_CONTROL_COLOUR,

    controlTheme: value => (value === 'dark' ? 'dark' : 'light'),

    /**
     * Only four keys are recognised, and each must be the right shape. **Anything else is set to
     * `undefined` rather than deleted**, so the key remains present — which matters because
     * `applyDefaults` elsewhere treats a present-but-undefined key differently from an absent one.
     */
    defaultStyles: (value) => {
      if (!isPlainObject(value)) return value;

      forEachValue(value, (entry, key) => {
        const recognised = ['openCombos', 'comboLinks', 'comboGlyph', 'comboGlyphOnOpen']
          .indexOf(key) !== -1;

        if (recognised) {
          // An explicit null combo glyph means "no glyph", which is a real setting.
          if (key === 'comboGlyph' && entry === null) return;
          if (key === 'comboGlyphOnOpen' && typeof entry === 'boolean') return;
          if (isPlainObject(entry)) {
            validateStyle(entry);
            return;
          }
        }

        value[key] = undefined;
      });

      return value;
    },

    drag: value => (isPlainObject(value)
      ? applyDefaults(value, defaultDrag())
      : value || defaultDrag()),

    fontFamily: primaryFontFamily,
    iconFontFamily: primaryFontFamily,

    linkStyle: (value) => {
      if (!isPlainObject(value)) return defaultLinkStyle();

      const merged = applyDefaults(value, defaultLinkStyle());
      const { transition, path } = merged;

      if (!isFiniteNumber(transition) || transition < 0 || transition > 1) {
        merged.transition = defaultLinkStyle().transition;
      }
      if (['direct', 'horizontal', 'vertical'].indexOf(path) === -1) {
        merged.path = defaultLinkStyle().path;
      }
      return merged;
    },

    // A bare string is taken as the logo's URL.
    logo: (value) => {
      if (isPlainObject(value)) return value;
      if (typeof value === 'string') return { ...defaultLogo(), u: value };
      return defaultLogo();
    },

    navigation: value => (isPlainObject(value)
      ? applyDefaults(value, defaultNavigation())
      : defaultNavigation(!!value)),

    overview: (value) => {
      if (!isPlainObject(value)) return defaultOverview(!!value);

      const merged = value;

      // Unusable colours become undefined so the renderer falls back rather than drawing nothing.
      merged.backColour = isColour(merged.backColour) ? merged.backColour : undefined;
      merged.borderColour = isColour(merged.borderColour) ? merged.borderColour : undefined;

      if (merged.size !== null && isFiniteNumber(merged.size) && merged.size >= 0) {
        // Clamped to leave at least one unit of chart visible.
        const largest = maxOverviewSize() - 1;
        merged.size = Math.max(0, Math.min(largest, merged.size));
      } else {
        // Cleared rather than kept — but note applyDefaults below then fills it back in from
        // the default, so an unusable size resolves to the DEFAULT size, not to no size.
        merged.size = undefined;
      }

      return applyDefaults(merged, defaultOverview());
    },

    selectedLink: asStyle,
    selectedNode: asStyle,

    // `true` turns truncation on at its defaults; anything else falsy turns it off entirely.
    truncateLabels: value => (isPlainObject(value)
      ? applyDefaults(value, defaultTruncateLabels())
      : (value ? defaultTruncateLabels() : undefined)),

    /**
     * Note this returns `undefined` for a non-object, unlike its siblings — so a truthy
     * non-object such as `true` **removes** the watermark rather than enabling a default one.
     */
    watermark: (value) => {
      if (!isPlainObject(value)) return undefined;

      const merged = value;
      merged.fc = merged.fc && isColour(merged.fc) ? merged.fc : undefined;
      merged.fbc = merged.fbc && isColour(merged.fbc) ? merged.fbc : undefined;
      return merged;
    },

    _rendering: value => (isPlainObject(value)
      ? applyDefaults(value, defaultRendering())
      : value),
  };

  /**
   * Applies a batch of options and reports what the change requires.
   *
   * Only options whose value actually **differs** are applied, which is what keeps the side-effect set minimal —
   * setting an option to what it already is costs nothing.
   *
   * A colour option is skipped when its value is a non-empty unparseable string: nullish is allowed through so a
   * colour can be cleared, but garbage leaves the previous colour intact.
   *
   * Two side effects are decided by comparing before and after rather than by key, because they depend on the
   * *resolved* value: `resetOffsets` when the link path changed, and `aggregateLinks` when aggregation changed. The
   * validators can rewrite both, so the raw incoming value is not enough to tell.
   *
   * @param {object} incoming
   * @param {(options: object, effects: Set<string>) => void} onChanged
   * @returns {object} a public copy of the options, private keys removed
   */
  function setChartOptions(incoming, onChanged) {
    if (!incoming) return cloneDeep(options, cloneDeep.filterUnderscores);

    const effects = new Set([]);

    const requested = cloneDeep(incoming);
    const pathBefore = options.linkStyle.path;
    const aggregateBefore = options.aggregateLinks;

    forEachValue(requested, (value, key) => {
      if (deepEqual(options[key], value)) return;

      // A colour option needs a usable colour, unless it is being cleared.
      const usable = !COLOUR_OPTIONS.has(key)
        || value === null || value === undefined
        || isColour(value);
      if (!usable) return;

      options[key] = validators[key] ? validators[key](value) : value;

      effects.add(SIDE_EFFECTS_BY_OPTION[key]);
      if (OPTIONS_NEEDING_REDRAW.has(key)) effects.add('markDirty');
      if (OPTIONS_NEEDING_OVERLAY_UPDATE.has(key)) effects.add('overlaysUpdated');
    });

    if (options.linkStyle.path !== pathBefore) effects.add('resetOffsets');
    if (options.aggregateLinks !== aggregateBefore) effects.add('aggregateLinks');

    onChanged(options, effects);

    return cloneDeep(options, cloneDeep.filterUnderscores);
  }

  /**
   * A public copy of the current options.
   *
   * LOST DECLARATION (GAPS §1). The artifact returns `getChartOptions: a`, and `a` is declared nowhere at this
   * scope — the only `a` in the function is a `const` local inside `setChartOptions`. Reconstructed from the
   * expression `setChartOptions` itself returns, `cloneDeep(options, cloneDeep.filterUnderscores)`, which appears
   * verbatim two lines above and is the only sensible meaning for a getter of this name. Higher confidence than most
   * lost declarations, because the intended expression is present elsewhere in the same function.
   */
  function getChartOptions() {
    return cloneDeep(options, cloneDeep.filterUnderscores);
  }

  return { setChartOptions, getChartOptions };
}
