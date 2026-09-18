/**
 * Style colour preparation, interpolation, and rebuild classification.
 *
 * Refactored from the minified bundle:
 *   AM -> prepareStyleColours       wM -> prepareAnimationColours
 *   MM -> interpolateStyleValue     IM -> interpolateDonutStyle
 *   EM -> interpolateNestedStyle    SM -> styleChangeSeverity
 *   LM -> ANIMATABLE_PROPERTIES     BM -> PAINT_REBUILD_PROPERTIES
 *   TM -> ENDPOINT_PROPERTIES       RM -> PROPERTY_INTERPOLATORS
 */

import { hslaToRgbaString, parseColorChannels, toHsla } from '../core/color.js';
import { forEachValue, interpolate, toIdLookup } from '../chart/coreUtils.js';
import { ALL_HALO_KEYS, COLOUR_PROPERTIES } from './styleProperties.js';

export const ANIMATABLE_PROPERTIES = Object.freeze(toIdLookup([
  ...ALL_HALO_KEYS,
  'b', 'b1', 'b2', 'bw', 'c', 'c2', 'donut', 'e', 'fbc', 'fc', 'fi', 'fs',
  'h', 'n', 'oc', 'off', 'r', 'w', 'x', 'y', '_combo', 't1', 't2',
  'comboScale', 'v',
]));

export const PAINT_REBUILD_PROPERTIES = Object.freeze(toIdLookup([
  ...ALL_HALO_KEYS, 'b', 'c', 'fbc', 'fc',
]));

export const ENDPOINT_PROPERTIES = Object.freeze({ t1: true, t2: true });

const isPlainObject = value =>
  typeof value === 'object' && value !== null &&
  !(value instanceof Date) && !Array.isArray(value);

/** Mutates both style trees, replacing animatable colours with HSLA tuples. */
export function prepareStyleColours(startStyle, endStyle) {
  forEachValue(endStyle, (endValue, property) => {
    let startValue = startStyle[property];

    if (isPlainObject(startValue) && isPlainObject(endValue)) {
      prepareStyleColours(startValue, endValue);
    } else if (COLOUR_PROPERTIES[property] && ANIMATABLE_PROPERTIES[property]) {
      if (Array.isArray(startValue)) {
        const length = Math.max(endValue.length, startValue.length);
        for (let index = 0; index < length; index += 1) {
          const targetColour = endValue[index];
          const sourceColour = startValue[index];
          if (parseColorChannels(targetColour).length || !targetColour) {
            endStyle[property][index] = toHsla(targetColour || sourceColour);
            startStyle[property][index] = toHsla(sourceColour || targetColour);
          }
        }
      } else if (parseColorChannels(endValue).length) {
        startValue = parseColorChannels(startValue).length ? startValue : endValue;
        startStyle[property] = toHsla(startValue);
        endStyle[property] = toHsla(endValue);
      }
    }
  });
}

/** Prepares corresponding style records in argument order `(start, end)`. */
export function prepareAnimationColours(startStyles, endStyles) {
  for (let index = 0; index < endStyles.length; index += 1) {
    prepareStyleColours(startStyles[index], endStyles[index]);
  }
}

/** Interpolates numbers and HSLA tuples; all other values switch to the end value. */
export function interpolateStyleValue(startValue, endValue, progress) {
  if (typeof startValue === 'number' && typeof endValue === 'number') {
    return interpolate(progress, 0, 1, startValue, endValue);
  }

  if (Array.isArray(startValue)) {
    let hue;
    if (Math.abs(startValue[0] - endValue[0]) > 0.5) {
      hue = startValue[0] < endValue[0]
        ? interpolateStyleValue(1 + startValue[0], endValue[0], progress)
        : interpolateStyleValue(startValue[0], 1 + endValue[0], progress);
      hue -= Math.floor(hue);
    } else {
      hue = interpolateStyleValue(startValue[0], endValue[0], progress);
    }

    return hslaToRgbaString([
      hue,
      interpolateStyleValue(startValue[1], endValue[1], progress),
      interpolateStyleValue(startValue[2], endValue[2], progress),
      interpolateStyleValue(startValue[3], endValue[3], progress),
    ]);
  }

  return endValue;
}

export function interpolateDonutStyle(startDonut, endDonut, progress) {
  const result = {};
  forEachValue(startDonut, (startValue, property) => {
    if (!(property in endDonut)) {
      result[property] = startValue;
      return;
    }

    if (property === 'c') {
      result.c = endDonut.c.map((colour, index) =>
        interpolateStyleValue(startValue[index], colour, progress));
    } else if (property === 'v') {
      result.v = [];
      if (startDonut.v) {
        const length = Math.max(startDonut.v.length, endDonut.v.length);
        for (let index = 0; index < length; index += 1) {
          result.v[index] = interpolateStyleValue(
            startDonut.v[index] || 0,
            endDonut.v[index] || 0,
            progress
          );
        }
      } else {
        for (let index = 0; index < endDonut.v.length; index += 1) result.v[index] = 0;
      }
    } else {
      result[property] = interpolateStyleValue(startDonut[property], endDonut[property], progress);
    }
  });
  return result;
}

export function interpolateNestedStyle(startStyle, endStyle, progress) {
  const result = {};
  forEachValue(startStyle, (startValue, property) => {
    result[property] = property in endStyle
      ? ANIMATABLE_PROPERTIES[property]
        ? interpolateStyleValue(startStyle[property], endStyle[property], progress)
        : endStyle[property]
      : startValue;
  });
  return result;
}

/** Returns rebuild severity 1–4; larger values require progressively deeper work. */
export function styleChangeSeverity(property, value) {
  if (property === 'x' || property === 'y') return 1;
  if (property === 'e') return 2;
  if (PAINT_REBUILD_PROPERTIES[property] || (
    property === 'fi' && isPlainObject(value) &&
    Object.keys(value).length === 1 && value.c !== null && value.c !== undefined
  )) return 3;
  return 4;
}

export const PROPERTY_INTERPOLATORS = Object.assign(
  Object.fromEntries(
    [...ALL_HALO_KEYS, 'fi', 'oc', '_combo', 't1', 't2']
      .map(property => [property, interpolateNestedStyle])
  ),
  { donut: interpolateDonutStyle }
);
