/**
 * Primitive descriptors and application of item styles to widget models.
 *
 * Refactored from the minified bundle:
 *   YM -> makeCircleDescriptor      ZM -> makeRectangleDescriptor
 *   DM -> hasVisibleBorder          OM -> makeBorderDescriptor
 *   PM -> ID_SUFFIX_SEPARATOR       FM -> makeHaloDescriptors
 *   GM -> applyItemStyleToWidget
 */

import { ID_SUFFIX_SEPARATOR, PrimitiveType, STYLE } from '../core/constants.js';
import { toArray } from '../chart/coreUtils.js';
import { mapNonZero } from '../geometry/geometry.js';
import { ALL_HALO_KEYS } from './styleProperties.js';

/** Argument order: `(id, x, y, radius, border, fill, content)`. */
export function makeCircleDescriptor(id, x, y, radius, border, fill, content) {
  return { id, type: PrimitiveType.circle, x, y, r: radius, border, fill, content };
}

/** Argument order: `(id, x1, y1, x2, y2, content, border, fill, cornerRadii)`. */
export function makeRectangleDescriptor(
  id, x1, y1, x2, y2, content, border, fill, cornerRadii
) {
  const halfHeight = (y2 - y1) / 2;
  const halfWidth = (x2 - x1) / 2;
  return {
    id,
    type: PrimitiveType.rectangle,
    x1,
    y1,
    x2,
    y2,
    border,
    fill,
    content,
    // PORT REPAIR. Artifact 20588 clamps through the shared `ge` helper, ported as `mapNonZero`:
    //   `cornerRadii: ge(l, t => Math.min(t, c, u))`
    // and `ge` (artifact 412) short-circuits a zero radius without calling the mapper:
    //   `return null == t ? undefined : t.map((t, n, o) => 0 === t ? 0 : e(t, n, o));`
    // The inlined `cornerRadii?.map(...)` this replaces dropped that short-circuit, so a zero radius on
    // an inverted rectangle (x2 < x1 or y2 < y1, hence a negative half-extent) came out negative
    // instead of zero. `mapNonZero` is already the port of `ge` and is used by `itemGenerator.js`.
    cornerRadii: mapNonZero(cornerRadii, radius => Math.min(radius, halfHeight, halfWidth)),
  };
}

export function hasVisibleBorder(style) {
  const { b: colour, bw: width = STYLE.defaultBorderWidth } = style;
  return !!(colour && width > 0);
}

/** Argument order: `(style, widthScale = 1)`. */
export function makeBorderDescriptor(style, widthScale = 1) {
  const {
    b: colour,
    bs: borderStyle = STYLE.defaultBorderStyle,
    bw: width = STYLE.defaultBorderWidth,
  } = style;
  if (hasVisibleBorder(style)) return { colour, style: borderStyle, width: width * widthScale };
  return undefined;
}

const isOpenCombo = style => style._combo?.open || false;

/** Builds halo circles and caches the absence of halos on `style._noHalos`. */
export function makeHaloDescriptors(style) {
  if (isOpenCombo(style) || style._noHalos) return undefined;

  const halos = [];
  let hasNoHalos = true;
  for (const haloKey of ALL_HALO_KEYS) {
    const halo = style[haloKey];
    if (!halo) continue;

    hasNoHalos = false;
    const id = `${style.id}${ID_SUFFIX_SEPARATOR}${haloKey}`;
    const { r: radius, w: width } = halo;
    const [border, fill] = width / 2 >= radius
      ? [undefined, halo.c]
      : [{ colour: halo.c, width }, undefined];
    halos.push(makeCircleDescriptor(id, 0, 0, radius + width / 2, border, fill));
  }

  style._noHalos = hasNoHalos;
  return halos;
}

/** Mutates and returns `widget`; argument order is `(widget, itemStyle)`. */
export function applyItemStyleToWidget(widget, itemStyle) {
  if (itemStyle.b && widget.body?.border?.colour) widget.body.border.colour = itemStyle.b;
  if (itemStyle.c && widget.body?.fill) widget.body.fill = itemStyle.c;

  if (itemStyle.fbc || itemStyle.fc) {
    const textStyles = typeof itemStyle.t === 'string' ? [{ t: itemStyle.t }] : toArray(itemStyle.t);
    widget.labels.forEach((label, index) => {
      if (itemStyle.fbc && !textStyles[index]?.fbc) label.fill = itemStyle.fbc;
      if (itemStyle.fc && !textStyles[index]?.fc) {
        label.content.forEach(fragment => {
          fragment.colour = itemStyle.fc;
        });
      }
    });
  }

  const content = widget.body?.content;
  if (
    itemStyle.fi && content &&
    !(!Array.isArray(content) && Object.prototype.hasOwnProperty.call(content, 'url')) &&
    content.isFontIcon
  ) content.colour = itemStyle.fi.c;

  widget.halos = makeHaloDescriptors(itemStyle);
  return widget;
}
