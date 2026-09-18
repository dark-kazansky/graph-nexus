/**
 * Building and normalising the items a combo is made of.
 *
 * A combo is an ordinary node carrying a `_combo` record listing its members and an `oc` record describing how it
 * looks when open. Creating one means synthesising that node, giving it a unique id, seeding both records with
 * defaults, and optionally attaching a glyph. These are the pieces that do that.
 *
 * Extracted from `ax` (artifact lines 13326–14117), the combo API.
 *
 * NOTE, CORRECTED: this header previously said the rest of `ax` was deferred because it calls into "the sizing half
 * of `ex`, which is not reconstructible". Both halves of that claim turned out to be wrong. Most of `ex`'s sizing
 * functions are exported with intact bodies, and the one genuinely lost argument — the combo-link id generator —
 * has since been recovered as `() => uniqueId('_combolink_', …)`. See the corrections in GAPS.
 *
 * Refactored from the minified bundle, `ax`'s internals:
 *   c -> defaultArrangeName      h -> uniqueId              p -> stringifyIds
 *   m -> toIdSet                 y -> labelTextOf           x -> geoPositionOf
 *   v -> newComboRecord          A -> newLinkComboRecord    w -> defaultComboGlyph
 *   M -> initialiseComboNode     I -> buildComboNode
 */

import { applyDefaults, cloneDeep, isFiniteNumber } from '../chart/coreUtils.js';
import { centreOfNodes } from '../layout-core/nodeMetrics.js';
// Already defined here from an earlier port; not redeclared. See GAPS.
import { COMBO_ID_PREFIX } from './comboPacking.js';

/** The id fields that must be strings, because ids are used as object keys throughout. */
const ID_FIELDS = ['id', 'id1', 'id2', 'parentId'];

/**
 * A fresh combo record for a node.
 *
 * `comboScale: 0` means "closed" — the members are collapsed to nothing. `g` is left `undefined` rather than an
 * empty value so the glyph position can be distinguished from "no glyph".
 */
export function newComboRecord() {
  return { nodeIds: [], linkIds: [], open: false, comboScale: 0, g: undefined };
}

/**
 * A fresh combo record for a *link*.
 *
 * A combo link stands in for several real links between the same pair of collapsed combos, so it tracks only the
 * links it replaces — it has no nodes, no open state and no scale.
 */
export function newLinkComboRecord() {
  return { linkIds: [] };
}

/** The default glyph put on a combo: a red north-east badge showing a count. */
export function defaultComboGlyph() {
  return { p: 'ne', c: 'rgb(255, 0, 0)', t: '0' };
}

/**
 * The arrange strategy to use when the caller has not chosen one.
 *
 * A circular combo gets `'lens'`, which packs radially; anything else gets `'grid'`.
 *
 * CORRUPTION FIXED (GAPS §2). The artifact reads `"circle" === r(t, []) ? "lens" : "grid"`, where `r` is the model
 * and `t` the options object — calling the model as a function. The `X(t, [])` fingerprint. The shape accessor is
 * the local `a`, `() => getOptions().combos.shape`, which is **otherwise unreferenced in this closure**: the same
 * dead-function proof used at the other sites. Reconstructed as a parameter here so the function stays testable.
 *
 * @param {string} shape
 */
export function defaultArrangeName(shape) {
  return shape === 'circle' ? 'lens' : 'grid';
}

/**
 * Creates an id that no existing item holds, by appending an incrementing counter to a prefix.
 *
 * The counter is held by the caller and advanced **before** each attempt, so a collision does not retry the same
 * number. It is never reset, which means ids stay unique across a session even as items come and go.
 *
 * @param {string} prefix
 * @param {{getByID: Function}} model
 * @param {{value: number}} counter mutated
 */
export function uniqueId(prefix, model, counter) {
  let candidate;
  do {
    counter.value += 1;
    candidate = prefix + counter.value;
  } while (model.getByID(candidate));
  return candidate;
}

/**
 * Coerces an item's id fields to strings, in place.
 *
 * Ids are used as object keys everywhere in this codebase, and a numeric `1` and the string `'1'` would silently
 * become the same key in some places and different values in others. Normalising at the boundary means callers may
 * pass numbers.
 *
 * `null` and `undefined` are left alone rather than becoming `'null'`: a missing `parentId` is meaningful, and
 * stringifying it would turn "top level" into a parent id that matches nothing.
 */
export function stringifyIds(item) {
  ID_FIELDS.forEach((field) => {
    if (!(field in item)) return;
    if (item[field] === null || item[field] === undefined) return;
    item[field] += '';
  });
}

/** Turns a list of ids into a lookup set. */
export function toIdSet(ids) {
  const set = {};
  ids.forEach((id) => {
    set[id] = true;
  });
  return set;
}

