/**
 * Colour parsing and manipulation.
 *
 * Refactored from the minified bundle:
 *   hn -> NAMED_COLORS         gn -> rgb            pn -> rgba
 *   An -> parseColorChannels   wn -> getAlpha
 *   Mn -> toHsla               In -> hslaToRgbaString
 *   En -> applyOpacity         kn -> toHex
 *   Cn -> randomColor          Sn -> combinedOpacity
 *   Ln -> rgbToHsl             Bn -> hueToChannel
 *   Tn -> hslToRgb             Rn -> fade
 *   Yn -> toRgbaChannels       Zn -> toRgbaChannelsCached
 *   Dn -> clearColorCaches     On -> scaleLightness
 *   Pn -> scaleAlpha           Fn -> toColorAndOpacity
 *
 * Several of these were corrupted in the bundle (arguments replaced by string
 * literals lifted from the API-name arrays, e.g. `Ln("arrange","createLink",
 * "filter")` and `parseFloat("range")`). They are restored here to what the
 * surrounding code clearly intends.
 */

const GREY = 'rgb(128, 128, 128)';

export const NAMED_COLORS = Object.freeze({
  aqua: 'rgb(0, 255, 255)',
  black: 'rgb(0, 0, 0)',
  blue: 'rgb(0, 0, 255)',
  fuchsia: 'rgb(255, 0, 255)',
  green: 'rgb(0, 128, 0)',
  grey: GREY,
  gray: GREY,
  lime: 'rgb(0, 255, 0)',
  maroon: 'rgb(128, 0, 0)',
  navy: 'rgb(0, 0, 128)',
  olive: 'rgb(128, 128, 0)',
  orange: 'rgb(255,165,0)',
  purple: 'rgb(128, 0, 128)',
  red: 'rgb(255, 0, 0)',
  silver: 'rgb(192, 192, 192)',
  teal: 'rgb(0, 128, 128)',
  yellow: 'rgb(255, 255, 0)',
  white: 'rgb(255, 255, 255)',

  // Brand / semantic palette
  ci: 'rgb(0, 174, 239)',
  cia: 'rgba(0, 174, 239, 0.5)',
  graphviz: 'rgb(88, 89, 91)',
  midgrey: 'rgb(145, 146, 149)',
  darkmodegrey: 'rgba(221, 221, 221, 0.5)',
  darkmodeblue: 'rgb(45, 56, 63)',
  lightgrey: 'rgb(208, 209, 211)',
  darkmodedefault: 'rgb(255, 222, 189)',
  edit: 'rgb(114, 179, 0)',
  attention: 'rgb(220, 0, 0)',
  information: 'rgb(0, 150, 255)',
  description: 'rgb(255, 175, 0)',
  textback: 'rgba(255,255,255,0.6)',
  transparent: 'rgba(255,255,255,0.0)',
  touch: 'rgba(255,0,0,0.6)',
});

/**
 * artifact:655, transcribed character for character.
 *
 * PORT ERROR, REPAIRED. This reconstruction previously wrote both patterns loosely, as
 *
 *   const RGB_PATTERN  = /^(?:rgb)?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i;
 *   const RGBA_PATTERN = /^(?:rgba)?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*([\d.]+)\s*\)$/i;
 *
 * and that disagrees with the artifact in three observable ways. The artifact spells each channel as
 * an explicit 0-255 alternation, not `\d{1,3}`; it allows at most ONE space either side of a comma
 * (`\s?`, not `\s*`); and its alpha group is the closed set `(0|1|0\.\d{0,20}|1\.0)` rather than
 * `[\d.]+`. It also has no whitespace allowance before the closing paren of the rgba form.
 *
 * The difference is not cosmetic — an unmatched pattern makes `parseColorChannels` return `[]`, which
 * is a different answer, not a stricter one:
 *
 *   parseColorChannels('rgb(300, 0, 0)')   artifact []            loose port [300, 0, 0]
 *   parseColorChannels('rgb(  1, 2, 3)')   artifact []            loose port [1, 2, 3]
 *   parseColorChannels('rgba(0,0,0,.5)')   artifact []            loose port [0, 0, 0, 0.5]
 *   parseColorChannels('rgba(0,0,0,1.5)')  artifact []            loose port [0, 0, 0, 1.5]
 *
 * Every entry of `NAMED_COLORS` above still matches, which is the corroboration that the strict
 * reading is the right one: the table is written with exactly one space after each comma, and the
 * `rgba` entries put no space before the closing paren. The alternation and the `\s?` were written
 * to accept that table and nothing sloppier.
 */
