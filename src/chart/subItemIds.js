/**
 * Parsing sub-item ids.
 *
 * Every clickable part of an item — a label, a glyph, a donut segment, an arrowhead, a resize
 * handle — is addressed by a short **sub-id** appended to the item's own id. Hit testing returns
 * one of these strings, and this module turns it back into a structured description.
 *
 * The vocabulary is terse because these strings are also what callers pass to the public API, so
 * they are part of the contract:
 *
 *   `t`            the item's label
 *   `t-3`          label 3 of several
 *   `t1` / `t2`    a link's end label
 *   `bu`           the bubble
 *   `do0`          donut segment 0
 *   `a1` / `a2`    an arrowhead
 *   `ha0`          halo 0
 *   `n`, `se`, `7` a glyph, by compass point or index
 *   `7-t1`         glyph 7 on a link's end decoration
 *   `nw-resize`    a resize handle, named as its CSS cursor
 *
 * Refactored from the minified bundle: `ip` -> parseSubId, plus its pattern constants.
 */

import { isOpenCombo } from '../layout-core/nodeShape.js';

/** Sentinel for "no radius filter", distinct from a radius of 0. */
const ANY_RADIUS = null;

/** Fixed sub-ids. */
const BUBBLE_SUB_ID = 'bu';
const LABEL_SUB_ID = 't';

/** `t-3`: one of several labels. */
const INDEXED_LABEL = /^t-\d+$/;
/** `do12`: a donut segment. */
const DONUT_SEGMENT = /^do([0-9]|[1-9]\d+)$/;
/** `a1`, `a2`: an arrowhead at either end. */
const ARROWHEAD = /^a(1|2)$/;
/**
 * A glyph: a compass point, or an angle in degrees (0..359), optionally with a `-distance`
 * suffix. The alternation spells out the 0..359 range digit by digit rather than validating
 * numerically, because it also has to reject `360` and above.
 */
const GLYPH_POSITION = /^(?:n|s|w|e|ne|nw|se|sw|\d|[1-9]\d|[1-2]\d\d|3[0-5]\d|(\d|[1-9]\d|[1-2]\d\d|3[0-5]\d)-(\d+|\d+\.\d+))$/;
/** `ha0`: a halo. */
const HALO = /^ha([0-9])$/;
/** `7-t1`: glyph 7 on end decoration 1. */
const END_DECORATION_GLYPH = /^([0-9]|[1-9]\d+)-t(1|2)$/;
/** `t1`, `t2`: an end label. */
const END_LABEL = /^t(1|2)$/;
/** `nw-resize`: a resize handle, doubling as its CSS cursor name. */
const RESIZE_HANDLE = /^(n|s|w|e|ne|nw|se|sw)-resize$/;

/*
 * There is deliberately NO shared `UNKNOWN` constant here.
 *
 * The artifact returns a fresh object literal from the final fallthrough — artifact 9116 ends
 *   `return "node" === t.type && ep.test(e) ? {subId: e, type: "resize"} : {subId: undefined, type: undefined};`
 * — so every failed parse yields a distinct object. An earlier port hoisted that literal into a
 * module-level `const UNKNOWN` and returned it by reference, which is observably different: the object
 * is not frozen, so a caller that writes to a failed parse (`part.type = 'fallback'`) corrupts every
 * later failed parse process-wide. Restored to a literal; see GAPS.md.
 */

/**
 * Resolves a glyph sub-id against an item's glyph list.
 *
 * Two matching strategies, tried per glyph in order:
 *
 *  1. **By slot.** When the sub-id is a plain integer it may name the glyph's position in the
 *     list. The index returned is *reversed* (`count - 1 - slot`), because glyphs are stored in
 *     the opposite order to the one they are addressed in. Restricted to links and to plain nodes:
 *     a node carrying `u`, `c` or `fi` has its glyph slots taken by those features, so a bare
 *     integer cannot mean a slot there.
 *  2. **By declared position.** A glyph's own `p` (position) may equal the sub-id, either as the
 *     original string — matching a compass point — or as the parsed integer. An optional
 *     `-distance` suffix additionally has to match the glyph's radius.
 *
 * A sub-id that looks like a glyph but matches nothing still reports `type: 'glyph'` with no
 * index, so a caller can tell "a glyph that is gone" from "not a glyph at all".
 */
