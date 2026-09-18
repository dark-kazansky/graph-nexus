/**
 * Persisted suite for the combo cluster: `comboGeometry`, `comboLayoutAdapter`, `comboLayouts`,
 * `comboLinkRouting`, `comboPendingChanges`, `comboTransfer`, `comboHelpers`, `comboQueries`,
 * `comboItemBuilders` and `comboConcentricLayout`.
 *
 * What the suite is for. A combo is not a data structure the model knows about — it is a node
 * carrying a `_combo` record, plus a pile of conventions that keep membership lists, parent
 * pointers, link routing and geometry agreeing with one another. Every one of those conventions is
 * invisible at the type level, so the only way to stop a reconstruction from drifting is to pin the
 * conventions themselves:
 *
 *   - synthetic combo ids carry `COMBO_ID_PREFIX` and stay collision-free, so a combo id can be
 *     recognised and its counter read back off it;
 *   - membership is queried through the hierarchy — ancestors root-first, descendants recursively,
 *     intermediate combos included only on request;
 *   - a link whose ends land in two different combos is replaced by a combo link at the shallowest
 *     differing level, and the raw link becomes a *member* of it;
 *   - edits accumulate rather than apply, and reads see the accumulated result;
 *   - a transfer moves nodes, re-routes their links, and hides what it emptied;
 *   - concentric arrangement puts members on rings around a hub, inside the combo.
 *
 * Degenerate inputs get their own assertions throughout: an empty combo, a single member, nested
 * combos, and a node in no combo at all.
 *
 * Two preserved deviations and one API mismatch are pinned as defects, with comments; `src/` is not
 * touched. Search this file for `DEFECT`.
 *
 * Run: node tests/suite-combos.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

import {
  comboPadding, glyphAllowance, padByInsets, applyChildPositions, countVisibleLeaves,
} from '../src/combos/comboGeometry.js';
import { createComboLayoutAdapter } from '../src/combos/comboLayoutAdapter.js';
import { createComboLayouts } from '../src/combos/comboLayouts.js';
import { createComboLinkRouting } from '../src/combos/comboLinkRouting.js';
import { createComboPendingChanges } from '../src/combos/comboPendingChanges.js';
import {
  resizeChangedCombos, validateTransferTargets, rerouteNeighbourLinks, applyTransfer,
} from '../src/combos/comboTransfer.js';
import { ADAPT_MODES, normaliseAdaptMode, addMissing } from '../src/core/comboHelpers.js';
import {
  collectDescendants, comboContents, anyIsCombo, findEnclosingCombo, ancestryDepth, leafNodeIdsOf,
} from '../src/combos/comboQueries.js';
import {
  newComboRecord, newLinkComboRecord, defaultComboGlyph, defaultArrangeName, uniqueId,
  stringifyIds, toIdSet, labelTextOf, geoPositionOf, initialiseComboNode, styleTemplateFrom,
  buildComboNode,
} from '../src/combos/comboItemBuilders.js';
import { createComboConcentricLayout } from '../src/combos/comboConcentricLayout.js';

// Support imports: used to build harnesses and to derive expected values rather than transcribe them.
import {
  COMBO_ID_PREFIX, COMBO_LINK_ID_PREFIX, TWO_PI, HALF_PI, paddingMultiplier,
} from '../src/combos/comboPacking.js';
import { PrimitiveType, STYLE } from '../src/core/constants.js';
import { effectiveScale } from '../src/core/glyphSizing.js';

/* ================================================================= harnesses */

/**
 * A measurable node widget: a plain circle body of radius `r`, unscaled.
 *
 * The body can be placed OFF the widget origin. That matters: `packableChildren` copies the measured
 * circle's centre into `dx`/`dy`, and a body at the origin makes `dx`, `dy` and 0 indistinguishable.
 */
const widget = (r = 10, x = 0, y = 0, labels = null) => ({
  body: { type: PrimitiveType.circle, x, y, r },
  scaleFactorToApply: 1,
  ...(labels ? { hasLabel: true, labels } : {}),
});

/**
 * A DISJOINT label: a detached caption sitting far from the node.
 *
 * The point of it is that it is counted only at `DETAIL.EVERYTHING`, so a widget carrying one measures
 * differently at each detail mode. Without it every mode agrees, and the mode argument that
 * `packableChildren` passes to `nodeBox`/`nodeCircle` cannot be pinned at all.
 */
const disjointLabel = { x1: 40, y1: 40, x2: 60, y2: 50, disjoint: true };

/** An ATTACHED label, counted at `WITH_LABELS` but not at `BODY`: the other half of the mode pinning. */
const nearLabel = { x1: -3, y1: 2, x2: 9, y2: 14 };

/**
 * A model over a flat item list, implementing only what the combo modules ask of it.
 *
 * `_combo` on an item is what makes it a combo, exactly as in the real model, so the queries under
 * test are exercised against the same shape they see in production.
 */
function makeModel(items) {
  const byId = {};
  items.forEach(item => { byId[item.id] = item; });

  const model = {
    items,
    byId,
    getByID: id => byId[id],
    getNodeByID: id => (byId[id] && byId[id].type === 'node' ? byId[id] : undefined),
    getLinkByID: id => (byId[id] && byId[id].type === 'link' ? byId[id] : undefined),
    getRawItems: () => items,
    neighbourLinkIds: ids => items
      .filter(i => i.type === 'link' && (ids.includes(i.id1) || ids.includes(i.id2)))
      .map(i => i.id),
    privateGetLinksBetween: (a, b) => items.filter(i => i.type === 'link'
      && ((i.id1 === a && i.id2 === b) || (i.id1 === b && i.id2 === a))),
    isComboId: (id, type) => {
      const item = byId[id];
      if (!item || !item._combo) return false;
      return type === 'all' || item.type === type;
    },
    isTopComboId: (id, type) => Boolean(byId[id] && byId[id]._combo && !byId[id].parentId)
      && (type === 'all' || byId[id].type === type),
    topParentId: (id) => {
      let at = byId[id];
      if (!at) return id;
      while (at.parentId && byId[at.parentId]) at = byId[at.parentId];
      return at.id;
    },
    // `bx`/`by` on a fixture item offset the widget's body from its origin.
    getNodeWidgets: node => widget(node.r ?? 10, node.bx ?? 0, node.by ?? 0,
      node.farLabel || node.nearLabel
        ? [...(node.nearLabel ? [nearLabel] : []), ...(node.farLabel ? [disjointLabel] : [])]
        : null),
  };
  return model;
}

/** Ancestry root-first, as the real `ancestryIdsOf` produces. */
const ancestryIdsOfFor = model => (id) => {
  const chain = [];
  let at = id;
  while (at) {
    chain.unshift(at);
    const item = model.getByID(at);
    at = item ? item.parentId : undefined;
  }
  return chain;
};

/* ================================================================= comboItemBuilders */

// --- the fresh records, and what their defaults mean ---------------------------------------------
{
  const record = newComboRecord();
  assert.deepStrictEqual(record.nodeIds, [], 'a new combo has no members');
  assert.deepStrictEqual(record.linkIds, []);
  assert.strictEqual(record.open, false, 'a new combo is closed');
  assert.strictEqual(record.comboScale, 0,
    'closed means scale 0 -- the members are collapsed to nothing, which is what the glyph sizing reads');
  assert.ok('g' in record, 'the glyph position key EXISTS and is undefined');
  assert.strictEqual(record.g, undefined,
    'so "no glyph" is distinguishable from a glyph at a falsy position');

  const linkRecord = newLinkComboRecord();
  assert.deepStrictEqual(linkRecord, { linkIds: [] },
    'a combo LINK tracks only the links it replaces: no nodes, no open state, no scale');
  assert.ok(!('nodeIds' in linkRecord),
    'and specifically no nodeIds, which is what tells routing code the two records apart');

  // Two calls must not share state, or every combo in a chart would have the same member list.
  newComboRecord().nodeIds.push('x');
  assert.deepStrictEqual(newComboRecord().nodeIds, [], 'each call yields a fresh record');
}
{
  const glyph = defaultComboGlyph();
  assert.strictEqual(glyph.p, 'ne', 'the default badge sits north-east');
  assert.strictEqual(glyph.c, 'rgb(255, 0, 0)');
  assert.strictEqual(glyph.t, '0',
    'the count is a STRING: the renderer draws text, and 0 would render as nothing if falsy');
}
{
  // Shape decides the packer, so the default arrange name has to follow it.
  assert.strictEqual(defaultArrangeName('circle'), 'lens', 'a circular combo packs radially');
  assert.strictEqual(defaultArrangeName('rectangle'), 'grid');
  assert.strictEqual(defaultArrangeName(undefined), 'grid',
    'anything not a circle grids, so an unset shape is safe rather than undefined');
}

// --- combo id prefixing round-trips, and skips collisions ----------------------------------------
{
  const model = makeModel([]);
  const counter = { value: 0 };

  const first = uniqueId(COMBO_ID_PREFIX, model, counter);
  assert.strictEqual(first, `${COMBO_ID_PREFIX}1`,
    'the counter advances BEFORE the first attempt, so ids start at 1 not 0');
  // Round-trip: the prefix identifies the id as synthetic and the tail parses back to the counter.
  assert.ok(first.startsWith(COMBO_ID_PREFIX), 'the prefix marks it as synthetic, not user data');
  assert.strictEqual(Number(first.slice(COMBO_ID_PREFIX.length)), counter.value,
    'and the tail parses back to the counter, so prefix + counter is a lossless encoding');

  const second = uniqueId(COMBO_ID_PREFIX, model, counter);
  assert.strictEqual(second, `${COMBO_ID_PREFIX}2`, 'the counter is never reset');

  // A taken id is skipped rather than retried, so the counter never lands on it twice.
  const busy = makeModel([{ id: `${COMBO_ID_PREFIX}3`, type: 'node' }]);
  const busyCounter = { value: 2 };
  assert.strictEqual(uniqueId(COMBO_ID_PREFIX, busy, busyCounter), `${COMBO_ID_PREFIX}4`,
    'the collision is stepped over');
  assert.strictEqual(busyCounter.value, 4, 'and the counter records the skip');

  // The same generator serves combo LINKS, under the other prefix, so the two id spaces do not mix.
  assert.strictEqual(uniqueId(COMBO_LINK_ID_PREFIX, makeModel([]), { value: 0 }),
    `${COMBO_LINK_ID_PREFIX}1`);
  assert.ok(!`${COMBO_LINK_ID_PREFIX}1`.startsWith(`${COMBO_ID_PREFIX}`),
    'a combo-link id is not mistakable for a combo id, which routing relies on');
}

// --- stringifyIds: numbers in, strings out, absent left absent ------------------------------------
{
  const item = { id: 1, id1: 2, id2: 3, parentId: 4, x: 5 };
  stringifyIds(item);
  assert.deepStrictEqual(item, { id: '1', id1: '2', id2: '3', parentId: '4', x: 5 },
    'every id field becomes a string; non-id fields are untouched');

  const topLevel = { id: 7, parentId: null };
  stringifyIds(topLevel);
  assert.strictEqual(topLevel.parentId, null,
    'null parentId stays null: "null" would be a parent id matching nothing');

  const undef = { id: 7, parentId: undefined };
  stringifyIds(undef);
  assert.strictEqual(undef.parentId, undefined, 'and undefined likewise');

  const sparse = { id: 7 };
  stringifyIds(sparse);
  assert.ok(!('parentId' in sparse), 'a field that was absent is not created');
}

// --- toIdSet: the lookup used by the cycle check --------------------------------------------------
{
  assert.deepStrictEqual(toIdSet(['a', 'b']), { a: true, b: true });
  assert.deepStrictEqual(toIdSet([]), {}, 'empty in, empty out');
  assert.deepStrictEqual(toIdSet(['a', 'a']), { a: true }, 'duplicates collapse');
  // NOTE: this is the combo builders' own toIdSet, an object. `coreUtils` exports a same-named
  // function returning a Set -- they are not interchangeable, and comboTransfer wants this one.
  assert.strictEqual(typeof toIdSet(['a']), 'object');
}

// --- labelTextOf: unset versus deliberately blank -------------------------------------------------
{
  assert.strictEqual(labelTextOf({ label: 'L' }), 'L', 'no style at all falls back to the label');
  assert.strictEqual(labelTextOf({ style: {}, label: 'L' }), 'L', 'nor does an empty style');
  assert.strictEqual(labelTextOf({}), '', 'and with no label either, empty rather than undefined');
  assert.strictEqual(labelTextOf({ style: { t: null }, label: 'L' }), '',
    'an explicit null means blank, and specifically does NOT fall back to the label');
  assert.strictEqual(labelTextOf({ style: { t: 'S' }, label: 'L' }), 'S', 'otherwise the style wins');
  assert.strictEqual(labelTextOf({ style: { t: '' }, label: 'L' }), '',
    'an empty string is a value, not an absence');
  assert.strictEqual(labelTextOf({ label: 0 }), 0,
    'the fallback is `?? \'\'`, not `|| \'\'`: a falsy label is still a label');
  assert.strictEqual(labelTextOf({ label: '' }), '', 'and a blank one comes back blank');
}

// --- geoPositionOf: averaged or first, skipping unusable members ----------------------------------
{
  const members = [
    { pos: { lat: 10, lng: 20 } },
    { pos: { lat: 30, lng: 40 } },
    {},
    { pos: { lat: 'x', lng: 40 } },
  ];
  assert.deepStrictEqual(geoPositionOf({}, members), { lat: 20, lng: 30 },
    'the mean of the USABLE positions only -- an unpositioned member would drag it to the origin');
  assert.deepStrictEqual(geoPositionOf({ position: 'first' }, [{}, ...members]),
    { lat: 10, lng: 20 }, "'first' means the first usable one, not the first member");
  assert.strictEqual(geoPositionOf({}, []), undefined,
    'nothing usable gives undefined, which the caller must not confuse with {lat:0,lng:0}');
  assert.strictEqual(geoPositionOf({ position: 'first' }, [{}]), undefined, 'likewise for first');
  assert.deepStrictEqual(geoPositionOf({}, [{ pos: { lat: 0, lng: 0 } }]), { lat: 0, lng: 0 },
    'and a real zero position survives, so the undefined above is meaningful');

  // BOTH coordinates are required. The unusable member above had a bad `lat`; this one has a good lat
  // and a bad `lng`, which is what distinguishes the two-sided check from a lat-only one.
  assert.strictEqual(geoPositionOf({}, [{ pos: { lat: 50, lng: 'x' } }]), undefined,
    'a member with a longitude that is not a number is unusable, not half-usable');
  assert.strictEqual(geoPositionOf({ position: 'first' }, [{ pos: { lat: 50, lng: null } }]),
    undefined, 'and the same rule applies in first mode');

  // The FIRST member is a candidate. Every earlier assertion put an unusable member in front of it,
  // so a loop starting at index 1 was indistinguishable.
  assert.deepStrictEqual(geoPositionOf({ position: 'first' }, members), { lat: 10, lng: 20 },
    'index 0 is examined, and wins when it is usable');
  assert.deepStrictEqual(geoPositionOf({ position: 'first' },
    [{ pos: { lat: 1, lng: 2 } }, { pos: { lat: 3, lng: 4 } }]), { lat: 1, lng: 2 },
    'the FIRST usable one, not the last');
}

// --- initialiseComboNode ---------------------------------------------------------------------------
{
  const node = initialiseComboNode({ id: 'c' }, null, undefined, 'TEXT');
  assert.deepStrictEqual(node._combo, newComboRecord(), 'the node gains a fresh combo record');
  assert.strictEqual(node.oc.w, 0, 'open size defaults to zero when not finite');
  assert.strictEqual(node.oc.h, 0);
  assert.strictEqual(node.x, 0, 'and a position, so later arithmetic stays finite');
  assert.strictEqual(node.y, 0);
  assert.strictEqual(node.oc.t, 'TEXT', 'the supplied text becomes the open-combo caption');
  assert.deepStrictEqual(node.g, [], 'glyph lists exist, empty');
  assert.deepStrictEqual(node.oc.g, []);
  assert.strictEqual(node._combo.g, undefined, 'glyph null means no glyph position recorded');
}
{
  // Caller-supplied size and position are not overwritten: a combo may be created placed and sized.
  const node = initialiseComboNode(
    { id: 'c', x: 5, y: 6, oc: { w: 100, h: 50 } }, null, undefined, 'T',
  );
  assert.deepStrictEqual([node.x, node.y, node.oc.w, node.oc.h], [5, 6, 100, 50]);
}
{
  // oc.t follows the same unset/blank rule as labelTextOf.
  assert.strictEqual(initialiseComboNode({ id: 'c', oc: { t: null } }, null, undefined, 'T').oc.t, '',
    'explicit null caption means blank, not the fallback text');
  assert.strictEqual(initialiseComboNode({ id: 'c', oc: { t: 'own' } }, null, undefined, 'T').oc.t,
    'own');
}
{
  // A glyph is PREPENDED so it draws over whatever the template node already had.
  const existing = { p: 'sw' };
  const node = initialiseComboNode({ id: 'c', g: [existing] }, { c: 'blue' }, undefined, 'T');
  assert.strictEqual(node.g.length, 2);
  assert.strictEqual(node.g[1], existing, 'the original glyph is kept, behind');
  assert.strictEqual(node.g[0].c, 'blue', "the caller's glyph fields win over the defaults");
  assert.strictEqual(node.g[0].p, 'ne', 'and unspecified fields come from defaultComboGlyph');
  assert.strictEqual(node._combo.g, 'ne',
    'the position is recorded on the record, so the collapsed rendering knows where the count goes');
  assert.deepStrictEqual(node.oc.g, [],
    'by default the OPEN combo shows its members, not a badge counting them');

  const onOpen = initialiseComboNode({ id: 'c' }, {}, undefined, 'T', { comboGlyphOnOpen: true });
  assert.strictEqual(onOpen.oc.g.length, 1, 'unless comboGlyphOnOpen asks for it');
  assert.strictEqual(onOpen.oc.g[0], onOpen.g[0], 'and then it is the SAME glyph object, not a copy');
}
{
  // defaultStyles.openCombos fills gaps in `oc` without overwriting.
  const node = initialiseComboNode({ id: 'c', oc: { w: 10 } }, null, undefined, 'T',
    { openCombos: { w: 999, ls: 'dashed' } });
  assert.strictEqual(node.oc.w, 10, "the caller's own value survives the defaults");
  assert.strictEqual(node.oc.ls, 'dashed', 'and a gap is filled');
}
{
  // Width and height default INDEPENDENTLY to zero. With both absent they agree, so a height taken
  // from the width was invisible; a finite width and an absent height separates them.
  const node = initialiseComboNode({ id: 'c', oc: { w: 100 } }, null, undefined, 'T');
  assert.deepStrictEqual([node.oc.w, node.oc.h], [100, 0],
    'the missing height is zero, not a copy of the width');
  const other = initialiseComboNode({ id: 'c', oc: { h: 60 } }, null, undefined, 'T');
  assert.deepStrictEqual([other.oc.w, other.oc.h], [0, 60]);

  // An existing OPEN glyph list is kept, exactly as the closed one is.
  const badge = { p: 'sw' };
  const kept = initialiseComboNode({ id: 'c', oc: { g: [badge] } }, null, undefined, 'T');
  assert.deepStrictEqual(kept.oc.g, [badge],
    'the open glyph list is defaulted, not reset -- a template that already had one keeps it');
  const prepended = initialiseComboNode({ id: 'c', oc: { g: [badge] } }, { c: 'blue' }, undefined,
    'T', { comboGlyphOnOpen: true });
  assert.strictEqual(prepended.oc.g.length, 2, 'and a new glyph joins it rather than replacing it');
  assert.deepStrictEqual(prepended.oc.g[1], badge,
    'though `applyDefaults` copies `oc`, so the surviving entry is an equal object, not the same one');
}

// --- styleTemplateFrom -----------------------------------------------------------------------------
{
  const styled = { style: { c: 'red', oc: { t: 'old caption', w: 4 } } };
  const template = styleTemplateFrom(styled);
  assert.strictEqual(template, styled.style, 'an explicit style is used as-is');
  assert.strictEqual(template.oc.t, undefined,
    'but the open-combo caption is stripped: it belonged to whatever this was copied from');
  assert.strictEqual(template.oc.w, 4, 'the rest of oc survives');

  const unstyled = { id: 'n', c: 'blue', _private: 1, d: { big: true } };
  const cloned = styleTemplateFrom(unstyled);
  assert.strictEqual(cloned.c, 'blue', 'with no style, the item itself is the template');
  assert.notStrictEqual(cloned, unstyled, 'and it is a clone, so mutating it cannot corrupt the item');
  assert.strictEqual(cloned._private, undefined, 'internal underscore fields are dropped');
  assert.strictEqual(cloned.d, unstyled.d,
    'the caller data object is carried by REFERENCE, not recursed into -- it may be huge or cyclic');
  assert.doesNotThrow(() => styleTemplateFrom({ id: 'n' }), 'an item with no oc is fine');
}

// --- buildComboNode ------------------------------------------------------------------------------
function comboDeps(o = {}) {
  let counter = 0;
  return {
    generateId: prefix => `${prefix}${++counter}`,
    defaultStyles: () => o.defaultStyles ?? {},
    nodeWidgetsOf: node => widget(node.r ?? 10),
    map: o.map ?? null,
    worldCoordinates: (x, y) => ({ x: x / 2, y: y / 2 }),
  };
}
{
  const members = [
    { id: 'n1', type: 'node', x: 0, y: 0, c: 'red' },
    { id: 'n2', type: 'node', x: 100, y: 0, c: 'blue' },
  ];
  const combo = buildComboNode(comboDeps(), { label: 'Group' }, members);

  assert.ok(combo.id.startsWith(COMBO_ID_PREFIX), 'the id is minted under the combo prefix');
  assert.strictEqual(combo.type, 'node', 'a combo IS a node; nothing else in the model knows better');
  assert.strictEqual(combo.c, 'red',
    'appearance is inherited from the FIRST member, so combining red nodes gives a red combo');
  assert.strictEqual(combo.t, 'Group',
    'the spec has no style, so labelTextOf falls back to its label for the closed caption');
  assert.strictEqual(combo.oc.t, 'Group', 'and the label also becomes the OPEN combo caption');
  assert.strictEqual(buildComboNode(comboDeps(), { style: { t: null }, label: 'Group' }, members).t, '',
    'an explicit null style caption blanks the closed caption without touching the label');
  assert.strictEqual(combo._combo.open, false, 'closed unless asked');
  assert.strictEqual(combo.x, 50, "position is the members' centre");
  assert.strictEqual(combo.y, 0);
  assert.strictEqual(combo.hi, false, 'visible, because not every member is hidden');
  assert.strictEqual(combo.pos, undefined, 'and no geographic position was derivable');
}
{
  // Unanimity: hidden and background are `every`, so one visible member keeps the combo visible.
  const deps = comboDeps();
  const allHidden = buildComboNode(deps, {},
    [{ id: 'a', x: 0, y: 0, hi: true, bg: true }, { id: 'b', x: 0, y: 0, hi: true, bg: true }]);
  assert.strictEqual(allHidden.hi, true, 'every member hidden hides the combo');
  assert.strictEqual(allHidden.bg, true);
  const oneVisible = buildComboNode(deps, {},
    [{ id: 'a', x: 0, y: 0, hi: true }, { id: 'b', x: 0, y: 0 }]);
  assert.strictEqual(oneVisible.hi, false,
    'one visible member forces the combo visible, or it could never be shown');
  // An explicit style overrides the vote outright.
  const forced = buildComboNode(deps, { style: { hi: true } }, [{ id: 'a', x: 0, y: 0 }]);
  assert.strictEqual(forced.hi, true, 'an explicit hi wins over the members');
}
{
  // position: 'first' takes the first member rather than the centre.
  const combo = buildComboNode(comboDeps(), { position: 'first' },
    [{ id: 'a', x: 7, y: 8 }, { id: 'b', x: 100, y: 100 }]);
  assert.deepStrictEqual([combo.x, combo.y], [7, 8]);
}
{
  // A single member: the centre is that member, and the combo still gets a real position.
  const combo = buildComboNode(comboDeps(), {}, [{ id: 'a', type: 'node', x: 12, y: -4 }]);
  assert.deepStrictEqual([combo.x, combo.y], [12, -4], 'one member centres on itself');
  assert.deepStrictEqual(combo._combo.nodeIds, [],
    'buildComboNode does NOT record membership -- that is the accumulator\'s job');
}
{
  // On a map with a usable geographic position, the projection decides placement.
  const map = { api: { isShown: () => true, viewCoordinates: (lat, lng) => ({ x: lat * 2, y: lng * 2 }) } };
  const combo = buildComboNode(comboDeps({ map }), {},
    [{ id: 'a', x: 999, y: 999, pos: { lat: 10, lng: 20 } }]);
  assert.deepStrictEqual([combo.x, combo.y], [10, 20],
    'view coordinates from the projection, converted back to world -- not the node positions');
  assert.deepStrictEqual(combo.pos, { lat: 10, lng: 20 }, 'and the geo position is carried');
}
{
  // A glyph must be a plain object; the throw is a caller error, not a runtime condition.
  const deps = comboDeps();
  assert.throws(() => buildComboNode(deps, { glyph: 'nope' }, [{ id: 'a', x: 0, y: 0 }]),
    /glyph must be an object/);
  assert.throws(() => buildComboNode(deps, { glyph: [] }, [{ id: 'a', x: 0, y: 0 }]),
    /glyph must be an object/, 'an array is not an object here');
  assert.doesNotThrow(() => buildComboNode(deps, { glyph: null }, [{ id: 'a', x: 0, y: 0 }]),
    'null means "no glyph" and is allowed');
  // The configured default glyph is consulted only when the spec says nothing.
  const withDefault = buildComboNode(comboDeps({ defaultStyles: { comboGlyph: { c: 'green' } } }),
    {}, [{ id: 'a', x: 0, y: 0 }]);
  assert.strictEqual(withDefault.g[0].c, 'green');
}
{
  // Caller data passes through only when it is a plain object.
  const deps = comboDeps();
  const member = [{ id: 'a', x: 0, y: 0 }];
  assert.deepStrictEqual(buildComboNode(deps, { d: { k: 1 } }, member).d, { k: 1 });
  assert.strictEqual(buildComboNode(deps, { d: 'str' }, member).d, undefined);
  assert.strictEqual(buildComboNode(deps, { d: [1] }, member).d, undefined, 'nor an array');
  assert.strictEqual(buildComboNode(deps, { open: true }, member)._combo.open, true);
}
{
  /*
   * The remaining decisions in `buildComboNode`, each with a fixture in which the two candidate
   * readings disagree. Everything below was a surviving mutant before.
   */
  const member = [{ id: 'a', type: 'node', x: 4, y: -6, c: 'red' }];

  // An explicit style is the TEMPLATE, not merely a source of overrides.
  const styled = buildComboNode(comboDeps(), { style: { c: 'green', ls: 'dotted' } }, member);
  assert.strictEqual(styled.c, 'green',
    'the explicit style displaces the first member as the appearance template');
  assert.strictEqual(styled.ls, 'dotted');

  // The template's own open-combo caption is stripped, so a fresh combo is not labelled with it.
  const inherited = buildComboNode(comboDeps(),
    { style: { oc: { t: 'OLD CAPTION', w: 7 } }, label: 'New' }, member);
  assert.strictEqual(inherited.oc.t, 'New',
    'the caption comes from the spec, not from whatever the template was copied from');
  assert.strictEqual(inherited.oc.w, 7, 'while the rest of the template oc survives');

  // No label at all still gives a STRING caption, not undefined.
  const unlabelled = buildComboNode(comboDeps(), {}, member);
  assert.strictEqual(unlabelled.oc.t, '',
    'an absent label defaults to empty before it reaches initialiseComboNode');

  // `null` glyph means none, and the configured default must not resurrect it.
  const suppressed = buildComboNode(comboDeps({ defaultStyles: { comboGlyph: { c: 'green' } } }),
    { glyph: null }, member);
  assert.deepStrictEqual(suppressed.g, [],
    'an explicit null is a decision: the default glyph applies only when the spec is SILENT');

  // The chart's defaultStyles reach initialiseComboNode, which is where they fill `oc` and decide
  // whether the badge is drawn on the open combo too.
  const withStyles = buildComboNode(
    comboDeps({ defaultStyles: { openCombos: { ls: 'dashed' }, comboGlyphOnOpen: true } }),
    { glyph: { c: 'gold' } }, member,
  );
  assert.strictEqual(withStyles.oc.ls, 'dashed', 'openCombos defaults are applied');
  assert.strictEqual(withStyles.oc.g.length, 1, 'and comboGlyphOnOpen is honoured');

  // `hi`/`bg` from the style count only when actually set: null is not a decision.
  const nulled = buildComboNode(comboDeps(), { style: { hi: null } },
    [{ id: 'a', x: 0, y: 0, hi: true }]);
  assert.strictEqual(nulled.hi, true,
    'a null `hi` in the style is treated as unset, so the members still vote');

  // Background is unanimous too, which only shows when the members disagree.
  const mixedBg = buildComboNode(comboDeps(), {},
    [{ id: 'a', x: 0, y: 0, bg: true }, { id: 'b', x: 0, y: 0 }]);
  assert.strictEqual(mixedBg.bg, false, 'one non-background member makes the combo non-background');

  // A geographic position needs BOTH coordinates, and an explicit one beats the members'.
  const halfGeo = buildComboNode(comboDeps(), { style: { pos: { lat: 10 } } }, member);
  assert.strictEqual(halfGeo.pos, undefined,
    'a latitude with no longitude is not a position, and the members have none either');
  const explicitGeo = buildComboNode(comboDeps(), { style: { pos: { lat: 1, lng: 2 } } },
    [{ id: 'a', x: 0, y: 0, pos: { lat: 50, lng: 60 } }]);
  assert.deepStrictEqual(explicitGeo.pos, { lat: 1, lng: 2 },
    'and an explicit position wins over the members\' average');

  // The map is consulted only when it is SHOWING, and only with a real position.
  const hiddenMap = { api: { isShown: () => false, viewCoordinates: () => ({ x: 1e6, y: 1e6 }) } };
  const notProjected = buildComboNode(comboDeps({ map: hiddenMap }), {},
    [{ id: 'a', x: 4, y: -6, pos: { lat: 10, lng: 20 } }]);
  assert.deepStrictEqual([notProjected.x, notProjected.y], [4, -6],
    'a map that is not shown does not decide placement');
  const shownMap = { api: { isShown: () => true, viewCoordinates: () => ({ x: 1e6, y: 1e6 }) } };
  const noGeo = buildComboNode(comboDeps({ map: shownMap }), {}, member);
  assert.deepStrictEqual([noGeo.x, noGeo.y], [4, -6],
    'and a shown map with nothing to project falls through to the centre rather than projecting '
    + 'an undefined position');

  // Zero members is not a supported call at all: the first member IS the style template, so it
  // throws before placement is even considered. That is what makes the `placement?.` guard below
  // unreachable rather than load-bearing.
  assert.throws(() => buildComboNode(comboDeps(), {}, []), TypeError,
    'combining nothing throws on the missing template, so `placement` is never undefined');

  // The `|| 0` fallbacks: a member with no coordinates yields 0, not undefined.
  const unplaced = buildComboNode(comboDeps(), { position: 'first' }, [{ id: 'a' }]);
  assert.deepStrictEqual([unplaced.x, unplaced.y], [0, 0],
    'a member with no x/y still gives the combo a finite position');
}