const RGB_PATTERN =
  /^(?:rgb)?\(\s?([0-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-5])\s?,\s?([0-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-5])\s?,\s?([0-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-5])\s?\)$/i;
const RGBA_PATTERN =
  /^(?:rgba)?\(\s?([0-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-5])\s?,\s?([0-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-5])\s?,\s?([0-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-5]),\s?(0|1|0\.\d{0,20}|1\.0)\)$/i;
const HEX_SHORT_PATTERN = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const HEX_LONG_PATTERN = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

/* -------------------------------------------------------------- caches */

let fadeCache = {};
let rgbaChannelsCache = {};

export function clearColorCaches() {
  fadeCache = {};
  rgbaChannelsCache = {};
}

/* ------------------------------------------------------- construction */

export function rgb(red, green, blue) {
  return `rgb(${red},${green},${blue})`;
}

export function rgba(red, green, blue, alpha) {
  return `rgba(${red},${green},${blue},${alpha})`;
}

/* ----------------------------------------------------------- parsing */

/**
 * Parses a named colour, `rgb()`, `rgba()`, `#rgb` or `#rrggbb` into
 * `[red, green, blue]` plus `alpha` when the input carried one.
 * Returns `[]` for unrecognised input.
 *
 * @returns {number[]} `[r, g, b]` or `[r, g, b, a]`
 */
export function parseColorChannels(color) {
  if (typeof color !== 'string') return [];

  const normalized = NAMED_COLORS[color.toLowerCase()] || color;

  const rgbMatch = normalized.match(RGB_PATTERN);
  if (rgbMatch) {
    return [1, 2, 3].map(group => parseInt(rgbMatch[group], 10));
  }

  const rgbaMatch = normalized.match(RGBA_PATTERN);
  if (rgbaMatch) {
    const channels = [1, 2, 3].map(group => parseInt(rgbaMatch[group], 10));
    channels.push(Number.parseFloat(rgbaMatch[4]));
    return channels;
  }

  let hexMatch = normalized.match(HEX_LONG_PATTERN);
  if (!hexMatch) {
    const shortMatch = normalized.match(HEX_SHORT_PATTERN);
    // #abc expands to #aabbcc
    if (shortMatch) hexMatch = [null, ...[1, 2, 3].map(group => shortMatch[group].repeat(2))];
  }
  if (hexMatch) {
    return [1, 2, 3].map(group => parseInt(hexMatch[group], 16));
  }

  return [];
}

/** Alpha in [0, 1]; opaque (1) when the colour carries no alpha channel. */
export function getAlpha(color) {
  if (color === 'transparent') return 0;
  const channels = parseColorChannels(color);
  return channels.length === 4 ? channels[3] : 1;
}

/** `[red, green, blue, alpha]` with alpha always present. */
export function toRgbaChannels(color) {
  const [red, green, blue] = parseColorChannels(color);
  return [red, green, blue, Math.floor(255 * getAlpha(color))];
}

/** Cached variant; pass `skipCache` for one-off colours. */
export function toRgbaChannelsCached(color, skipCache = false) {
  if (!color) return undefined;
  if (skipCache) return toRgbaChannels(color);

  if (!rgbaChannelsCache[color]) rgbaChannelsCache[color] = toRgbaChannels(color);
  return rgbaChannelsCache[color];
}

export function toHex(color) {
  return parseColorChannels(color)
    .slice(0, 3)
    .map(channel => channel.toString(16).padStart(2, '0'))
    .join('');
}

/* ------------------------------------------------------ HSL conversion */

/** @returns {[number, number, number]} hue, saturation, lightness — all in [0, 1]. */
export function rgbToHsl(red, green, blue) {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;

  if (max === min) return [0, 0, lightness];

  const span = max - min;
  const saturation = lightness > 0.5 ? span / (2 - max - min) : span / (max + min);

  let hue;
  if (max === r) hue = (g - b) / span + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / span + 2;
  else hue = (r - g) / span + 4;

  return [hue / 6, saturation, lightness];
}