/**
 * The text to show on an item, distinguishing "unset" from "deliberately blank".
 *
 * Three cases, and the middle one is the reason this is not a one-liner:
 *
 *   - no `style.t` at all — fall back to the item's `label`, or empty
 *   - `style.t` is **null** — the caller explicitly asked for no text, so empty, *not* the label
 *   - otherwise — the style text
 */
export function labelTextOf(item) {
  if (item.style === undefined || item.style.t === undefined) {
    return item.label ?? '';
  }
  if (item.style.t === null) return '';
  return item.style.t;
}

/**
 * A geographic position for a combo, derived from its members.
 *
 * `'first'` takes the position of the first member that has a usable one; anything else averages every usable
 * position. Members without a valid latitude *and* longitude are skipped in both modes, so one unpositioned member
 * does not drag the average toward the origin.
 *
 * Returns `undefined` when nothing usable was found, which the caller must distinguish from `{lat: 0, lng: 0}` —
 * a real place off the coast of Africa.
 *
 * @param {{position: string}} spec
 * @param {Array<{pos?: {lat: number, lng: number}}>} members
 */
export function geoPositionOf(spec, members) {
  const usable = member => !!member.pos
    && typeof member.pos.lat === 'number'
    && typeof member.pos.lng === 'number';

  if (spec.position === 'first') {
    for (let at = 0; at < members.length; at++) {
      if (usable(members[at])) return members[at].pos;
    }
    return undefined;
  }

  let count = 0;
  let latTotal = 0;
  let lngTotal = 0;

  members.forEach((member) => {
    if (!usable(member)) return;
    latTotal += member.pos.lat;
    lngTotal += member.pos.lng;
    count++;
  });

  if (count > 0) return { lat: latTotal / count, lng: lngTotal / count };
  return undefined;
}

/**
 * Seeds a node with everything it needs to act as a combo.
 *
 * Defaults are applied without overwriting anything the caller supplied: `oc.w`/`oc.h` become 0 only if not already
 * finite numbers, and `x`/`y` only if absent. That matters because a combo may be created at a chosen position and
 * size.
 *
 * `oc.t` follows the same unset-versus-blank distinction as `labelTextOf`: absent takes the supplied text, explicit
 * `null` means blank.
 *
 * A glyph, if given, is **prepended** so it draws on top of any the node already had, and its position is recorded
 * on the combo record so the collapsed rendering knows where to put the member count. It is added to the *open*
 * glyph list only when `comboGlyphOnOpen` is set — by default an open combo shows its members rather than a badge
 * counting them.
 *
 * @param {object} node mutated and returned
 * @param {object|null} glyph glyph spec, or null for none
 * @param {object} [openStyle] initial `oc` record
 * @param {string} [text] default open-combo text
 * @param {object} [defaultStyles] the chart's `defaultStyles`
 */
export function initialiseComboNode(node, glyph, openStyle, text, defaultStyles = {}) {
  node._combo = newComboRecord();

  if (openStyle) node.oc = openStyle;
  else if (!node.oc) node.oc = {};

  node.oc = applyDefaults(node.oc, defaultStyles.openCombos || {});

  if (!isFiniteNumber(node.oc.w)) node.oc.w = 0;
  if (!isFiniteNumber(node.oc.h)) node.oc.h = 0;
  if (node.x === undefined) node.x = 0;
  if (node.y === undefined) node.y = 0;

  if (node.oc.t === undefined) node.oc.t = text;
  else if (node.oc.t === null) node.oc.t = '';

  node.g = node.g || [];
  node.oc.g = node.oc.g || [];

  if (glyph !== null) {
    const merged = { ...defaultComboGlyph(), ...(glyph || {}) };
    node.g.unshift(merged);
    if (defaultStyles.comboGlyphOnOpen) node.oc.g.unshift(merged);
    node._combo.g = merged.p;
  }

  return node;
}

/**
 * A copy of an item's style, or of the item itself when it has none, with the open-combo text stripped.
 *
 * The text is removed because it belongs to the *new* combo being built, not to the item being copied from — keeping
 * it would label a fresh combo with the old one's caption.
 *
 * CORRUPTION FIXED (GAPS §2). The artifact reads `a || ot("arrange", ot.filterUnderscores, ot.dPropFilter)`, where
 * `"arrange"` is a substituted literal — `e[0]` in the decoder table — standing in for the item being cloned. The
 * two filters that follow are what identify the call as `cloneDeep`, and the only object in scope worth cloning is
 * the item itself.
 *
 * @param {object} item
 */
export function styleTemplateFrom(item) {
  const template = item.style
    || cloneDeep(item, cloneDeep.filterUnderscores, cloneDeep.dPropFilter);

  if (template.oc) delete template.oc.t;

  return template;
}

