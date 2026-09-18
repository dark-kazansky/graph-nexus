/**
 * Item normalizer: validates and coerces node/link/glyph/label properties
 * arriving from consumer code into the shapes the renderer expects.
 *
 * The policy throughout is "drop what you cannot understand": an invalid
 * property is deleted or set to undefined rather than throwing, so one bad
 * value cannot break a whole load.
 *
 * `allowPartial` distinguishes a full item specification from an incremental
 * update. Under a partial update, defaults are not filled in and sub-objects
 * such as halos only need one of their keys present.
 *
 * Refactored from the minified bundle's `or()` closure (lines 1503-1867).
 * Inner function mapping:
 *   o -> typeCheck                 i -> filterNodesAndLinks
 *   r -> normalizeEndDecoration    s -> normalizeFlow
 *   a -> coerceGlyphWidthFlag      l -> normalizeBorderRadius
 *   c -> normalizeBoxSpacing       u -> normalizeTextAlignment
 *   d -> normalizePosition         f -> normalizeLabelList
 *   h -> isLinkOrKnownNode         g -> ensureObject
 *   p -> detectAutoSizing          m -> ensureTypesInArray
 *   y -> coerceKnownProperties     b -> normalizeCoordinateBag
 *   x -> coerceNumber              v -> coerceNumberOrString
 *   A -> coerceString              w -> coerceBoolean
 *   M -> coerceColour              I -> coerceByCategory
 *   E -> normalizeFontIcon         k -> normalizeBorderWidth
 *   C -> coerceNumberOrStretch     S -> normalizeFontSize
 *   L -> reconcileWidthBounds      B -> normalizeTextWrap
 *   R -> toInteger                 Y -> isAngle
 *   Z -> usesAngularGlyphPositions D -> createGlyphDeduplicator
 *   O -> normalizeGlyphList        P -> normalizeHalos
 *   F -> normalizeDonut            G -> normalizeOpenCombo
 *   z -> normalizeBubble           V -> deleteIfListed
 *   X -> partitionNewItems         W -> setZeroXY
 *   N -> dropComboParentsWithChildren
 *   U -> keepLinksWithValidEnds    j -> hasValidEnds
 *
 * RECONSTRUCTED (declaration lost from the artifact, see GAPS.md):
 *   T -> isCompassDirection
 */

import { COMPASS_DIRECTIONS } from '../core/constants.js';
import { parseColorChannels } from '../core/color.js';
import { createGraphemeCache } from '../core/unicode.js';
import { DONUT_DEFAULTS, LABEL_BOX_DEFAULTS } from '../core/styleProperties.js';
import {
  alwaysTrue,
  applyDefaults,
  cloneDeep,
  firstCharacter,
  forEachValue,
  isFiniteNumber,
  isInteger,
  isString,
  toArray,
} from '../chart/coreUtils.js';
import { toPadding, toQuad } from '../core/geometry.js';

/**
 * The repeated inline guard in the original. Excludes arrays and Dates, both of
 * which are `typeof 'object'` but are not property bags.
 */
const isPlainObject = value =>
  typeof value === 'object' && value !== null && !(value instanceof Date) && !Array.isArray(value);

const isParsableColour = value => parseColorChannels(value).length > 0;

const BUBBLE_POSITIONS = /^(ne|nw|se|sw)$/;
const HORIZONTAL_ALIGNMENTS = ['left', 'centre', 'right'];
const VERTICAL_ALIGNMENTS = ['top', 'middle', 'bottom'];
const INHERITED_POSITIONS = ['inherit', 'initial'];
const TEXT_WRAP_MODES = ['initial', 'normal'];
const DEGREES_IN_CIRCLE = 360;

/**
 * @param {object} schema property-name lookups by category: `numbers`,
 *   `numOrString`, `negatives`, `strings`, `stringValues`, `colours`,
 *   `booleans`, `reserved`, `mapPos`, and a `halos` array
 */