/** Resolves one RGB channel from the HSL intermediate terms. */
function hueToChannel(low, high, hueOffset) {
  let hue = hueOffset;
  if (hue < 0) hue += 1;
  if (hue > 1) hue -= 1;

  if (hue < 1 / 6) return low + (high - low) * 6 * hue;
  if (hue < 1 / 2) return high;
  if (hue < 2 / 3) return low + (high - low) * (2 / 3 - hue) * 6;
  return low;
}

/** @returns {[number, number, number]} red, green, blue in [0, 255]. */
export function hslToRgb(hue, saturation, lightness) {
  if (saturation === 0) {
    const channel = Math.round(255 * lightness);
    return [channel, channel, channel];
  }

  const high =
    lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
  const low = 2 * lightness - high;

  return [
    Math.round(255 * hueToChannel(low, high, hue + 1 / 3)),
    Math.round(255 * hueToChannel(low, high, hue)),
    Math.round(255 * hueToChannel(low, high, hue - 1 / 3)),
  ];
}

/** `[hue, saturation, lightness, alpha]`. */
export function toHsla(color) {
  const [red, green, blue] = parseColorChannels(color);
  return [...rgbToHsl(red, green, blue), getAlpha(color)];
}

/** Inverse of `toHsla`. */
export function hslaToRgbaString([hue, saturation, lightness, alpha]) {
  const [red, green, blue] = hslToRgb(hue, saturation, lightness);
  return rgba(red, green, blue, alpha);
}

/* --------------------------------------------------------- adjustment */

/** Multiplies the existing alpha by `opacity`. Results are cached. */
export function fade(color, opacity) {
  if (!color) return undefined;
  if (opacity === null || opacity === 1) return color;

  const cacheKey = `${color}|${opacity}`;
  if (!fadeCache[cacheKey]) {
    const [red, green, blue] = parseColorChannels(color);
    fadeCache[cacheKey] = rgba(red, green, blue, getAlpha(color) * opacity);
  }
  return fadeCache[cacheKey];
}

/** Uncached shortcut that skips work entirely at full opacity. */
export function applyOpacity(color, opacity) {
  return opacity === 1 ? color : fade(color, opacity);
}

export function scaleLightness(color, factor) {
  const [red, green, blue, alpha] = parseColorChannels(color);
  const [hue, saturation, lightness] = rgbToHsl(red, green, blue);
  const [nextRed, nextGreen, nextBlue] = hslToRgb(hue, saturation, Math.min(lightness * factor, 1));

  return alpha === undefined
    ? rgb(nextRed, nextGreen, nextBlue)
    : rgba(nextRed, nextGreen, nextBlue, alpha);
}

export function scaleAlpha(color, factor) {
  const [red, green, blue, alpha] = parseColorChannels(color);
  return rgba(red, green, blue, Math.min((alpha ?? 1) * factor, 1));
}

/** Splits a colour into an opaque `colour` plus a separate `opacity`. */
export function toColorAndOpacity(color, opacity = 1) {
  const channels = parseColorChannels(color);
  const [red, green, blue] = channels;
  return {
    colour: rgb(red, green, blue),
    opacity: channels.length === 4 ? channels[3] * opacity : opacity,
  };
}

/**
 * Effective opacity for an item drawn with a background and/or glyph layer.
 * Never returns exactly 0, so the item still hit-tests.
 */
export function combinedOpacity(layers, backgroundOpacity, glyphOpacity) {
  let opacity = null;

  if (layers) {
    if (layers.bg && layers.gh) opacity = backgroundOpacity * glyphOpacity;
    else if (layers.bg) opacity = backgroundOpacity;
    else if (layers.gh) opacity = glyphOpacity;
  }

  return opacity === 0 ? 0.000001 : opacity;
}

/** Random mid-range colour, avoiding any key already present in `taken`. */
export function randomColor(taken) {
  const channel = () => Math.floor(239 * Math.random()) + 1;
  const color = rgb(channel(), channel(), channel());
  return taken && color in taken ? randomColor(taken) : color;
}