/**
 * Synthesises the combo node for a group of members.
 *
 * The combo inherits its appearance from an explicit `style` if one was given, and otherwise from its **first
 * member** — so combining three red nodes yields a red combo without the caller saying so.
 *
 * Three properties are resolved the same way: take the explicit value if the style provides one, else derive it
 * from the members. Hidden and background are **unanimous** (`every`) — a combo is hidden only if everything in it
 * is hidden, and likewise for background — because a combo containing one visible node must be visible to show it.
 * Geographic position falls back to the members' own positions.
 *
 * Position comes from one of three places, in order: the map projection if a geographic position is available and
 * the map is showing; the first member, when `position: 'first'` was asked for; otherwise the members' centre.
 *
 * ---------------------------------------------------------------------------------------------
 * TWO DECODER RECONSTRUCTIONS, WHICH CORROBORATE EACH OTHER
 *
 *     const c = a || ot("arrange", ot.filterUnderscores, ot.dPropFilter);
 *     v = "first" === n.position ? "arrange" : Ig(o, r.getNodeWidgets);
 *
 * `"arrange"` is `o[0]` from the decoder table (GAPS §2), and in both statements the local `o` is the array of
 * member nodes — so both are `members[0]`. Each reading is independently forced by its context: the first must be a
 * clonable item to serve as a style template, and the second must have `.x`/`.y`, which are read immediately
 * afterwards. That the same index falls out of two unrelated statements is the corroboration.
 * ---------------------------------------------------------------------------------------------
 *
 * @param {object} deps
 * @param {Function} deps.generateId mints an id from a prefix (`uniqueId`)
 * @param {Function} deps.defaultStyles returns the configured `defaultStyles`
 * @param {Function} deps.nodeWidgetsOf supplies a node's widgets, for centring
 * @param {object|null} deps.map the map module, or null when not in map mode
 * @param {Function} deps.worldCoordinates converts view coordinates to world coordinates
 * @param {object} spec the caller's combo definition: `style`, `label`, `glyph`, `openStyle`, `position`, `open`, `d`
 * @param {object[]} members the nodes being combined
 * @returns {object} the new combo node
 */
export function buildComboNode(
  { generateId, defaultStyles, nodeWidgetsOf, map, worldCoordinates },
  spec,
  members,
) {
  const explicitStyle = spec.style;

  // RECONSTRUCTION 1: `ot("arrange", …)` -> the first member as the style template.
  const template = explicitStyle
    || cloneDeep(members[0], cloneDeep.filterUnderscores, cloneDeep.dPropFilter);

  // The template's open-combo text must not be inherited: it belongs to whatever the template came from.
  if (template.oc) delete template.oc.t;

  const id = generateId(COMBO_ID_PREFIX);
  const label = labelTextOf(spec);

  const styles = defaultStyles();
  if (spec.glyph === undefined && styles) spec.glyph = styles.comboGlyph;

  const glyphGiven = spec.glyph !== undefined && spec.glyph !== null;
  const glyphIsObject = typeof spec.glyph === 'object' && spec.glyph !== null
    && !(spec.glyph instanceof Date) && !Array.isArray(spec.glyph);
  if (glyphGiven && !glyphIsObject) {
    throw new Error('[combo().combine] glyph must be an object');
  }

  const hasExplicit = (field) => explicitStyle
    && explicitStyle[field] !== null && explicitStyle[field] !== undefined;

  const hidden = hasExplicit('hi') ? explicitStyle.hi : members.every(m => Boolean(m.hi));
  const background = hasExplicit('bg') ? explicitStyle.bg : members.every(m => Boolean(m.bg));

  const hasGeoPosition = position => Boolean(position)
    && typeof position.lat === 'number' && typeof position.lng === 'number';

  const geoPosition = explicitStyle && hasGeoPosition(explicitStyle.pos)
    ? explicitStyle.pos
    : geoPositionOf(spec, members);

  let placement;
  if (map && map.api.isShown() && hasGeoPosition(geoPosition)) {
    const viewPoint = map.api.viewCoordinates(geoPosition.lat, geoPosition.lng);
    placement = worldCoordinates(viewPoint.x, viewPoint.y);
  } else if (spec.position === 'first') {
    // RECONSTRUCTION 2: `"arrange"` -> the first member, whose x/y are read just below.
    placement = members[0];
  } else {
    placement = centreOfNodes(members, nodeWidgetsOf);
  }

  const combo = initialiseComboNode(
    {
      ...template,
      type: 'node',
      id,
      t: label,
      hi: hidden,
      bg: background,
      pos: geoPosition,
      // `centreOfNodes` returns undefined for an empty set, so the fallbacks are load-bearing.
      x: placement?.x || 0,
      y: placement?.y || 0,
    },
    spec.glyph,
    spec.openStyle,
    spec.label ?? '',
    styles,
  );

  if (spec.open) combo._combo.open = true;

  // Arbitrary caller data is carried through, but only when it is a plain object.
  const dataIsObject = typeof spec.d === 'object' && spec.d !== null
    && !(spec.d instanceof Date) && !Array.isArray(spec.d);
  if (dataIsObject) combo.d = spec.d;

  return combo;
}