/* ================================================================= comboHelpers */

{
  assert.deepStrictEqual(ADAPT_MODES, ['all', 'inCombo', 'none'],
    'the three adapt modes, in the order the artifact lists them');
  assert.strictEqual(normaliseAdaptMode('inCombo', 'all'), 'inCombo', 'a valid mode passes through');
  assert.strictEqual(normaliseAdaptMode('bogus', 'all'), 'all', 'anything else falls back');
  assert.strictEqual(normaliseAdaptMode(undefined, 'none'), 'none', 'including absent');
}
{
  // The single-addition fast path: this is the site of the substituted-literal corruption, where the
  // artifact appended the string "arrange" instead of the caller's id. Asserting the id itself lands
  // in the array is what pins the repair.
  const target = ['a'];
  assert.strictEqual(addMissing(target, ['b']), true, 'a new id is added and reported');
  assert.deepStrictEqual(target, ['a', 'b'], 'and it is the ID, not a literal');
  assert.strictEqual(addMissing(target, ['b']), false, 'a duplicate is not added, and reports false');
  assert.deepStrictEqual(target, ['a', 'b']);

  // The bulk path builds a lookup first, so it stays linear; behaviour must match the fast path.
  const bulk = ['a'];
  assert.strictEqual(addMissing(bulk, ['a', 'b', 'c']), true);
  assert.deepStrictEqual(bulk, ['a', 'b', 'c'], 'ids already present are skipped');
  /**
   * DEFECT (pinned, not fixed). The bulk path builds its lookup from `target` ONCE and never records
   * what it appends, so a duplicate *within the additions* is added twice. The single-addition fast
   * path cannot exhibit this, so the two paths disagree. Asserted as found.
   */
  const dupes = [];
  addMissing(dupes, ['b', 'b']);
  assert.deepStrictEqual(dupes, ['b', 'b'],
    'a repeated id inside one bulk addition is appended twice -- the lookup is not updated as it goes');
  assert.strictEqual(addMissing(bulk, []), false,
    'nothing to add changes nothing -- which is what lets the caller skip the write-back');
  assert.strictEqual(addMissing([], ['x']), true, 'into an empty target');
}

/* ================================================================= comboQueries */

/**
 * A nested fixture used by the membership queries:
 *
 *   outer (combo)
 *     +- inner (combo)
 *     |    +- n3, n4, link l34 (internal to inner)
 *     +- n1, n2
 *     +- l12 (internal to outer)
 *   loose            -- a node in NO combo
 *   empty (combo)    -- a combo with nothing in it
 */
function nestedFixture() {
  const items = [
    {
      id: 'outer',
      type: 'node',
      _combo: { nodeIds: ['inner', 'n1', 'n2'], linkIds: ['l12'], open: true },
    },
    {
      id: 'inner',
      type: 'node',
      parentId: 'outer',
      _combo: { nodeIds: ['n3', 'n4'], linkIds: ['l34'], open: true },
    },
    { id: 'n1', type: 'node', parentId: 'outer', x: 0, y: 0 },
    { id: 'n2', type: 'node', parentId: 'outer', x: 10, y: 0 },
    { id: 'n3', type: 'node', parentId: 'inner', x: 0, y: 10 },
    { id: 'n4', type: 'node', parentId: 'inner', x: 10, y: 10, _private: 1 },
    { id: 'l12', type: 'link', parentId: 'outer', id1: 'n1', id2: 'n2' },
    { id: 'l34', type: 'link', parentId: 'inner', id1: 'n3', id2: 'n4' },
    { id: 'loose', type: 'node', x: 50, y: 50 },
    { id: 'empty', type: 'node', _combo: { nodeIds: [], linkIds: [], open: true } },
  ];
  return makeModel(items);
}

// --- collectDescendants: recursion, and the includeCombos distinction -----------------------------
{
  const model = nestedFixture();
  const outer = model.getByID('outer');

  const leavesOnly = collectDescendants({ model }, outer);
  assert.deepStrictEqual(leavesOnly.nodes.map(n => n.id), ['n3', 'n4', 'n1', 'n2'],
    'the recursion reaches nested leaves, and the nested ones come first because `inner` is visited '
    + 'before its siblings -- position in the member list, not depth, decides');
  assert.deepStrictEqual(leavesOnly.links.map(l => l.id), ['l12', 'l34'],
    'links are visited BEFORE nodes, so the outer link precedes the nested one');
  assert.ok(!leavesOnly.nodes.some(n => n.id === 'inner'),
    'the intermediate combo is NOT among the leaves by default');

  const withCombos = collectDescendants({ model }, outer, null, true);
  assert.ok(withCombos.nodes.some(n => n.id === 'inner'),
    'includeCombos adds the container to its own contents');
  assert.strictEqual(withCombos.nodes.length, leavesOnly.nodes.length + 1,
    'and adds nothing else: the recursion happened either way');
  assert.strictEqual(withCombos.nodes.at(-1).id, 'n2',
    'a combo joins the list after the members it contains, since it is pushed on the way back up');
}
{
  const model = nestedFixture();
  // Degenerate: an empty combo collects nothing, and does not throw.
  assert.deepStrictEqual(collectDescendants({ model }, model.getByID('empty')),
    { nodes: [], links: [] }, 'an empty combo yields empty lists');

  // A member id whose item has gone is skipped, because a member list can outlive its items.
  const stale = makeModel([{ id: 'c', type: 'node', _combo: { nodeIds: ['gone'], linkIds: ['alsogone'] } }]);
  assert.deepStrictEqual(collectDescendants({ model: stale }, stale.getByID('c')),
    { nodes: [], links: [] }, 'missing ids are skipped rather than throwing');

  // The accumulator is shared, which is what makes the recursion work; pinned because callers may reuse it.
  const into = { nodes: [], links: [] };
  const returned = collectDescendants({ model }, model.getByID('inner'), into);
  assert.strictEqual(returned, into, 'a supplied accumulator is written into and returned');
}

/**
 * The combo-LINK branch of the walk, which the node-shaped fixture above cannot reach.
 *
 * `collectDescendants` has two near-identical halves, one per member kind, and every fixture that
 * contains only combo *nodes* leaves the link half untested. A combo link carries
 * `_combo: {linkIds}` and NO `nodeIds` at all, so it also exercises the `nodeIds = []` destructuring
 * default -- without that default the walk throws on the first combo link it meets.
 *
 *   cOuter (combo node) : n1, and combo link cl
 *     cl  (combo link)  : combo link cl2, raw link rawA
 *       cl2             : raw link rawB
 *
 * Two levels of combo link are deliberate: one level cannot distinguish `includeCombos` being
 * threaded through the recursion from it being forced on at the recursive call.
 */
function comboLinkFixture() {
  return makeModel([
    { id: 'cOuter', type: 'node', _combo: { nodeIds: ['n1'], linkIds: ['cl'] } },
    { id: 'n1', type: 'node', parentId: 'cOuter', x: 3, y: 7 },
    { id: 'cl', type: 'link', parentId: 'cOuter', id1: 'n1', id2: 'n1', _combo: { linkIds: ['cl2', 'rawA'] } },
    { id: 'cl2', type: 'link', parentId: 'cl', id1: 'n1', id2: 'n1', _combo: { linkIds: ['rawB'] } },
    { id: 'rawA', type: 'link', parentId: 'cl', id1: 'n1', id2: 'n1' },
    { id: 'rawB', type: 'link', parentId: 'cl2', id1: 'n1', id2: 'n1' },
  ]);
}
{
  const model = comboLinkFixture();
  const outer = model.getByID('cOuter');

  // deepStrictEqual on the WHOLE list, not a membership check: the mutants that get this wrong get
  // the right number of links in the wrong places.
  const leaves = collectDescendants({ model }, outer);
  assert.deepStrictEqual(leaves.links.map(l => l.id), ['rawB', 'rawA'],
    'a combo LINK recurses into the links it stands for, deepest-first, and is not itself collected; '
    + 'the record has no nodeIds key at all, so the destructuring default is load-bearing here');
  assert.deepStrictEqual(leaves.nodes.map(n => n.id), ['n1'],
    'and the node half is unaffected -- links are still visited before nodes');

  const withCombos = collectDescendants({ model }, outer, null, true);
  assert.deepStrictEqual(withCombos.links.map(l => l.id), ['rawB', 'cl2', 'rawA', 'cl'],
    'with includeCombos each combo link joins AFTER its own contents, at every level: cl2 after '
    + 'rawB, cl after both. Forcing the flag on at the recursive call, or dropping the flag test, '
    + 'moves cl2 into the default walk instead');
  assert.deepStrictEqual(withCombos.nodes.map(n => n.id), ['n1'],
    'and no extra nodes appear: includeCombos adds containers, it does not re-walk anything');

  // The shared accumulator matters most here, where the recursion is two deep: writing into a fresh
  // object at each level would silently lose rawA and rawB rather than throwing.
  assert.strictEqual(leaves.links.length, 2, 'both nested raw links reached the caller\'s accumulator');
}
{
  // comboContents over the same fixture: the public copy must be leaves only, at every depth.
  const model = comboLinkFixture();
  assert.deepStrictEqual(comboContents({ model }, 'cOuter').links.map(l => l.id), ['rawB', 'rawA'],
    'the public contents of a combo exclude the intermediate combo links, however deeply nested -- '
    + 'comboContents passes includeCombos:false and that must reach the recursion');
}

/**
 * THREE levels of combo NODE nesting, which the two-level `nestedFixture` cannot substitute for.
 *
 * With only one intermediate combo, `includeCombos` being threaded through the recursion is
 * indistinguishable from it being forced on -- or off -- at the recursive call, because there is no
 * second container below to disagree about. It is also the only shape in which the container's
 * position relative to its own contents is observable more than once, so pushing the container
 * BEFORE recursing rather than after changes the order without changing the count.
 *
 *   d0 (combo) : d1, p0
 *     d1 (combo) : d2, p1
 *       d2 (combo) : p2
 *
 * Every leaf sits at a distinct position so nothing can be confused for anything else.
 */
function deepNodeFixture() {
  return makeModel([
    { id: 'd0', type: 'node', _combo: { nodeIds: ['d1', 'p0'], linkIds: [] } },
    { id: 'd1', type: 'node', parentId: 'd0', _combo: { nodeIds: ['d2', 'p1'], linkIds: [] } },
    { id: 'd2', type: 'node', parentId: 'd1', _combo: { nodeIds: ['p2'], linkIds: [] } },
    { id: 'p0', type: 'node', parentId: 'd0', x: 1, y: 2 },
    { id: 'p1', type: 'node', parentId: 'd1', x: 3, y: 4 },
    { id: 'p2', type: 'node', parentId: 'd2', x: 5, y: 6 },
  ]);
}
{
  const model = deepNodeFixture();
  const root = model.getByID('d0');

  // deepStrictEqual of the WHOLE list at both flag settings: a count check passes for every mutant
  // that puts the right number of containers in the wrong places.
  assert.deepStrictEqual(collectDescendants({ model }, root).nodes.map(n => n.id),
    ['p2', 'p1', 'p0'],
    'leaves only, deepest-first, at three levels -- forcing includeCombos on at the recursive call '
    + 'would smuggle d2 into this list even though the caller asked for leaves');

  assert.deepStrictEqual(collectDescendants({ model }, root, null, true).nodes.map(n => n.id),
    ['p2', 'd2', 'p1', 'd1', 'p0'],
    'with includeCombos each container joins AFTER its own contents, at EVERY level: d2 after p2, '
    + 'd1 after both. Dropping the flag at the recursive call loses d2; pushing the container before '
    + 'recursing gives d1, d2, p2, p1, p0 -- the same five ids in a different order');

  // And the leaf ids helper reads the same walk, so it must not pick up containers either.
  assert.deepStrictEqual(leafNodeIdsOf({ model }, root), ['p2', 'p1', 'p0'],
    'leafNodeIdsOf is leaves only however deep the nesting');
}

// --- comboContents: a detached copy, and null for a non-combo -------------------------------------
{
  const model = nestedFixture();
  const contents = comboContents({ model }, 'inner');
  assert.deepStrictEqual(contents.nodes.map(n => n.id), ['n3', 'n4']);
  assert.notStrictEqual(contents.nodes[0], model.getByID('n3'),
    'a public API return value must be detached, or callers could edit the model through it');
  assert.strictEqual(contents.nodes[1]._private, undefined,
    'internal underscore fields are stripped: they are not part of the contract');

  assert.strictEqual(comboContents({ model }, 'loose'), null,
    'a node in no combo is not a combo, so null -- distinguishable from an empty combo');
  assert.strictEqual(comboContents({ model }, 'nosuchid'), null, 'and a missing id likewise');
  assert.deepStrictEqual(comboContents({ model }, 'empty'), { nodes: [], links: [] },
    'whereas an EMPTY combo returns empty lists: that is the distinction the null exists for');
}

// --- anyIsCombo: `some`, not `every` --------------------------------------------------------------
{
  const model = nestedFixture();
  assert.strictEqual(anyIsCombo({ model }, 'outer'), true, 'a single id is accepted');
  assert.strictEqual(anyIsCombo({ model }, 'loose'), false);
  assert.strictEqual(anyIsCombo({ model }, ['loose', 'outer']), true,
    'a MIXED batch reports true: the question is "is there a combo in here?"');
  assert.strictEqual(anyIsCombo({ model }, []), false, 'nothing in, false out');
  assert.strictEqual(anyIsCombo({ model }, 'outer', { type: 'link' }), false,
    'the type filter applies: outer is a combo node, not a combo link');
  assert.strictEqual(anyIsCombo({ model }, 'outer', { type: 'node' }), true);
  assert.throws(() => anyIsCombo({ model }, 'outer', { type: 'bogus' }), TypeError,
    'an unrecognised type is a caller error and throws rather than silently matching nothing');
  // The type pattern is ANCHORED. Unanchored, a near-miss like 'nodes' would be accepted and then
  // matched against nothing by the model, so a typo would silently answer false forever.
  assert.throws(() => anyIsCombo({ model }, 'outer', { type: 'nodes' }), TypeError,
    "'nodes' is not 'node': the pattern is anchored at both ends, so a superstring is rejected");
  assert.throws(() => anyIsCombo({ model }, 'outer', { type: 'xxallxx' }), TypeError,
    'and a type merely CONTAINING a valid one is rejected too');
}
{
  // A combo LINK is a combo. Every combo in the fixture above is a combo NODE, which hides the
  // default type entirely: with `type` defaulting to 'node' rather than 'all', every assertion above
  // still holds and only a combo link tells the difference.
  const model = makeModel([
    { id: 'clink', type: 'link', id1: 'p', id2: 'q', _combo: { linkIds: [] } },
    { id: 'cnode', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'p', type: 'node' },
    { id: 'q', type: 'node' },
  ]);
  assert.strictEqual(anyIsCombo({ model }, 'clink'), true,
    "the DEFAULT type is 'all', so a combo link answers true without being asked for");
  assert.strictEqual(anyIsCombo({ model }, 'clink', { type: 'link' }), true);
  assert.strictEqual(anyIsCombo({ model }, 'clink', { type: 'node' }), false,
    'and the filter really does discriminate by item type');
  assert.strictEqual(anyIsCombo({ model }, ['p', 'clink']), true,
    'a mixed batch containing only a combo LINK still reports true under the default');
  assert.strictEqual(anyIsCombo({ model }, ['p', 'q']), false);
  void model.getByID('cnode');
}

// --- findEnclosingCombo: two strategies, shape follows the input ----------------------------------
{
  const model = nestedFixture();
  const deps = { model, ancestryIdsOf: ancestryIdsOfFor(model) };

  assert.strictEqual(findEnclosingCombo(deps, 'n3'), 'outer',
    "the default 'top' strategy returns the OUTERMOST combo");
  assert.strictEqual(findEnclosingCombo(deps, 'n3', { parent: 'first' }), 'inner',
    "'first' returns the immediate parent");
  assert.strictEqual(findEnclosingCombo(deps, 'n3', { parent: 'bogus' }), 'outer',
    "an unrecognised strategy falls back to 'top' rather than throwing");

  assert.strictEqual(findEnclosingCombo(deps, 'loose'), null,
    'a node in no combo has no enclosing combo -- topParentId reports it as its own parent, and the '
    + 'self-reference rejection is what turns that into null');
  assert.strictEqual(findEnclosingCombo(deps, 'loose', { parent: 'first' }), null);
  assert.strictEqual(findEnclosingCombo(deps, 'outer'), null,
    'a top-level combo is not inside anything, including itself');
  assert.strictEqual(findEnclosingCombo(deps, 'nosuchid', { parent: 'first' }), null,
    'a missing id gives null instead of throwing');

  assert.deepStrictEqual(findEnclosingCombo(deps, ['n3', 'loose']), ['outer', null],
    'an array in gives an array out, positionally aligned so callers can zip it back');
  assert.strictEqual(Array.isArray(findEnclosingCombo(deps, 'n3')), false,
    'and a single id does NOT come back wrapped');
  assert.throws(() => findEnclosingCombo(deps, {}), /Incorrect argument passed/,
    'anything that is not an id, a number or an array is a caller error');
}

/**
 * The three rejections of `findEnclosingCombo`, each isolated.
 *
 * The nested fixture cannot separate them: in it, every parent is a combo NODE and every ancestry
 * root really is a top-level combo, so "there is no parent", "the parent is not a combo" and "the
 * parent is not a TOP combo" all coincide. Three deliberately asymmetric shapes:
 *
 *   plainParent (NOT a combo) : pc          -- a real parent that is not a combo
 *   topCl (combo LINK, top)   : inCl        -- an enclosing combo that is not a node
 *   orphanCombo (combo, parentId -> 'ghost' which is absent) : oc1
 */
{
  const model = makeModel([
    { id: 'plainParent', type: 'node', x: 1, y: 2 },
    { id: 'pc', type: 'node', parentId: 'plainParent', x: 3, y: 4 },
    { id: 'topCl', type: 'link', id1: 'pc', id2: 'plainParent', _combo: { linkIds: [] } },
    { id: 'inCl', type: 'node', parentId: 'topCl', x: 5, y: 6 },
    { id: 'orphanCombo', type: 'node', parentId: 'ghost', _combo: { nodeIds: ['oc1'], linkIds: [] } },
    { id: 'oc1', type: 'node', parentId: 'orphanCombo', x: 7, y: 8 },
  ]);
  const deps = { model, ancestryIdsOf: ancestryIdsOfFor(model) };

  // A real, present, non-combo parent: the `!isCombo` rejection is the ONLY one that fires here, so
  // it cannot be folded into the missing-parent test with `&&`.
  assert.strictEqual(findEnclosingCombo(deps, 'pc', { parent: 'first' }), null,
    'a parent that exists but is not a combo encloses nothing -- the parent pointer is not enough');
  assert.strictEqual(findEnclosingCombo(deps, 'pc'), null,
    "and 'top' agrees: the ancestry root is a plain node");

  // The enclosing combo is a combo LINK. `isTopComboId` is asked with 'all', so this resolves; asking
  // for 'node' would silently drop every link-owned item.
  assert.strictEqual(findEnclosingCombo(deps, 'inCl'), 'topCl',
    "a combo LINK can enclose an item, and 'top' is queried with type 'all' so it is found");
  assert.strictEqual(findEnclosingCombo(deps, 'inCl', { parent: 'first' }), 'topCl');

  /**
   * A combo whose own `parentId` points at an item that is not in the model. `topParentId` stops
   * walking there and returns it, so the ancestry root has a truthy parentId -- which makes it NOT a
   * top combo. `isTopComboId` rejects it and the answer is null; plain `isComboId` would accept it.
   * Asserted as the artifact behaves: 'top' means top, and a dangling pointer is not top.
   */
  assert.strictEqual(findEnclosingCombo(deps, 'oc1'), null,
    "'top' requires a TOP combo: a combo with a dangling parentId is not one, so null");
  assert.strictEqual(findEnclosingCombo(deps, 'oc1', { parent: 'first' }), 'orphanCombo',
    "whereas 'first' only asks whether the immediate parent is a combo, and it is -- the two "
    + 'strategies genuinely disagree here, which is what pins them apart');
}

// --- ancestryDepth: the sort key both transfer traversals use -------------------------------------
{
  const model = nestedFixture();
  const deps = { ancestryIdsOf: ancestryIdsOfFor(model) };
  assert.strictEqual(ancestryDepth(deps, 'outer'), 1, 'a top-level item counts itself');
  assert.strictEqual(ancestryDepth(deps, 'inner'), 2);
  assert.strictEqual(ancestryDepth(deps, 'n3'), 3, 'depth grows with nesting');
  assert.ok(ancestryDepth(deps, 'n3') > ancestryDepth(deps, 'inner'),
    'strict monotonicity is what makes it usable as a deepest-first / shallowest-first sort key');
  assert.strictEqual(ancestryDepth(deps, 'loose'), 1, 'a node in no combo sits at the top');
}

// --- leafNodeIdsOf: the RECONSTRUCTED map ---------------------------------------------------------
{
  const model = nestedFixture();
  const ids = leafNodeIdsOf({ model }, model.getByID('outer'));
  assert.deepStrictEqual(ids, ['n3', 'n4', 'n1', 'n2'],
    'real ids -- the artifact read `.id` off the ARRAY, which would give [undefined x 4]');
  assert.ok(ids.every(id => typeof id === 'string'), 'and every entry is a string, not undefined');
  assert.deepStrictEqual(leafNodeIdsOf({ model }, model.getByID('empty')), [],
    'an empty combo has no leaves');
  assert.deepStrictEqual(leafNodeIdsOf({ model }, model.getByID('inner')), ['n3', 'n4'],
    'and a nested combo reports only its own subtree');
}

/* ================================================================= comboPendingChanges */

/**
 * The pending-change fixture.
 *
 *   c1 (combo, at 100/100) : n1, n2   + link l12
 *   c2 (combo, at 300/100) : n3
 *   solo                             -- a node in no combo
 *   lcross : n1 -- n3                -- a link crossing the two combos
 */
function pendingFixture() {
  const model = makeModel([
    { id: 'c1', type: 'node', x: 100, y: 100, _combo: { nodeIds: ['n1', 'n2'], linkIds: ['l12'], open: true } },
    { id: 'c2', type: 'node', x: 300, y: 100, _combo: { nodeIds: ['n3'], linkIds: [], open: true } },
    { id: 'n1', type: 'node', parentId: 'c1', x: 90, y: 100 },
    { id: 'n2', type: 'node', parentId: 'c1', x: 110, y: 100 },
    { id: 'n3', type: 'node', parentId: 'c2', x: 300, y: 100 },
    { id: 'solo', type: 'node', x: 0, y: 0 },
    { id: 'l12', type: 'link', parentId: 'c1', id1: 'n1', id2: 'n2' },
    { id: 'lcross', type: 'link', id1: 'n1', id2: 'n3' },
  ]);
  return { model, pending: createComboPendingChanges(model, 'circle') };
}