function resolveGlyph(item, subId, glyphs, match) {
  const [, positionGroup, distanceGroup] = match;

  const asInteger = parseInt(subId, 10);
  const declaredPosition = positionGroup !== null && positionGroup !== undefined
    ? parseInt(positionGroup, 10)
    : asInteger;
  const requiredRadius = distanceGroup !== null && distanceGroup !== undefined
    ? parseFloat(distanceGroup)
    : ANY_RADIUS;

  const count = glyphs.length;
  const slotsAreAddressable =
    item.type === 'link' || (item.type === 'node' && !(item.u || item.c || item.fi));

  for (let at = 0; at < count; at++) {
    const glyph = glyphs[at];
    if (!glyph) continue;

    if (slotsAreAddressable && asInteger === at) {
      return { subId, index: count - 1 - at, type: 'glyph' };
    }

    const radiusMatches = requiredRadius === ANY_RADIUS || glyph.r === requiredRadius;
    if (radiusMatches && (glyph.p === subId || glyph.p === declaredPosition)) {
      return { subId, index: at, type: 'glyph' };
    }
  }

  return { subId, index: undefined, type: 'glyph' };
}

/**
 * Describes what part of `item` a sub-id refers to.
 *
 * CORRUPTION FIXED (GAPS.md §2b, line 9083). The donut branch read
 * `parseInt("getGraphEngine", 10)`, which is NaN. `"getGraphEngine"` decodes to `n[1]` — capture
 * group 1 of the donut pattern, i.e. the segment number — and `n` is the local match. So every
 * donut segment reported `index: NaN`, making them indistinguishable from one another. Predicted
 * by `npm run audit:substitutions` before this region was read, and confirmed here.
 *
 * @param {object} item the node or link the sub-id belongs to
 * @param {string} subId
 * @returns {{subId, type, index?, linkEnd?}} `{subId: undefined, type: undefined}` when nothing
 *   matches
 */
export function parseSubId(item, subId) {
  if (subId === LABEL_SUB_ID) return { subId, type: 'label' };
  if (INDEXED_LABEL.test(subId)) {
    return { subId, type: 'label', index: Number(subId.slice(2)) };
  }
  if (subId === BUBBLE_SUB_ID) return { subId, type: 'bubble' };

  const donut = item.type === 'node' && item.donut && DONUT_SEGMENT.exec(subId);
  if (donut) return { subId, index: parseInt(donut[1], 10), type: 'donut' };

  if (item.type === 'link' && (item.a1 || item.a2) && ARROWHEAD.test(subId)) {
    return { subId, type: 'arrowhead' };
  }

  // An open combo shows its own glyph set rather than the collapsed node's.
  const glyphs = item.type === 'node' && isOpenCombo(item) ? item.oc.g : item.g;
  if (glyphs) {
    const match = GLYPH_POSITION.exec(subId);
    if (match) return resolveGlyph(item, subId, glyphs, match);
  }

  if (item.type === 'node' && HALO.exec(subId)) return { subId, type: 'halo' };

  const endGlyph = item.type === 'link' && (item.t1 || item.t2) && END_DECORATION_GLYPH.exec(subId);
  if (endGlyph) {
    const [, slotText, endText] = endGlyph;
    const slot = parseInt(slotText, 10);
    const end = parseInt(endText, 10);

    // Reversed for the same reason as glyph slots above.
    if (end === 1 && item.t1 && typeof item.t1 === 'object' && item.t1.g) {
      return { subId, linkEnd: 't1', index: item.t1.g.length - 1 - slot, type: 'glyph' };
    }
    if (end === 2 && item.t2 && typeof item.t2 === 'object' && item.t2.g) {
      return { subId, linkEnd: 't2', index: item.t2.g.length - 1 - slot, type: 'glyph' };
    }
  }

  const endLabel = item.type === 'link' && (item.t1 || item.t2) && END_LABEL.exec(subId);
  if (endLabel) {
    const end = parseInt(endLabel[1], 10);
    if (end === 1) return { subId, linkEnd: 't1', type: 'label' };
    if (end === 2) return { subId, linkEnd: 't2', type: 'label' };
  }

  if (item.type === 'node' && RESIZE_HANDLE.test(subId)) return { subId, type: 'resize' };

  return { subId: undefined, type: undefined };
}