export function createItemNormalizer(schema) {
  const graphemes = createGraphemeCache();

  const categories = applyDefaults(schema, {
    numbers: {},
    numOrString: {},
    negatives: {},
    strings: {},
    stringValues: {},
    colours: {},
    booleans: {},
    reserved: {},
    mapPos: {},
    halos: [],
  });

  /* --------------------------------------------------- scalar coercion */

  /** Coerces to a number, discarding NaN and disallowed negatives. */
  function coerceNumber(target, key) {
    let value = +target[key];
    const negativeNotAllowed = value < 0 && !categories.negatives[key];
    if (negativeNotAllowed || Number.isNaN(value)) value = undefined;
    target[key] = value;
  }

  /** Coerces to a string, then drops it if the property has an allow-list. */
  function coerceString(target, key) {
    if (target[key] === null || target[key] === undefined) return;

    target[key] += '';
    const allowed = categories.stringValues[key];
    if (allowed && !allowed[target[key]]) delete target[key];
  }

  /** Numeric when the value parses as a number, string otherwise. */
  function coerceNumberOrString(target, key) {
    if (target[key] === null || target[key] === undefined) return;

    const text = `${target[key]}`;
    if (Number.isNaN(+text) || text === '') coerceString(target, key);
    else coerceNumber(target, key);
  }

  function coerceBoolean(target, key) {
    if (target[key] !== undefined) target[key] = !!target[key];
  }

  /**
   * Keeps the colour only if it parses.
   *
   * @param {boolean} requireTruthy when true (the default) a falsy value is
   *   left alone; when false, any defined value is validated - which is how
   *   an explicitly empty background colour gets cleared
   */
  function coerceColour(target, key, requireTruthy = true) {
    const shouldCheck = requireTruthy ? target[key] : target[key] !== undefined;
    if (!shouldCheck) return;
    target[key] = isParsableColour(target[key]) ? target[key] : undefined;
  }

  /** `"stretch"` is a valid non-numeric value for min/max width and height. */
  function coerceNumberOrStretch(target, key) {
    if (target[key] !== 'stretch') coerceNumber(target, key);
  }

  /** Dispatches to the right coercion for a property, by category. */
  function coerceByCategory(target, key) {
    if (key === 'fs') normalizeFontSize(target);
    else if (categories.strings[key]) coerceString(target, key);
    else if (categories.numbers[key]) coerceNumber(target, key);
    else if (categories.numOrString[key]) coerceNumberOrString(target, key);
    else if (categories.colours[key]) coerceColour(target, key);
    else if (categories.mapPos[key]) normalizeCoordinateBag(target, key);
  }

  function deleteIfListed(target, key, listed) {
    if (listed[key]) delete target[key];
  }

  /**
   * Coerces every property of an item by category, and strips reserved keys.
   *
   * @param {boolean} stripInternalFlags also removes the internal render flags
   *   (`hi`, `bg`, `du`, …), which consumers must not set directly
   */
  function coerceKnownProperties(target, stripInternalFlags) {
    forEachValue(target, (_value, key) => {
      coerceByCategory(target, key);
      deleteIfListed(target, key, categories.reserved);
      if (stripInternalFlags) deleteIfListed(target, key, categories.booleans);
    });
  }

  /**
   * A bag of coordinates (`x`/`y`/`lat`/`lng`/`off`). Dropped entirely unless
   * every member is numeric, since a half-valid position is meaningless.
   */
  function normalizeCoordinateBag(target, key) {
    const bag = target[key];
    let allNumeric = true;

    if (isPlainObject(bag)) {
      forEachValue(bag, (value, memberKey) => {
        coerceNumber(bag, memberKey);
        allNumeric = allNumeric && isFiniteNumber(+value);
      });
    }

    if (!allNumeric) delete target[key];
  }

  /* ------------------------------------------------ compound properties */

  function normalizeBorderWidth(target) {
    const width = target.bw;
    target.bw = !isFiniteNumber(width) || width < 0 ? undefined : width;
  }

  /** @param {boolean} allowAuto permit the string `"auto"`, used for labels */
  function normalizeFontSize(target, allowAuto = false) {
    const size = target.fs;
    const valid = (allowAuto && size === 'auto') || (isFiniteNumber(size) && size >= 0);
    if (!valid) target.fs = undefined;
  }

  /** A minimum wider than the maximum is contradictory, so drop the maximum. */
  function reconcileWidthBounds(target) {
    coerceNumberOrStretch(target, 'minWidth');
    coerceNumber(target, 'maxWidth');

    const minimum = target.minWidth === 'stretch' ? 0 : target.minWidth;
    if (minimum && target.maxWidth && minimum > target.maxWidth) {
      target.maxWidth = undefined;
    }
  }

  function normalizeTextWrap(target) {
    const mode = target.textWrap;
    target.textWrap = isString(mode) && TEXT_WRAP_MODES.includes(mode) ? mode : undefined;
  }

  /** Accepts a number, a CSS-style shorthand, or per-corner keys. */
  function normalizeBorderRadius(target) {
    if (!isPlainObject(target) || !('borderRadius' in target)) return;

    let corners;

    if (isPlainObject(target.borderRadius)) {
      const { topLeft, topRight, bottomRight, bottomLeft } = target.borderRadius;
      corners = [0, 0, 0, 0];
      if (isFiniteNumber(topLeft)) corners[0] = topLeft;
      if (isFiniteNumber(topRight)) corners[1] = topRight;
      if (isFiniteNumber(bottomRight)) corners[2] = bottomRight;
      if (isFiniteNumber(bottomLeft)) corners[3] = bottomLeft;
    } else {
      corners = target.borderRadius === null ? [0, 0, 0, 0] : toQuad(target.borderRadius);
    }

    if (corners === undefined) delete target.borderRadius;
    else target.borderRadius = corners;
  }

  /**
   * Margin or padding: accepts a shorthand or per-edge keys, falling back to
   * `defaults` for anything missing or non-numeric.
   */
  function normalizeBoxSpacing(target, key, defaults) {
    if (!isPlainObject(target) || !(key in target)) return;

    const value = target[key];

    // NaN and null collapse straight to the default.
    if ((typeof value === 'number' && Number.isNaN(value)) || value === null || value === undefined) {
      target[key] = defaults;
      return;
    }

    if (isPlainObject(value)) {
      const { top, right, bottom, left } = value;
      const spacing = { ...defaults };
      if (isFiniteNumber(top)) spacing.top = top;
      if (isFiniteNumber(right)) spacing.right = right;
      if (isFiniteNumber(bottom)) spacing.bottom = bottom;
      if (isFiniteNumber(left)) spacing.left = left;
      target[key] = spacing;
      return;
    }

    target[key] = toPadding(value) ?? defaults;
  }

  /** Keeps only recognised horizontal/vertical alignment values. */
  function normalizeTextAlignment(target) {
    if (!('textAlignment' in target)) return;

    if (!isPlainObject(target.textAlignment)) {
      delete target.textAlignment;
      return;
    }

    const { horizontal, vertical } = target.textAlignment;
    const alignment = {};
    if (HORIZONTAL_ALIGNMENTS.includes(horizontal)) alignment.horizontal = horizontal;
    if (VERTICAL_ALIGNMENTS.includes(vertical)) alignment.vertical = vertical;
    target.textAlignment = alignment;
  }

  /**
   * A position is either a compass direction string, or a
   * `{ vertical, horizontal }` pair whose members may be numbers, keywords, or
   * `inherit`/`initial`.
   */
  function normalizePosition(target) {
    if (!('position' in target)) return;

    let position;

    if (isPlainObject(target.position)) {
      const { vertical, horizontal } = target.position;
      position = { vertical: undefined, horizontal: undefined };

      const verticalValid =
        isFiniteNumber(vertical) ||
        INHERITED_POSITIONS.includes(vertical) ||
        VERTICAL_ALIGNMENTS.includes(vertical);
      const horizontalValid =
        isFiniteNumber(horizontal) || HORIZONTAL_ALIGNMENTS.includes(horizontal);

      if (verticalValid) position.vertical = vertical;
      if (horizontalValid) position.horizontal = horizontal;
    } else if (COMPASS_DIRECTIONS.includes(target.position)) {
      position = target.position;
    }

    const isEmptyPair =
      position !== undefined && !isString(position) &&
      position.vertical === undefined && position.horizontal === undefined;

    if (position === undefined || isEmptyPair) delete target.position;
    else target.position = position;
  }

  function normalizeFontIcon(target) {
    if (!isPlainObject(target.fi)) {
      // `null` is meaningful (an explicit clear); anything else invalid is dropped.
      if (target.fi !== null) delete target.fi;
      return;
    }

    const icon = target.fi;
    // Only the first grapheme is drawn, so collapse the value now.
    if (icon.t !== null && icon.t !== undefined) icon.t = firstCharacter(icon.t, graphemes);
    if (icon.c) icon.c = isParsableColour(icon.c) ? icon.c : undefined;
    if ('ff' in icon && !isString(icon.ff)) icon.ff = undefined;
  }

  /** `flow: true` is shorthand for the default velocity. */
  function normalizeFlow(target) {
    const flow = target.flow;

    if (flow === true) {
      target.flow = { velocity: 2 };
      return;
    }

    if (!isPlainObject(flow)) {
      delete target.flow;
      return;
    }

    if (isFiniteNumber(flow.velocity)) {
      flow.velocity = Math.max(-10, Math.min(10, +flow.velocity));
    } else {
      delete target.flow;
    }
  }

  /** Arrow/end decorations on links (`t1`, `t2`). */
  function normalizeEndDecoration(decoration) {
    if (!isPlainObject(decoration)) return;

    forEachValue(decoration, (_value, key) => {
      coerceByCategory(decoration, key);
      if (decoration.g) decoration.g = normalizeGlyphList(decoration.g, true);
      deleteIfListed(decoration, key, categories.reserved);
    });
  }

  /* ------------------------------------------------------------- glyphs */

  function toInteger(value) {
    if (typeof value === 'number' && !Number.isNaN(value)) return value;
    if (!isString(value)) return undefined;

    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? undefined : parsed;
  }

  /** A glyph angle in degrees, [0, 360). */
  function isAngle(value) {
    const degrees = toInteger(value);
    return isInteger(degrees) && degrees >= 0 && degrees < DEGREES_IN_CIRCLE;
  }

  /**
   * RECONSTRUCTED. The angular/compass counterpart to `isAngle`, inferred from
   * `usesAngularGlyphPositions` testing membership of COMPASS_DIRECTIONS on the
   * same `p` value. In the artifact this reference resolves to an unrelated
   * module constant (`T = 7`), so the original call throws "not a function".
   */
  function isCompassDirection(value) {
    return COMPASS_DIRECTIONS.includes(value);
  }

  /**
   * Glyphs are positioned either angularly or by compass point, decided per
   * list by whichever style the first recognisable entry uses.
   */
  function usesAngularGlyphPositions(glyphs) {
    for (const glyph of glyphs) {
      if (isAngle(glyph.p)) return true;
      if (COMPASS_DIRECTIONS.includes(glyph.p)) return false;
    }
    return false;
  }

  /**
   * Predicate rejecting glyphs with an invalid position, and de-duplicating by
   * slot so two glyphs cannot occupy the same place.
   *
   * Angular lists key on angle plus radius; compass lists key on direction
   * alone, and their radius is discarded as meaningless.
   */
  function createGlyphDeduplicator(glyphs) {
    const angular = usesAngularGlyphPositions(glyphs);
    const isValidPosition = angular ? isAngle : isCompassDirection;
    const taken = {};

    return glyph => {
      const position = glyph.p;
      if (!isValidPosition(position)) return false;

      if (!angular || glyph.r < 0) delete glyph.r;

      const slot = angular
        ? position + (isFiniteNumber(glyph.r) ? `-${glyph.r}` : '')
        : position;

      if (taken[slot]) return false;
      taken[slot] = true;
      return true;
    };
  }

  /**
   * @param {boolean} allowPartial skip de-duplication, because a partial update
   *   is merged against glyphs that are not in this list
   * @returns {object[]|false} false when the value was not an array
   */
  function normalizeGlyphList(glyphs, allowPartial) {
    if (!Array.isArray(glyphs)) return false;

    const kept = allowPartial ? glyphs : glyphs.filter(createGlyphDeduplicator(glyphs));
    kept.forEach(normalizeFontIcon);
    return kept;
  }

  /** A halo needs colour, radius and width together to render. */
  function normalizeHalos(target, allowPartial) {
    categories.halos.forEach(key => {
      const halo = target[key];
      if (!halo) return;

      if (allowPartial) {
        if (!('c' in halo || 'r' in halo || 'w' in halo)) delete target[key];
        return;
      }

      if (!('c' in halo && 'r' in halo && 'w' in halo)) {
        delete target[key];
        return;
      }

      coerceColour(halo, 'c');

      const incomplete =
        halo.c === null || halo.c === undefined ||
        halo.r === null || halo.r === undefined ||
        halo.w === null || halo.w === undefined ||
        !isFiniteNumber(+halo.r) || !isFiniteNumber(+halo.w);

      if (incomplete) {
        delete target[key];
      } else {
        halo.r = +halo.r;
        halo.w = +halo.w;
      }
    });
  }

  function normalizeDonut(target, allowPartial) {
    if (!target.donut) return;

    // A full specification must carry the segment values.
    if (!allowPartial && !Array.isArray(target.donut.v)) {
      delete target.donut;
      return;
    }

    const donut = target.donut;

    if (donut.v) {
      donut.v.forEach((value, index) => {
        if (!isFiniteNumber(value) || value < 0) donut.v[index] = 0;
      });
    }

    // The colour ramp is all-or-nothing: one bad entry drops the whole ramp.
    if (donut.c) {
      const usable =
        Array.isArray(donut.c) && donut.c.length !== 0 && donut.c.every(isParsableColour);
      if (!usable) delete donut.c;
    }

    if (donut.bw) coerceNumber(donut, 'bw');
    if (donut.w) coerceNumber(donut, 'w');
    if ('b' in donut) coerceColour(donut, 'b');

    if (!allowPartial) target.donut = applyDefaults(donut, DONUT_DEFAULTS);
  }

  /** An open combo carries a nested item specification. */
  function normalizeOpenCombo(target) {
    if (isPlainObject(target.oc)) ensureObject(target.oc);
    else delete target.oc;
  }

  /** Bubbles sit at a corner only, defaulting to north-east. */
  function normalizeBubble(target) {
    if (Array.isArray(target.bu)) {
      delete target.bu;
      return;
    }

    const bubble = target.bu;
    if (!bubble.p) bubble.p = 'ne';

    if (!BUBBLE_POSITIONS.test(bubble.p)) {
      delete target.bu;
      return;
    }

    if (bubble.g) normalizeFontIcon(bubble.g);
  }

  /* -------------------------------------------------------------- labels */

  /**
   * Labels may be given as a scalar or as one or more label objects. Scalars
   * are stringified; objects are normalized into a list.
   */
  function normalizeLabelList(target) {
    if (!isPlainObject(target)) return;

    if (typeof target.t === 'number' || typeof target.t === 'boolean') {
      target.t = String(target.t);
      return;
    }

    // Only an object or array of label specifications goes further.
    if (!isPlainObject(target.t) && !Array.isArray(target.t)) return;

    target.t = toArray(target.t)
      .filter(isPlainObject)
      .map(specification => {
        const label = { ...specification };

        if (typeof label.t === 'number' || typeof label.t === 'boolean') {
          label.t = String(label.t);
        }
        if (!isString(label.t)) label.t = '';

        coerceBoolean(label, 'fb');
        normalizeBorderRadius(label);
        normalizeBorderWidth(label);
        normalizeBoxSpacing(label, 'margin', LABEL_BOX_DEFAULTS.margin);
        normalizeBoxSpacing(label, 'padding', LABEL_BOX_DEFAULTS.padding);
        coerceColour(label, 'b');
        coerceColour(label, 'fbc', false);
        coerceColour(label, 'fc');
        normalizeFontIcon(label);
        normalizeFontSize(label, true);
        normalizePosition(label);
        normalizeTextAlignment(label);
        coerceNumberOrStretch(label, 'minHeight');
        coerceNumberOrStretch(label, 'minWidth');
        coerceString(label, 'ff');
        reconcileWidthBounds(label);
        normalizeTextWrap(label);

        return label;
      });
  }

  /* ---------------------------------------------------------- item entry */

  /** True for links, and for nodes the caller already knows about. */
  function isLinkOrKnownNode(item, knownNodes) {
    if (!isPlainObject(item) || !('id' in item) || !isString(item.id)) return undefined;
    const { id, type } = item;
    return type === 'link' || !!knownNodes[id];
  }

  /**
   * Detects `w: "auto"` / `h: "auto"`, which must be re-applied after the
   * numeric coercion has stripped them.
   */
  function detectAutoSizing(item, assumeNode) {
    const isNode = assumeNode || ('type' in item && item.type === 'node');
    if (!isPlainObject(item) || !isNode) return { h: false, w: false };

    return {
      w: 'w' in item && item.w === 'auto',
      h: 'h' in item && item.h === 'auto',
    };
  }

  /**
   * Normalizes a single item in place.
   *
   * @param {object} item
   * @param {boolean} [allowPartial]
   * @param {Record<string, unknown>} [knownNodes] ids already in the model
   */
  function ensureObject(item, allowPartial, knownNodes) {
    const known = knownNodes || {};
    const isExisting = isLinkOrKnownNode(item, known);
    const autoSizing = detectAutoSizing(item, !isExisting);

    coerceKnownProperties(item, allowPartial);
    normalizeFontIcon(item);
    normalizeLabelList(item);
    normalizeBorderRadius(item);

    // Restored because the numeric coercion above discards "auto".
    if (autoSizing.w) item.w = 'auto';
    if (autoSizing.h) item.h = 'auto';

    if (item.g) {
      if (Array.isArray(item.g)) {
        ensureTypesInArray(item.g);
        item.g.forEach(coerceGlyphWidthFlag);
        item.g = normalizeGlyphList(item.g, !!isExisting);
      } else {
        delete item.g;
      }
    }

    normalizeHalos(item, allowPartial);
    if (item.donut) normalizeDonut(item, allowPartial);
    if (item.oc) normalizeOpenCombo(item);
    if (item.bu) normalizeBubble(item);
    if (item.t1) normalizeEndDecoration(item.t1);
    if (item.t2) normalizeEndDecoration(item.t2);
    if (item.flow) normalizeFlow(item);
  }

  /** On a glyph, `w` is a boolean flag rather than a width. */
  function coerceGlyphWidthFlag(glyph) {
    if ('w' in glyph) glyph.w = !!glyph.w;
  }

  function ensureTypesInArray(items, allowPartial, knownNodes) {
    if (!items) return;
    for (let index = 0; index < items.length; index++) {
      ensureObject(items[index], allowPartial, knownNodes);
    }
  }

  function typeCheck(items, knownNodes) {
    ensureTypesInArray(items, false, knownNodes);
  }

  /* ------------------------------------------------ partitioning by type */

  /** New nodes start at the origin unless they already have a position. */
  function setZeroXY(item) {
    if (item.type !== 'node') return;
    item.x = item.x || 0;
    item.y = item.y || 0;
  }

  /**
   * Splits items into `{ nodes, links }`, skipping duplicates and ids that
   * already exist under the *other* type - a node may not reuse a link's id.
   *
   * @param {boolean} preserveExistingPositions leave `x`/`y` alone for nodes
   *   already in the model, instead of resetting them to the origin
   */
  function partitionNewItems(items, existingNodes, existingLinks, preserveExistingPositions) {
    const nodes = existingNodes || {};
    const links = existingLinks || {};
    const partitioned = { nodes: {}, links: {} };

    if (!items) return partitioned;

    return items.reduce((accumulated, item) => {
      if (!item.id) return accumulated;

      const alreadySeen = item.id in accumulated.nodes || item.id in accumulated.links;
      const collidesWithOtherType =
        (item.type === 'node' && item.id in links) || (item.type === 'link' && item.id in nodes);
      if (alreadySeen || collidesWithOtherType) return accumulated;

      if (item.type === 'node') {
        const keepPosition = preserveExistingPositions && nodes[item.id];
        if (!keepPosition) setZeroXY(item);
      }

      const bucket = item.type === 'node' ? 'nodes' : 'links';
      accumulated[bucket][item.id] = item;
      return accumulated;
    }, partitioned);
  }

  /**
   * Removes combo parents that still have children in the set, so a combo and
   * its contents are never both present.
   */
  function dropComboParentsWithChildren(nodes) {
    const remaining = cloneDeep(nodes, alwaysTrue, () => false);
    forEachValue(nodes, node => {
      if (node.parentId) delete remaining[node.parentId];
    });
    return remaining;
  }

  /** A link needs both endpoints present, and by default may not be a loop. */
  function hasValidEnds(link, nodes, existingNodes, allowSelfLinks) {
    if (!allowSelfLinks && link.id1 === link.id2) return false;

    const current = nodes || {};
    const existing = existingNodes || {};
    const hasEnd = id => !!existing[id] || !!current[id];

    return hasEnd(link.id1) && hasEnd(link.id2);
  }

  /**
   * Drops links whose endpoints are missing, and detaches each dropped link
   * from its combo so the combo does not keep a dangling reference.
   */
  function keepLinksWithValidEnds(links, nodes, existingNodes, allowSelfLinks) {
    const kept = {};

    forEachValue(links, (link, key) => {
      if (hasValidEnds(link, nodes, existingNodes, allowSelfLinks)) {
        kept[key] = link;
        return;
      }

      const { parentId } = link;
      if (!parentId) return;

      const combo = nodes[parentId] || existingNodes[parentId];
      if (combo && combo._combo) {
        combo._combo.linkIds = combo._combo.linkIds.filter(id => id !== link.id);
      }
    });

    return kept;
  }

  /**
   * Partitions items and prunes links that cannot be drawn.
   *
   * @param {object} [options] `carefulWithXandY` preserves existing node
   *   positions, `filterComboNodes` drops combo parents whose children are
   *   present, `selfLinks` permits loops
   */
  function filterNodesAndLinks(items, existingNodes, existingLinks, options) {
    const settings = options || {};

    const partitioned = partitionNewItems(
      items,
      existingNodes,
      existingLinks,
      !!settings.carefulWithXandY
    );

    if (settings.filterComboNodes) {
      partitioned.nodes = dropComboParentsWithChildren(partitioned.nodes);
    }

    partitioned.links = keepLinksWithValidEnds(
      partitioned.links,
      partitioned.nodes,
      existingNodes,
      settings.selfLinks
    );

    return partitioned;
  }

  return {
    typeCheck,
    filterNodesAndLinks,
    ensureObject,
    ensureTypesInArray,
    setZeroXY,
    hasValidEnds,
  };
}