// --- the merge list: add, replace, and the tombstone/compaction trade ------------------------------
{
  const { pending } = pendingFixture();
  const a = { id: 'a', type: 'node' };
  pending.addToMergeList(a);
  assert.strictEqual(pending.mergeListEntry('a'), a, 'the entry is the object handed in, not a copy');
  assert.strictEqual(pending.mergeListEntry('nope'), null, 'an absent id reads as null, not undefined');

  const replacement = { id: 'a', type: 'node', x: 1 };
  pending.addToMergeList(replacement);
  assert.strictEqual(pending.mergeListEntry('a'), replacement, 'same id replaces in place');
  assert.strictEqual(pending.pendingChange().itemsToMergeList.length, 1,
    'and does not grow the list, so a repeated edit cannot merge the same item twice');
}
{
  const { pending } = pendingFixture();
  pending.addToMergeList({ id: 'a' });
  pending.addToMergeList({ id: 'b' });
  pending.dropFromMergeList('a');
  // 1 null out of 2 is not MORE than the 0.5 threshold, so the tombstone is still there. Callers of
  // `pendingChange()` therefore have to tolerate nulls in the list.
  assert.deepStrictEqual(pending.pendingChange().itemsToMergeList, [null, { id: 'b' }],
    'a drop nulls its slot rather than splicing, so every other index stays valid');
  assert.strictEqual(pending.mergeListEntry('a'), null, 'and the index no longer resolves it');

  /**
   * Re-adding a dropped id APPENDS: the drop deletes the index entry, so the add takes the insert
   * path and the tombstone stays where it was. Reading `mergeListEntry` alone cannot see this --
   * a surviving index entry would resolve to the tombstone, which is also null -- so the whole list
   * has to be compared. If the index entry were kept, the re-add would silently overwrite slot 0
   * and leave the tombstone count claiming a hole that no longer exists.
   */
  pending.addToMergeList({ id: 'a', x: 9 });
  assert.deepStrictEqual(pending.pendingChange().itemsToMergeList,
    [null, { id: 'b' }, { id: 'a', x: 9 }],
    'the re-added item goes on the END, in a new slot, and the tombstone is untouched');
  assert.deepStrictEqual(pending.mergeListEntry('a'), { id: 'a', x: 9 },
    'and the index points at the new slot, not the hole');

  const { pending: p2 } = pendingFixture();
  p2.addToMergeList({ id: 'a' });
  p2.addToMergeList({ id: 'b' });
  p2.addToMergeList({ id: 'c' });
  p2.dropFromMergeList('a');
  p2.dropFromMergeList('b');
  assert.deepStrictEqual(p2.pendingChange().itemsToMergeList, [{ id: 'c' }],
    'past the threshold the list is compacted in one pass');
  assert.strictEqual(p2.mergeListEntry('c').id, 'c', 'and the index is rebuilt with it');
  assert.doesNotThrow(() => p2.dropFromMergeList('nosuch'), 'dropping an unknown id is a no-op');

  /**
   * The tombstone count is RESET by compaction, and the proof has to be a later drop rather than the
   * compaction itself: `nulls` is not observable directly, and a stale count only shows up as the
   * NEXT drop compacting when it should not. Three live entries and one drop is 1/3, under the
   * threshold, so the tombstone must survive -- unless the count still carries the two nulls that
   * compaction already removed, in which case 3/3 compacts and the hole disappears.
   */
  p2.addToMergeList({ id: 'd' });
  p2.addToMergeList({ id: 'e' });
  assert.deepStrictEqual(p2.pendingChange().itemsToMergeList, [{ id: 'c' }, { id: 'd' }, { id: 'e' }],
    'the compacted list grows from its truncated length, so no holes are left behind it');
  p2.dropFromMergeList('d');
  assert.deepStrictEqual(p2.pendingChange().itemsToMergeList, [{ id: 'c' }, null, { id: 'e' }],
    'one null in three is under the threshold, so this drop does NOT compact -- which it would if '
    + 'the previous compaction had left the tombstone count unreset');
  assert.strictEqual(p2.mergeListEntry('e').id, 'e', 'and e is still where the index says it is');
}
{
  // A pending combo LINK is indexed from both endpoints, which is what makes existingComboLink O(1).
  const { pending } = pendingFixture();
  const comboLink = { id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: [] } };
  pending.addToMergeList(comboLink);
  assert.strictEqual(pending.existingComboLink('c1', 'c2'), 'cl');
  assert.strictEqual(pending.existingComboLink('c2', 'c1'), 'cl', 'from either direction');
  pending.dropFromMergeList('cl');
  assert.strictEqual(pending.existingComboLink('c1', 'c2'), null,
    'and dropping it clears both sides of the adjacency, or a dead link would be reused');
  assert.strictEqual(pending.existingComboLink('c2', 'c1'), null,
    'BOTH sides: the adjacency is symmetric, so clearing only the direction the link was declared '
    + 'in would leave the reverse lookup handing back a link that is no longer in the merge list');

  // A plain link is not indexed: only combo links stand in for others.
  const { pending: p2 } = pendingFixture();
  p2.addToMergeList({ id: 'plain', type: 'link', id1: 'c1', id2: 'c2' });
  assert.strictEqual(p2.existingComboLink('c1', 'c2'), null);

  /**
   * Dropping a plain link again. The adjacency cleanup is guarded by `dropped._combo` as well as by
   * the type, and a plain link never entered the adjacency at all -- so without that conjunct the
   * cleanup indexes `comboLinkAdj[id1]`, which is undefined, and throws. Adding a plain link without
   * ever dropping it leaves the guard untested.
   */
  assert.doesNotThrow(() => p2.dropFromMergeList('plain'),
    'dropping a plain link does not touch the endpoint adjacency it was never in');
  assert.strictEqual(p2.mergeListEntry('plain'), null, 'and it really was dropped');
}
{
  /**
   * Only LINKS enter the endpoint adjacency. A combo NODE also carries `_combo`, so the `type` half
   * of the guard is the only thing stopping it -- and a combo node has no `id1`/`id2`, so indexing it
   * would file it under `undefined`/`undefined` and hand it back from a lookup for those.
   */
  const { pending } = pendingFixture();
  pending.addToMergeList({ id: 'cnode', type: 'node', _combo: { nodeIds: [], linkIds: [] } });
  assert.strictEqual(pending.existingComboLink(undefined, undefined), null,
    'a pending combo NODE is not reachable through the combo-link adjacency, which would otherwise '
    + 'carry it under its two absent endpoints');
  assert.strictEqual(pending.mergeListEntry('cnode').id, 'cnode', 'though it IS in the merge list');
}
{
  // Falling back to the model, and skipping what this change has removed.
  const model = makeModel([
    { id: 'c1', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'c2', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'stored', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: [] } },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  assert.strictEqual(pending.existingComboLink('c1', 'c2'), 'stored', 'the model is consulted');
  pending.removeItem('stored');
  assert.strictEqual(pending.existingComboLink('c1', 'c2'), null,
    'a removed link is not offered back, which would resurrect it');
}

// --- reads: the three tiers, in order -------------------------------------------------------------
{
  const { model, pending } = pendingFixture();
  assert.strictEqual(pending.propertyOf('n1', 'x'), 90, 'with nothing pending, the model answers');
  assert.strictEqual(pending.propertyOf('nosuchid', 'x'), undefined, 'an unknown id reads undefined');

  pending.addToMergeList({ id: 'n1', type: 'node', x: 5 });
  assert.strictEqual(pending.propertyOf('n1', 'x'), 5, 'a pending ITEM outranks the model');
  pending.setProperty('n1', 'x', 7);
  assert.strictEqual(pending.propertyOf('n1', 'x'), 7, 'and a pending PATCH outranks the item');

  // Falsy values still win, because the tier test is `!== undefined` and not truthiness.
  pending.setProperty('n1', 'x', 0);
  assert.strictEqual(pending.propertyOf('n1', 'x'), 0, 'zero is a value');
  pending.setProperty('n1', 'hi', false);
  assert.strictEqual(pending.propertyOf('n1', 'hi'), false, 'so is false');

  /**
   * The same `!== undefined` rule on the ITEM tier, which the patch-tier assertions above cannot
   * reach: a pending item carrying `x: 0` must not fall through to the model's 90. This is the tier
   * that hides most easily, because every fixture value here is a nonzero coordinate.
   */
  const { pending: falsyItem } = pendingFixture();
  falsyItem.addToMergeList({ id: 'n1', type: 'node', x: 0, hi: false });
  assert.strictEqual(falsyItem.propertyOf('n1', 'x'), 0,
    'a pending ITEM setting zero wins over the model, so the tier test is definedness not truthiness');
  assert.strictEqual(falsyItem.propertyOf('n1', 'hi'), false, 'and false likewise');
  assert.strictEqual(falsyItem.propertyOf('n1', 'y'), 100,
    'while a property the item does not carry still falls through to the model');

  // The model tier is cloned so callers cannot mutate the model through a read; `clone: false` is the
  // hot-path escape hatch and returns the stored object itself.
  const combo = pending.comboOf('c1');
  combo.nodeIds.push('intruder');
  assert.deepStrictEqual(model.getByID('c1')._combo.nodeIds, ['n1', 'n2'],
    'the model is untouched by edits to a cloned read');
  assert.strictEqual(pending.comboOf('c1', false), model.getByID('c1')._combo,
    'clone:false hands back the stored record itself');

  // Cloning is the DEFAULT, asserted through propertyOf directly: every internal caller passes the
  // flag explicitly, so nothing else pins the default, and a default of false would quietly hand the
  // model's own objects to public callers.
  assert.notStrictEqual(pending.propertyOf('c1', '_combo'), model.getByID('c1')._combo,
    'propertyOf with no third argument clones, so the read cannot alias the model');
  assert.deepStrictEqual(pending.propertyOf('c1', '_combo').nodeIds, ['n1', 'n2'],
    'and the clone carries the same content');
}
{
  /**
   * DEFECT, preserved deviation (GAPS section 5). `propertyOf` tests each tier with `!== undefined`,
   * so a patch that sets a property TO undefined is invisible to it and the read falls through to the
   * model's stale value -- while `resolvedItem`, which merges rather than tests, does honour it. The
   * two read paths disagree. Asserted as found; see the reparent round-trip below for the consequence.
   */
  const { pending } = pendingFixture();
  pending.setProperty('n1', 'x', undefined);
  assert.strictEqual(pending.propertyOf('n1', 'x'), 90, 'the clear is invisible to propertyOf');
  assert.strictEqual('x' in pending.resolvedItem('n1'), true);
  assert.strictEqual(pending.resolvedItem('n1').x, undefined,
    'but resolvedItem applies it, so the merged result and the reads disagree');
}
{
  const { pending } = pendingFixture();
  const resolved = pending.resolvedItem('n1');
  assert.strictEqual(resolved.parentId, 'c1', 'the model forms the base');
  pending.addToMergeList({ id: 'n1', type: 'node', x: 1 });
  pending.setProperty('n1', 'y', 2);
  const layered = pending.resolvedItem('n1');
  assert.strictEqual(layered.x, 1, 'then the pending item');
  assert.strictEqual(layered.y, 2, 'then the patch');
  assert.strictEqual(layered.parentId, 'c1', 'and untouched fields survive from the model');

  // The layering ORDER, which needs the two tiers to disagree about the SAME property: patching x
  // after an item already set it must win. Distinct properties per tier cannot show this.
  pending.setProperty('n1', 'x', 42);
  assert.strictEqual(pending.resolvedItem('n1').x, 42,
    'the patch is merged LAST, so it overrides the pending item, matching propertyOf tier order');

  pending.removeItem('n1');
  assert.strictEqual(pending.resolvedItem('n1'), null,
    'a removed item resolves to null, so every reader sees it gone immediately');
  assert.deepStrictEqual(pending.resolvedItem('nosuchid'), {},
    'an unknown id resolves to an empty object rather than throwing');
}
{
  // comboOf, and the degenerate cases: not a combo, and an EMPTY combo.
  const model = makeModel([
    { id: 'c', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'plain', type: 'node' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  assert.deepStrictEqual(pending.comboOf('c'), { nodeIds: [], linkIds: [] },
    'an empty combo still HAS a record -- that is what distinguishes it from a plain node');
  assert.strictEqual(pending.comboOf('plain'), undefined, 'a node in no combo has no record');

  const visited = [];
  pending.forEachComboMember('c', id => visited.push(id));
  assert.deepStrictEqual(visited, [], 'an empty combo visits nothing');
  pending.forEachComboMember('plain', () => { throw new Error('must not be called'); });
  assert.doesNotThrow(() => pending.forEachComboMember('nosuchid', () => {}),
    'and a non-combo is simply skipped');
}
{
  // Members are visited nodes-first, then links: callers that build ordered output depend on it.
  const { pending } = pendingFixture();
  const visited = [];
  pending.forEachComboMember('c1', id => visited.push(id));
  assert.deepStrictEqual(visited, ['n1', 'n2', 'l12'], 'nodes in member order, then links');
}
{
  /**
   * A combo LINK as the subject. Its record has `linkIds` and NO `nodeIds` key, so the
   * `if (combo.nodeIds)` guard is what keeps the walk from calling `forEach` on undefined. Every
   * combo in the fixtures above is a combo node, where the guard cannot be seen.
   */
  const model = makeModel([
    { id: 'cl', type: 'link', id1: 'p', id2: 'q', _combo: { linkIds: ['raw'] } },
    { id: 'p', type: 'node', x: 1, y: 2 },
    { id: 'q', type: 'node', x: 3, y: 4 },
    { id: 'raw', type: 'link', parentId: 'cl', id1: 'p', id2: 'q' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const visited = [];
  assert.doesNotThrow(() => pending.forEachComboMember('cl', id => visited.push(id)),
    'a combo link record has no nodeIds at all, and the shape guard absorbs that');
  assert.deepStrictEqual(visited, ['raw'], 'and its link members are still visited');
}
{
  /**
   * `resolvedItem` clones the model item but shares `d`, the caller's own data object, BY REFERENCE:
   * it is arbitrary, possibly huge and possibly cyclic. Reference identity is the only way to see
   * this -- a deep copy compares equal to the original, so `deepStrictEqual` passes either way.
   */
  const data = { big: [1, 2, 3] };
  const model = makeModel([{ id: 'n', type: 'node', x: 1, y: 2, d: data }]);
  const pending = createComboPendingChanges(model, 'circle');
  assert.strictEqual(pending.resolvedItem('n').d, data,
    'the caller data object is carried by reference, not recursed into');
  assert.notStrictEqual(pending.resolvedItem('n'), model.getByID('n'),
    'while the item around it IS a copy, so the resolved view cannot be written back through');
}

// --- writes ----------------------------------------------------------------------------------------
{
  const { pending } = pendingFixture();
  const patch = pending.patchFor('n1');
  assert.deepStrictEqual(patch, { id: 'n1' },
    'a fresh patch carries its own id, so the merge step knows what it applies to');
  assert.strictEqual(pending.patchFor('n1'), patch, 'and is created once, then reused');

  pending.patchItem({ id: 'n1', x: 1, y: 2 });
  assert.deepStrictEqual(patch, { id: 'n1', x: 1, y: 2 }, 'patchItem merges into the same object');
  pending.setOffset('n1', { x: 3, y: 4 });
  assert.deepStrictEqual(patch._offset, { x: 3, y: 4 });

  pending.setComboField('c1', 'open', false);
  assert.strictEqual(pending.propertyOf('c1', '_combo').open, false,
    'a combo field is written back as the whole record, since _combo is one property');
  assert.deepStrictEqual(pending.propertyOf('c1', '_combo').nodeIds, ['n1', 'n2'],
    'and the rest of the record is preserved by the round-trip');

  assert.strictEqual(pending.pendingChange().idsToSelectMap, null,
    'no selection change is null, not an empty map -- the two mean different things downstream');
  pending.markSelected(['n1', 'n2']);
  pending.markSelected(['n1']);
  assert.deepStrictEqual(pending.pendingChange().idsToSelectMap, { n1: true, n2: true },
    'and selection accumulates as a set, so repeats are harmless');
}
{
  // reset discards everything, so a failed operation cannot leak into the next one.
  const { pending } = pendingFixture();
  pending.addToMergeList({ id: 'a' });
  pending.setProperty('n1', 'x', 1);
  pending.removeItem('solo');
  pending.markSelected(['n1']);
  pending.reset();
  assert.deepStrictEqual(pending.pendingChange(), {
    itemsToMergeList: [], propertiesToSetMap: {}, idsToRemoveMap: {}, idsToSelectMap: null,
  }, 'everything is discarded, and the shape is the one the chart merge step expects');
  assert.strictEqual(pending.propertyOf('n1', 'x'), 90, 'reads fall back to the model again');
}

// --- movement: a combo carries its members ---------------------------------------------------------
{
  const { pending } = pendingFixture();
  pending.translateSubtree('c1', 10, -5);
  assert.deepStrictEqual([pending.propertyOf('c1', 'x'), pending.propertyOf('c1', 'y')], [110, 95]);
  assert.deepStrictEqual([pending.propertyOf('n1', 'x'), pending.propertyOf('n1', 'y')], [100, 95],
    'members move with the combo, or the outline would leave its contents behind');
  assert.deepStrictEqual([pending.propertyOf('n2', 'x'), pending.propertyOf('n2', 'y')], [120, 95]);
  assert.strictEqual(pending.propertyOf('n3', 'x'), 300, 'and a node in another combo is untouched');

  // Degenerate: a node in no combo translates alone, and a second translation composes.
  pending.translateSubtree('solo', 1, 2);
  pending.translateSubtree('solo', 1, 2);
  assert.deepStrictEqual([pending.propertyOf('solo', 'x'), pending.propertyOf('solo', 'y')], [2, 4],
    'deltas accumulate, because each read sees the previous write');
}

// --- ancestry and connection ------------------------------------------------------------------------
{
  const { pending } = pendingFixture();
  assert.deepStrictEqual(pending.ancestryOf('n1'), ['c1', 'n1'],
    'root-FIRST, which is what lets two chains be compared from their common end');
  assert.deepStrictEqual(pending.ancestryOf('solo'), ['solo'],
    'a node in no combo is its own whole chain');
  assert.deepStrictEqual(pending.ancestryOf('c1'), ['c1']);
}
{
  const model = makeModel([
    { id: 'outer', type: 'node', _combo: { nodeIds: ['inner', 'x'], linkIds: [] } },
    { id: 'inner', type: 'node', parentId: 'outer', _combo: { nodeIds: ['deep'], linkIds: [] } },
    { id: 'deep', type: 'node', parentId: 'inner' },
    { id: 'x', type: 'node', parentId: 'outer' },
    { id: 'far', type: 'node' },
    { id: 'ldeep_x', type: 'link', id1: 'deep', id2: 'x' },
    { id: 'lx_deep', type: 'link', id1: 'x', id2: 'deep' },
    { id: 'ldeep_far', type: 'link', id1: 'deep', id2: 'far' },
    { id: 'louter_deep', type: 'link', id1: 'outer', id2: 'deep' },
    { id: 'ldeep_outer', type: 'link', id1: 'deep', id2: 'outer' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');

  // Diverging chains: drawn between the two branches at the divergence point.
  assert.deepStrictEqual(pending.connectionBetween('ldeep_x'),
    { id1: 'inner', id2: 'x', parentId: 'outer' },
    'the link is lifted to the shallowest level at which its ends differ');
  assert.deepStrictEqual(pending.connectionBetween('lx_deep'),
    { id1: 'x', id2: 'inner', parentId: 'outer' },
    'declared the other way round it is the mirror image, but the same edge and the same parent');

  // Divergence at the root means no shared parent.
  assert.deepStrictEqual(pending.connectionBetween('ldeep_far'),
    { id1: 'outer', id2: 'far', parentId: null },
    'ends in unrelated trees meet at top level, where parentId is null rather than undefined');

  // One end is an ancestor of the other: drawn from the ancestor to its own child on the path down.
  const down = pending.connectionBetween('louter_deep');
  assert.deepStrictEqual(down, { id1: 'outer', id2: 'inner', parentId: 'outer' },
    'an ancestor connects to its immediate child on the path, and owns the link itself');
  assert.deepStrictEqual(pending.connectionBetween('ldeep_outer'), down,
    'and the answer does not depend on which end the link was declared from');

  /**
   * The boundary of the divergence scan: two IDENTICAL ancestry chains, which only a self-loop
   * produces. Here the chains never diverge and both run out together, so `at` stops exactly at
   * `shortest` -- the one input for which `< shortest` and `<= shortest` differ, because at that
   * index BOTH chains read undefined and a `<=` scan would compare undefined to undefined, agree,
   * and step past the end of both. The result below is degenerate (`id2` is undefined, the level
   * below the deepest ancestor) but it is what the artifact produces, and pinning it is what stops
   * the loop bound drifting.
   */
  const selfLoop = { id: 'lself', type: 'link', id1: 'deep', id2: 'deep' };
  model.items.push(selfLoop);
  model.byId.lself = selfLoop;
  assert.deepStrictEqual(pending.connectionBetween('lself'),
    { id1: 'deep', id2: undefined, parentId: 'deep' },
    'identical chains take the first prefix branch at at === length, NOT the divergence branch: a '
    + 'scan that overran would report undefined for id1 and parentId as well');
}

// --- membership: detach, remove, reparent ----------------------------------------------------------
{
  const { pending } = pendingFixture();
  assert.deepStrictEqual(pending.removeFirst(['a', 'b', 'a'], 'a'), undefined, 'returns nothing');
  const values = ['a', 'b', 'a'];
  pending.removeFirst(values, 'a');
  assert.deepStrictEqual(values, ['b', 'a'], 'only the FIRST occurrence goes');
  assert.doesNotThrow(() => pending.removeFirst(undefined, 'a'), 'a missing array is tolerated');
  const untouched = ['b'];
  pending.removeFirst(untouched, 'a');
  assert.deepStrictEqual(untouched, ['b'], 'an absent value changes nothing');
}
{
  const { pending } = pendingFixture();
  pending.detachFromParent('n1');
  assert.deepStrictEqual(pending.comboOf('c1').nodeIds, ['n2'], 'the member leaves the node list');
  assert.deepStrictEqual(pending.comboOf('c1').linkIds, ['l12'], 'and the link list is untouched');
  assert.strictEqual(pending.pendingChange().idsToRemoveMap.c1, undefined,
    'the combo still has members, so it survives');
  assert.doesNotThrow(() => pending.detachFromParent('solo'),
    'a node in no combo has nothing to detach from');
}
{
  // Detaching the LAST member removes the combo, since an empty combo is not worth drawing.
  const model = makeModel([
    { id: 'c', type: 'node', _combo: { nodeIds: ['only'], linkIds: [] } },
    { id: 'only', type: 'node', parentId: 'c' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  pending.detachFromParent('only');
  assert.strictEqual(pending.pendingChange().idsToRemoveMap.c, true, 'the emptied combo is removed');
}
{
  const { pending } = pendingFixture();
  pending.removeItem('n1');
  const change = pending.pendingChange();
  assert.strictEqual(change.idsToRemoveMap.n1, true);
  assert.strictEqual(change.idsToRemoveMap.l12, true,
    'an incident link cannot outlive its endpoint, so it goes in the same change');
  assert.strictEqual(change.idsToRemoveMap.lcross, true, 'including one crossing to another combo');
  assert.deepStrictEqual(pending.comboOf('c1').nodeIds, ['n2'], 'and it leaves its combo');

  // Removal also withdraws the item's own pending state: a patch and a merge-list entry for an item
  // that is going away would be applied to nothing, or worse resurrect it.
  const { pending: withState } = pendingFixture();
  withState.setProperty('n2', 'x', 555);
  withState.addToMergeList({ id: 'n2', type: 'node', x: 555 });
  withState.removeItem('n2');
  assert.strictEqual(withState.pendingChange().propertiesToSetMap.n2, undefined,
    'the patch for a removed item is discarded');
  assert.strictEqual(withState.mergeListEntry('n2'), null,
    'and so is its merge-list entry, or the merge step would add back what it just deleted');
  assert.ok(!withState.pendingChange().itemsToMergeList.some(i => i && i.id === 'n2'),
    'checked on the list itself, not only through the index');

  // Re-removal is a no-op, which is what makes the mutual recursion with detachFromParent terminate.
  assert.doesNotThrow(() => pending.removeItem('n1'));
  /**
   * "No-op" asserted as state, not as absence of a throw. A second pass would re-run every step of
   * the body, and the two steps that are not idempotent are the withdrawal of the item's own patch
   * and merge-list entry -- so state recorded AFTER the removal is what shows whether the guard
   * returned early. (Recording state for a removed id is what `comboTransfer` does when it patches
   * ids it has already emptied.)
   */
  const { pending: reentry } = pendingFixture();
  reentry.removeItem('solo');
  reentry.setProperty('solo', 'marker', 1);
  reentry.addToMergeList({ id: 'solo', type: 'node' });
  reentry.removeItem('solo');
  assert.deepStrictEqual(reentry.pendingChange().propertiesToSetMap.solo, { id: 'solo', marker: 1 },
    'the second removeItem returns immediately, leaving state written after the first alone');
  assert.deepStrictEqual(reentry.mergeListEntry('solo'), { id: 'solo', type: 'node' },
    'and does not withdraw the merge-list entry a second time');
  pending.removeItems(['n2', 'nosuchid']);
  assert.strictEqual(pending.pendingChange().idsToRemoveMap.n2, true, 'removeItems is the plural form');
}
{
  // Removing the only member of a combo takes the combo with it, without recursing forever.
  const model = makeModel([
    { id: 'c', type: 'node', _combo: { nodeIds: ['only'], linkIds: [] } },
    { id: 'only', type: 'node', parentId: 'c' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  pending.removeItem('only');
  assert.deepStrictEqual(Object.keys(pending.pendingChange().idsToRemoveMap).sort(), ['c', 'only']);
}
{
  /**
   * The cycle the re-entry guard actually exists for: a link joining a combo to its own only member.
   * Removing the member removes the link, which empties the combo, which removes the combo, whose
   * incident links include that same link again. Without `if (removed[id]) return;` the walk goes
   * combo -> link -> combo forever. A single-member combo with no such link cannot show this.
   */
  const model = makeModel([
    { id: 'c', type: 'node', _combo: { nodeIds: ['only'], linkIds: ['lp'] } },
    { id: 'only', type: 'node', parentId: 'c', x: 11, y: 13 },
    { id: 'lp', type: 'link', parentId: 'c', id1: 'c', id2: 'only' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  pending.removeItem('only');
  assert.deepStrictEqual(Object.keys(pending.pendingChange().idsToRemoveMap).sort(),
    ['c', 'lp', 'only'],
    'the whole cycle is removed exactly once each, and the traversal terminates');
}
{
  // Detaching from a parent that is ALREADY removed does nothing at all. The combo keeps a member
  // here, so without the removed-parent guard the detach would write a fresh _combo patch onto an
  // item this change is deleting -- a patch the merge step would apply to nothing.
  const model = makeModel([
    { id: 'c', type: 'node', _combo: { nodeIds: ['a', 'b'], linkIds: [] } },
    { id: 'a', type: 'node', parentId: 'c', x: 1, y: 2 },
    { id: 'b', type: 'node', parentId: 'c', x: 3, y: 4 },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  pending.removeItem('c');
  pending.detachFromParent('a');
  assert.strictEqual(pending.pendingChange().propertiesToSetMap.c, undefined,
    'a removed combo is not patched on the way out; its member lists no longer matter');
  pending.removeItem('a');
  assert.strictEqual(pending.pendingChange().propertiesToSetMap.c, undefined,
    'and removing the member itself does not patch it either');
}
{
  const { pending } = pendingFixture();
  // Moving n1 from c1 into c2: it leaves one member list, gains a parent, and records its offset.
  pending.reparent('n1', 'c2');
  assert.strictEqual(pending.propertyOf('n1', 'parentId'), 'c2');
  assert.deepStrictEqual(pending.comboOf('c1').nodeIds, ['n2'], 'the old combo loses it');
  assert.deepStrictEqual(pending.propertyOf('n1', '_offset'), { x: 210, y: 0 },
    'the offset is the new parent MINUS the node, so the parent can later move it as a unit');

  // Reparenting to where it already is does nothing, which is what makes this safe over a selection.
  const before = JSON.stringify(pending.pendingChange());
  pending.reparent('n1', 'c2');
  assert.strictEqual(JSON.stringify(pending.pendingChange()), before, 'a no-op move changes nothing');

  // Only nodes carry offsets: a link has no position to offset.
  pending.reparent('l12', 'c2');
  assert.strictEqual(pending.propertyOf('l12', '_offset'), undefined);
  assert.strictEqual(pending.propertyOf('l12', 'parentId'), 'c2', 'but it is still reparented');
}
{
  const { pending } = pendingFixture();
  // Out to top level: parentId null and the offset cleared.
  pending.reparent('n1', null);
  assert.strictEqual(pending.propertyOf('n1', 'parentId'), null);
  assert.strictEqual(pending.resolvedItem('n1')._offset, undefined,
    'the merged item has no offset, since it is no longer inside anything');

  /**
   * DEFECT, preserved deviation (GAPS section 5). The clear writes `_offset: undefined`, which
   * `propertyOf` cannot see. So moving a node OUT and back IN within one pending change finds the
   * stale offset still readable, skips measuring, and keeps an offset relative to the OLD parent.
   */
  pending.reparent('n1', 'c2');
  assert.deepStrictEqual(pending.propertyOf('n1', '_offset'), { x: 210, y: 0 },
    'with no stored offset the measurement does happen, so the deviation needs a node that HAD one');

  // The node the deviation bites: one carrying an offset in the model already.
  const model = makeModel([
    { id: 'c1', type: 'node', x: 100, y: 100, _combo: { nodeIds: ['m', 'keep'], linkIds: [] } },
    { id: 'c2', type: 'node', x: 500, y: 100, _combo: { nodeIds: ['other'], linkIds: [] } },
    { id: 'm', type: 'node', parentId: 'c1', x: 90, y: 100, _offset: { x: 10, y: 0 } },
    { id: 'keep', type: 'node', parentId: 'c1', x: 110, y: 100 },
    { id: 'other', type: 'node', parentId: 'c2', x: 500, y: 100 },
  ]);
  const stale = createComboPendingChanges(model, 'circle');
  stale.reparent('m', null);
  // The clear is only visible on a node that HAD an offset, and only through resolvedItem: n1 above
  // never had one, so its undefined proves nothing about whether the clear was written.
  assert.strictEqual('_offset' in stale.resolvedItem('m'), true,
    'moving out writes the key explicitly...');
  assert.strictEqual(stale.resolvedItem('m')._offset, undefined,
    '...with the value cleared, so the merged item no longer carries an offset into nothing');
  assert.deepStrictEqual(stale.pendingChange().propertiesToSetMap.m._offset, undefined);
  assert.strictEqual('_offset' in stale.pendingChange().propertiesToSetMap.m, true,
    'and the patch itself records the clear, which is what the merge step reads');
  stale.reparent('m', 'c2');
  assert.deepStrictEqual(stale.propertyOf('m', '_offset'), { x: 10, y: 0 },
    'out then back in keeps the offset relative to the OLD parent; measured against c2 it would be '
    + '{x:410,y:0}, so the node will be placed 400 units wrong');
}
{
  const { pending } = pendingFixture();
  pending.reparentAll(['n1', 'n2'], 'c2');
  assert.deepStrictEqual(pending.comboOf('c2').nodeIds, ['n3'],
    'reparentAll sets parents only; membership is addToCombo\'s job -- the two halves are separate calls');
  assert.strictEqual(pending.propertyOf('n1', 'parentId'), 'c2');
  assert.deepStrictEqual(pending.comboOf('c1').nodeIds, [],
    'c1 has no nodes left');
  assert.strictEqual(pending.pendingChange().idsToRemoveMap.c1, undefined,
    'but it survives, because its LINK member still populates it -- emptiness counts both lists');

  // With the link gone too, the next detach takes the combo with it.
  const { pending: p2 } = pendingFixture();
  p2.reparentAll(['l12'], null);
  p2.reparentAll(['n1', 'n2'], 'c2');
  assert.strictEqual(p2.pendingChange().idsToRemoveMap.c1, true,
    'a combo emptied of both nodes and links is removed');
}
{
  /**
   * `reparentAll`'s second half: an id that the reparent itself REMOVED is detached again, from the
   * destination it was just given. The only way an id disappears mid-reparent is a cascade: `lp` is
   * the sole member of `c`, so detaching it empties and removes `c`, and removing `c` removes its
   * incident links -- which is `lp`. It then has to leave the destination's member list too, or the
   * destination would keep a member that this same change deletes.
   */
  const model = makeModel([
    { id: 'c', type: 'node', _combo: { nodeIds: [], linkIds: ['lp'] } },
    { id: 'target', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'out', type: 'node', x: 9, y: 9 },
    { id: 'lp', type: 'link', parentId: 'c', id1: 'c', id2: 'out' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  pending.addLinksToCombo(['lp'], 'target');

  assert.strictEqual(pending.pendingChange().idsToRemoveMap.lp, true,
    'lp is swept away by the cascade that its own detachment started');
  assert.deepStrictEqual(pending.comboOf('target').linkIds, [],
    'and the destination does not keep it as a member -- this is what the removed-id cleanup in '
    + 'reparentAll is for; addToCombo had already put it there');
  assert.strictEqual(pending.pendingChange().idsToRemoveMap.target, true,
    'which in turn empties the destination, so it goes too');
}

// --- addToCombo and friends: membership plus selection ---------------------------------------------
{
  const { pending } = pendingFixture();
  pending.addToCombo(['n3'], ['lcross'], 'c1');
  assert.deepStrictEqual(pending.comboOf('c1').nodeIds, ['n1', 'n2', 'n3'], 'appended, in order');
  assert.deepStrictEqual(pending.comboOf('c1').linkIds, ['l12', 'lcross']);
  assert.deepStrictEqual(pending.pendingChange().idsToSelectMap, { n3: true, lcross: true },
    'everything added is marked for selection, which is what makes a new combo appear selected');

  // Nothing new means no write-back at all.
  const { pending: p2 } = pendingFixture();
  p2.addToCombo(['n1'], [], 'c1');
  assert.strictEqual(p2.pendingChange().propertiesToSetMap.c1, undefined,
    'an addition that changes nothing does not touch the combo record');
  assert.deepStrictEqual(p2.pendingChange().idsToSelectMap, { n1: true },
    'though the selection is still marked -- selection is not conditional on the change');

  // Degenerate destinations.
  const { pending: p3 } = pendingFixture();
  assert.doesNotThrow(() => p3.addToCombo(['n1'], [], null), 'a null destination is a no-op');
  assert.doesNotThrow(() => p3.addToCombo(['n1'], [], 'solo'), 'and so is a non-combo destination');
  assert.strictEqual(p3.pendingChange().idsToSelectMap, null, 'neither marks a selection');

  // Empty batches: the `length > 0` tests are what keep `markSelected` from running at all, and
  // markSelected([]) is NOT harmless -- it turns the selection from null ("no change") into {} ("select
  // nothing"), which are different instructions downstream.
  const { pending: p4 } = pendingFixture();
  p4.addToCombo([], [], 'c1');
  assert.strictEqual(p4.pendingChange().idsToSelectMap, null,
    'an empty addition leaves the selection null, not an empty map');
  assert.strictEqual(p4.pendingChange().propertiesToSetMap.c1, undefined,
    'and writes nothing');
  p4.addToCombo(undefined, undefined, 'c1');
  assert.strictEqual(p4.pendingChange().idsToSelectMap, null, 'absent lists likewise');

  // Nodes changed, links unchanged: `changed` must ACCUMULATE across the two halves. Assigning the
  // link result over it would discard the node change and skip the write-back entirely.
  const { pending: p5 } = pendingFixture();
  p5.addToCombo(['n3'], ['l12'], 'c1');
  assert.deepStrictEqual(p5.comboOf('c1').nodeIds, ['n1', 'n2', 'n3'],
    'the node addition is written back even though the link addition was a duplicate');
  assert.deepStrictEqual(p5.comboOf('c1').linkIds, ['l12'], 'and the duplicate link was not appended');
  assert.ok(p5.pendingChange().propertiesToSetMap.c1,
    'so the record WAS written -- one changed half is enough');
}
{
  /**
   * A combo LINK as the destination. Its record has `linkIds` and no `nodeIds` at all, so the
   * `combo.nodeIds &&` guard is the only thing standing between a node addition and pushing onto
   * undefined. Every combo in the fixtures above is a combo node, where the guard is invisible.
   */
  const model = makeModel([
    { id: 'cl', type: 'link', id1: 'p', id2: 'q', _combo: { linkIds: [] } },
    { id: 'p', type: 'node', x: 1, y: 1 },
    { id: 'q', type: 'node', x: 2, y: 2 },
    { id: 'raw', type: 'link', id1: 'p', id2: 'q' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  assert.doesNotThrow(() => pending.addToCombo(['p'], ['raw'], 'cl'),
    'adding a node to a combo LINK does not throw, because the record-shape guard skips the node half');
  assert.strictEqual(pending.comboOf('cl').nodeIds, undefined,
    'no nodeIds list is invented on a combo link record');
  assert.deepStrictEqual(pending.comboOf('cl').linkIds, ['raw'], 'while the link half proceeds');
  assert.deepStrictEqual(pending.pendingChange().idsToSelectMap, { raw: true },
    'and the skipped node is not selected either -- the selection sits inside the same guard');
}
{
  const { pending } = pendingFixture();
  pending.addNodesToCombo(['solo'], 'c1');
  assert.deepStrictEqual(pending.comboOf('c1').nodeIds, ['n1', 'n2', 'solo'], 'membership recorded');
  assert.strictEqual(pending.propertyOf('solo', 'parentId'), 'c1', 'and the parent pointer set');
  assert.deepStrictEqual(pending.propertyOf('solo', '_offset'), { x: 100, y: 100 },
    'the two halves of the relationship agree, and the offset is measured');

  const { pending: p2 } = pendingFixture();
  p2.addLinksToCombo(['lcross'], 'c2');
  assert.deepStrictEqual(p2.comboOf('c2').linkIds, ['lcross']);
  assert.strictEqual(p2.propertyOf('lcross', 'parentId'), 'c2');
}
{
  /**
   * The null destination is rejected by the EXPLICIT `!comboId` guard, not by the record lookup
   * failing afterwards. `comboOf(null)` reaches `model.getByID(null)`, and a model keyed by object
   * property therefore answers for an item whose id is the string `'null'` -- so a chart containing
   * such a node would have `addToCombo(..., null)` silently write into it. `routeRawLinks` calls
   * `addToCombo([], toTopLevel, null)` on every batch, so this is the live path.
   */
  const model = makeModel([
    { id: 'null', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'n', type: 'node', x: 1, y: 2 },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  pending.addToCombo(['n'], [], null);
  assert.deepStrictEqual(pending.comboOf('null').nodeIds, [],
    'a null destination is refused up front; it must not be coerced into an id lookup');
  assert.strictEqual(pending.pendingChange().idsToSelectMap, null, 'and nothing was selected');
  assert.deepStrictEqual(pending.pendingChange().propertiesToSetMap, {}, 'nor written');
}
{
  /**
   * Why `addNodesToCombo` registers MEMBERSHIP before setting parents, which the link-side fixture
   * above shows for `addLinksToCombo` but the node side does not.
   *
   * `m` is the only member of `c`, so moving it out empties `c`; removing `c` removes its incident
   * link `l`; and `l` is the only member of `target`, so removing `l` would empty the destination
   * too. Registering `m` as a member of `target` FIRST is what keeps the destination populated
   * through that cascade. Run in the other order the destination is deleted mid-move, and the
   * membership write then lands as a patch on a removed item.
   */
  const model = makeModel([
    { id: 'c', type: 'node', _combo: { nodeIds: ['m'], linkIds: [] } },
    { id: 'target', type: 'node', _combo: { nodeIds: [], linkIds: ['l'] } },
    { id: 'm', type: 'node', parentId: 'c', x: 7, y: 11 },
    { id: 'out', type: 'node', x: 13, y: 17 },
    { id: 'l', type: 'link', parentId: 'target', id1: 'c', id2: 'out' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  pending.addNodesToCombo(['m'], 'target');

  const change = pending.pendingChange();
  assert.deepStrictEqual(Object.keys(change.idsToRemoveMap).sort(), ['c', 'l'],
    'only the emptied source combo and the link it dragged down are removed -- the DESTINATION '
    + 'survives, because it already had m as a member by the time the cascade reached it');
  assert.deepStrictEqual(pending.comboOf('target').nodeIds, ['m'],
    'and m really is its member');
  assert.strictEqual(pending.propertyOf('m', 'parentId'), 'target',
    'with the parent pointer agreeing');
}

// --- pendingComboIds -------------------------------------------------------------------------------
{
  const { pending } = pendingFixture();
  assert.deepStrictEqual(pending.pendingComboIds(), [], 'nothing patched, nothing reported');
  pending.setComboField('c1', 'open', false);
  pending.setProperty('n1', 'x', 1);
  assert.deepStrictEqual(pending.pendingComboIds(), ['c1'],
    'only ids whose patch touched _combo AND which are combo NODES are reported');

  // A combo node patched WITHOUT touching _combo is excluded: all three conjuncts are needed, and
  // this is the case that separates "the patch mentions _combo" from "the item is a combo".
  pending.setProperty('c2', 'x', 400);
  assert.deepStrictEqual(pending.pendingComboIds(), ['c1'],
    'c2 is a combo and is patched, but its patch does not touch _combo, so it is not reported');
}
{
  // A patched combo LINK is excluded by the type test: only combo NODES are resized, so reporting a
  // combo link here would send the sizing pass an item with no nodeIds.
  const model = makeModel([
    { id: 'cl', type: 'link', id1: 'p', id2: 'q', _combo: { linkIds: ['raw'] } },
    { id: 'cn', type: 'node', _combo: { nodeIds: ['p'], linkIds: [] } },
    { id: 'p', type: 'node', parentId: 'cn', x: 1, y: 1 },
    { id: 'q', type: 'node', x: 2, y: 2 },
    { id: 'raw', type: 'link', id1: 'p', id2: 'q' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  pending.setComboField('cl', 'linkIds', ['raw', 'other']);
  assert.deepStrictEqual(pending.pendingComboIds(), [],
    'a combo LINK whose _combo was patched is still not a pending combo NODE');
  pending.setComboField('cn', 'open', true);
  assert.deepStrictEqual(pending.pendingComboIds(), ['cn'],
    'and the combo node beside it is, so the type test is discriminating rather than always false');
}

// --- radialDistance: the one place shape matters ---------------------------------------------------
{
  const { pending: circular } = pendingFixture();
  assert.strictEqual(circular.radialDistance(5, 99), 5,
    'a circular combo takes the first coordinate alone -- it is already a radius');

  const model = makeModel([]);
  const rect = createComboPendingChanges(model, 'rectangle');
  assert.strictEqual(rect.radialDistance(3, 4), 5, 'a rectangle measures true 2-D distance');
  assert.strictEqual(rect.radialDistance(0, 0), 0.0001,
    'floored just above zero, so a node exactly at the centre still has a direction to be pushed in');
}

/* ================================================================= comboGeometry */

// --- comboPadding: the tightness inversion, and the incremental mean --------------------------------
{
  // One child, 10 wide by 20 high: "size" is the mean of the extents, 15.
  const one = { a: { bb: { x1: 0, y1: 0, x2: 10, y2: 20 } } };
  const base = STYLE.openComboFixedPadding + STYLE.openComboFractionalPaddingFactor * 15;
  assert.strictEqual(comboPadding(one), base, 'no tightness means no adjustment at all');

  // A wide flat child and a tall narrow one of the same extents get the SAME allowance, which is the
  // point of averaging the two extents rather than using either alone.
  const flipped = { a: { bb: { x1: 0, y1: 0, x2: 20, y2: 10 } } };
  assert.strictEqual(comboPadding(flipped), comboPadding(one));

  // The mapping is INVERTED: tightness 5 is loosest as an input but yields the SMALLEST multiplier.
  assert.strictEqual(comboPadding(one, 5), base * 1);
  assert.strictEqual(comboPadding(one, 0), base * 6, 'tightness 0 gives six times the padding');
  assert.ok(comboPadding(one, 2) > comboPadding(one, 3),
    'and padding decreases as the number rises, which reads backwards and is easy to invert');
  assert.strictEqual(comboPadding(one, -10), base * 6, 'clamped below');
  assert.strictEqual(comboPadding(one, 99), base * 1, 'and above');

  // Several children: the incremental mean must equal the ordinary one.
  const many = {
    a: { bb: { x1: 0, y1: 0, x2: 10, y2: 10 } },
    b: { bb: { x1: 0, y1: 0, x2: 30, y2: 30 } },
    c: { bb: { x1: 0, y1: 0, x2: 20, y2: 20 } },
  };
  assert.strictEqual(comboPadding(many),
    STYLE.openComboFixedPadding + STYLE.openComboFractionalPaddingFactor * 20);
  // Negative extents are absolute, so a box given corners the other way round still measures.
  assert.strictEqual(comboPadding({ a: { bb: { x1: 10, y1: 20, x2: 0, y2: 0 } } }), base);
  // A box straddling the origin measures the same 10 by 20 -- and this is the fixture that can tell
  // `x2 - x1` from `x2 + x1`, which the origin-anchored boxes above cannot: -4 + 6 is 2, not 10.
  assert.strictEqual(comboPadding({ a: { bb: { x1: -4, y1: -9, x2: 6, y2: 11 } } }), base,
    'extents are differences, not sums');
  assert.strictEqual(comboPadding({ a: { bb: { x1: -30, y1: -30, x2: -10, y2: -10 } } }),
    STYLE.openComboFixedPadding + STYLE.openComboFractionalPaddingFactor * 20,
    'and a box entirely in negative space measures its own size, not its distance from the origin');

  // Degenerate: an empty combo has a mean size of zero, so only the absolute base remains.
  assert.strictEqual(comboPadding({}), STYLE.openComboFixedPadding,
    'an empty combo still gets the fixed padding, not zero');
}

// --- glyphAllowance ---------------------------------------------------------------------------------
{
  const deps = (properties, comboShape) => ({
    propertyOf: (id, key) => properties[key],
    comboShape,
  });
  const innerSize = { width: 200, height: 100 };

  assert.deepStrictEqual(glyphAllowance(deps({}, 'circle'), 'c', innerSize), { width: 0, height: 0 },
    'no open style at all means no glyphs and no allowance');
  assert.deepStrictEqual(glyphAllowance(deps({ oc: { g: [] } }, 'circle'), 'c', innerSize),
    { width: 0, height: 0 }, 'and an empty glyph list likewise');

  // The largest glyph decides. Derived rather than transcribed, via the same sizing function.
  const glyphs = [{ e: 1 }, { e: 3 }, { e: 2 }];
  const meanRadius = (innerSize.width + innerSize.height) / 4;
  const largest = Math.max(...glyphs.map(g => effectiveScale(g,
    { e: 2, openCombo: { meanRadius, comboScale: 1 } })));
  const circle = glyphAllowance(deps({ oc: { g: glyphs }, e: 2 }, 'circle'), 'c', innerSize);
  assert.strictEqual(circle.width, STYLE.glyphBaseRadius * largest,
    'the biggest glyph sets the allowance; the rest fit inside it');
  assert.strictEqual(circle.height, circle.width, 'and a circular combo is symmetric');

  const rect = glyphAllowance(deps({ oc: { g: glyphs }, e: 2 }, 'rectangle'), 'c', innerSize);
  assert.strictEqual(rect.width, circle.width * 2,
    'a rectangle gets DOUBLE, because a glyph can overhang a corner and needs room on both axes');
  assert.strictEqual(rect.height, circle.height * 2);

  // The node scale defaults to 1 when absent. Asserted as a VALUE, derived through the same sizing
  // call: `Number.isFinite(w) && w > 0` accepted any default at all, including 2 or 0.5.
  const unscaled = glyphAllowance(deps({ oc: { g: [{}] } }, 'circle'), 'c', innerSize);
  assert.strictEqual(unscaled.width, STYLE.glyphBaseRadius * effectiveScale({},
    { e: 1, openCombo: { meanRadius, comboScale: 1 } }), 'a missing `e` defaults to exactly 1');
  assert.strictEqual(unscaled.height, unscaled.width);

  // `?? 1`, not `|| 1`: a scale of ZERO is a real value and is kept, so a combo scaled to nothing
  // reserves nothing. The two spellings agree on every other input, so this is the only witness.
  const zeroScale = glyphAllowance(deps({ oc: { g: [{}] }, e: 0 }, 'circle'), 'c', innerSize);
  assert.deepStrictEqual(zeroScale, { width: 0, height: 0 },
    'an explicit scale of 0 survives the default: `|| 1` would silently promote it to full size');
}

// --- padByInsets: mutating, and order-dependent ----------------------------------------------------
{
  const size = { width: 100, height: 50 };
  const returned = padByInsets(size,
    { top: 1, right: 2, bottom: 3, left: 4, width: 0, height: 0 });
  assert.strictEqual(returned, size,
    'the SAME object comes back -- the return value makes it look pure, and it is not');
  assert.deepStrictEqual(size, { width: 106, height: 54 }, 'insets are added on both axes');

  // The minimum is applied AFTER the insets, so it floors the final padded size, not the content.
  const floored = padByInsets({ width: 10, height: 10 },
    { top: 1, right: 1, bottom: 1, left: 1, width: 100, height: 200 });
  assert.deepStrictEqual(floored, { width: 100, height: 200 }, 'the floor wins when it is larger');
  const overFloor = padByInsets({ width: 10, height: 10 },
    { top: 5, right: 5, bottom: 5, left: 5, width: 15, height: 15 });
  assert.deepStrictEqual(overFloor, { width: 20, height: 20 },
    'and once the insets carry it past the floor, the floor stops mattering');
}

// --- applyChildPositions ----------------------------------------------------------------------------
{
  // The child starts somewhere non-zero and differently signed on each axis. A child at the origin
  // makes `- childX` and `+ childX` agree, which is how a sign error here would have passed.
  const model = makeModel([
    { id: 'c1', type: 'node', x: 100, y: 200, _combo: { nodeIds: ['n1', 'hidden'], linkIds: [] } },
    { id: 'n1', type: 'node', parentId: 'c1', x: -7, y: 3 },
    { id: 'hidden', type: 'node', parentId: 'c1', x: 40, y: -60, hi: true },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const positions = { n1: { x: 10, y: 20 }, hidden: { x: 999, y: 999 } };

  applyChildPositions({ pending }, 'c1', positions, null);
  assert.deepStrictEqual([pending.propertyOf('n1', 'x'), pending.propertyOf('n1', 'y')], [110, 220],
    'the layout works in its own space, so the child is translated to combo origin + layout position');
  assert.strictEqual(pending.pendingChange().propertiesToSetMap.hidden, undefined,
    'a hidden child is skipped -- it has no position worth setting');
  assert.strictEqual(pending.propertyOf('n1', '_offset'), undefined,
    'and with no drag anchor, no offset is recorded');
}
{
  const model = makeModel([
    { id: 'c1', type: 'node', x: 100, y: 200, _combo: { nodeIds: ['n1'], linkIds: [] } },
    { id: 'n1', type: 'node', parentId: 'c1', x: 0, y: 0 },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  applyChildPositions({ pending }, 'c1', { n1: { x: 0, y: 0 } }, { dx: 1, dy: 2 });
  assert.deepStrictEqual(pending.propertyOf('n1', '_offset'), { x: 99, y: 198 },
    'a drag anchor records the child position relative to the combo, less the anchor, so a drag in '
    + 'progress keeps moving the children coherently after the layout has moved them');
}
{
  // Asymmetric insets shift the whole arrangement by half the difference, which is what re-centres
  // children inside a combo with a label along one edge.
  const model = makeModel([
    { id: 'c1', type: 'node', x: 0, y: 0, _combo: { nodeIds: ['n1'], linkIds: [] } },
    { id: 'n1', type: 'node', parentId: 'c1', x: 0, y: 0 },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  applyChildPositions({ pending }, 'c1', { n1: { x: 0, y: 0 } }, null,
    { left: 20, right: 0, top: 10, bottom: 0 });
  assert.deepStrictEqual([pending.propertyOf('n1', 'x'), pending.propertyOf('n1', 'y')], [10, 5],
    'half the left-right and top-bottom differences');

  // Symmetric insets cancel, so an evenly padded combo is unshifted.
  const p2 = createComboPendingChanges(makeModel([
    { id: 'c1', type: 'node', x: 0, y: 0, _combo: { nodeIds: ['n1'], linkIds: [] } },
    { id: 'n1', type: 'node', parentId: 'c1', x: 0, y: 0 },
  ]), 'circle');
  applyChildPositions({ pending: p2 }, 'c1', { n1: { x: 0, y: 0 } }, null,
    { left: 20, right: 20, top: 10, bottom: 10 });
  assert.deepStrictEqual([p2.propertyOf('n1', 'x'), p2.propertyOf('n1', 'y')], [0, 0]);
}
{
  // A child that is itself a combo carries its own contents, because translateSubtree is recursive.
  const model = makeModel([
    { id: 'outer', type: 'node', x: 0, y: 0, _combo: { nodeIds: ['inner'], linkIds: [] } },
    { id: 'inner', type: 'node', parentId: 'outer', x: 0, y: 0, _combo: { nodeIds: ['deep'], linkIds: [] } },
    { id: 'deep', type: 'node', parentId: 'inner', x: 5, y: 5 },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  applyChildPositions({ pending }, 'outer', { inner: { x: 30, y: 40 } }, null);
  assert.deepStrictEqual([pending.propertyOf('inner', 'x'), pending.propertyOf('inner', 'y')], [30, 40]);
  assert.deepStrictEqual([pending.propertyOf('deep', 'x'), pending.propertyOf('deep', 'y')], [35, 45],
    'the nested member moves by the same delta, not to the same place');
}
{
  // Degenerate: an empty combo has nothing to place, and must not throw.
  const pending = createComboPendingChanges(makeModel([
    { id: 'c', type: 'node', x: 0, y: 0, _combo: { nodeIds: [], linkIds: [] } },
  ]), 'circle');
  assert.doesNotThrow(() => applyChildPositions({ pending }, 'c', {}, null));
}

// --- countVisibleLeaves: the RECONSTRUCTED recursion ------------------------------------------------
{
  const model = makeModel([
    { id: 'outer', type: 'node', _combo: { nodeIds: ['inner', 'v', 'h'], linkIds: [] } },
    { id: 'inner', type: 'node', parentId: 'outer', _combo: { nodeIds: ['deep'], linkIds: [] } },
    { id: 'deep', type: 'node', parentId: 'inner' },
    { id: 'v', type: 'node', parentId: 'outer' },
    { id: 'h', type: 'node', parentId: 'outer', hi: true },
    { id: 'solo', type: 'node' },
    { id: 'allHidden', type: 'node', _combo: { nodeIds: ['h2'], linkIds: [] } },
    { id: 'h2', type: 'node', parentId: 'allHidden', hi: true },
    { id: 'empty', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
  ]);
  const pending = createComboPendingChanges(model, 'circle');

  assert.strictEqual(countVisibleLeaves({ pending }, 'solo'), 1, 'a visible plain node counts 1');
  assert.strictEqual(countVisibleLeaves({ pending }, 'h'), 0, 'a hidden one counts 0');
  assert.strictEqual(countVisibleLeaves({ pending }, 'inner'), 1, 'a combo sums its children');
  assert.strictEqual(countVisibleLeaves({ pending }, 'outer'), 2,
    'and the sum reaches through nesting: deep + v, with the hidden one contributing nothing');
  assert.strictEqual(countVisibleLeaves({ pending }, 'empty'), 0, 'an empty combo counts 0');
  assert.strictEqual(countVisibleLeaves({ pending }, 'allHidden'), 0,
    'as does one whose every descendant is hidden -- which is what lets callers tell a combo that '
    + 'will draw as something from one that will draw as nothing');

  // Pending state is respected, since the count goes through the accumulator rather than the model.
  pending.setProperty('v', 'hi', true);
  assert.strictEqual(countVisibleLeaves({ pending }, 'outer'), 1,
    'hiding a child in the pending change is reflected immediately');
}

/* ================================================================= comboLinkRouting */

/**
 * Two combos, each with two nodes, plus a node outside any combo:
 *
 *   c1 : a1, a2      c2 : b1, b2      free
 *
 * Links: `across` (a1--b1), `inside` (a1--a2), `outer` (free--a1), `lonely` (free--free2).
 */
function routingFixture() {
  const model = makeModel([
    { id: 'c1', type: 'node', x: 0, y: 0, _combo: { nodeIds: ['a1', 'a2'], linkIds: [] } },
    { id: 'c2', type: 'node', x: 100, y: 0, _combo: { nodeIds: ['b1', 'b2'], linkIds: [] } },
    { id: 'a1', type: 'node', parentId: 'c1', x: 0, y: 0 },
    { id: 'a2', type: 'node', parentId: 'c1', x: 10, y: 0 },
    { id: 'b1', type: 'node', parentId: 'c2', x: 100, y: 0 },
    { id: 'b2', type: 'node', parentId: 'c2', x: 110, y: 0 },
    { id: 'free', type: 'node', x: -100, y: 0 },
    { id: 'free2', type: 'node', x: -200, y: 0 },
    { id: 'across', type: 'link', id1: 'a1', id2: 'b1', c: 'red', w: 3, _internal: 1 },
    { id: 'inside', type: 'link', id1: 'a1', id2: 'a2' },
    { id: 'outer', type: 'link', id1: 'free', id2: 'a1' },
    { id: 'lonely', type: 'link', id1: 'free', id2: 'free2', parentId: 'c1' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  let minted = 0;
  const routing = createComboLinkRouting({
    pending,
    model,
    generateId: () => `${COMBO_LINK_ID_PREFIX}${++minted}`,
    defaultStyles: undefined,
  });
  return { model, pending, routing };
}

// --- createComboLink: styled after a template, with internals stripped ------------------------------
{
  const { model, pending, routing } = routingFixture();
  const link = routing.createComboLink('c1', 'c2', model.getByID('across'));

  assert.ok(link.id.startsWith(COMBO_LINK_ID_PREFIX), 'minted under the combo-link prefix');
  assert.deepStrictEqual([link.id1, link.id2], ['c1', 'c2'], 'joining the two combos');
  assert.strictEqual(link.c, 'red', 'styling is inherited so the combo link resembles what it replaces');
  assert.strictEqual(link.w, 3);
  assert.strictEqual(link._internal, undefined,
    'underscore fields are internal bookkeeping on the source and must not be inherited');
  assert.strictEqual(link.off, 0, 'no curve offset: it is the only link between these two combos');
  assert.strictEqual(link.parentId, undefined, 'unparented -- the caller attaches it');
  // The reset is only observable from a template that HAD a parent: `across` has none, so its
  // undefined proves nothing. `lonely` is parented to c1, and the new link must not inherit that --
  // it would claim membership of a combo whose member list never mentions it.
  const fromParented = routing.createComboLink('c1', 'c2', model.getByID('lonely'));
  assert.strictEqual(fromParented.parentId, undefined,
    "the template's own parent is cleared, not inherited");
  assert.deepStrictEqual(link._combo, { linkIds: [] },
    'and it starts with an empty member list, which is what makes it a combo link at all');
  void pending;
}
{
  // Configured defaults layer over the template, but only where actually specified.
  const model = routingFixture().model;
  const pending = createComboPendingChanges(model, 'circle');
  const withDefaults = createComboLinkRouting({
    pending,
    model,
    generateId: () => 'cl',
    defaultStyles: { comboLinks: { c: 'green', w: 'not a number', b1: 0, ls: 'dashed' } },
  });
  const link = withDefaults.createComboLink('c1', 'c2', model.getByID('across'));
  assert.strictEqual(link.c, 'green', 'a configured colour wins over the template');
  assert.strictEqual(link.ls, 'dashed');
  assert.strictEqual(link.b1, 0, 'zero is a legitimate numeric default');
  assert.strictEqual(link.w, 3,
    'a non-numeric width is ignored rather than overwriting the template with nonsense');
  assert.strictEqual(link.b2, undefined, 'and an unspecified default is not invented');
}
{
  /**
   * The gaps in a partially specified `defaultStyles.comboLinks`, which the fully specified object
   * above cannot show. Each of the five fields is applied under its own guard, and with every field
   * present and usable those guards are all invisible -- dropping any of them still produces the same
   * link. Here only `w` is configured, so the other four must be left ENTIRELY alone: not assigned
   * `undefined`, which would overwrite the template and create keys the template never had.
   *
   * `'b1' in link` rather than `link.b1 === undefined`: an unguarded assignment writes the key with
   * an undefined value, which is indistinguishable from absence by value alone.
   */
  const model = routingFixture().model;
  const pending = createComboPendingChanges(model, 'circle');
  const sparse = createComboLinkRouting({
    pending, model, generateId: () => 'cl', defaultStyles: { comboLinks: { w: 5 } },
  });
  const link = sparse.createComboLink('c1', 'c2', model.getByID('across'));
  assert.strictEqual(link.w, 5, 'the one configured default is applied');
  assert.strictEqual(link.c, 'red',
    "an unconfigured colour leaves the TEMPLATE's colour standing rather than clearing it");
  assert.strictEqual('b1' in link, false, 'and no key is created for an unconfigured bend');
  assert.strictEqual('b2' in link, false);
  assert.strictEqual('ls' in link, false,
    'nor for an unconfigured line style, which the template did not have either');

  // Present but unusable: the numeric fields are tested for finiteness, not truthiness, so a
  // non-numeric bend must be ignored exactly as an absent one is.
  const junk = createComboLinkRouting({
    pending,
    model,
    generateId: () => 'cl2',
    defaultStyles: { comboLinks: { b1: 'wide', b2: null, c: '', ls: 0 } },
  });
  const fromJunk = junk.createComboLink('c1', 'c2', model.getByID('across'));
  assert.strictEqual('b1' in fromJunk, false, 'a non-numeric bend is not applied');
  assert.strictEqual('b2' in fromJunk, false, 'nor a null one');
  assert.strictEqual(fromJunk.c, 'red', 'and an empty colour does not blank the template');
  assert.strictEqual('ls' in fromJunk, false, 'nor does a falsy line style land');
}

// --- routeRawLinks: member links collapse onto a combo link ----------------------------------------
{
  const { pending, routing, model } = routingFixture();
  routing.routeRawLinks([model.getByID('across')]);

  // A combo link now exists between the two combos, and the raw link is its MEMBER.
  const comboLinkId = pending.existingComboLink('c1', 'c2');
  assert.ok(comboLinkId, 'a combo link was minted at the shallowest differing level, c1 -- c2');
  const comboLink = pending.mergeListEntry(comboLinkId);
  assert.deepStrictEqual([comboLink.id1, comboLink.id2], ['c1', 'c2']);
  assert.deepStrictEqual(comboLink._combo.linkIds, ['across'],
    'the raw link is collapsed onto the combo link, which is what "represented by" means here');
  assert.strictEqual(pending.propertyOf('across', 'parentId'), comboLinkId,
    'and its parent points back, so membership and parentage agree');

  // At top level the combo link has no owner: parentId was null, so nothing was attached.
  assert.strictEqual(comboLink.parentId, undefined,
    'the combos are top-level, so the combo link is too');

  // A second raw link between the same pair REUSES the combo link rather than minting another.
  const second = { id: 'across2', type: 'link', id1: 'a2', id2: 'b2' };
  model.items.push(second);
  model.byId.across2 = second;
  routing.routeRawLinks([second]);
  assert.strictEqual(pending.existingComboLink('c1', 'c2'), comboLinkId, 'the same combo link');
  assert.deepStrictEqual(pending.comboOf(comboLinkId).linkIds, ['across', 'across2'],
    'and it now stands for both -- one combo link per pair, however many links it aggregates');
}
{
  // Both ends inside the SAME combo: the link is internal and that combo owns it. No combo link.
  const { pending, routing, model } = routingFixture();
  routing.routeRawLinks([model.getByID('inside')]);
  assert.deepStrictEqual(pending.comboOf('c1').linkIds, ['inside'], 'c1 takes ownership');
  assert.strictEqual(pending.propertyOf('inside', 'parentId'), 'c1');
  assert.strictEqual(pending.existingComboLink('c1', 'c1'), null, 'and nothing was minted');
}
{
  // One end inside a combo, one outside: the endpoints differ at the root, so the combo link runs
  // from the combo to the free node.
  const { pending, routing, model } = routingFixture();
  routing.routeRawLinks([model.getByID('outer')]);
  const id = pending.existingComboLink('c1', 'free');
  assert.ok(id, 'a combo link joins the combo to the node outside it');
  assert.deepStrictEqual(pending.comboOf(id).linkIds, ['outer']);
}
{
  // Neither end in a combo: the link belongs at top level, and is only touched because it is
  // currently parented somewhere it should not be.
  const { pending, routing, model } = routingFixture();
  routing.routeRawLinks([model.getByID('lonely')]);
  assert.strictEqual(pending.propertyOf('lonely', 'parentId'), null, 'moved out to top level');
  assert.deepStrictEqual(pending.comboOf('c1').linkIds, [],
    'and addToCombo with a null owner is a no-op, so nothing gained a phantom member');
}
{
  /**
   * The top-level test is `link.parentId !== null`, and it reads the RAW link object -- not the
   * pending state. A link with no `parentId` key at all therefore still counts as "parented
   * somewhere", and the move-out runs. That only matters when the pending state disagrees with the
   * object, which is exactly what happens when routing runs after an earlier edit in the same change:
   * here `lp` has been put into `c` by a previous call, so the object says undefined and the store
   * says `c`.
   *
   * Testing `!== undefined` instead looks equivalent on every fixture whose links carry a real
   * parentId, and on those whose pending state agrees with the object -- in both of those the reparent
   * is a no-op either way.
   */
  const model = makeModel([
    { id: 'c', type: 'node', _combo: { nodeIds: ['held'], linkIds: [] } },
    { id: 'held', type: 'node', parentId: 'c', x: 1, y: 2 },
    { id: 'f1', type: 'node', x: 20, y: 30 },
    { id: 'f2', type: 'node', x: 40, y: 50 },
    { id: 'lp', type: 'link', id1: 'f1', id2: 'f2' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  pending.addLinksToCombo(['lp'], 'c');
  assert.strictEqual(pending.propertyOf('lp', 'parentId'), 'c', 'precondition: lp is inside c');

  const routing = createComboLinkRouting({ pending, model, generateId: () => 'cl' });
  routing.routeRawLinks([model.getByID('lp')]);
  assert.strictEqual(pending.propertyOf('lp', 'parentId'), null,
    'neither endpoint is in a combo, so the link is moved out -- the raw object having no parentId key '
    + 'does not mean it is already at top level');
  assert.deepStrictEqual(pending.comboOf('c').linkIds, [],
    'and it leaves the combo that the pending state had put it in');
  assert.strictEqual(pending.pendingChange().idsToRemoveMap.c, undefined,
    'c keeps its node member, so it survives and the emptied link list is observable');
}
{
  // A link already parented where it belongs is left entirely alone: no write, no selection.
  const { pending, routing } = routingFixture();
  routing.routeRawLinks([{ id: 'inside', type: 'link', id1: 'a1', id2: 'a2', parentId: 'c1' }]);
  assert.deepStrictEqual(pending.pendingChange().propertiesToSetMap, {},
    'nothing to do means nothing written');
  assert.strictEqual(pending.pendingChange().idsToSelectMap, null);
}
{
  // A link scheduled for removal is not routed, since routing it would resurrect the relationship.
  const { pending, routing, model } = routingFixture();
  pending.removeItem('across');
  routing.routeRawLinks([model.getByID('across')]);
  assert.strictEqual(pending.existingComboLink('c1', 'c2'), null, 'no combo link was minted for it');
  /**
   * "Not routed" has to be asserted as NOTHING HAPPENING, not just as the absence of a combo link.
   * Routing a removed link does mint one, and the reparent cleanup then removes it again -- so the
   * lookup above comes back null either way, and only the debris distinguishes them: a tombstone in
   * the merge list, a selection entry, and an extra id in the removal map.
   */
  const change = pending.pendingChange();
  assert.deepStrictEqual(change.itemsToMergeList, [],
    'nothing was ever added to the merge list, so there is no tombstone from minting and dropping');
  assert.strictEqual(change.idsToSelectMap, null,
    'and nothing was selected: a link being deleted must not pull a new combo link into the selection');
  assert.deepStrictEqual(Object.keys(change.idsToRemoveMap), ['across'],
    'the removal map still names only the link the caller removed');
  assert.doesNotThrow(() => routing.routeRawLinks([]), 'an empty batch is fine');
}
{
  // One endpoint IS the other's parent: a containment link, owned by the parent combo.
  const model = makeModel([
    { id: 'c1', type: 'node', _combo: { nodeIds: ['a1'], linkIds: [] } },
    { id: 'a1', type: 'node', parentId: 'c1' },
    { id: 'l', type: 'link', id1: 'c1', id2: 'a1' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'cl' });
  routing.routeRawLinks([model.getByID('l')]);
  assert.deepStrictEqual(pending.comboOf('c1').linkIds, ['l'],
    'the combo owns a link to its own child rather than minting a combo link to itself');
}
{
  /**
   * The SAME containment link declared the other way round: child first, combo second. The two
   * directions are handled by two separate clauses (`firstParent === link.id2` and
   * `secondParent === link.id1`), so a fixture carrying only one of them leaves the other untested
   * and the two clauses look interchangeable.
   */
  const model = makeModel([
    { id: 'c1', type: 'node', _combo: { nodeIds: ['a1'], linkIds: [] } },
    { id: 'a1', type: 'node', parentId: 'c1' },
    { id: 'lup', type: 'link', id1: 'a1', id2: 'c1' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'cl' });
  routing.routeRawLinks([model.getByID('lup')]);
  assert.deepStrictEqual(pending.comboOf('c1').linkIds, ['lup'],
    'a link from a child UP to its combo is internal to that combo, exactly as the reverse is');
  assert.strictEqual(pending.propertyOf('lup', 'parentId'), 'c1');
  assert.strictEqual(pending.existingComboLink('c1', 'a1'), null,
    'and no combo link is minted -- there is no differing level to lift it to');
  assert.deepStrictEqual(pending.pendingChange().itemsToMergeList, [],
    'so nothing was minted at all');
}
{
  /**
   * Why membership is registered BEFORE parentage, demonstrated by a case where the reparent removes
   * the very link being routed. `lp` is the only member of `c`, so moving it out empties `c`, which
   * removes `c`, which removes its incident links -- `lp` among them. The combo link minted to carry
   * `lp` is then emptied by the reparent cleanup and removed too, and removal discards its patch.
   *
   * Run in the other order, the membership write lands AFTER the combo link has already been removed,
   * leaving a patch that names a deleted member on a deleted item.
   */
  const model = makeModel([
    { id: 'c', type: 'node', _combo: { nodeIds: [], linkIds: ['lp'] } },
    { id: 'target', type: 'node', _combo: { nodeIds: ['out'], linkIds: [] } },
    { id: 'out', type: 'node', parentId: 'target', x: 5, y: 6 },
    { id: 'lp', type: 'link', parentId: 'c', id1: 'c', id2: 'out' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'cl' });
  routing.routeRawLinks([model.getByID('lp')]);

  const change = pending.pendingChange();
  assert.deepStrictEqual(Object.keys(change.idsToRemoveMap).sort(), ['c', 'cl', 'lp'],
    'the cascade takes the emptied combo, the link, and the combo link minted to carry it');
  assert.strictEqual(change.propertiesToSetMap.cl, undefined,
    'and the combo link leaves no patch behind: its membership was written before it was removed, so '
    + 'the removal discarded it');
  assert.deepStrictEqual(change.idsToSelectMap, { lp: true },
    'the raw link WAS registered as a member and selected, which only happens if the membership pass '
    + 'ran while the combo link still existed -- run after the reparent pass, the combo link is '
    + 'already gone, addToCombo finds no record and silently does nothing');
}

// --- ensureComboLinkFor: find, then create ----------------------------------------------------------
{
  const { pending, routing, model } = routingFixture();
  const created = routing.ensureComboLinkFor(model.getByID('across'));
  assert.strictEqual(routing.ensureComboLinkFor(model.getByID('across')), created,
    'a second call FINDS rather than creates -- this is the reconstructed three-injury function, and '
    + 'a wrong callee here would mint a duplicate combo link per raw link');
  assert.strictEqual(pending.pendingChange().itemsToMergeList.filter(Boolean).length, 1);
}
{
  // Two children of the same combo, in different sub-combos: the combo link is owned by their parent.
  const model = makeModel([
    { id: 'outer', type: 'node', _combo: { nodeIds: ['s1', 's2'], linkIds: [] } },
    { id: 's1', type: 'node', parentId: 'outer', _combo: { nodeIds: ['x'], linkIds: [] } },
    { id: 's2', type: 'node', parentId: 'outer', _combo: { nodeIds: ['y'], linkIds: [] } },
    { id: 'x', type: 'node', parentId: 's1' },
    { id: 'y', type: 'node', parentId: 's2' },
    { id: 'lxy', type: 'link', id1: 'x', id2: 'y' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'cl' });
  const id = routing.ensureComboLinkFor(model.getByID('lxy'));
  assert.strictEqual(id, 'cl');
  assert.deepStrictEqual(pending.comboOf('outer').linkIds, ['cl'],
    'a combo link between two children of one combo is owned by that combo, not left at top level');
  assert.strictEqual(pending.propertyOf('cl', 'parentId'), 'outer');
}

// --- routeComboLink: the narrow case ----------------------------------------------------------------
{
  const model = makeModel([
    { id: 'outer', type: 'node', _combo: { nodeIds: ['s1', 's2'], linkIds: [] } },
    { id: 's1', type: 'node', parentId: 'outer', _combo: { nodeIds: [], linkIds: [] } },
    { id: 's2', type: 'node', parentId: 'outer', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'top', type: 'node' },
    { id: 'cl', type: 'link', id1: 's1', id2: 's2', _combo: { linkIds: [] } },
    { id: 'contained', type: 'link', id1: 's1', id2: 'inner_of_s1', _combo: { linkIds: [] } },
    { id: 'inner_of_s1', type: 'node', parentId: 's1' },
    { id: 'clTop', type: 'link', id1: 'top', id2: 'top2', _combo: { linkIds: [] } },
    { id: 'top2', type: 'node' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'x' });

  routing.routeComboLink(model.getByID('cl'));
  assert.deepStrictEqual(pending.comboOf('outer').linkIds, ['cl'],
    "both endpoints share a parent, so the link sits with the first endpoint's parent");

  routing.routeComboLink(model.getByID('contained'));
  assert.deepStrictEqual(pending.comboOf('s1').linkIds, ['contained'],
    'when one endpoint is the other\'s parent the link is internal to it');

  routing.routeComboLink(model.getByID('clTop'));
  assert.strictEqual(pending.pendingChange().propertiesToSetMap.clTop, undefined,
    'with neither case applying the owner is null, and a link already at top level is left entirely '
    + 'alone rather than patched with a redundant parentId');
  assert.strictEqual(pending.propertyOf('clTop', 'parentId'), undefined);

  pending.removeItem('cl');
  assert.doesNotThrow(() => routing.routeComboLink(model.getByID('cl')),
    'a link being removed is skipped');
  // "Skipped" as state: removing cl already took it out of outer's member list, and routing it again
  // must not put it back. Otherwise the combo would carry a member this change deletes.
  assert.deepStrictEqual(pending.comboOf('outer').linkIds, [],
    'a removed combo link does not rejoin its owner when routed');
  assert.strictEqual(pending.pendingChange().propertiesToSetMap.outer._combo.linkIds.length, 0,
    'and the patch on its former owner records the empty list, not a restored one');
}
{
  /**
   * The removed-link skip again, in a FRESH store so the selection map is still null. Routing a
   * removed combo link puts it back in its owner's list and then the reparent cleanup takes it out
   * again, so the member list looks the same either way -- the selection is what survives, and
   * selecting an item this change deletes is the visible damage.
   */
  const model = makeModel([
    { id: 'outer', type: 'node', _combo: { nodeIds: ['s1', 's2'], linkIds: ['cl'] } },
    { id: 's1', type: 'node', parentId: 'outer', _combo: { nodeIds: [], linkIds: [] } },
    { id: 's2', type: 'node', parentId: 'outer', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'cl', type: 'link', parentId: 'outer', id1: 's1', id2: 's2', _combo: { linkIds: [] } },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'x' });
  pending.removeItem('cl');
  routing.routeComboLink(model.getByID('cl'));
  assert.strictEqual(pending.pendingChange().idsToSelectMap, null,
    'a combo link being removed is not routed, and so is never marked for selection');
  assert.deepStrictEqual(Object.keys(pending.pendingChange().idsToRemoveMap), ['cl'],
    'and nothing else was dragged in');
}
{
  /**
   * The containment case declared child-first. `routeComboLink` reads `id1`'s parent into
   * `firstParent` and `id2`'s into `secondParent` and only tests `secondParent === id1`, so the two
   * endpoints are NOT interchangeable -- but a fixture whose containment link runs parent-first
   * happens to give the same answer with the two reads swapped, because the fallback lands on the
   * same combo. Declared the other way, the swap picks the grandparent instead.
   */
  const model = makeModel([
    { id: 'outer', type: 'node', _combo: { nodeIds: ['s1'], linkIds: [] } },
    { id: 's1', type: 'node', parentId: 'outer', _combo: { nodeIds: ['deep'], linkIds: [] } },
    { id: 'deep', type: 'node', parentId: 's1' },
    { id: 'clUp', type: 'link', id1: 'deep', id2: 's1', _combo: { linkIds: [] } },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'x' });
  routing.routeComboLink(model.getByID('clUp'));
  assert.deepStrictEqual(pending.comboOf('s1').linkIds, ['clUp'],
    "declared child-first, the link still sits with the first endpoint's parent, s1 -- reading the "
    + 'endpoints the other way round would hand it to outer, one level too high');
  assert.deepStrictEqual(pending.comboOf('outer').linkIds, [], 'and outer does not get it');
  assert.strictEqual(pending.propertyOf('clUp', 'parentId'), 's1');
}
{
  /**
   * The fallback, with the two endpoints' parents genuinely DIFFERENT. Every combo link above either
   * has both endpoints under one parent or has one endpoint containing the other, and in both of those
   * the containment test and the fallback pick the same combo -- so the whole expression could be
   * mirrored onto the other endpoint without any of them noticing.
   *
   * Here `s1` sits in `outer` and `t1` sits in `box`, neither contains the other, and the documented
   * rule is that the link sits with the FIRST endpoint's parent.
   */
  const model = makeModel([
    { id: 'outer', type: 'node', _combo: { nodeIds: ['s1'], linkIds: [] } },
    { id: 'box', type: 'node', _combo: { nodeIds: ['t1'], linkIds: [] } },
    { id: 's1', type: 'node', parentId: 'outer', x: 1, y: 2 },
    { id: 't1', type: 'node', parentId: 'box', x: 3, y: 4 },
    { id: 'cl', type: 'link', id1: 's1', id2: 't1', _combo: { linkIds: [] } },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'x' });
  routing.routeComboLink(model.getByID('cl'));
  assert.deepStrictEqual(pending.comboOf('outer').linkIds, ['cl'],
    "with neither endpoint containing the other the link goes to the FIRST endpoint's parent");
  assert.deepStrictEqual(pending.comboOf('box').linkIds, [],
    'and specifically not to the second endpoint\'s parent, which is a different combo here');
  assert.strictEqual(pending.propertyOf('cl', 'parentId'), 'outer');
}

// --- refreshComboLinkFlags: arrowheads union, hidden intersection -----------------------------------
{
  const model = makeModel([
    { id: 'c1', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'c2', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    // `forward` runs the same way as the combo link, `backward` the opposite way.
    { id: 'forward', type: 'link', id1: 'c1', id2: 'c2', a2: true },
    { id: 'backward', type: 'link', id1: 'c2', id2: 'c1', a2: true },
    // A member with no arrowheads at all, which is what makes the accumulation visible: it must not
    // be able to take an arrowhead back off the combo link.
    { id: 'plainlink', type: 'link', id1: 'c1', id2: 'c2' },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'x' });

  pending.addToMergeList({
    id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: ['forward'] },
  });
  routing.refreshComboLinkFlags('cl');
  assert.deepStrictEqual(
    [pending.propertyOf('cl', 'a1'), pending.propertyOf('cl', 'a2')], [false, true],
    'a member pointing the same way contributes its own arrowheads unchanged');

  pending.addToMergeList({
    id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: ['backward'] },
  });
  routing.refreshComboLinkFlags('cl');
  assert.deepStrictEqual(
    [pending.propertyOf('cl', 'a1'), pending.propertyOf('cl', 'a2')], [true, false],
    'a member pointing the OTHER way contributes its a2 to the combo link\'s a1 -- this is the '
    + 'orientation test that the artifact had replaced with a radians conversion');

  pending.addToMergeList({
    id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: ['forward', 'backward'] },
  });
  routing.refreshComboLinkFlags('cl');
  assert.deepStrictEqual(
    [pending.propertyOf('cl', 'a1'), pending.propertyOf('cl', 'a2')], [true, true],
    'and the arrowheads are the UNION over the members');

  /**
   * Union means ACCUMULATION, not "the last member wins". Order matters for the proof: the arrowed
   * member has to come FIRST, so that a later plain member gets the chance to clear the flag. With
   * only one end arrowed the early exit does not fire, so the second member really is visited.
   */
  pending.addToMergeList({
    id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: ['backward', 'plainlink'] },
  });
  routing.refreshComboLinkFlags('cl');
  assert.deepStrictEqual(
    [pending.propertyOf('cl', 'a1'), pending.propertyOf('cl', 'a2')], [true, false],
    'an arrowhead contributed by an earlier member survives a later member that has none');
  pending.addToMergeList({
    id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: ['plainlink', 'forward'] },
  });
  routing.refreshComboLinkFlags('cl');
  assert.deepStrictEqual(
    [pending.propertyOf('cl', 'a1'), pending.propertyOf('cl', 'a2')], [false, true],
    'and in the other order the later member still contributes -- neither position is privileged');
}
{
  const model = makeModel([
    { id: 'c1', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'c2', type: 'node', _combo: { nodeIds: [], linkIds: [] } },
    { id: 'v', type: 'link', id1: 'c1', id2: 'c2' },
    { id: 'h1', type: 'link', id1: 'c1', id2: 'c2', hi: true },
    { id: 'h2', type: 'link', id1: 'c1', id2: 'c2', hi: true },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const routing = createComboLinkRouting({ pending, model, generateId: () => 'x' });

  pending.addToMergeList({ id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: ['h1', 'h2'] } });
  routing.refreshComboLinkFlags('cl');
  assert.strictEqual(pending.propertyOf('cl', 'hi'), true, 'every member hidden hides the combo link');

  pending.addToMergeList({ id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: ['h1', 'v'] } });
  routing.refreshComboLinkFlags('cl');
  assert.strictEqual(pending.propertyOf('cl', 'hi'), false,
    'hidden is an INTERSECTION, so one visible member makes it visible');

  // The visible member FIRST, which is the position a scan starting at index 1 would skip. With the
  // visible member last, both a correct scan and one that misses member 0 answer false.
  pending.addToMergeList({ id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: ['v', 'h1'] } });
  routing.refreshComboLinkFlags('cl');
  assert.strictEqual(pending.propertyOf('cl', 'hi'), false,
    'the FIRST member is examined too, so a visible member at index 0 keeps the combo link visible');

  // Degenerate: a combo link standing for nothing. No arrows, and vacuously hidden.
  pending.addToMergeList({ id: 'cl', type: 'link', id1: 'c1', id2: 'c2', _combo: { linkIds: [] } });
  routing.refreshComboLinkFlags('cl');
  assert.deepStrictEqual([
    pending.propertyOf('cl', 'a1'), pending.propertyOf('cl', 'a2'), pending.propertyOf('cl', 'hi'),
  ], [false, false, true], 'an empty member list gives no arrows and hidden-by-vacuity');

  pending.removeItem('cl');
  assert.doesNotThrow(() => routing.refreshComboLinkFlags('cl'), 'a removed combo link is skipped');
}

/* ================================================================= comboTransfer */

/**
 * PARTIAL COVERAGE, and a DEFECT worth recording before the assertions.
 *
 * `comboTransfer` talks to an accumulator through a different vocabulary from the one
 * `createComboPendingChanges` exports: it calls `getNodeProperty`, `getProperty`,
 * `getNodeComboProperty`, `getChangingComboNodeIds`, `getIdsToRemove`, `removingItem`,
 * `forEachChild`, `transferNodesToCombo`, `layoutCombo`, `getDiameterFromExtents` and
 * `adjustForNewComboSize` -- none of which exist on the store. Several of them (`layoutCombo`,
 * `adjustForNewComboSize`) belong to the corrupted sizing half of `ex` that was never ported, so the
 * mismatch is expected rather than a transcription slip; but as it stands these two modules cannot be
 * wired to each other, and the renaming is not mechanical (`getProperty` vs `getNodeProperty` are used
 * at different sites and may or may not be the same call).
 *
 * The assertion below pins the mismatch so that wiring them up shows as a deliberate change. The
 * behaviour tests then run against a stub accumulator speaking `comboTransfer`'s vocabulary, which is
 * the only harness available: what can be pinned is the ORDERING and the decision logic, not the real
 * store's response to it.
 */
{
  const store = createComboPendingChanges(makeModel([]), 'circle');
  const wanted = [
    'getNodeProperty', 'getProperty', 'getNodeComboProperty', 'getChangingComboNodeIds',
    'getIdsToRemove', 'removingItem', 'forEachChild', 'transferNodesToCombo', 'layoutCombo',
    'getDiameterFromExtents', 'adjustForNewComboSize',
  ];
  assert.deepStrictEqual(wanted.filter(name => typeof store[name] === 'function'), [],
    'DEFECT: comboTransfer expects an accumulator API that comboPendingChanges does not provide -- '
    + 'the two modules cannot currently be composed');
  assert.strictEqual(typeof store.propertyOf, 'function',
    'the store\'s own reader is propertyOf, which is the likely counterpart of getProperty');
}

// --- resizeChangedCombos: deepest first, and the shrink guard ---------------------------------------
function resizeStub(o = {}) {
  const calls = [];
  const pending = {
    getChangingComboNodeIds: () => o.changing ?? [],
    getNodeComboProperty: id => o.combos[id],
    getNodeProperty: (id, key) => (o.styles[id] || {})[key],
    /*
     * ASYMMETRIC on purpose. The real function takes a width and a height; `Math.max(w, h)` -- what
     * this stub used to be -- is symmetric, so swapping the two arguments was invisible.
     */
    getDiameterFromExtents: (w, h) => (w || 0) + 2 * (h || 0),
    layoutCombo: (...args) => {
      // Every argument recorded: the middle one is a deliberate `undefined`, and the options belong
      // in the third slot.
      calls.push(['layoutCombo', ...args]);
      return o.required[args[0]];
    },
    adjustForNewComboSize: (id, growth) => calls.push(['adjust', id, growth]),
  };
  return { pending, calls };
}
{
  // Depth 2 `inner` must settle before depth 1 `outer` is measured, because a parent's size depends
  // on its children's. Widths and heights differ on every combo, so the extents cannot be swapped
  // without changing the answer.
  const { pending, calls } = resizeStub({
    changing: ['outer', 'inner'],
    combos: { outer: { open: true }, inner: { open: true } },
    styles: { outer: { oc: { w: 100, h: 20 } }, inner: { oc: { w: 40, h: 10 } } },
    required: { outer: 80, inner: 45 },
  });
  const depth = { outer: 1, inner: 2 };
  const options = undefined;
  resizeChangedCombos(pending, id => depth[id], options);
  assert.deepStrictEqual(calls.map(c => c[1]), ['inner', 'inner', 'outer', 'outer'],
    'deepest first: inner is laid out and adjusted before outer is even measured');
  // The whole call script, with every argument, rather than just the ids.
  assert.deepStrictEqual(calls, [
    ['layoutCombo', 'inner', undefined, undefined],
    ['adjust', 'inner', 15],
    ['layoutCombo', 'outer', undefined, undefined],
    ['adjust', 'outer', 10],
  ], 'the layout is asked for a radius with an explicitly empty second argument and the options '
    + 'third; growth is required radius minus current, where current is the stored open DIAMETER '
    + 'halved -- inner 45 - 30, outer 80 - 70');

  // The caller's array is not sorted in place: a caller reusing it would otherwise see it reordered.
  const ids = ['outer', 'inner'];
  const second = resizeStub({
    changing: [],
    combos: { outer: { open: true }, inner: { open: true } },
    styles: { outer: { oc: { w: 100, h: 20 } }, inner: { oc: { w: 40, h: 10 } } },
    required: { outer: 80, inner: 45 },
  });
  resizeChangedCombos(second.pending, id => depth[id], undefined, ids);
  assert.deepStrictEqual(ids, ['outer', 'inner'], 'the id list is copied before sorting');
}
{
  // A CLOSED combo is drawn at a fixed size, so its contents cannot change its footprint.
  const { pending, calls } = resizeStub({
    changing: ['c'],
    combos: { c: { open: false } },
    styles: { c: { oc: { w: 40, h: 10 } } },
    required: { c: 999 },
  });
  resizeChangedCombos(pending, () => 1, undefined);
  assert.deepStrictEqual(calls.filter(c => c[0] === 'adjust'), [['adjust', 'c', 0]],
    'zero growth for a closed combo, however big its contents got');
  assert.ok(calls.some(c => c[0] === 'layoutCombo'),
    'though the layout still runs, so the contents are arranged for when it opens');
}
{
  // The shrink guard: a shrink only lands when resizing was actually asked for.
  const shrinking = () => resizeStub({
    changing: ['c'],
    combos: { c: { open: true } },
    styles: { c: { oc: { w: 100, h: 20 } } },
    required: { c: 10 },
  });
  const noOptions = shrinking();
  resizeChangedCombos(noOptions.pending, () => 1, undefined);
  assert.deepStrictEqual(noOptions.calls.at(-1), ['adjust', 'c', -60], 'no options: any change goes');

  const asked = shrinking();
  const resizeOptions = { resize: true };
  resizeChangedCombos(asked.pending, () => 1, resizeOptions);
  assert.deepStrictEqual(asked.calls.at(-1), ['adjust', 'c', -60], 'resize:true: likewise');
  assert.deepStrictEqual(asked.calls[0], ['layoutCombo', 'c', undefined, resizeOptions],
    'and the options travel to the layout in the THIRD slot, with the second left empty -- the only '
    + 'call where the two are distinguishable, since elsewhere the options are undefined too');

  const other = shrinking();
  resizeChangedCombos(other.pending, () => 1, { animate: true });
  assert.deepStrictEqual(other.calls.filter(c => c[0] === 'adjust'), [],
    'an unrelated operation may not silently shrink a combo the user sized by hand');

  // The boundary itself: growth of exactly ZERO is not growth, so it does not pass the guard either.
  const unchanged = resizeStub({
    changing: ['c'],
    combos: { c: { open: true } },
    styles: { c: { oc: { w: 100, h: 20 } } },
    required: { c: 70 },
  });
  resizeChangedCombos(unchanged.pending, () => 1, { animate: true });
  assert.deepStrictEqual(unchanged.calls.filter(c => c[0] === 'adjust'), [],
    'strictly greater than zero: a combo already the right size is left alone');
}
{
  // The explicit id list overrides the default, and an empty one does nothing at all.
  const { pending, calls } = resizeStub({
    changing: ['ignored'],
    combos: { c: { open: true } },
    styles: { c: {} },
    required: { c: 5 },
  });
  resizeChangedCombos(pending, () => 1, undefined, ['c']);
  assert.deepStrictEqual(calls.map(c => c[1]), ['c', 'c'], 'the supplied ids win over the default');
  assert.strictEqual(calls.at(-1)[2], 5,
    'a combo with no stored open size has a current radius of 0, so the whole requirement is growth');

  const empty = resizeStub({ changing: [], combos: {}, styles: {}, required: {} });
  resizeChangedCombos(empty.pending, () => 1, undefined);
  assert.deepStrictEqual(empty.calls, [], 'nothing changed, nothing measured');
}

// --- validateTransferTargets ------------------------------------------------------------------------
{
  const model = nestedFixture();
  const deps = { model, ancestryIdsOf: ancestryIdsOfFor(model) };

  const result = validateTransferTargets(deps, 'empty', ['n2', 'l12', 'n1']);
  assert.deepStrictEqual(result.order, ['n2', 'n1'],
    'links are silently skipped -- only nodes transfer -- and the CALLER\'S order is preserved, '
    + 'because it determines final placement');
  assert.deepStrictEqual(Object.keys(result.nodes), ['n2', 'n1']);
  assert.strictEqual(result.nodes.n1, model.getByID('n1'), 'the map holds the model items themselves');

  // A NULL destination is valid -- it means top level -- and no ancestry is built for it at all.
  {
    const asked = [];
    const spy = { model, ancestryIdsOf: (id) => { asked.push(id); return ancestryIdsOfFor(model)(id); } };
    assert.deepStrictEqual(validateTransferTargets(spy, null, ['n1']).order, ['n1'],
      'a NULL destination is valid: it means move to top level');
    assert.deepStrictEqual(asked, [],
      'and the ancestry lookup is SKIPPED for it: top level has no ancestry to walk');
    validateTransferTargets(spy, 'empty', ['n1']);
    assert.deepStrictEqual(asked, ['empty'], 'while a real destination is looked up exactly once');
  }
  assert.throws(() => validateTransferTargets(deps, undefined, ['n1']),
    /valid transfer destination/, 'whereas an absent destination is a caller error');
  assert.throws(() => validateTransferTargets(deps, 'empty', ['nosuchid']), /valid ids/);
  assert.throws(() => validateTransferTargets(deps, 'inner', ['outer']),
    /cannot transfer a combo inside itself/,
    'moving a combo into its own descendant would make a cycle in the hierarchy');
  assert.doesNotThrow(() => validateTransferTargets(deps, 'inner', ['loose']),
    'an unrelated node into a nested combo is fine');
  assert.deepStrictEqual(validateTransferTargets(deps, 'empty', []),
    { nodes: {}, order: [] }, 'transferring nothing is legal and yields nothing');
  assert.deepStrictEqual(validateTransferTargets(deps, 'empty', 'n1').order, ['n1'],
    'a bare id is accepted as well as an array');
}

// --- rerouteNeighbourLinks: combo links first, then the raw ones -------------------------------------
{
  const model = makeModel([
    { id: 'n1', type: 'node' },
    { id: 'raw', type: 'link', id1: 'n1', id2: 'other' },
    { id: 'cl', type: 'link', id1: 'n1', id2: 'far', _combo: { linkIds: ['member', 'gone'] } },
    // Deliberately NOT touching n1: the only route by which this link can be collected is the combo
    // link's own member list. While it was a neighbour of n1 it arrived as a raw link anyway, and the
    // member collection was never exercised at all.
    { id: 'member', type: 'link', id1: 'far', id2: 'far2' },
  ]);
  const order = [];
  const routing = {
    routeComboLink: link => order.push(['combo', link.id]),
    routeRawLinks: links => order.push(['raw', links.map(l => l.id)]),
  };
  rerouteNeighbourLinks({ model, routing }, ['n1']);

  assert.deepStrictEqual(order[0], ['combo', 'cl'],
    'combo links are re-parented FIRST, so raw links can attach to ones already in place');
  assert.deepStrictEqual(order[1][0], 'raw');
  assert.deepStrictEqual(order[1][1].sort(), ['member', 'raw'],
    'and the combo link\'s MEMBERS are collected for re-routing, since they may now belong elsewhere '
    + 'or need no combo link at all; the member id with no item behind it is skipped');
  assert.strictEqual(order.length, 2, 'exactly two passes, whatever the link count');

  // A neighbour id with no link behind it is DROPPED, not routed as a stub. The guard is unreachable
  // through `makeModel`, whose neighbour ids all resolve, so the phantom is injected here.
  const phantom = makeModel([{ id: 'n1', type: 'node' }]);
  phantom.neighbourLinkIds = () => ['ghost'];
  const phantomRouted = [];
  rerouteNeighbourLinks({ model: phantom, routing: {
    routeComboLink: () => phantomRouted.push('combo'),
    routeRawLinks: links => phantomRouted.push(links.map(l => l.id)),
  } }, ['n1']);
  assert.deepStrictEqual(phantomRouted, [[]],
    'the unresolvable id never reaches routing: one raw pass, empty');

  // Degenerate: a node with no links still runs the raw pass, with nothing in it.
  const bare = makeModel([{ id: 'x', type: 'node' }]);
  const seen = [];
  rerouteNeighbourLinks({ model: bare, routing: {
    routeComboLink: () => seen.push('combo'),
    routeRawLinks: links => seen.push(links.length),
  } }, ['x']);
  assert.deepStrictEqual(seen, [0], 'no combo links to route, and an empty raw batch');
}

// --- applyTransfer -----------------------------------------------------------------------------------
function transferStub(o = {}) {
  const calls = [];
  const pending = {
    transferNodesToCombo: (order, destinationId) => calls.push(['transfer', order, destinationId]),
    getIdsToRemove: () => o.removing ?? [],
    getProperty: (id, key) => ((o.properties || {})[id] || {})[key],
    removingItem: id => (o.removing ?? []).includes(id),
    forEachChild: (id, visit) => ((o.children || {})[id] || []).forEach(visit),
  };
  const routed = [];
  const routing = {
    routeComboLink: link => routed.push(['combo', link.id]),
    routeRawLinks: links => routed.push(['raw', links.map(l => l.id)]),
  };
  return { pending, calls, routed };
}
{
  // The move itself, and the show decision when the destination is HIDDEN.
  const model = makeModel([{ id: 'n1', type: 'node' }]);
  const { pending, calls } = transferStub({
    properties: { dest: { hi: true } },
    children: { c1: [] },
  });
  const toShow = [];
  const toHide = [];
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: () => 1 },
    pending,
    { n1: { id: 'n1', parentId: 'c1' } },
    ['n1'],
    'dest',
    toShow,
    toHide,
  );
  assert.deepStrictEqual(calls[0], ['transfer', ['n1'], 'dest'],
    'the nodes move first, in the caller\'s order, before anything is decided about visibility');
  assert.deepStrictEqual(toShow, ['n1'],
    'a hidden destination requires its new contents to be shown deliberately');
  assert.deepStrictEqual(toHide, ['c1'],
    'and the combo it left, now childless, is hidden');
}
{
  // A VISIBLE destination makes the show redundant, so the whole list is discarded.
  const model = makeModel([{ id: 'n1', type: 'node' }]);
  const { pending } = transferStub({ properties: { dest: {} }, children: { c1: ['keep'] } });
  const toShow = [];
  const toHide = [];
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: () => 1 },
    pending, { n1: { id: 'n1', parentId: 'c1' } }, ['n1'], 'dest', toShow, toHide,
  );
  assert.deepStrictEqual(toShow, [],
    'inside a visible destination the nodes are visible anyway; an explicit show would be redundant');
  assert.deepStrictEqual(toHide, [],
    'and a combo with a visible child left in it is not hidden');
}
{
  // A HIDDEN node being moved is never a show candidate in the first place.
  const model = makeModel([{ id: 'n1', type: 'node' }]);
  const { pending } = transferStub({ properties: { dest: { hi: true } }, children: {} });
  const toShow = [];
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: () => 1 },
    pending, { n1: { id: 'n1', hi: true } }, ['n1'], 'dest', toShow, [],
  );
  assert.deepStrictEqual(toShow, [], 'a hidden node stays hidden wherever it lands');
}
{
  // Moving a COMBO carries its descendants into the re-routing set, or links inside it would keep
  // pointing at the level it used to sit at.
  const model = nestedFixture();
  const { pending } = transferStub({ properties: { dest: {} }, children: {} });
  const routedIds = [];
  applyTransfer(
    {
      model,
      routing: { routeComboLink() {}, routeRawLinks: links => routedIds.push(...links.map(l => l.id)) },
      ancestryDepthOf: () => 1,
    },
    pending, { inner: model.getByID('inner') }, ['inner'], 'dest', [], [],
  );
  // n3/n4's own links are reached through the descendants, not just the combo's.
  assert.ok(routedIds.includes('l34'),
    'a link inside the moved combo is re-routed, because the combo itself was collected WITH its '
    + 'descendants (includeCombos: true)');
}
{
  // Removals also empty their parents, so those parents are emptiness candidates too.
  const model = makeModel([{ id: 'n1', type: 'node' }]);
  const { pending } = transferStub({
    removing: ['dead'],
    properties: { dest: {}, dead: { parentId: 'orphaned' } },
    children: { orphaned: [] },
  });
  const toHide = [];
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: () => 1 },
    pending, {}, [], 'dest', [], toHide,
  );
  assert.deepStrictEqual(toHide, ['orphaned'],
    'a combo emptied by a removal rather than by the move is hidden too');
}
{
  /**
   * The one-level collapse, pinned deliberately.
   *
   * `outer` contains only `inner`, and `inner` has been emptied. Candidates are visited
   * SHALLOWEST-first, so `outer` is judged before `inner` has been marked empty: it sees a child that
   * is not hidden, concludes it has visible content, and survives. Only `inner` collapses.
   *
   * The `childAlreadyEmpty` guard in the source is therefore unreachable as ordered -- see the note in
   * `comboTransfer.js`. Reversing the sort would collapse the whole branch at once, which is a
   * plausible fix and a real behaviour change; this assertion is what makes that change visible.
   */
  const model = makeModel([{ id: 'n1', type: 'node' }]);
  const depth = { outer: 1, inner: 2 };
  const { pending } = transferStub({
    properties: { dest: {} },
    children: { outer: ['inner'], inner: [] },
  });
  const toHide = [];
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: id => depth[id] },
    pending,
    { a: { id: 'a', parentId: 'inner' }, b: { id: 'b', parentId: 'outer' } },
    ['a', 'b'],
    'dest',
    [],
    toHide,
  );
  assert.deepStrictEqual(toHide, ['inner'],
    'only the inner level collapses in this operation; the outer one lingers until the next');
}
{
  // A combo already being removed is not also hidden -- hiding a corpse is at best redundant.
  const model = makeModel([{ id: 'n1', type: 'node' }]);
  const { pending } = transferStub({
    removing: ['c1'], properties: { dest: {} }, children: { c1: [] },
  });
  const toHide = [];
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: () => 1 },
    pending, { n1: { id: 'n1', parentId: 'c1', hi: true } }, ['n1'], 'dest', [], toHide,
  );
  assert.deepStrictEqual(toHide, [], 'a combo being removed is skipped');
}
{
  // The move uses `order`, not the key order of `nodes`. Three ids, arranged so that neither the key
  // order nor its reverse coincides with the caller's order.
  const model = makeModel([{ id: 'n1', type: 'node' }]);
  const { pending, calls } = transferStub({ properties: { dest: {} }, children: {} });
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: () => 1 },
    pending,
    { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } },
    ['b', 'a', 'c'],
    'dest', [], [],
  );
  assert.deepStrictEqual(calls[0], ['transfer', ['b', 'a', 'c'], 'dest'],
    'the caller\'s order reaches the accumulator verbatim, and the destination is the second '
    + 'argument -- it decides final placement');
}
{
  // A combo's hidden CHILD does not count as content, and the flag is read under the key `hi`.
  const model = makeModel([{ id: 'n1', type: 'node' }]);
  const { pending } = transferStub({
    properties: { dest: {}, kid: { hi: true } },
    children: { c1: ['kid'] },
  });
  const toHide = [];
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: () => 1 },
    pending, { n1: { id: 'n1', parentId: 'c1' } }, ['n1'], 'dest', [], toHide,
  );
  assert.deepStrictEqual(toHide, ['c1'],
    'a combo left with nothing but a hidden child has no visible content and is hidden');

  // And the mirror: one visible child is enough to keep it.
  const kept = transferStub({
    properties: { dest: {}, kid: { hi: true }, seen: {} },
    children: { c1: ['kid', 'seen'] },
  });
  const keptHide = [];
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: () => 1 },
    kept.pending, { n1: { id: 'n1', parentId: 'c1' } }, ['n1'], 'dest', [], keptHide,
  );
  assert.deepStrictEqual(keptHide, [], 'one visible child among hidden ones keeps the combo drawn');
}
{
  // Two emptied combos at different depths: the hide list follows the SHALLOWEST-first traversal, so
  // its order is part of the contract and not incidental.
  const model = makeModel([{ id: 'n1', type: 'node' }]);
  const depth = { shallow: 1, deep: 3 };
  const { pending } = transferStub({
    properties: { dest: {} },
    children: { shallow: [], deep: [] },
  });
  const toHide = [];
  applyTransfer(
    { model, routing: { routeComboLink() {}, routeRawLinks() {} }, ancestryDepthOf: id => depth[id] },
    pending,
    // Listed deep-first, so insertion order alone would give the other answer.
    { x: { id: 'x', parentId: 'deep' }, y: { id: 'y', parentId: 'shallow' } },
    ['x', 'y'],
    'dest', [], toHide,
  );
  assert.deepStrictEqual(toHide, ['shallow', 'deep'],
    'shallowest first, whatever order the candidates were discovered in');
}
{
  /*
   * Moving a combo collects the INTERMEDIATE combos beneath it, not just the leaf nodes. The witness
   * is a link attached to the intermediate combo itself: with `includeCombos` false that combo would
   * not be in the affected set, and its link would keep pointing at the level the branch used to sit
   * at. The fixture is three deep, so the intermediate really is intermediate.
   */
  const model = makeModel([
    { id: 'top', type: 'node', _combo: { nodeIds: ['mid'], linkIds: [] } },
    { id: 'mid', type: 'node', parentId: 'top', _combo: { nodeIds: ['leaf'], linkIds: [] } },
    { id: 'leaf', type: 'node', parentId: 'mid' },
    { id: 'onMid', type: 'link', id1: 'mid', id2: 'elsewhere' },
    { id: 'onLeaf', type: 'link', id1: 'leaf', id2: 'elsewhere' },
  ]);
  const { pending } = transferStub({ properties: { dest: {} }, children: {} });
  const routedRaw = [];
  applyTransfer(
    {
      model,
      routing: {
        routeComboLink() {},
        routeRawLinks: links => routedRaw.push(...links.map(l => l.id)),
      },
      ancestryDepthOf: () => 1,
    },
    pending, { top: model.getByID('top') }, ['top'], 'dest', [], [],
  );
  assert.deepStrictEqual(routedRaw.sort(), ['onLeaf', 'onMid'],
    'the link on the intermediate COMBO is re-routed as well as the one on the leaf');
}

/* ================================================================= comboConcentricLayout */

/**
 * Sizes for the concentric layout.
 *
 * Three things about this stub are deliberate, and each of them was a hole before:
 *
 *   - the box is ASYMMETRIC in y (`y1 = -1.5r`, `y2 = 0.5r`), because the vertical-pair arithmetic
 *     reads `bb.y1` and `bb.y2` separately and a symmetric box makes those interchangeable;
 *   - `circle` and `box` honour the DETAIL MODE, so the `1` the layout passes is pinned;
 *   - a circle may be offset from its node's origin, so `dx`/`dy` are distinguishable from 0.
 */
const sizesFor = (radii, offsets = {}) => ({
  // The BODY radius is deliberately not the circle radius: they were equal before, which made the
  // two arguments to the size attenuator interchangeable.
  bodyRadius: id => radii[id] * 0.6,
  circle: (id, mode) => ({
    x: (offsets[id] || {}).x ?? 0,
    y: (offsets[id] || {}).y ?? 0,
    r: radii[id] * (mode === 2 ? 2 : 1),
  }),
  box: (id, mode) => {
    const r = radii[id] * (mode === 2 ? 2 : 1);
    return { x1: -r, y1: -1.5 * r, x2: r, y2: 0.5 * r };
  },
});
const childrenOf = ids => Object.fromEntries(ids.map(id => [id, { id, x: 0, y: 0 }]));

/** Circle centres offset from their nodes, for the three ids the fixtures below care about. */
const circleOffsets = { a: { x: 1, y: -2 }, b: { x: -3, y: 4 }, n0: { x: 2, y: 5 } };

/**
 * The placement of every child, to four decimal places: `[x, y, r, dx, dy]`.
 *
 * Snapshotting the whole arrangement is the point. The previous assertions were relational -- "all
 * equidistant from the centroid", "spread > 10", "every position finite" -- over fixtures whose
 * children all had the SAME radius, and 79 of 118 mutants survived them: every constant in the ring
 * arithmetic, every sign in the diamond, and the entire angle allocation. Equal radii also hide the
 * sort, and `Number.isFinite` accepts an arrangement that moved nothing.
 */
const round = v => Math.round(v * 1e4) / 1e4;
const snap = placed => Object.fromEntries(Object.entries(placed)
  .map(([id, p]) => [id, [round(p.x), round(p.y), round(p.r), round(p.dx), round(p.dy)]]));
const arrange = (ids, radii, options) => snap(createComboConcentricLayout()
  .concentricLayout(childrenOf(ids), sizesFor(radii, circleOffsets), options));

// --- compareCircles: largest first, ties broken by id ---------------------------------------------
{
  const { compareCircles } = createComboConcentricLayout();
  const big = { id: 'a', actualRadius: 20 };
  const small = { id: 'b', actualRadius: 5 };
  assert.ok(compareCircles(big, small) < 0, 'the bigger node sorts first: inner space is cheapest');
  assert.ok(compareCircles(small, big) > 0);
  assert.strictEqual(compareCircles({ id: 'a', actualRadius: 5 }, { id: 'a', actualRadius: 5 }), 0);
  assert.strictEqual(compareCircles({ id: 'a', actualRadius: 5 }, { id: 'b', actualRadius: 5 }), -1,
    'equal sizes fall back to the ID, so a combo cannot re-arrange itself between renders with no '
    + 'change to the data');
  assert.strictEqual(compareCircles({ id: 'b', actualRadius: 5 }, { id: 'a', actualRadius: 5 }), 1);
  // The size test reads `actualRadius`, not the padded `r`. Ids in the opposite order to the sizes,
  // so a comparator that fell through to the id tiebreak would answer the other way.
  assert.strictEqual(compareCircles({ id: 'z', actualRadius: 20 }, { id: 'a', actualRadius: 5 }), -1,
    'size beats id, and it is the ACTUAL radius that is compared');
  assert.strictEqual(compareCircles(
    { id: 'z', actualRadius: 20, r: 1 }, { id: 'a', actualRadius: 5, r: 1 },
  ), -1, 'even when the padded radii are equal');
}

// --- degenerate inputs ----------------------------------------------------------------------------
{
  const { concentricLayout } = createComboConcentricLayout();
  assert.deepStrictEqual(concentricLayout({}, sizesFor({})), {}, 'an empty combo places nothing');
  assert.deepStrictEqual(concentricLayout(null, sizesFor({})), {}, 'and null is tolerated');
  assert.deepStrictEqual(concentricLayout(undefined, sizesFor({})), {});
}
{
  // One member: dead centre, and reported with its ACTUAL radius and unpadded box.
  const { concentricLayout } = createComboConcentricLayout();
  const placed = concentricLayout(childrenOf(['only']), sizesFor({ only: 12 }));
  assert.deepStrictEqual([placed.only.x, placed.only.y], [0, 0], 'a single member is centred');
  assert.strictEqual(placed.only.r, 12,
    'the reported radius is the real one, not the padded packing value used for placement');
  assert.deepStrictEqual(placed.only.bb, { x1: -12, y1: -18, x2: 12, y2: 6 },
    'and the box is unpadded and measured at detail mode 1, because callers draw with it');
}

// --- the fixed arrangements, pinned exactly -------------------------------------------------------
{
  // Two: stacked vertically, LARGEST FIRST, so `b` (r 21) takes the upper slot even though `a` sorts
  // first alphabetically. Positioned from the padded boxes, and `dy` is zeroed on both because the
  // box already expresses the vertical offset -- `dx` is left alone, which is how the two differ.
  assert.deepStrictEqual(arrange(['a', 'b'], { a: 9, b: 21 }), {
    b: [0, -5.2556, 21, -3, 0],
    a: [0, 32.2556, 9, 1, 0],
  }, 'a vertical pair, biggest on top, both on the axis, dy discarded and dx kept');
}
{
  // Three: a triangle, tilted, and shifted by half the difference of the two largest radii.
  assert.deepStrictEqual(arrange(['a', 'b', 'c'], { a: 30, b: 18, c: 7 }), {
    a: [-9.2949, -28.6889, 30, 1, -2],
    b: [34.6889, 15.2949, 18, -3, 4],
    c: [-25.3941, 31.3941, 7, 0, 0],
  }, 'the two largest take the tilted pair of corners and the smallest goes down-left at 1.25pi');
}
{
  // Four: a diamond. Unequal radii, so the equal-trailing swap below does NOT fire here.
  assert.deepStrictEqual(arrange(['a', 'b', 'c', 'd'], { a: 30, b: 18, c: 7, d: 25 }), {
    a: [-32.2741, 13.0001, 30, 1, -2],
    d: [37.2741, -13.0001, 25, 0, 0],
    b: [-8.0001, -50.2286, 18, -3, 4],
    c: [18.0001, 50.2286, 7, 0, 0],
  }, 'anchor and second on one diagonal, third and fourth on the other');

  // Exactly TWO of the trailing radii equal: the swap does NOT fire, because the condition is a
  // conjunction over all three. Without this fixture a disjunction passed every test.
  assert.deepStrictEqual(arrange(['a', 'b', 'c', 'd'], { a: 40, b: 12, c: 12, d: 9 }), {
    a: [-19.0926, 12.0365, 40, 1, -2],
    b: [47.0926, -12.0365, 12, -3, 4],
    c: [15.9635, -46.5056, 12, 0, 0],
    d: [40.0365, 46.5056, 9, 0, 0],
  }, 'b keeps the anchor diagonal when only two of the three match');

  // With the three trailing radii EQUAL the second and third are exchanged, so the geometry does not
  // simply follow the id order the sort's tiebreak produced. This is the branch, pinned.
  assert.deepStrictEqual(arrange(['a', 'b', 'c', 'd'], { a: 40, b: 12, c: 12, d: 12 }), {
    a: [-19.1704, 12.0734, 40, 1, -2],
    b: [15.9266, -46.6482, 12, -3, 4],
    c: [47.1704, -12.0734, 12, 0, 0],
    d: [40.0734, 46.6482, 12, 0, 0],
  }, 'b and c change diagonals when all three trailing radii match -- and note the swap indexes '
    + '`placed` directly, so it is the SORTED order that is exchanged');
}

// --- rings ----------------------------------------------------------------------------------------
{
  // FIVE children: a hub and a ring of exactly four, which is the only ring size that gets the extra
  // cosmetic tilt. Nothing else in the suite produced a four-item ring, so the tilt was untested.
  assert.deepStrictEqual(arrange(['a', 'b', 'c', 'd', 'e'], { a: 30, b: 25, c: 20, d: 15, e: 10 }), {
    a: [0, 0, 30, 1, -2],
    b: [-18.0004, -67.1784, 25, -3, 4],
    c: [69.4421, 3.8388, 20, 0, 0],
    d: [-3.8388, 69.4421, 15, 0, 0],
    e: [-67.1784, 18.0004, 10, 0, 0],
  }, 'a four-item ring is rotated off the axes by TILT, the same nudge the fixed arrangements use: '
    + 'the biggest ring member sits left of top rather than on it');
}
{
  // EIGHT children, radii 40 down to 33: the ring fills, then fewer than five remain, so the tail rule
  // forces them into the same ring and regrows it to fit exactly. One ring, seven items, no second
  // ring of one or two -- which is the whole point of the rule.
  const ids = Array.from({ length: 8 }, (_, i) => `q${i}`);
  const placed = arrange(ids, Object.fromEntries(ids.map((id, i) => [id, 40 - i])));
  assert.deepStrictEqual(placed, {
    q0: [0, 0, 40, 0, 0],
    q1: [0, -100.2346, 39, 0, 0],
    q2: [81.3852, -58.51, 38, 0, 0],
    q3: [95.6322, 30.0244, 37, 0, 0],
    q4: [35.2171, 93.8442, 36, 0, 0],
    q5: [-50.5518, 86.5534, 35, 0, 0],
    q6: [-98.7121, 17.4039, 34, 0, 0],
    q7: [-78.3666, -62.4953, 33, 0, 0],
  }, 'the tail is folded into the current ring, whose radius is recomputed from the total committed '
    + 'diameter so it fits exactly');
  const distances = ids.map(id => round(Math.hypot(placed[id][0], placed[id][1])));
  assert.deepStrictEqual([...new Set(distances.map(d => Math.round(d * 100) / 100))]
    .sort((l, r) => l - r), [0, 100.23],
    'a hub and exactly ONE ring for eight children of this size, not a ring plus a remainder');
}
{
  // Six, sizes 30 down to 5: one hub plus a single ring of five, with angle allocated in proportion
  // to each node's padded radius, measured from straight up and centred on each slot.
  const six = { a: 30, b: 25, c: 20, d: 15, e: 10, f: 5 };
  assert.deepStrictEqual(arrange(['a', 'b', 'c', 'd', 'e', 'f'], six), {
    a: [0, 0, 30, 1, -2],
    b: [0, -69.0296, 25, -3, 4],
    c: [68.5819, 7.849, 20, 0, 0],
    d: [3.9673, 68.9155, 15, 0, 0],
    e: [-60.0975, 33.9615, 10, 0, 0],
    f: [-65.6511, -21.3313, 5, 0, 0],
  }, 'the largest is the hub; the rest ring it, the biggest of them starting at the top');

  // `radialPadding` pushes the ring out and nothing else: the angles are unchanged.
  assert.deepStrictEqual(arrange(['a', 'b', 'c', 'd', 'e', 'f'], six, { radialPadding: 30 }), {
    a: [0, 0, 30, 1, -2],
    b: [0, -129.0296, 25, -3, 4],
    c: [128.1928, 14.6713, 20, 0, 0],
    d: [7.4157, 128.8164, 15, 0, 0],
    e: [-112.3337, 63.4805, 10, 0, 0],
    f: [-122.7145, -39.8723, 5, 0, 0],
  }, 'radial padding is added once per ring step, so the single ring moves out by exactly it twice '
    + '-- once for the hub step and once for its own');

  // Tightness shrinks the gap, hence the ring radius, without changing the ordering.
  assert.deepStrictEqual(arrange(['a', 'b', 'c', 'd', 'e', 'f'], six, { tightness: 9 }), {
    a: [0, 0, 30, 1, -2],
    b: [0, -42.0325, 25, -3, 4],
    c: [41.2123, 8.2633, 20, 0, 0],
    d: [-2.2856, 41.9703, 15, 0, 0],
    e: [-38.1985, 17.5388, 10, 0, 0],
    f: [-39.9753, -12.9888, 5, 0, 0],
  }, 'a tighter dial pulls the same ring in, and also re-allocates the angles, because the padding '
    + 'it scales is part of every node\'s slot width');

  // The relationship the numbers above encode, stated so a future reader sees the intent.
  const ringRadius = tightness => Math.max(...Object.values(
    arrange(['a', 'b', 'c', 'd', 'e', 'f'], six, { tightness }),
  ).map(([x, y]) => Math.hypot(x, y)));
  assert.ok(ringRadius(10) < ringRadius(0),
    'tightness 10 is tighter than 0, so the ring sits closer in -- note this dial runs the opposite '
    + 'way to comboPadding\'s');
  assert.ok(ringRadius(999) > 0 && Number.isFinite(ringRadius(-999)), 'and it is clamped, not trusted');
}
{
  const ids = Array.from({ length: 11 }, (_, i) => `n${i}`);

  // ELEVEN nodes of similar size: the third largest is still more than half the largest, so the hub
  // is a TRIANGLE. Eleven is one past the `> 10` guard, which is why ten of these behaves differently.
  const similar = Object.fromEntries(ids.map((id, i) => [id, 20 - i]));
  assert.deepStrictEqual(arrange(ids, similar), {
    n0: [-7.8467, -28.7843, 20, 2, 5],
    n1: [29.2843, 8.3467, 19, 0, 0],
    n2: [-21.4376, 21.9376, 18, 0, 0],
    n3: [0, -79.2954, 17, 0, 0],
    n4: [62.199, -49.1838, 16, 0, 0],
    n5: [77.8098, 15.2771, 15, 0, 0],
    n6: [41.6325, 67.487, 14, 0, 0],
    n7: [-18.2818, 77.1591, 13, 0, 0],
    n8: [-65.8224, 44.2173, 12, 0, 0],
    n9: [-78.7595, -9.2031, 11, 0, 0],
    n10: [-56.0703, -56.0703, 10, 0, 0],
  }, 'a three-node hub, then eight in one ring around it');
  // Ten of the same shape takes the SINGLE centre instead, which is what the guard is for.
  const ten = ids.slice(0, 10);
  const tenPlaced = arrange(ten, similar);
  assert.strictEqual(ten.filter(id => Math.hypot(...tenPlaced[id].slice(0, 2)) < 1e-9).length, 1,
    'at exactly ten children the triangular hub does not pay off, so one node sits alone at the '
    + 'centre -- the boundary of the `> 10` guard');

  // TWO large and nine small: only the second is over half the largest, so the hub is a vertical
  // PAIR, and the pair reports its own half-height as the first ring\'s starting radius.
  assert.deepStrictEqual(arrange(ids, Object.fromEntries(ids.map((id, i) => [id, i < 2 ? 40 : 6]))), {
    n0: [0, -26.4633, 40, 2, 0],
    n1: [0, 66.4633, 40, 0, 0],
    n10: [0, -105.3899, 6, 0, 0],
    n2: [67.7433, -80.7333, 6, 0, 0],
    n3: [103.7888, -18.3008, 6, 0, 0],
    n4: [91.2703, 52.6949, 6, 0, 0],
    n5: [36.0455, 99.0341, 6, 0, 0],
    n6: [-36.0455, 99.0341, 6, 0, 0],
    n7: [-91.2703, 52.6949, 6, 0, 0],
    n8: [-103.7888, -18.3008, 6, 0, 0],
    n9: [-67.7433, -80.7333, 6, 0, 0],
  }, 'a paired hub with the nine equal-sized others evenly spaced around it, and n10 -- the last by '
    + 'id among equals -- taking the top slot');

  // ONE dominant node: single centre, whatever the count.
  assert.deepStrictEqual(arrange(ids, Object.fromEntries(ids.map((id, i) => [id, i < 1 ? 60 : 5]))), {
    n0: [0, 0, 60, 2, 5],
    n1: [0, -77.4741, 5, 0, 0],
    n10: [45.5381, -62.6778, 5, 0, 0],
    n2: [73.6822, -23.9408, 5, 0, 0],
    n3: [73.6822, 23.9408, 5, 0, 0],
    n4: [45.5381, 62.6778, 5, 0, 0],
    n5: [-0, 77.4741, 5, 0, 0],
    n6: [-45.5381, 62.6778, 5, 0, 0],
    n7: [-73.6822, 23.9408, 5, 0, 0],
    n8: [-73.6822, -23.9408, 5, 0, 0],
    n9: [-45.5381, -62.6778, 5, 0, 0],
  }, 'one clearly dominant node goes in the middle alone, and the ten equal others share the ring '
    + 'in equal arcs');
}
{
  /*
   * The tail threshold is FIVE remaining, and both sides of it need a witness. Sixteen equal children
   * leave four over, which are folded in -- a mutant that waited for three would open a second ring
   * for them. Eighteen leave exactly five, which DO open a new ring -- a mutant using `<=` would fold
   * them in instead. These two counts are the boundary either side.
   */
  const ringSizes = (n) => {
    const ids = Array.from({ length: n }, (_, i) => `q${i}`);
    const placed = arrange(ids, Object.fromEntries(ids.map(id => [id, 10])));
    const byRadius = {};
    ids.forEach((id) => {
      const d = Math.round(Math.hypot(placed[id][0], placed[id][1]) * 100) / 100;
      byRadius[d] = (byRadius[d] || 0) + 1;
    });
    return Object.entries(byRadius)
      .sort(([left], [right]) => Number(left) - Number(right))
      .map(([radius, count]) => [Number(radius), count]);
  };
  assert.deepStrictEqual(ringSizes(16), [[18.75, 3], [67.19, 13]],
    'sixteen: a triangular hub and ONE ring of thirteen -- the four left over are folded in and the '
    + 'ring regrown, rather than left as a ring of four');
  assert.deepStrictEqual(ringSizes(18), [[18.75, 3], [50.58, 9], [83.06, 6]],
    'eighteen: exactly five remain after the first ring, which is not fewer than five, so they open a '
    + 'second ring -- the boundary is strict');
}
{
  // The hub thresholds are RATIOS against the largest, and each has a fixture on the right side of it.
  // Radii 20, 12, then nine 7s: the third largest is 0.35 of the largest (so no triangle, though a
  // 0.25 threshold would give one) and the second is 0.6 (so a pair, though a 0.9 threshold would
  // not). Both mutated thresholds change the hub; the real ones give a vertical pair.
  const ids = Array.from({ length: 11 }, (_, i) => `n${i}`);
  const radii = Object.fromEntries(ids.map((id, i) => [id, i === 0 ? 20 : i === 1 ? 12 : 7]));
  assert.deepStrictEqual(arrange(ids, radii), {
    n0: [0, -8.0956, 20, 2, 0],
    n1: [0, 32.0956, 12, 0, 0],
    n10: [0, -57.2869, 7, 0, 0],
    n2: [36.8233, -43.8843, 7, 0, 0],
    n3: [56.4166, -9.9478, 7, 0, 0],
    n4: [49.6119, 28.6434, 7, 0, 0],
    n5: [19.5933, 53.832, 7, 0, 0],
    n6: [-19.5933, 53.832, 7, 0, 0],
    n7: [-49.6119, 28.6434, 7, 0, 0],
    n8: [-56.4166, -9.9478, 7, 0, 0],
    n9: [-36.8233, -43.8843, 7, 0, 0],
  }, 'a paired hub: the second largest clears half the largest and the third does not');
}
{
  /*
   * THIRTY nodes of seven different sizes: three rings, which is the only fixture in which the
   * ring-stepping arithmetic, the budget accounting and the tail rule are all exercised at once. The
   * last ring holds the remainder that was forced into it rather than starting a fourth.
   */
  const ids = Array.from({ length: 30 }, (_, i) => `m${i}`);
  const radii = Object.fromEntries(ids.map((id, i) => [id, 5 + (i % 7) * 3]));
  const placed = arrange(ids, radii);
  assert.deepStrictEqual(placed, {
    m13: [-8.8462, -33.0145, 23, 0, 0],
    m20: [33.0145, 8.8462, 23, 0, 0],
    m27: [-24.1683, 24.1683, 23, 0, 0],
    m6: [0, -92.2145, 23, 0, 0],
    m12: [55.8117, -73.4069, 20, 0, 0],
    m19: [87.9483, -27.7238, 20, 0, 0],
    m26: [87.8191, 28.1304, 20, 0, 0],
    m5: [55.4715, 73.6643, 20, 0, 0],
    m11: [5.969, 92.0211, 17, 0, 0],
    m18: [-42.6798, 81.7432, 17, 0, 0],
    m25: [-78.9197, 47.699, 17, 0, 0],
    m4: [-92.2143, -0.2133, 17, 0, 0],
    m10: [-80.3183, -45.3044, 14, 0, 0],
    m17: [-50.5869, -77.1005, 14, 0, 0],
    m24: [0, -142.4145, 14, 0, 0],
    m3: [72.4282, -122.6216, 14, 0, 0],
    m16: [121.96, -73.5367, 11, 0, 0],
    m2: [141.8788, -12.3408, 11, 0, 0],
    m23: [132.825, 51.3752, 11, 0, 0],
    m9: [96.6474, 104.6001, 11, 0, 0],
    m1: [46.0032, 134.7798, 8, 0, 0],
    m15: [-7.0052, 142.2421, 8, 0, 0],
    m22: [-59.0238, 129.6074, 8, 0, 0],
    m29: [-102.7031, 98.6608, 8, 0, 0],
    m8: [-131.8718, 53.7747, 8, 0, 0],
    m0: [-142.2511, 6.821, 5, 0, 0],
    m14: [-137.898, -35.5814, 5, 0, 0],
    m21: [-121.1916, -74.7963, 5, 0, 0],
    m28: [-93.6286, -107.3107, 5, 0, 0],
    m7: [-57.678, -130.2119, 5, 0, 0],
  }, 'three rings, largest first throughout, ties by id');

  // Stated as structure as well as numbers: exactly three distinct radii, one being the tilted
  // triangular hub, and everything inside the outermost ring.
  const distances = ids.map(id => round(Math.hypot(placed[id][0], placed[id][1])));
  const distinct = [...new Set(distances)].sort((left, right) => left - right);
  assert.deepStrictEqual(distinct, [34.1791, 92.2145, 142.4145],
    'three rings and no more: the tail rule folds the remainder into the outermost rather than '
    + 'opening a fourth for it');
  assert.strictEqual(distances.filter(d => d === distinct[0]).length, 3, 'a triangular hub');
  const outer = Math.max(...ids.map(id => Math.hypot(placed[id][0], placed[id][1]) + placed[id][2]));
  assert.ok(outer <= distinct[2] + 23 + 1e-9,
    'nothing reaches beyond the outermost ring radius plus a node radius, so the arrangement fits '
    + 'inside the combo bounds the caller sizes from it');
}
{
  // A RING WHOSE BUDGET LANDS EXACTLY ON ZERO. `startRing` admits nodes `while (current && budget > 0)`,
  // where the budget is the ring's circumference less the diameters already committed. Every fixture above
  // overshoots or undershoots, so the `> 0` could equally be `>= 0`: the two differ only when a ring's
  // committed diameters sum to its circumference EXACTLY, and at that point the strict test stops one node
  // short while the loose one admits the node that fills the ring perfectly.
  //
  // It is constructible rather than a coincidence, because `radialPadding` is a caller option and the first
  // ring's radius is `hub.r + first.r + 2 * radialPadding`. Fix ten ring members at a packing radius of 16 —
  // 320 units of diameter between them — and solve that expression for the radius whose circumference is 320.
  // The subtractions are then exact in binary: 320 is a whole power-of-two multiple of the 32 taken off each
  // time, so the budget walks 288, 256, ... 32, 0 with no rounding at all.
  //
  // The sizes here are a local stub rather than `sizesFor`, because `sizesFor` scales the body radius by 0.6
  // and the boundary needs the packing radius itself to be exact. `tightness: 10` makes the attenuator the
  // identity (its blend term goes to zero) and `padding: 0` removes the gap, so the packing radius IS the
  // body radius.
  const exactRadii = { hub: 32 };
  const exactIds = ['hub'];
  for (let at = 0; at < 10; at++) {
    exactIds.push(`m${at}`);
    exactRadii[`m${at}`] = 16;
  }
  // Six more, at DESCENDING and distinct radii, so the second ring is not a uniform fixture and the sort
  // order within it is visible. Six is also enough to keep `placed.length - next` at or above the
  // five-node threshold in both builds, so the divergence is the ring fill and not the tail case.
  [15, 14, 13, 12, 11, 10].forEach((radius, at) => {
    exactIds.push(`t${at}`);
    exactRadii[`t${at}`] = radius;
  });
  const exactSizes = {
    bodyRadius: id => exactRadii[id],
    circle: id => ({ x: 0, y: 0, r: exactRadii[id] }),
    box: id => ({
      x1: -exactRadii[id], y1: -1.5 * exactRadii[id], x2: exactRadii[id], y2: 0.5 * exactRadii[id],
    }),
  };
  /** Solves `hub.r + first.r + 2 * radialPadding` for a circumference of exactly 320. */
  const radialPadding = (320 / TWO_PI - 48) / 2;
  const placed = createComboConcentricLayout().concentricLayout(
    childrenOf(exactIds), exactSizes, { padding: 0, radialPadding, tightness: 10 },
  );
  const xy = Object.fromEntries(Object.entries(placed).map(
    ([id, item]) => [id, [round(item.x), round(item.y)]],
  ));

  // The tenth ring member `m9` is NOT in the first ring — it is the node the budget stopped at, and it opens
  // the second ring instead. That is visible as `m9` sitting further out than `m0..m8`, which are all at one
  // radius. Admit it and the whole arrangement changes: ten evenly spread members on ring one, and the six
  // tail nodes redistributed on ring two.
  assert.deepStrictEqual(xy, {
    hub: [0, 0],
    m0: [0, -50.9296],
    m1: [32.7369, -39.0143],
    m2: [50.1558, -8.8438],
    m3: [44.1063, 25.4648],
    m4: [17.4189, 47.8582],
    m5: [-17.4189, 47.8582],
    m6: [-44.1063, 25.4648],
    m7: [-50.1558, -8.8438],
    m8: [-32.7369, -39.0143],
    m9: [0, -84.3944],
    t0: [74.0394, -40.504],
    t1: [74.0394, 40.504],
    t2: [11.6172, 83.591],
    t3: [-55.9638, 63.1701],
    t4: [-84.2812, 4.3684],
    t5: [-65.9822, -52.619],
  }, 'the exactly-full ring holds NINE members, not ten: the tenth broke the budget at zero');

  // Stated as the ring structure too, so the reason for the snapshot is not lost in the numbers: nine
  // members share ring one's radius, and `m9` is on the outer ring with the tail.
  const distance = id => round(Math.hypot(placed[id].x, placed[id].y));
  const firstRing = ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'];
  firstRing.forEach(id => assert.strictEqual(distance(id), 50.9296, `${id} is on the first ring`));
  assert.strictEqual(distance('m9'), 84.3944, '`m9` was pushed out to the second ring');
  assert.strictEqual(distance('t0'), 84.3944, 'where it shares a radius with the tail');
}

/* ================================================================= comboLayouts */

/**
 * A combo layout harness over the pending fixture, with a recording layout engine.
 *
 * The engine records its arguments and answers from `o.vertices`, which is enough to pin the
 * dispatchers' contract: what graph they hand over, what options they force, and what they do with the
 * result. Running a real graph layout is the layout suites' job, not this one's.
 */
function layoutHarness(o = {}) {
  /*
   * Distinct on every axis: the combo is not square-centred (100, -40), the children have DIFFERENT
   * radii and off-origin bodies, and the two self-links point opposite ways -- `lself` from the combo
   * and `lselfBack` to it, so a filter that tests only one end is visible.
   */
  const model = makeModel(o.items ?? [
    {
      id: 'c1', type: 'node', x: 100, y: -40, r: 10,
      _combo: { nodeIds: ['n1', 'n2', 'hid'], linkIds: ['l12', 'lself', 'lselfBack'] },
    },
    { id: 'n1', type: 'node', parentId: 'c1', x: 90, y: 30, r: 6, bx: 3, by: -4, nearLabel: true },
    { id: 'n2', type: 'node', parentId: 'c1', x: 110, y: -70, r: 14, farLabel: true },
    { id: 'hid', type: 'node', parentId: 'c1', x: 100, y: 130, r: 10, hi: true },
    { id: 'l12', type: 'link', parentId: 'c1', id1: 'n1', id2: 'n2' },
    { id: 'lself', type: 'link', parentId: 'c1', id1: 'c1', id2: 'n1' },
    { id: 'lselfBack', type: 'link', parentId: 'c1', id1: 'n2', id2: 'c1' },
    { id: 'solo', type: 'node', x: 0, y: 7, r: 10 },
  ]);
  const pending = createComboPendingChanges(model, 'circle');
  const calls = [];
  const layoutEngine = {
    layout: (...args) => {
      calls.push(args);
      const onComplete = args[8];
      onComplete({ vertices: o.vertices ?? {}, updatedEdges: o.updatedEdges ?? ['EDGES'] });
    },
  };
  const layouts = createComboLayouts({
    pending,
    model,
    layoutEngine,
    concentric: createComboConcentricLayout(),
    validateLayoutOptions: options => ({ ...options, validated: true }),
    snapshot: o.snapshot ?? (() => ({ nodes: {}, links: {}, nodeWidgetsCache: {} })),
  });
  return { model, pending, layouts, calls };
}

// --- packableChildren -------------------------------------------------------------------------------
{
  const { layouts } = layoutHarness();
  const packable = layouts.packableChildren('c1', null);
  assert.deepStrictEqual(packable.map(c => c.id), ['n1', 'n2'],
    'hidden children are excluded: they occupy no space, and including them would inflate the combo');
  // Every field of the entry, at MEASUREMENT SCALE 1 and against a body offset from the origin:
  // `isFinite(bb.x1)` accepted any measurement at all, including one taken at scale 2.
  assert.deepStrictEqual(packable[0], {
    id: 'n1',
    x: 90,
    y: 30,
    // Body box (-3, -10)-(9, 2) unioned with the ATTACHED label (-3, 2)-(9, 14): so the measurement
    // is taken at DETAIL.WITH_LABELS, neither BODY (which would drop the label) nor EVERYTHING.
    bb: { x1: -3, y1: -10, x2: 9, y2: 14 },
    r: 12.750000000000002,
    actualRadius: 12.750000000000002,
    dx: 3,
    dy: 2.75,
  }, 'positions are the current ones; the box and circle are measured at detail mode 1; `dx`/`dy` are '
    + 'the measured circle CENTRE, non-zero because the body sits off the origin and the label pulls '
    + 'the enclosing circle down');
  assert.strictEqual(packable[0].r, packable[0].actualRadius,
    '`r` and `actualRadius` start equal -- the arrangers mutate `r` and compare against the original');
  assert.deepStrictEqual(packable[1], {
    id: 'n2', x: 110, y: -70, bb: { x1: -14, y1: -14, x2: 14, y2: 14 },
    r: 14, actualRadius: 14, dx: 0, dy: 0,
  }, 'and the second child is measured from its own radius, not the first one\'s');

  // Offsets are applied so the arrangement agrees with a resize batched alongside it.
  const offset = layouts.packableChildren('c1', { n1: { dx: 5, dy: -5 } });
  assert.deepStrictEqual([offset[0].x, offset[0].y], [95, 25],
    'a pending translation is added in, so packing uses where the node is ABOUT to be');
  assert.deepStrictEqual([offset[1].x, offset[1].y], [110, -70], 'and a node with no offset is unmoved');
}
{
  // Degenerate: an empty combo packs nothing.
  const { layouts } = layoutHarness({
    items: [{ id: 'c', type: 'node', x: 0, y: 0, _combo: { nodeIds: [], linkIds: [] } }],
  });
  assert.deepStrictEqual(layouts.packableChildren('c', null), []);
}

// --- layoutConcentric / layoutGrid ------------------------------------------------------------------
{
  const { layouts } = layoutHarness();
  const placed = layouts.layoutConcentric('c1', { tightness: 5 });
  assert.deepStrictEqual(Object.keys(placed).sort(), ['n1', 'n2'],
    'the hidden child is excluded here too, so it cannot take up a ring slot');
  assert.ok(Object.values(placed).every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
  assert.strictEqual(placed.n1.x, 0, 'two children stack vertically, as the concentric layout does');
  assert.ok(placed.n1.y !== placed.n2.y);

  // A single member: centred, which is the combo-level view of the same degenerate case.
  const single = layoutHarness({
    items: [
      { id: 'c', type: 'node', x: 0, y: 0, r: 10, _combo: { nodeIds: ['only'], linkIds: [] } },
      { id: 'only', type: 'node', parentId: 'c', x: 40, y: 40, r: 10 },
    ],
  });
  const one = single.layouts.layoutConcentric('c');
  assert.deepStrictEqual([one.only.x, one.only.y], [0, 0],
    'positions come back in the LAYOUT\'s own space, centred on the origin, which is why '
    + 'applyChildPositions has to translate them by the combo origin');
  assert.doesNotThrow(() => single.layouts.layoutConcentric('c', undefined),
    'omitting options is allowed: tightness is optional throughout');
}
{
  /*
   * Tightness only bites once there is a ring to place, so with two children it was unobservable and
   * three mutants to the option's name and forwarding survived. Six children of differing sizes make
   * a hub plus a ring.
   */
  const kids = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'];
  const { layouts } = layoutHarness({
    items: [
      { id: 'c', type: 'node', x: 0, y: 0, r: 10, _combo: { nodeIds: kids, linkIds: [] } },
      ...kids.map((id, i) => ({
        id, type: 'node', parentId: 'c', x: i * 7, y: -i * 3, r: 6 + i * 4,
      })),
    ],
  });
  const ring = placed => Math.max(...kids.map(id => Math.hypot(placed[id].x, placed[id].y)));

  const loose = layouts.layoutConcentric('c', { tightness: 0 });
  const tight = layouts.layoutConcentric('c', { tightness: 10 });
  const unset = layouts.layoutConcentric('c', {});
  assert.strictEqual(ring(loose).toFixed(2), '144.03',
    'pinned: tightness 0 puts the outermost member 144.03 from the hub');
  assert.strictEqual(ring(tight).toFixed(2), '50.74', 'and tightness 10 pulls it in to 50.74');
  assert.strictEqual(ring(unset).toFixed(2), '61.72',
    'an unset tightness is neither of those -- so `{ tightness }` really is forwarded as the option '
    + 'the concentric layout reads, under that name');
  assert.deepStrictEqual(layouts.layoutConcentric('c', { padding: 0 }), unset,
    'and an option called `padding` is not read as tightness');
}
{
  const { layouts } = layoutHarness();
  const grid = layouts.layoutGrid('c1', { tightness: 5 });
  assert.deepStrictEqual(Object.keys(grid).sort(), ['n1', 'n2'], 'keyed by child id');
  assert.ok(Object.values(grid).every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
  assert.notStrictEqual(grid.n1.x, grid.n2.x,
    'a grid separates two children horizontally, unlike the concentric pair');
}
{
  /*
   * Six children of differing sizes, which is the smallest fixture in which the two options this
   * dispatcher forwards can be SEEN. With two uniform children every grid shape and every tightness
   * produced the same two cells, so `arrange`'s argument slots were untested.
   */
  const kids = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'];
  const { layouts } = layoutHarness({
    items: [
      { id: 'c', type: 'node', x: 0, y: 0, r: 10, _combo: { nodeIds: kids, linkIds: [] } },
      ...kids.map((id, i) => ({
        id, type: 'node', parentId: 'c', x: i * 7, y: -i * 3, r: 6 + i * 4,
      })),
    ],
  });
  const spread = placed => Math.max(...kids.map(id => Math.abs(placed[id].x)))
    + Math.max(...kids.map(id => Math.abs(placed[id].y)));

  const loose = layouts.layoutGrid('c', { tightness: 0 });
  const tight = layouts.layoutGrid('c', { tightness: 10 });
  const unset = layouts.layoutGrid('c', {});
  assert.ok(spread(loose) > spread(tight) * 2,
    'tightness reaches the arranger\'s FIFTH argument: 0 spreads the cells far wider than 10');
  assert.ok(spread(unset) < spread(loose) && spread(unset) > spread(tight),
    'and an unset tightness lands mid-scale, not at either end -- so the slot is not being skipped');

  // `gridShape` reaches the SECOND argument. In the third (aspectRatio) slot it would be ignored as a
  // shape and the layout would stay 3x2; here it becomes 2x3.
  const threeRows = layouts.layoutGrid('c', { gridShape: { rows: 3 }, tightness: 5 });
  const auto = layouts.layoutGrid('c', { tightness: 5 });
  assert.strictEqual(new Set(kids.map(id => auto[id].y)).size, 2,
    'the automatic shape is two rows of three');
  assert.strictEqual(new Set(kids.map(id => threeRows[id].y)).size, 3,
    'and an explicit three-row shape is three rows of two');
  assert.strictEqual(new Set(kids.map(id => threeRows[id].x)).size, 2);
  assert.notDeepStrictEqual(threeRows.k3, auto.k3, 'so the option is honoured, not swallowed');

  // The key is `gridShape`, and nothing else: a differently named option must not act as one.
  assert.deepStrictEqual(layouts.layoutGrid('c', { shape: { rows: 3 }, tightness: 5 }), auto,
    'an option called `shape` is not a grid shape');
}

// --- createGraphLayoutRunner ------------------------------------------------------------------------
{
  const { layouts, calls } = layoutHarness({
    vertices: { n1: { id: 'n1', x: 1, y: 2 }, n2: { id: 'n2', x: 3, y: 4 }, hid: { id: 'hid', x: 9, y: 9 } },
  });
  const run = layouts.createGraphLayoutRunner('lens');
  // `consistent: false` is passed IN deliberately: the forcing has to beat a caller who disagrees,
  // which a spread in the other order would not.
  const placed = run('c1', { tightness: 4, consistent: false });

  assert.strictEqual(calls.length, 1, 'one layout call, and only one');
  const [name, children, widgets, links, metrics, options, comboMode, aggregate, cb, synchronous]
    = calls[0];
  assert.strictEqual(calls[0].length, 10, 'with all ten arguments');
  assert.strictEqual(name, 'lens', 'the layout name is bound by the factory, once');
  assert.deepStrictEqual(Object.keys(children).sort(), ['hid', 'n1', 'n2'],
    'ALL members go to the graph layout, hidden ones included -- unlike packableChildren');
  // Asserted through the VALUES, not just the keys: both maps are keyed by child id, so a
  // children/widgets swap passed a key-only check.
  assert.deepStrictEqual([children.n1.x, children.n1.y], [90, 30], 'the children are the ITEMS');
  assert.strictEqual(children.n1.parentId, 'c1');
  assert.deepStrictEqual(widgets.n1, widget(6, 3, -4, [nearLabel]),
    'and the widgets are the MEASURABLE widgets, in the slot after them');
  assert.deepStrictEqual(widgets.n2, widget(14, 0, 0, [disjointLabel]));
  assert.strictEqual(typeof metrics.box, 'function',
    'metrics are built over those two, in that order');
  assert.deepStrictEqual(metrics.box('n1', 1), { x1: -3, y1: -10, x2: 9, y2: 14 },
    'and measure the widget, which is what proves the argument order into createNodeMetrics');
  assert.deepStrictEqual(Object.keys(links), ['l12'],
    'a link between the combo and its own child is containment, not an edge to satisfy, so BOTH '
    + '`lself` (combo first) and `lselfBack` (combo second) are filtered out');
  assert.strictEqual(options.consistent, true,
    'consistency is FORCED even against an explicit `consistent: false` from the caller, so laying '
    + 'the same combo out twice gives the same answer');
  assert.strictEqual(options.tightness, 4, "and the caller's other options are carried through");
  assert.strictEqual(options.validated, true, 'via the validator');
  assert.deepStrictEqual([comboMode, aggregate], ['all', 'underlying']);
  assert.strictEqual(typeof cb, 'function');
  assert.strictEqual(synchronous, true,
    'the run is SYNCHRONOUS -- the result is captured from the callback and read immediately, which is '
    + 'only safe because of this flag');

  assert.deepStrictEqual(Object.keys(placed).sort(), ['n1', 'n2'],
    'but the RESULT covers only the visible children, since it is built from packableChildren');
  assert.deepStrictEqual([placed.n1.x, placed.n1.y], [1, 2], 'positions come from the layout');
  assert.deepStrictEqual([placed.n2.x, placed.n2.y], [3, 4]);
}

// --- layoutTopLevel ---------------------------------------------------------------------------------
{
  // Distinct on both axes and in both directions: the combo moves +100 in x and +140 in y, and the
  // lone node moves +10 in x and +3 in y. Equal deltas, or a combo at x === y, hid an axis swap.
  const vertices = { c1: { id: 'c1', x: 200, y: 100 }, solo: { id: 'solo', x: 10, y: 10 } };
  const nodes = { c1: { id: 'c1', x: 100, y: -40 }, solo: { id: 'solo', x: 0, y: 7 } };
  const links = { e1: { id: 'e1', id1: 'c1', id2: 'solo' } };
  const nodeWidgetsCache = { c1: widget(20), solo: widget(5) };
  const { layouts, pending, calls } = layoutHarness({
    vertices,
    snapshot: () => ({ nodes, links, nodeWidgetsCache }),
  });

  const seen = [];
  const options = { fit: false };
  layouts.layoutTopLevel('sequential', options,
    edges => seen.push(['edges', edges]),
    verts => seen.push(['vertices', Object.keys(verts)]),
    bounds => seen.push(['bounds', bounds]));

  // The whole recorded call, in order, rather than the two arguments that happened to be interesting.
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0][0], 'sequential', 'the caller\'s layout name, not a hardcoded one');
  assert.strictEqual(calls[0][1], nodes, 'the snapshot\'s nodes');
  assert.strictEqual(calls[0][2], nodeWidgetsCache, 'then its widget cache');
  assert.strictEqual(calls[0][3], links, 'then its links -- three distinct objects, in that order');
  assert.strictEqual(typeof calls[0][4].box, 'function', 'then metrics built over widgets, nodes');
  assert.deepStrictEqual(calls[0][4].box('c1', 1), { x1: -20, y1: -20, x2: 20, y2: 20 },
    'which measure the WIDGETS: the snapshot nodes carry no body, so a swapped pair would not');
  assert.strictEqual(calls[0][5], options, 'the options are forwarded unchanged and unwrapped');
  assert.strictEqual(calls[0][6], 'toplevel', 'the graph is the top level only');
  assert.strictEqual(calls[0][7], 'toplevel');
  assert.strictEqual(typeof calls[0][8], 'function');
  assert.strictEqual(calls[0].length, 9,
    'and NINE arguments: unlike the per-combo runner, the top level passes no synchronous flag');

  // The RECONSTRUCTED callback: it fires, and it fires BEFORE the positions are applied.
  assert.deepStrictEqual(seen[0], ['vertices', ['c1', 'solo']],
    'onVerticesReady is called with the vertices -- the artifact had a discarded type-guard fragment '
    + 'here, and the parameter was otherwise never referenced');
  assert.deepStrictEqual(seen[1], ['edges', ['EDGES']], 'then the edge routing');
  assert.strictEqual(seen[2][0], 'bounds');
  assert.deepStrictEqual(seen[2][1], { x1: 5, y1: 5, x2: 220, y2: 120 },
    'and finally the bounds of the LAID OUT vertices, each grown by its own widget: the combo at '
    + '(200, 100) with r 20 and the node at (10, 10) with r 5');
  assert.strictEqual(seen.length, 3, 'three callbacks, once each, in that order');

  // Positions are applied by TRANSLATION, so a combo carries its children.
  assert.deepStrictEqual([pending.propertyOf('c1', 'x'), pending.propertyOf('c1', 'y')], [200, 100]);
  assert.deepStrictEqual([pending.propertyOf('n1', 'x'), pending.propertyOf('n1', 'y')], [190, 170],
    'the combo moved +100 in x and +140 in y, and its child moved by the same deltas -- assignment '
    + 'would have left it behind, and a swapped axis would put it at (230, 130)');
  assert.deepStrictEqual([pending.propertyOf('n2', 'x'), pending.propertyOf('n2', 'y')], [210, 70]);
  assert.deepStrictEqual([pending.propertyOf('solo', 'x'), pending.propertyOf('solo', 'y')], [10, 10],
    'a node in no combo simply moves');
}
{
  // Degenerate: an empty layout has no bounds, so a uniform box stands in and downstream arithmetic
  // stays finite.
  const { layouts } = layoutHarness({
    vertices: {},
    snapshot: () => ({ nodes: {}, links: {}, nodeWidgetsCache: {} }),
  });
  let bounds;
  layouts.layoutTopLevel('organic', {}, () => {}, () => {}, b => { bounds = b; });
  assert.ok(bounds, 'a box, rather than the null that boundsOfNodes returns for an empty set');
  /**
   * DEFECT (pinned, not fixed). The comment at this fallback says a degenerate box "keeps downstream
   * arithmetic finite", but `createUniformBox()` defaults its extent to -Infinity, so the fallback is
   * the INVERTED INFINITE box {x1: Infinity, x2: -Infinity}. It is the right identity value for a
   * union, and nothing here is finite. Asserted as found: a caller doing arithmetic on it gets NaN.
   */
  assert.deepStrictEqual(bounds, { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity });
  assert.strictEqual(bounds.x2 - bounds.x1, -Infinity,
    'so a width computed from it is -Infinity, not the zero the comment implies');
}

/* ================================================================= comboLayoutAdapter */

/**
 * PARTIAL COVERAGE, deliberately.
 *
 * `createComboLayoutAdapter` is pure wiring: it builds a real layout dispatcher over the null event bus
 * and null handler registry, and its one exported function forwards into `extractStructure` and
 * `dispatcher.layout`. Driving it end to end means standing up a full graph-analysis and layout-engine
 * harness -- structure extraction, per-layout option validation, the engine's own callbacks -- which is
 * the layout suites' territory and would pin their behaviour here by accident.
 *
 * So what is pinned is what belongs to this module: that construction is side-effect free and does not
 * depend on a chart, that the shape is right, and that the shape is the same whatever combo shape is
 * given -- the argument is data forwarded to structure extraction, not a branch.
 */
{
  const adapter = createComboLayoutAdapter('circle');
  assert.deepStrictEqual(Object.keys(adapter), ['layout'],
    'one entry point, and nothing else exposed -- the dispatcher is deliberately private');
  assert.strictEqual(typeof adapter.layout, 'function');
  assert.strictEqual(adapter.layout.length, 10,
    'ten parameters: name, nodes, widgets, links, sizes, options, comboMode, aggregateLinks, '
    + 'onComplete, engineOptions -- the same order comboLayouts calls layoutEngine.layout with, which '
    + 'is what makes the adapter substitutable for it');

  const rectangular = createComboLayoutAdapter('rectangle');
  assert.deepStrictEqual(Object.keys(rectangular), ['layout'],
    'the shape is forwarded to structure extraction, not branched on here');
  assert.notStrictEqual(rectangular.layout, adapter.layout,
    'and each adapter owns its own dispatcher, so two combo shapes cannot share layout state');

  assert.doesNotThrow(() => createComboLayoutAdapter(undefined),
    'construction is side-effect free and needs no chart, which is why it can be built eagerly');
}

// --- driven end to end through the `radial` layout, which is cheap and terminates -----------------
/*
 * The note above was too pessimistic. `radial` is a repo-implemented layout that needs only four
 * metrics functions, so the adapter CAN be driven for real, and that is the only way to pin what the
 * module actually decides: which argument goes in which slot on the way into `extractStructure` and
 * on into `dispatcher.layout`.
 *
 * Every observable below comes off the ONE completion call, recorded whole with all its arguments:
 *   - the vertex SET is decided by `comboMode` (a combo child that is not a link endpoint appears
 *     only under a non-toplevel mode);
 *   - each vertex's `lc` is decided by `links` and by `aggregateLinks` (an `_isAggregate` link counts
 *     only under 'toplevel');
 *   - each vertex's `fixed` is decided by `options.fixed || []`;
 *   - each vertex's `r` is decided by `sizes`, distinct per id so a mixed-up slot cannot hide;
 *   - the options object handed back is the CALLER'S, mutated by the dispatcher.
 */
{
  /** Distinct, non-equal radii: a swapped id or a shared default would be invisible otherwise. */
  const radii = { P: 31, a: 7, b: 13, c: 19, d: 23 };
  const sizes = {
    box: () => ({ x: -12, y: -8, x2: 12, y2: 8 }),
    legacyRadius: id => radii[id],
    circle: () => ({ x: 0, y: 0, r: 12 }),
    bodyRadius: id => radii[id],
  };

  // Three levels deep, so nothing here can pass by treating the hierarchy as one step:
  // P (combo) > a, b, d, and c outside every combo. `d` is a member with no links at all.
  const nodes = {
    P: { id: 'P', type: 'node', x: 0, y: 0, _combo: { open: true } },
    a: { id: 'a', type: 'node', x: -40, y: 15, parentId: 'P' },
    b: { id: 'b', type: 'node', x: 60, y: -25, parentId: 'P' },
    c: { id: 'c', type: 'node', x: 5, y: 90 },
    d: { id: 'd', type: 'node', x: 33, y: -77, parentId: 'P' },
  };
  const links = {
    L1: { id: 'L1', type: 'link', id1: 'a', id2: 'c' },
    L2: { id: 'L2', type: 'link', id1: 'a', id2: 'c' },
    L3: { id: 'L3', type: 'link', id1: 'b', id2: 'c' },
    L4: { id: 'L4', type: 'link', id1: 'P', id2: 'c', _isAggregate: true },
  };

  /** Runs the adapter and returns the recorded completion calls, in order, with every argument. */
  const drive = (shape, options, comboMode, aggregateLinks, engineOptions) => {
    const calls = [];
    createComboLayoutAdapter(shape).layout(
      'radial', nodes, 'WIDGETS-UNUSED', links, sizes, options, comboMode, aggregateLinks,
      (...args) => calls.push(args), engineOptions,
    );
    return calls;
  };
  const summarise = vertices => Object.fromEntries(Object.entries(vertices)
    .map(([id, v]) => [id, { fixed: v.fixed, lc: v.lc, r: v.r }]));

  // --- toplevel: `d` is excluded, because it is a combo child nothing links to -------------------
  {
    const options = { fixed: ['a', 'c'] };
    const calls = drive('circle', options, 'toplevel', 'underlying', 'ENGINE-OPTS');
    assert.strictEqual(calls.length, 1, 'the completion callback is invoked exactly once');
    assert.strictEqual(calls[0].length, 2,
      'and with two arguments: the result, then the options -- the odd order the dispatcher uses');
    const [result, passedOptions] = calls[0];
    assert.deepStrictEqual(summarise(result.vertices), {
      // a and c are fixed; b is not. lc counts AGGREGATED edges: a-c is one edge despite L1 and L2.
      a: { fixed: true, lc: 1, r: 7 },
      c: { fixed: true, lc: 2, r: 19 },
      b: { fixed: false, lc: 1, r: 13 },
      P: { fixed: false, lc: 0, r: 31 },
    }, 'no `d`: under toplevel a combo child only appears if a link drags it in as an endpoint');
    assert.ok(!('d' in result.vertices));
    assert.strictEqual(passedOptions, options,
      'the caller\'s own options object is forwarded, not a copy -- the dispatcher mutates it');
    assert.deepStrictEqual(passedOptions, {},
      'and `fixed` was DELETED: radial does not honour it, yet the structure above still shows a '
      + 'and c fixed, because the adapter read options.fixed BEFORE the dispatcher stripped it');
  }

  // --- all: `d` joins, unlinked, so the combo mode is genuinely forwarded ------------------------
  {
    const calls = drive('rectangle', { fixed: ['a', 'c'] }, 'all', 'underlying');
    assert.deepStrictEqual(summarise(calls[0][0].vertices), {
      a: { fixed: true, lc: 1, r: 7 },
      c: { fixed: true, lc: 2, r: 19 },
      b: { fixed: false, lc: 1, r: 13 },
      P: { fixed: false, lc: 0, r: 31 },
      d: { fixed: false, lc: 0, r: 23 },
    }, 'every member participates individually, including the one with no links');
  }

  // --- aggregateLinks decides whether the aggregate link P-c counts ------------------------------
  {
    const underlying = summarise(drive('circle', {}, 'all', 'underlying')[0][0].vertices);
    const toplevel = summarise(drive('circle', {}, 'all', 'toplevel')[0][0].vertices);
    assert.strictEqual(underlying.P.lc, 0, 'the aggregate link is skipped');
    assert.strictEqual(underlying.c.lc, 2);
    assert.strictEqual(toplevel.P.lc, 1, 'and counted, so the slot is not interchangeable');
    assert.strictEqual(toplevel.c.lc, 3);
  }

  // --- missing `fixed` becomes an empty list rather than reaching the builder as undefined -------
  {
    const calls = drive('circle', {}, 'all', 'underlying');
    Object.values(calls[0][0].vertices).forEach((v) => {
      assert.strictEqual(v.fixed, false, 'no options.fixed means nothing is pinned');
    });
    assert.doesNotThrow(() => drive('circle', {}, 'all', 'underlying'),
      'and the `|| []` is what stops the fixed loop dereferencing undefined');
  }

  // --- the graph analysis is forwarded as the layout's `getModel`, not just to extraction --------
  /*
   * `radial` never asks for the model, so it cannot see whether the third argument to
   * `dispatcher.layout` is the real analysis. `hierarchy` with a nominated root does: levels are
   * assigned by `model.distances(root)`. Driving it is the only way to pin that slot.
   */
  {
    const calls = [];
    createComboLayoutAdapter('circle').layout(
      'hierarchy', nodes, null, links, sizes, { top: ['c'], tidy: true }, 'all', 'underlying',
      (...args) => calls.push(args), undefined,
    );
    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(Object.keys(calls[0][0].vertices).sort(), ['P', 'a', 'b', 'c', 'd'],
      'a rooted hierarchy completes, which it can only do if `getModel` returns a live analysis '
      + 'able to answer distances(\'c\')');
    assert.deepStrictEqual(
      Object.fromEntries(Object.entries(calls[0][0].vertices).map(([id, v]) => [id, v.r])),
      { P: 31, a: 7, b: 13, c: 19, d: 23 }, 'radii still come from `sizes`');
  }

  // --- the name is forwarded, and validated by the dispatcher rather than here -------------------
  {
    assert.throws(() => drive('circle', {}, 'all', 'underlying') && createComboLayoutAdapter('circle')
      .layout('not-a-layout', nodes, null, links, sizes, {}, 'all', 'underlying', () => {}, undefined),
      /The layout name is not valid\./,
      'the name reaches the dispatcher unaltered');
  }

  /*
   * `openComboShape` is DEAD. `createComboLayoutAdapter`'s only use of `comboShape` is to put it on
   * the options object handed to `extractStructure`, and the built graph builder destructures exactly
   * `{ fixed, overrides, arrowSize }` from that object -- `openComboShape` is read nowhere in src/.
   * So the two shapes above cannot differ in outcome, and the assertion is that they do not.
   */
  assert.deepStrictEqual(
    summarise(drive('circle', {}, 'all', 'underlying')[0][0].vertices),
    summarise(drive('rectangle', {}, 'all', 'underlying')[0][0].vertices),
    'DEAD OPTION: openComboShape is written by this module and read by nothing',
  );
}

/* ================================================================= comboPacking */

// --- the shared constants: every field pinned, not just the ones that look interesting -----------
{
  assert.strictEqual(COMBO_ID_PREFIX, '_combo_');
  assert.strictEqual(COMBO_LINK_ID_PREFIX, '_combolink_');
  // The two prefixes must not be prefixes of each other in the direction routing tests, and the
  // combo-link prefix must be the longer one, or `startsWith(COMBO_ID_PREFIX)` would match both.
  assert.ok(!COMBO_LINK_ID_PREFIX.startsWith(COMBO_ID_PREFIX),
    'a combo-link id is not mistakable for a combo id');
  assert.ok(COMBO_ID_PREFIX.startsWith('_') && COMBO_LINK_ID_PREFIX.startsWith('_'),
    'both are underscore-marked as synthetic');

  assert.strictEqual(TWO_PI, 2 * Math.PI);
  assert.strictEqual(HALF_PI, Math.PI / 2);
  assert.strictEqual(TWO_PI / HALF_PI, 4, 'a full turn is exactly four quarter turns');
  assert.ok(TWO_PI > 6.283 && TWO_PI < 6.284, 'and TWO_PI is a full turn, not a half or a double');
  assert.ok(HALF_PI > 1.5707 && HALF_PI < 1.5708);
}

// --- paddingMultiplier: the mean, the ratio, and the 0.35 damping ---------------------------------
{
  const base = STYLE.baseRadius;

  // Default-sized nodes: ratio 1, correction vanishes. Exactly 1, not approximately.
  assert.strictEqual(paddingMultiplier([base]), 1,
    'a single default-sized node needs no correction at all');
  assert.strictEqual(paddingMultiplier([base, base, base, base]), 1,
    'and neither does any number of them -- the mean of equal radii is the radius');

  // Doubling the size does NOT double the padding: it moves 35% of the way there.
  assert.strictEqual(paddingMultiplier([2 * base]), 1 + 0.35,
    'a node of twice the default radius gets 1.35, not 2 -- the 0.35 damping is the point');
  assert.strictEqual(paddingMultiplier([3 * base]), 1 + 0.7,
    'and three times gives 1.7, so the correction is linear in the ratio');

  // Halving it pulls the multiplier BELOW 1: the sign of (ratio - 1) matters, not just its size.
  assert.strictEqual(paddingMultiplier([base / 2]), 1 - 0.175,
    'small nodes get tighter padding, so the -1 is a subtraction and not an addition');
  assert.ok(paddingMultiplier([base / 2]) < 1 && paddingMultiplier([2 * base]) > 1,
    'the multiplier straddles 1, which no sign-flipped variant does');

  // Mixed radii: it is the MEAN that is compared, so an asymmetric spread is the discriminator.
  // radii 5, 15, 40 -> total 60, mean 20; base is 27, so the ratio is 20/27 and the result < 1.
  const mixed = [5, 15, 40];
  const mean = (5 + 15 + 40) / 3;
  assert.strictEqual(mean, 20);
  assert.strictEqual(base, 27, 'the pinned figure below depends on the default node radius');
  assert.strictEqual(paddingMultiplier(mixed), 1 + 0.35 * (20 / 27 - 1));
  assert.strictEqual(paddingMultiplier(mixed).toFixed(6), '0.909259',
    'pinned numerically against baseRadius 27, so a changed divisor or a dropped term shows');
  // The mean, not the first, the last, the max or the sum: each of those gives a different number.
  assert.notStrictEqual(paddingMultiplier(mixed), paddingMultiplier([5]));
  assert.notStrictEqual(paddingMultiplier(mixed), paddingMultiplier([40]));
  assert.notStrictEqual(paddingMultiplier(mixed), paddingMultiplier([60]));
  // Order-independence: summing over the wrong bound, or skipping index 0, would break this.
  assert.strictEqual(paddingMultiplier([40, 5, 15]), paddingMultiplier(mixed),
    'the loop visits every radius exactly once, so order cannot matter');
  assert.strictEqual(paddingMultiplier([15, 40, 5]), paddingMultiplier(mixed));

  // An accumulator starting anywhere but 0 shows up as soon as a radius is 0.
  assert.strictEqual(paddingMultiplier([0, 0]), 1 - 0.35,
    'all-zero radii give mean 0, hence 1 - 0.35, so the total starts at exactly 0');

  // Degenerate: no radii at all. mean is NaN and the result is NaN -- pinned, not fixed.
  // DEFECT (preserved): there is no guard for an empty list, so packing an empty combo would
  // produce NaN padding rather than falling back to 1.
  assert.ok(Number.isNaN(paddingMultiplier([])),
    'DEFECT preserved: 0/0 propagates, the function does not defend against an empty combo');
}

console.log('suite-combos: all assertions passed');
