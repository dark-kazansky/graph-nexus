/**
 * Persisted suite for `buildLabelWidgets` (`src/labelWidgets.js`, artifact `EI` at 22864) and, through
 * it, the two revised grouping predicates in `src/labelMetrics.js`.
 *
 * ### Why this is its own file rather than folded into `regression.mjs`
 * The protocol is to mutation-test a module and then extract the **load-bearing** assertions into
 * `regression.mjs`. Here that extraction would be a verbatim copy: every check below was written to
 * kill a specific mutant, and 84 of the 89 mutants tried are killed by exactly one of them. Copying it
 * across would add a second place for the same code to drift.
 *
 * The other reason is `labelMetrics.js`. Porting `EI` showed that two of its five reconstructed
 * predicates were wrong -- two labels with `vertical: 'next'` were drawn at identical coordinates, and
 * the whole stacking path was unreachable. Those predicates have no direct tests of their own; this
 * file is what pins the corrected behaviour, and keeping it whole keeps that connection visible.
 *
 * The five surviving mutants are all proved equivalent in the module's header comment, and are
 * deliberately not tested.
 *
 * Run: node label-layout.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { buildLabelWidgets } from '../src/items/labelWidgets.js';
import { createLabel } from '../src/core/labelObject.js';
import { STYLE } from '../src/core/constants.js';
import {
  chainsHorizontally, continuesPreviousLine, groupHeight, groupWidth, measureLabelBounds,
  resolveLabelGroup, toLabelLineGroup, unitHeight,
} from '../src/items/labelMetrics.js';
import { groupConsecutive } from '../src/chart/coreUtils.js';

globalThis.document = {
  body: { appendChild() {}, removeChild() {} },
  createElement() {
    return {
      style: {}, appendChild() {}, removeChild() {},
      set innerHTML(_v) {}, offsetHeight: 10, parentNode: null, parentElement: null,
    };
  },
};

const ctx = { font: '', measureText: text => ({ width: String(text).length * 6 }) };
const unicode = {
  unicodeAwareLength: t => [...String(t)].length,
  unicodeAwareTruncate: (t, n) => [...String(t)].slice(0, n).join(''),
  unicodeAwareCharacters: t => [...String(t)],
};
const OPTIONS = { fontFamily: 'Arial', iconFontFamily: 'Icons', legacyShapeNodeBehaviour: false };

const SHAPE = {
  halfWidth: 40, halfHeight: 20, isRect: true, isOpenCombo: false,
  hasBody: true, hasContent: false, bw: 0,
};

/** Builds a chain of label objects, each knowing the one before it. */
function labelsFor(styles, { item = { id: 'n1' }, inside = false } = {}) {
  let previous;
  return styles.map((style) => {
    const label = createLabel(item, style, inside, false, ctx, OPTIONS, unicode, previous);
    previous = label;
    return label;
  });
}

const build = (styles, o = {}) => {
  const item = o.item ?? { id: 'n1', t: 'x' };
  return buildLabelWidgets(
    item, labelsFor(styles, { item, inside: o.inside }),
    { ...SHAPE, ...(o.shape ?? {}) }, o.options ?? OPTIONS, o.glyphBounds,
  );
};

const LINE_GAP = 3;
// Imported rather than written as a literal because one fixture below sits EXACTLY on it, and a fixture
// that has to be an exact tie has to be built from the same number the module compares against. Pinned
// as a value too, since the tie is only exact in floating point for this one.
const STYLE_EPSILON = STYLE.epsilon;
assert.strictEqual(STYLE_EPSILON, 1e-7);
const GLYPH_OVERLAP = 4;
const TEXT_PAD = 0.08;
const CENTRED = { vertical: 'middle', horizontal: 'centre' };

// --- one label: a single rectangle with the plain label id ---------------------------------------
{
  const { labelWidgetDefs, labelExtents } = build([{ t: 'abcd', position: CENTRED }]);
  assert.strictEqual(labelWidgetDefs.length, 1);
  const def = labelWidgetDefs[0];
  assert.strictEqual(def.id, 'n1\u2704t', 'the plain label id, no index');
  assert.strictEqual(def.type, 'rectangle');
  assert.ok(def.x2 > def.x1 && def.y2 > def.y1, 'a real box');
  assert.ok(Array.isArray(def.content), 'carrying its text runs');
  assert.strictEqual(def.disjoint, false, 'and its disjoint flag, re-attached after the descriptor');
  assert.deepStrictEqual(
    labelExtents,
    { x1: def.x1, y1: def.y1, x2: def.x2, y2: def.y2 },
    'the extents are the union, which for one label is that label',
  );
}

// --- two labels: INDEXED ids, so adding one renames the first ------------------------------------
{
  const two = build([
    { t: 'aa', position: CENTRED },
    { t: 'bb', position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  assert.strictEqual(two.labelWidgetDefs.length, 2);
  assert.strictEqual(two.labelWidgetDefs[0].id, 'n1\u2704t-0', 'indexed once there are two');
  assert.strictEqual(two.labelWidgetDefs[1].id, 'n1\u2704t-1');
}

// --- a 'next' VERTICAL stacks below, and the extents cover both ----------------------------------
{
  // This is the case that exposed the mis-reconstructed grouping predicate: under the old
  // `belongsToSameSide` the two labels came back at identical coordinates. See labelMetrics.js.
  const { labelWidgetDefs, labelExtents } = build([
    { t: 'aa', position: CENTRED },
    { t: 'bb', position: { vertical: 'next', horizontal: 'centre' } },
  ]);
  const [first, second] = labelWidgetDefs;
  assert.notStrictEqual(second.y1, first.y1, 'the two labels are not on top of each other');
  assert.ok(second.y1 >= first.y2 - 1e-9, "a 'next' label starts at or below the previous one");
  assert.ok(second.y1 - first.y2 < 1, 'and abuts it, within a pixel');
  assert.strictEqual(labelExtents.y1, Math.min(first.y1, second.y1));
  assert.strictEqual(labelExtents.y2, Math.max(first.y2, second.y2));
  assert.strictEqual(labelExtents.x1, Math.min(first.x1, second.x1));
  assert.strictEqual(labelExtents.x2, Math.max(first.x2, second.x2));
}

// --- 'next' on the HORIZONTAL sits to the right --------------------------------------------------
{
  const { labelWidgetDefs } = build([
    { t: 'aa', position: { vertical: 'middle', horizontal: 'left' } },
    { t: 'bb', position: { vertical: 'inherit', horizontal: 'next' } },
  ]);
  const [first, second] = labelWidgetDefs;
  assert.ok(second.x1 >= first.x2 - 1e-9, "a 'next' horizontal starts at the previous label's right");
  assert.ok(Math.abs(((first.y1 + first.y2) / 2) - ((second.y1 + second.y2) / 2)) < 1e-9,
    'and stays on the same line');
}

// --- the whole row is shifted by the width of the labels AFTER the first -------------------------
{
  // Compared against the SAME anchor with the trailing label removed. Comparing different anchors to
  // each other measures where each anchor sits, not the shift.
  const alone = horizontal => build([
    { t: 'aa', position: { vertical: 'middle', horizontal } },
  ]).labelWidgetDefs;
  const paired = horizontal => build([
    { t: 'aa', position: { vertical: 'middle', horizontal } },
    { t: 'bbbb', position: { vertical: 'inherit', horizontal: 'next' } },
  ]).labelWidgetDefs;
  const shiftFor = (horizontal) => {
    const two = paired(horizontal);
    return { shift: two[0].x1 - alone(horizontal)[0].x1, trailing: two[1].x2 - two[1].x1 };
  };

  const centre = shiftFor('centre');
  assert.ok(Math.abs(centre.shift - -centre.trailing / 2) < 1e-9,
    "'centre' shifts the row left by HALF the trailing width, keeping it centred");
  const right = shiftFor('right');
  assert.ok(Math.abs(right.shift - -right.trailing) < 1e-9,
    "'right' shifts it by ALL of it, keeping its right edge pinned");
  // 'outside-left' shifts like 'right': a label outside the left edge grows AWAY from the node, which
  // is the same direction a right-anchored row grows.
  const outsideLeft = shiftFor('outside-left');
  assert.ok(Math.abs(outsideLeft.shift - -outsideLeft.trailing) < 1e-9,
    "'outside-left' shifts like 'right', not like 'left'");
  // The anchors that grow rightwards are not shifted at all.
  assert.strictEqual(shiftFor('left').shift, 0, "'left' is not shifted");
  assert.strictEqual(shiftFor('outside-right').shift, 0, "nor is 'outside-right'");
}

// --- labels in a row sit side by side, in order ---------------------------------------------------
{
  const row = build([
    { t: 'aa', position: { vertical: 'middle', horizontal: 'left' } },
    { t: 'bb', position: { vertical: 'inherit', horizontal: 'next' } },
    { t: 'cc', position: { vertical: 'inherit', horizontal: 'next' } },
  ]).labelWidgetDefs;
  assert.strictEqual(row.length, 3);
  assert.ok(row[1].x1 >= row[0].x2 - 1e-9, 'the second clears the first');
  assert.ok(row[2].x1 >= row[1].x2 - 1e-9, 'and the third clears the second');
  const mid = d => (d.y1 + d.y2) / 2;
  assert.ok(Math.abs(mid(row[0]) - mid(row[1])) < 1e-9, 'all on one line');
  assert.ok(Math.abs(mid(row[1]) - mid(row[2])) < 1e-9);
}

// --- a round node gives its labels the square that FITS INSIDE it --------------------------------
{
  // `boundingSize` sets the label's available space, not its position, so a stretching label is what
  // reveals it. A rectangle offers its full width; a circle offers `max(half) * sqrt(2)`, the side of
  // the square inscribed in it, which is SMALLER than the diameter.
  const widthOf = shape => {
    const defs = build([{ t: 'a', position: CENTRED, minWidth: 'stretch' }], { shape }).labelWidgetDefs;
    return defs[0].x2 - defs[0].x1;
  };
  const rect = widthOf({ isRect: true, halfWidth: 30, halfHeight: 30 });
  const round = widthOf({ isRect: false, halfWidth: 30, halfHeight: 30 });
  assert.strictEqual(rect, 60, 'a rectangle offers its full width');
  assert.ok(Math.abs(round - 30 * Math.SQRT2) < 1e-9,
    'a circle offers the inscribed square, so less than its diameter');
  assert.ok(round < rect, 'which is the whole point: text has to fit inside the arc');
  // Derived from the LARGER half-extent, so an ellipse is measured by its major axis either way.
  assert.ok(Math.abs(widthOf({ isRect: false, halfWidth: 60, halfHeight: 10 }) - 60 * Math.SQRT2) < 1e-9,
    'a flat ellipse is budgeted from its MAJOR axis, not its minor one');
  assert.strictEqual(
    widthOf({ isRect: false, halfWidth: 60, halfHeight: 10 }),
    widthOf({ isRect: false, halfWidth: 10, halfHeight: 60 }),
    'so the two orientations agree',
  );
}

// --- placement measures against the node's own extent, not that square ---------------------------
{
  // `anchorSize` starts from `nodeSize`, so a round node and a rectangle of the same extent place an
  // edge-anchored label identically. Only the corner case below distinguishes them.
  const leftEdge = shape => build(
    [{ t: 'a', position: { vertical: 'middle', horizontal: 'left' } }], { shape },
  ).labelWidgetDefs[0].x1;
  assert.strictEqual(
    leftEdge({ isRect: true, halfWidth: 30, halfHeight: 30 }),
    leftEdge({ isRect: false, halfWidth: 30, halfHeight: 30 }),
    'a left-anchored label sits at the node edge whatever the shape',
  );
  assert.strictEqual(leftEdge({ isRect: true, halfWidth: 30, halfHeight: 30 }), -30,
    'and that edge is halfWidth');
}

// --- an OUTSIDE label clears the border; a round CORNER label is pulled back ----------------------
{
  const outsideEdge = shape => build(
    [{ t: 'a', position: { vertical: 'middle', horizontal: 'outside-left' } }], { shape },
  ).labelWidgetDefs[0].x1;
  const base = { isRect: true, halfWidth: 30, halfHeight: 30 };
  assert.ok(outsideEdge({ ...base, bw: 10 }) < outsideEdge({ ...base, bw: 0 }),
    'a border pushes an outside label further out');
  // With no border the allowance falls back to the line gap rather than to zero, so an outside label
  // still clears the edge.
  assert.strictEqual(outsideEdge({ ...base, bw: 0 }), -30 - LINE_GAP - 7,
    'the fallback allowance is the line gap');

  // Both axes outside on a round node: the sqrt(2) division converts the node's box into the
  // inscribed square, pulling a diagonal label in toward the arc.
  const cornerEdge = shape => build(
    [{ t: 'a', position: { vertical: 'outside-top', horizontal: 'outside-left' } }], { shape },
  ).labelWidgetDefs[0].x1;
  assert.ok(cornerEdge({ isRect: false, halfWidth: 30, halfHeight: 30 })
    > cornerEdge({ isRect: true, halfWidth: 30, halfHeight: 30 }),
    'a round corner label is closer in than a rectangular one');
  // One axis outside only: no division, so the two shapes agree again.
  assert.strictEqual(
    outsideEdge({ isRect: false, halfWidth: 30, halfHeight: 30 }),
    outsideEdge({ isRect: true, halfWidth: 30, halfHeight: 30 }),
    'a single outside axis is not divided',
  );
}

// --- the body shift: below the node, or centred on it --------------------------------------------
{
  // `tc` false forces "below the body": clear of halfHeight, plus half the label, plus the border.
  const below = build([{ t: 'abcd' }], { item: { id: 'n1', t: 'x', tc: false } });
  const centred = build([{ t: 'abcd' }], { item: { id: 'n1', t: 'x', tc: true } });
  const belowMid = (below.labelWidgetDefs[0].y1 + below.labelWidgetDefs[0].y2) / 2;
  const centredMid = (centred.labelWidgetDefs[0].y1 + centred.labelWidgetDefs[0].y2) / 2;
  assert.ok(belowMid > centredMid, 'tc:false puts the label below, tc:true keeps it on the node');
  const halfLabel = (below.labelWidgetDefs[0].y2 - below.labelWidgetDefs[0].y1) / 2;
  // 20 = halfHeight; the border is 0 so the allowance falls back to the line gap. Plus the trailing
  // one-pixel nudge.
  assert.ok(Math.abs(belowMid - (20 + halfLabel + LINE_GAP + 1)) < 1e-9,
    'below = halfHeight + halfLabel + border allowance, plus the one-pixel nudge');

  // An absent `tc` falls back to hasContent: a node with an image or icon puts its label below.
  const empty = build([{ t: 'abcd' }], { shape: { hasContent: false } });
  const withContent = build([{ t: 'abcd' }], { shape: { hasContent: true } });
  assert.ok(
    (withContent.labelWidgetDefs[0].y1 + withContent.labelWidgetDefs[0].y2) / 2
      > (empty.labelWidgetDefs[0].y1 + empty.labelWidgetDefs[0].y2) / 2,
    'hasContent pushes the label below when tc is absent',
  );
  // The border allowance is used, not the line gap, when there is a border.
  const thick = build([{ t: 'abcd' }], { item: { id: 'n1', t: 'x', tc: false }, shape: { bw: 12 } });
  const thickMid = (thick.labelWidgetDefs[0].y1 + thick.labelWidgetDefs[0].y2) / 2;
  assert.ok(thickMid > belowMid, 'a thicker border pushes it further down');
}

// --- an OPEN COMBO is always centred, never below ------------------------------------------------
{
  const combo = build([{ t: 'abcd' }], {
    item: { id: 'n1', t: 'x', tc: false, oc: { t: 'label' } },
    shape: { isOpenCombo: true, hasContent: true },
  });
  const plainBelow = build([{ t: 'abcd' }], { item: { id: 'n1', t: 'x', tc: false } });
  assert.ok(
    (combo.labelWidgetDefs[0].y1 + combo.labelWidgetDefs[0].y2) / 2
      < (plainBelow.labelWidgetDefs[0].y1 + plainBelow.labelWidgetDefs[0].y2) / 2,
    'an open combo overrides tc:false and stays centred',
  );
}

// --- the glyph bounds raise a below-body label ----------------------------------------------------
{
  const none = build([{ t: 'abcd' }], { item: { id: 'n1', t: 'x', tc: false } });
  const deep = build([{ t: 'abcd' }], {
    item: { id: 'n1', t: 'x', tc: false }, glyphBounds: { bottom: 500, right: 0 },
  });
  assert.ok(
    (deep.labelWidgetDefs[0].y1 + deep.labelWidgetDefs[0].y2) / 2
      > (none.labelWidgetDefs[0].y1 + none.labelWidgetDefs[0].y2) / 2,
    'glyphs reaching lower than the node push the label down past them',
  );
  const shallow = build([{ t: 'abcd' }], {
    item: { id: 'n1', t: 'x', tc: false }, glyphBounds: { bottom: -500, right: 0 },
  });
  assert.strictEqual(
    (shallow.labelWidgetDefs[0].y1 + shallow.labelWidgetDefs[0].y2) / 2,
    (none.labelWidgetDefs[0].y1 + none.labelWidgetDefs[0].y2) / 2,
    'but shallow glyphs never pull it up -- the two are combined with a maximum',
  );
}

// --- a BODYLESS node shifts HORIZONTALLY instead, tucked against its glyphs -----------------------
{
  const bodyless = { hasBody: false };
  const noGlyphs = build([{ t: 'abcd' }], { shape: bodyless });
  // Only `right` is supplied: the presence test is a disjunction, so one axis is enough.
  const glyphed = build([{ t: 'abcd' }], { shape: bodyless, glyphBounds: { right: 100 } });
  const halfWidth = (glyphed.labelWidgetDefs[0].x2 - glyphed.labelWidgetDefs[0].x1) / 2;
  const shift = ((glyphed.labelWidgetDefs[0].x1 + glyphed.labelWidgetDefs[0].x2) / 2)
    - ((noGlyphs.labelWidgetDefs[0].x1 + noGlyphs.labelWidgetDefs[0].x2) / 2);
  assert.ok(Math.abs(shift - (100 + halfWidth - GLYPH_OVERLAP)) < 1e-9,
    'clear of the glyphs\u2019 right edge, then pulled back by the overlap constant');
  // The two arms are mutually exclusive: a node WITH a body takes the vertical one and is never
  // shifted sideways, however far its glyphs reach.
  const bodyNoGlyphs = build([{ t: 'abcd' }], { shape: { hasBody: true } });
  const bodyGlyphed = build([{ t: 'abcd' }], {
    shape: { hasBody: true }, glyphBounds: { right: 100 },
  });
  const centreX = defs => (defs[0].x1 + defs[0].x2) / 2;
  assert.strictEqual(centreX(bodyGlyphed.labelWidgetDefs), centreX(bodyNoGlyphs.labelWidgetDefs),
    'a node with a body is not shifted sideways by its glyphs');
  // And when the vertical arm cannot fire either -- an explicit vertical, an inferred horizontal --
  // the horizontal arm still must not, because it requires the node to have NO body.
  const explicitVertical = { t: 'abcd', position: { vertical: 'middle' } };
  assert.strictEqual(
    centreX(build([explicitVertical], { shape: { hasBody: true }, glyphBounds: { right: 100 } })
      .labelWidgetDefs),
    centreX(build([explicitVertical], { shape: { hasBody: true } }).labelWidgetDefs),
    'a bodied node is never shifted sideways, even when the vertical arm is skipped',
  );
}

// --- the shift only applies when the caller left the axis unpositioned ---------------------------
{
  const unpositioned = build([{ t: 'abcd' }], { item: { id: 'n1', t: 'x', tc: false } });
  const positioned = build([{ t: 'abcd', position: { vertical: 'middle', horizontal: 'centre' } }],
    { item: { id: 'n1', t: 'x', tc: false } });
  assert.ok(
    (unpositioned.labelWidgetDefs[0].y1 + unpositioned.labelWidgetDefs[0].y2) / 2
      !== (positioned.labelWidgetDefs[0].y1 + positioned.labelWidgetDefs[0].y2) / 2,
    'an explicitly positioned label is not pushed below the body',
  );
}

// --- OUTSIDE labels are excluded from the body shift, but still returned -------------------------
{
  const outsideOnly = build(
    [{ t: 'abcd', position: { vertical: 'outside-top', horizontal: 'centre' } }],
    { item: { id: 'n1', t: 'x', tc: false } },
  );
  assert.strictEqual(outsideOnly.labelWidgetDefs.length, 1, 'still laid out and returned');
  // The one-pixel nudge is part of the shift, so an outside-only label misses it entirely.
  const inside = build([{ t: 'abcd', position: CENTRED }], { item: { id: 'n1', t: 'x', tc: true } });
  const outsideMid = (outsideOnly.labelWidgetDefs[0].y1 + outsideOnly.labelWidgetDefs[0].y2) / 2;
  const insideMid = (inside.labelWidgetDefs[0].y1 + inside.labelWidgetDefs[0].y2) / 2;
  assert.ok(outsideMid < insideMid, 'and sits above, having skipped the shift');
}

// --- the one-pixel nudge, and the extra half-padding when centred on the body ---------------------
{
  // A combo skips the nudge; an ordinary node gets it.
  const node = build([{ t: 'abcd', position: CENTRED }], { item: { id: 'n1', t: 'x', tc: true } });
  const combo = build([{ t: 'abcd', position: CENTRED }], {
    item: { id: 'n1', t: 'x', tc: true, oc: { t: 'c' } }, shape: { isOpenCombo: true },
  });
  const mid = defs => (defs[0].y1 + defs[0].y2) / 2;
  // The combo instead gets its own +1 from the open-combo pass, so both move by 1 -- what separates
  // them is the half-padding term, which only a body-centred label receives.
  const fontSize = node.labelWidgetDefs[0].content[0].size;
  assert.ok(
    Math.abs((mid(node.labelWidgetDefs) - mid(combo.labelWidgetDefs))
      - (fontSize * TEXT_PAD) / 2) < 1e-9,
    'a label centred on the body gains half a line of text padding; a combo label does not',
  );
}

// --- a numeric position is absolute and untouched by the outside logic ---------------------------
{
  const numeric = build([{ t: 'abcd', position: { vertical: 30, horizontal: 40 } }]);
  assert.strictEqual(numeric.labelWidgetDefs.length, 1, 'and is laid out without throwing');
  assert.strictEqual(numeric.labelWidgetDefs[0].disjoint, true,
    'a coordinate position makes the label its own box');
}

// --- available size is threaded in, so a stretching label fills the line -------------------------
{
  const stretched = build([{
    t: 'a', position: CENTRED, minWidth: 'stretch',
  }], { shape: { halfWidth: 100, halfHeight: 20, isRect: true } });
  const natural = build([{ t: 'a', position: CENTRED }], {
    shape: { halfWidth: 100, halfHeight: 20, isRect: true },
  });
  assert.ok(
    (stretched.labelWidgetDefs[0].x2 - stretched.labelWidgetDefs[0].x1)
      > (natural.labelWidgetDefs[0].x2 - natural.labelWidgetDefs[0].x1),
    'the label was given the line width and stretched into it',
  );
}

// --- an open combo scales its labels ------------------------------------------------------------
{
  const openCombo = { halfWidth: 60, halfHeight: 30, meanRadius: 45, comboScale: 1 };
  const scaled = build([{ t: 'abcd', position: CENTRED }], {
    shape: { isOpenCombo: true, openCombo }, item: { id: 'n1', t: 'x', oc: { t: 'c' } },
  });
  const half = build([{ t: 'abcd', position: CENTRED }], {
    shape: { isOpenCombo: true, openCombo: { ...openCombo, comboScale: 0.5 } },
    item: { id: 'n1', t: 'x', oc: { t: 'c' } },
  });
  assert.ok(
    (half.labelWidgetDefs[0].x2 - half.labelWidgetDefs[0].x1)
      < (scaled.labelWidgetDefs[0].x2 - scaled.labelWidgetDefs[0].x1),
    'a half-scale combo produces smaller labels',
  );
}

// --- an open combo with a string oc.t nudges EVERY label down one pixel ---------------------------
{
  const withOcLabel = build([{ t: 'abcd', position: CENTRED }], {
    item: { id: 'n1', t: 'x', oc: { t: 'combo' } }, shape: { isOpenCombo: true },
  });
  const withOcNumber = build([{ t: 'abcd', position: CENTRED }], {
    item: { id: 'n1', t: 'x', oc: { t: 7 } }, shape: { isOpenCombo: true },
  });
  assert.strictEqual(
    ((withOcLabel.labelWidgetDefs[0].y1 + withOcLabel.labelWidgetDefs[0].y2) / 2)
      - ((withOcNumber.labelWidgetDefs[0].y1 + withOcNumber.labelWidgetDefs[0].y2) / 2),
    1, 'a string or absent oc.t gets the pixel; a numeric one does not',
  );
}

// --- three stacked lines: each below the tallest label of the one above ---------------------------
{
  const { labelWidgetDefs } = build([
    { t: 'aa', position: CENTRED, fs: 10 },
    { t: 'BIG', position: { vertical: 'next', horizontal: 'centre' }, fs: 40 },
    { t: 'cc', position: { vertical: 'next', horizontal: 'centre' }, fs: 10 },
  ]);
  const [one, two, three] = labelWidgetDefs;
  assert.ok(two.y1 >= one.y2 - 1e-9, 'the second line clears the first');
  assert.ok(three.y1 >= two.y2 - 1e-9,
    'and the third clears the SECOND, which is the tall one -- the running box tracks the lowest edge');
}

// --- no labels at all ---------------------------------------------------------------------------
{
  const { labelWidgetDefs, labelExtents } = build([]);
  assert.deepStrictEqual(labelWidgetDefs, [], 'no definitions');
  assert.deepStrictEqual(
    labelExtents,
    { x1: Number.POSITIVE_INFINITY, y1: Number.POSITIVE_INFINITY, x2: Number.NEGATIVE_INFINITY, y2: Number.NEGATIVE_INFINITY },
    'and the degenerate union box, not null',
  );
}

// --- the width budget is decremented along a row, and reset when exhausted -----------------------
{
  const row = build([
    { t: 'a', position: { vertical: 'middle', horizontal: 'left' } },
    { t: 'b', position: { vertical: 'inherit', horizontal: 'next' }, minWidth: 'stretch' },
  ]).labelWidgetDefs;
  const firstWidth = row[0].x2 - row[0].x1;
  // The row's allowance is the node's width; the stretching label gets what the first one left.
  assert.strictEqual(row[1].x2 - row[1].x1, 80 - firstWidth,
    'the second label stretches into the REMAINING width, not the whole allowance');

  // Two stretching labels: the first takes everything, so the budget hits zero and is reset to
  // Infinity. A budget of zero would collapse the second label instead.
  const both = build([
    { t: 'a', position: { vertical: 'middle', horizontal: 'left' }, minWidth: 'stretch' },
    { t: 'b', position: { vertical: 'inherit', horizontal: 'next' }, minWidth: 'stretch' },
  ]).labelWidgetDefs;
  assert.strictEqual(both[0].x2 - both[0].x1, 80, 'the first takes the whole row');
  assert.strictEqual(both[1].x2 - both[1].x1, 80,
    'and the exhausted budget resets to Infinity, so the second is not collapsed');
}

// --- the row and stack allowances span the FIRST and LAST label's borders -------------------------
{
  // The row allowance is the node width plus the first *and* last label's border. Only a stretching
  // label reveals it.
  const row = build([
    { t: 'a', position: { vertical: 'middle', horizontal: 'left' }, minWidth: 'stretch', b: 'k', bw: 0 },
    { t: 'b', position: { vertical: 'inherit', horizontal: 'next' }, b: 'k', bw: 20 },
  ]).labelWidgetDefs;
  assert.strictEqual(row[0].x2 - row[0].x1, 80 + 0 + 20,
    "the row allowance includes the LAST label's border, not just the first's");

  // Same for the stack: the unit allowance spans the first and last line's leading label.
  const stack = build([
    { t: 'a', position: { vertical: 'top', horizontal: 'centre' }, minHeight: 'stretch', b: 'k', bw: 0 },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' }, minHeight: 'stretch', b: 'k', bw: 30 },
  ]).labelWidgetDefs;
  assert.strictEqual(stack[0].y2 - stack[0].y1, 40 + 0 + 30,
    "the stack allowance includes the LAST line's border");
}

// --- a stack deep enough to exhaust the height budget resets it to Infinity -----------------------
{
  // Each line's height budget is the allowance less how far down the stack has already reached, so by
  // the fourth line it has gone negative. Resetting to Infinity lets the line keep its full height;
  // resetting to zero would collapse it.
  const four = build([
    { t: 'a', position: { vertical: 'top', horizontal: 'centre' }, minHeight: 'stretch' },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' }, minHeight: 'stretch' },
    { t: 'c', position: { vertical: 'next', horizontal: 'centre' }, minHeight: 'stretch' },
    { t: 'd', position: { vertical: 'next', horizontal: 'centre' }, minHeight: 'stretch' },
  ]).labelWidgetDefs;
  assert.strictEqual(four.length, 4);
  four.forEach((def, index) => {
    assert.strictEqual(def.y2 - def.y1, 40, `line ${index} keeps its full height`);
  });
  for (let index = 1; index < four.length; index += 1) {
    assert.ok(Math.abs(four[index].y1 - four[index - 1].y2) < 1e-9,
      `line ${index} stacks flush below line ${index - 1}`);
  }
}

// --- an open combo of zero scale collapses its labels, rather than falling back to 1 --------------
{
  const openCombo = { halfWidth: 60, halfHeight: 30, meanRadius: 45, comboScale: 0 };
  const collapsed = build([{ t: 'ab', position: CENTRED }], {
    shape: { isOpenCombo: true, openCombo }, item: { id: 'n1', t: 'x', oc: { t: 'c' } },
  }).labelWidgetDefs[0];
  assert.strictEqual(collapsed.x2 - collapsed.x1, 0, '`??` keeps a comboScale of 0');
  assert.strictEqual(collapsed.y2 - collapsed.y1, 0, 'so the label has no extent at all');
}

// --- the previous label's box includes its margin, so the next one clears it ----------------------
{
  const noMargin = build([
    { t: 'a', position: { vertical: 'middle', horizontal: 'left' } },
    { t: 'b', position: { vertical: 'inherit', horizontal: 'next' } },
  ]).labelWidgetDefs;
  const withMargin = build([
    { t: 'a', position: { vertical: 'middle', horizontal: 'left' },
      margin: { top: 0, right: 6, bottom: 0, left: 0 } },
    { t: 'b', position: { vertical: 'inherit', horizontal: 'next' } },
  ]).labelWidgetDefs;
  assert.ok(withMargin[1].x1 > noMargin[1].x1,
    "the second label is pushed right by the first's margin, not just by its box");
}

// --- a label's own margin displaces its centre -----------------------------------------------------
{
  // `offsetPointByPadding` shifts by half the asymmetry on each axis, so a margin only on one side
  // moves the label rather than growing it.
  const bare = build([{ t: 'a', position: CENTRED }]).labelWidgetDefs[0];
  const nudged = build([{
    t: 'a', position: CENTRED, margin: { top: 20, right: 8, bottom: 0, left: 0 },
  }]).labelWidgetDefs[0];
  assert.strictEqual(nudged.x1 - bare.x1, (0 - 8) / 2, 'half the horizontal asymmetry, leftwards');
  assert.strictEqual(nudged.y1 - bare.y1, (20 - 0) / 2, 'and half the vertical, downwards');
  assert.strictEqual(nudged.x2 - nudged.x1, bare.x2 - bare.x1, 'the box itself is unchanged');
}

// --- a 'bottom' row aligns its labels' BOTTOM edges ------------------------------------------------
{
  const row = build([
    { t: 'a', position: { vertical: 'bottom', horizontal: 'left' } },
    { t: 'BIG', position: { vertical: 'inherit', horizontal: 'next' }, fs: 40 },
  ]).labelWidgetDefs;
  assert.ok(row[1].y2 - row[1].y1 > row[0].y2 - row[0].y1, 'the second label is taller');
  assert.ok(Math.abs(row[1].y2 - row[0].y2) < 1e-9,
    'yet their bottoms coincide -- the taller one grows upward');
  assert.ok(row[1].y1 < row[0].y1);
}

// --- a walked 'next' aligns with the TOP of the previous box, not below it -------------------------
{
  // An `'inherit'` vertical does not continue a stack -- `continuesPreviousLine` reads the raw value --
  // so this third label starts its own unit, and its first-label branch resolves `'inherit'` through
  // `getLastNonInheritedVertical`, which stops at `'next'`. That branch uses `previousBox.y1`, not
  // `.y2`, so the label lands on top of the line above it. That is what `'inherit'` asks for: the same
  // position as the label before. Transcribed, and pinned here because it looks like an overlap bug.
  const three = build([
    { t: 'a', position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
    { t: 'c', position: { vertical: 'inherit', horizontal: 'centre' } },
  ]).labelWidgetDefs;
  assert.strictEqual(three.length, 3);
  assert.ok(three[1].y1 >= three[0].y2 - 1e-9, "the 'next' line stacks below the first");
  assert.strictEqual(three[2].y1, three[1].y1,
    "the 'inherit' line shares the previous line's position exactly");
}

// --- a later label in a row uses getLastDefinedVertical, which chases 'next' ----------------------
{
  // Label 3 joins label 2's row horizontally. Its vertical walks 'inherit' -> 'next' -> 'middle';
  // `getLastNonInheritedVertical` would stop at 'next'. The two take different branches, and a
  // different label height keeps the results apart.
  const row = build([
    { t: 'a', position: { vertical: 'middle', horizontal: 'centre' } },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' }, fs: 30 },
    { t: 'c', position: { vertical: 'inherit', horizontal: 'next' }, fs: 8 },
  ]).labelWidgetDefs;
  const previous = row[1];
  const halfHeight = (row[2].y2 - row[2].y1) / 2;
  const centre = (row[2].y1 + row[2].y2) / 2;
  assert.ok(Math.abs(centre - (previous.y1 + previous.y2) / 2) < 1e-9,
    "'middle' centres the label on the previous box");
  assert.ok(Math.abs(centre - (previous.y1 + halfHeight)) > 1e-9,
    "and NOT at the previous box's top edge, which the other walk would have given");
}

// --- the running box UNIONS a row's labels, it does not replace ------------------------------------
{
  // A 'bottom' row aligns bottoms, so the tall first label reaches higher than the short second one.
  // The third label carries its OWN 'top' vertical -- `chainsHorizontally` only looks at the horizontal,
  // so it still joins the row -- and a 'top' placement reads `previousBox.y1`. Under a replace the
  // running box would be the short label's and the third would sit lower.
  const row = build([
    { t: 'A', position: { vertical: 'bottom', horizontal: 'left' }, fs: 40 },
    { t: 'b', position: { vertical: 'inherit', horizontal: 'next' }, fs: 8 },
    { t: 'c', position: { vertical: 'top', horizontal: 'next' }, fs: 8 },
  ]).labelWidgetDefs;
  assert.strictEqual(row.length, 3);
  assert.ok(row[0].y1 < row[1].y1, 'the tall first label reaches higher than the short second');
  assert.strictEqual(row[2].y1, row[0].y1,
    "the third aligns with the union's top edge -- the FIRST label's -- not the second's");
}

// --- the stacking offset reduces a later line's height budget --------------------------------------
{
  // A tall node, a short first line, then a height-stretching second line. The stack has already used
  // some of the node's height, so the second line gets the remainder rather than the full allowance.
  const stack = build([
    { t: 'a', position: { vertical: 'top', horizontal: 'centre' }, fs: 6 },
    { t: 'b', position: { vertical: 'next', horizontal: 'centre' }, minHeight: 'stretch' },
  ], { shape: { halfHeight: 100 } }).labelWidgetDefs;
  const allowance = 200;
  const secondHeight = stack[1].y2 - stack[1].y1;
  assert.ok(secondHeight > 0, 'the second line has height');
  assert.ok(secondHeight < allowance,
    'and less than the full allowance, because the first line already consumed part of it');
  assert.ok(secondHeight > allowance * 0.8,
    'but most of it, since the first line is short -- so this is the budget, not a collapse');
}

// --- a body-centred label is not moved by the centring term at all --------------------------------
{
  // The body shift only ever runs when there is EXACTLY ONE label, so the union it computes always has
  // exactly one member and `halfLabelHeight - unionHeight / 2` is identically zero. The only things
  // that move a `tc: true` label are the one-pixel nudge and the half-padding term.
  const item = { id: 'n1', t: 'x', tc: true };
  // Two font sizes, because the two ways of getting the arithmetic wrong both scale with the label's
  // height while the correct answer does not.
  for (const fs of [10, 40]) {
    const def = build([{ t: 'abcd', fs }], { item }).labelWidgetDefs[0];
    const centre = (def.y1 + def.y2) / 2;
    assert.ok(Math.abs(centre - (1 + (fs * TEXT_PAD) / 2)) < 1e-9,
      `fs ${fs}: the centring term contributes nothing, so only the nudge and half-padding remain`);
    assert.ok((def.y2 - def.y1) / 2 > 5, 'the label has real height for the term to have used');
  }
}

// --- a non-string `t` skips the one-pixel nudge ----------------------------------------------------
{
  const stringT = build([{ t: 'abcd', position: CENTRED }], { item: { id: 'n1', t: 'x', tc: true } });
  const numberT = build([{ t: 'abcd', position: CENTRED }], { item: { id: 'n1', t: 7, tc: true } });
  const absentT = build([{ t: 'abcd', position: CENTRED }], { item: { id: 'n1', tc: true } });
  const mid = r => (r.labelWidgetDefs[0].y1 + r.labelWidgetDefs[0].y2) / 2;
  assert.ok(
    Math.abs((mid(stringT) - mid(numberT))
      - (1 + (stringT.labelWidgetDefs[0].content[0].size * TEXT_PAD) / 2)) < 1e-9,
    'a numeric item `t` gets neither the nudge nor the padding term',
  );
  assert.strictEqual(mid(absentT), mid(stringT), 'and an absent `t` counts as a string');
}

// --- the shift applies to INSIDE labels only, and only for a single label --------------------------
{
  // Two labels, so neither *WasUndefined flag can be true and the body arms cannot fire. What is left
  // is the one-pixel nudge, and it must reach the inside label but not the outside one.
  const item = { id: 'n1', t: 'x', tc: true };
  const mixed = build([
    { t: 'in', position: CENTRED },
    { t: 'out', position: { vertical: 'outside-top', horizontal: 'centre' } },
  ], { item }).labelWidgetDefs;
  const insideAlone = build([{ t: 'in', position: CENTRED }, { t: 'in2', position: CENTRED }],
    { item }).labelWidgetDefs;
  // The reference for "unshifted" has to be a label the shift cannot reach at all. A LONE outside
  // label leaves `insideDefinitions` empty, so `shiftForBody` is never called -- whereas a pair of
  // outside labels would move with the mutation and hide it.
  const outsideAlone = build([
    { t: 'out', position: { vertical: 'outside-top', horizontal: 'centre' } },
  ], { item }).labelWidgetDefs;
  assert.strictEqual(mixed[0].y1, insideAlone[0].y1, 'the inside label is nudged');
  assert.strictEqual(mixed[1].y1, outsideAlone[0].y1, 'the outside label is not');
  // Absolute, because a shift that reached outside labels would move BOTH fixtures above by the same
  // amount and the comparison would cancel. An outside-top label sits clear of the node's top edge by
  // the border allowance plus its own half-height, and nothing else.
  const halfOutside = (outsideAlone[0].y2 - outsideAlone[0].y1) / 2;
  assert.ok(Math.abs(((outsideAlone[0].y1 + outsideAlone[0].y2) / 2)
    - -(20 + LINE_GAP + halfOutside)) < 1e-9,
    'an outside label sits at exactly halfHeight + allowance + halfLabel above the centre');
  assert.ok(mixed[0].y1 !== mixed[1].y1, 'and they are genuinely different positions');

  // With two labels the body shift is suppressed outright, even when the first would qualify.
  const twoUnpositioned = build([{ t: 'a' }, { t: 'b', position: CENTRED }],
    { item: { id: 'n1', t: 'x', tc: false } }).labelWidgetDefs;
  const oneUnpositioned = build([{ t: 'a' }], { item: { id: 'n1', t: 'x', tc: false } })
    .labelWidgetDefs;
  assert.ok(twoUnpositioned[0].y1 < oneUnpositioned[0].y1,
    'a second label suppresses the below-body shift the first would otherwise have received');
}

// --- the descriptor carries the label's own style through ----------------------------------------
{
  const { labelWidgetDefs } = build([{
    t: 'abcd', position: CENTRED, fbc: 'fill', b: 'black', borderRadius: [1, 2, 3, 4],
  }]);
  const def = labelWidgetDefs[0];
  assert.strictEqual(def.fill, 'fill');
  assert.strictEqual(def.border.colour, 'black');
  assert.ok(Array.isArray(def.cornerRadii), 'the corner radii survive');
  assert.strictEqual(def.content[0].text, 'abcd');
}

// --- WHAT IS MEASURED IS WHAT IS DRAWN: the two open predicate alternatives, settled ---------------
// `labelMetrics.js` carried two undetermined alternatives: whether an `'inherit'` horizontal should
// also chain a row (`chainsHorizontally`), and whether `continuesPreviousLine` should read
// `getLastNonInheritedVertical()` instead of the raw vertical. Both are settled against by the one
// invariant that spans this module and `measureLabelBounds`: the extent reserved for a node's labels
// equals the extent its labels are drawn in. `buildLabelWidgets` and `measureLabelBounds` group with
// the *same* two predicates, so the invariant is a genuine constraint on them.
//
// Recorded in tests/resolution-fragments/label-metrics.md.
{
  // (i) A label that only says `vertical: 'next'` has its horizontal resolved to `'inherit'`
  // (`resolveHorizontal`, artifact 22692) -- and `'next'`/`'inherit'` horizontals cannot be supplied
  // through the item normaliser at all, so EVERY `'inherit'` horizontal reaching here is a
  // `vertical: 'next'` label. That is the label the alternative would chain into the row above.
  const stack = [
    { t: 'aaa', position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'bbb', position: { vertical: 'next' } },
  ];
  const stackLabels = labelsFor(stack, { inside: true });
  assert.strictEqual(stackLabels[1].getPosition().horizontal, 'inherit',
    "a bare 'next' vertical resolves its horizontal to 'inherit'");

  const drawn = build(stack, { inside: true }).labelWidgetDefs;
  assert.notStrictEqual(drawn[1].y1, drawn[0].y1, 'as it stands the two lines are distinct');
  assert.strictEqual(drawn[1].x1, drawn[0].x1,
    'and share a column: an `inherit` horizontal is NOT placed beside its predecessor, because '
    + "placeLabel's beside-branch tests `'next' === horizontal` exactly");

  const drawnWidth = Math.max(...drawn.map(d => d.x2)) - Math.min(...drawn.map(d => d.x1));
  const drawnHeight = Math.max(...drawn.map(d => d.y2)) - Math.min(...drawn.map(d => d.y1));
  const bounds = measureLabelBounds(stackLabels);
  assert.ok(Math.abs(bounds.width - drawnWidth) < 1e-9,
    `reserved width equals drawn width: ${bounds.width} vs ${drawnWidth}`);
  assert.ok(Math.abs(bounds.height - drawnHeight) < 1e-9,
    `reserved height equals drawn height: ${bounds.height} vs ${drawnHeight}`);

  // The alternative collapses both labels into ONE row. Widths then sum while the labels are drawn in
  // the same column, so the reserved width is double the drawn one and the reserved height is one
  // line where two are drawn. Both halves of the invariant break at once.
  const alsoChainsOnInherit = (previous, current) =>
    ['next', 'inherit'].includes(current.getPosition().horizontal);
  const altGroups = groupConsecutive(stackLabels, alsoChainsOnInherit).map(resolveLabelGroup);
  assert.strictEqual(altGroups.length, 1, 'the alternative makes one row of the two labels');
  assert.ok(groupWidth(altGroups[0]) > drawnWidth + 1e-9,
    `and reserves ${groupWidth(altGroups[0])} of width for ${drawnWidth} drawn`);
  assert.ok(groupHeight(altGroups[0]) < drawnHeight - 1e-9,
    `while reserving only ${groupHeight(altGroups[0])} of height for ${drawnHeight} drawn`);
}
{
  // (ii) The smallest input the two readings disagree on: a third label whose vertical is `'inherit'`
  // and whose horizontal is named, so it does not chain into a row and becomes a line of its own. Its
  // raw vertical is `'inherit'` (no stack) while `getLastNonInheritedVertical()` walks to `'next'`
  // (stack). Nothing else separates them: when the raw vertical IS `'next'` the walk stops there and
  // both readings agree.
  const styles = [
    { t: 'aaa', position: { vertical: 'top', horizontal: 'centre' } },
    { t: 'bbb', position: { vertical: 'next' } },
    { t: 'ccc', position: { vertical: 'inherit', horizontal: 'left' } },
  ];
  const labels = labelsFor(styles, { inside: true });
  assert.strictEqual(labels[2].getPosition().vertical, 'inherit');
  assert.strictEqual(labels[2].getLastNonInheritedVertical(), 'next', 'the walk reaches a `next`');

  const drawn = build(styles, { inside: true }).labelWidgetDefs;
  assert.strictEqual(drawn[2].y1, drawn[1].y1,
    'the third line is drawn OVERLAID on the second -- placeLabel gives a walked `next` '
    + '`previousBox.y1`, not `.y2`');
  const drawnHeight = Math.max(...drawn.map(d => d.y2)) - Math.min(...drawn.map(d => d.y1));

  const groups = groupConsecutive(labels, chainsHorizontally).map(resolveLabelGroup);
  assert.strictEqual(groups.length, 3, 'three lines');
  const rawUnits = groupConsecutive(groups, continuesPreviousLine).map(toLabelLineGroup);
  const altContinues = (previous, current) =>
    'next' === current.labels[0].getLastNonInheritedVertical();
  const altUnits = groupConsecutive(groups, altContinues).map(toLabelLineGroup);
  assert.deepStrictEqual(rawUnits.map(u => u.labelLines.length), [2, 1],
    'the raw vertical leaves the overlaid line as a unit of its own');
  assert.deepStrictEqual(altUnits.map(u => u.labelLines.length), [3],
    'the alternative folds it into the stack');

  // `unitHeight` SUMS a unit's lines. The raw reading therefore reserves exactly the drawn extent;
  // the alternative reserves one whole overlaid line more than anything occupies.
  const rawReserved = Math.max(...rawUnits.map(unitHeight));
  const altReserved = Math.max(...altUnits.map(unitHeight));
  assert.ok(Math.abs(rawReserved - drawnHeight) < 1e-9,
    `raw reading reserves the drawn extent: ${rawReserved} vs ${drawnHeight}`);
  const overlaidLine = groupHeight(groups[2]);
  assert.ok(Math.abs(altReserved - (drawnHeight + overlaidLine)) < 1e-9,
    `the alternative over-reserves by exactly the overlaid line: ${altReserved} `
    + `= ${drawnHeight} + ${overlaidLine}`);
  assert.ok(Math.abs(measureLabelBounds(labels).height - drawnHeight) < 1e-9,
    'and the node sizes to the drawn extent, which is what nodeWidgetBuilder consumes');
}
// --- anchorSize requires BOTH axes to be strings before either is examined --------------------------
{
  // A numeric axis is an absolute coordinate with no notion of inside or outside, and the test is a
  // CONJUNCTION over the two axes rather than a per-axis test. So a label positioned by number on one
  // axis and `outside-*` on the other gets NO border allowance at all -- the outside string is never
  // looked at. Every other fixture here has both axes as strings, where the two readings agree.
  const mixed = build(
    [{ t: 'a', position: { vertical: 30, horizontal: 'outside-left' } }],
    { shape: { halfWidth: 30, halfHeight: 30 } },
  ).labelWidgetDefs[0];
  // The anchor is the plain node size, 60 wide: -(60 + 7) / 2 = -33.5, and the label is 7 wide.
  assert.strictEqual(mixed.x1, -37,
    'the outside allowance is NOT applied when the other axis is numeric');
  assert.strictEqual(mixed.x2, -30, 'so the label abuts the node edge exactly');
  // The same label with a STRING vertical does get the allowance, which is the contrast that shows the
  // conjunction is doing the work rather than the horizontal being ignored.
  const bothStrings = build(
    [{ t: 'a', position: { vertical: 'middle', horizontal: 'outside-left' } }],
    { shape: { halfWidth: 30, halfHeight: 30 } },
  ).labelWidgetDefs[0];
  assert.ok(bothStrings.x1 < mixed.x1, 'a string vertical lets the border allowance through');
}

// --- the corner sqrt(2) divide applies to the HEIGHT as well as the width --------------------------
{
  // Both axes outside on a round node divides both extents, and the height term is separately
  // observable: the vertical placement reads `anchor.height`. Asserting only `x1` -- which is what this
  // suite did -- leaves the height divide free.
  const round = build(
    [{ t: 'a', position: { vertical: 'outside-top', horizontal: 'outside-left' } }],
    { shape: { isRect: false, halfWidth: 30, halfHeight: 30 } },
  ).labelWidgetDefs[0];
  const rect = build(
    [{ t: 'a', position: { vertical: 'outside-top', horizontal: 'outside-left' } }],
    { shape: { isRect: true, halfWidth: 30, halfHeight: 30 } },
  ).labelWidgetDefs[0];
  assert.ok(Math.abs(round.x1 - -30.33452377915607) < 1e-9, `round corner x1: ${round.x1}`);
  assert.ok(Math.abs(round.y1 - -40.45452377915607) < 1e-9, `round corner y1: ${round.y1}`);
  assert.ok(round.y1 > rect.y1, 'the round corner label is pulled DOWN as well as right');
  assert.ok(round.x1 > rect.x1);
}

// --- the height budget's epsilon boundary, hit exactly ---------------------------------------------
{
  // `remainingHeight` is `allowance - offset - position - margins`. A numeric vertical equal to the
  // allowance zeroes the first three, and a top margin of exactly `-STYLE.epsilon` then makes the
  // result exactly `epsilon` -- the one input where `<= epsilon` and `< epsilon` disagree. Both terms
  // are exact in floating point, which a value derived by subtraction from a round number would not be.
  //
  // The allowance is 2 * halfHeight = 100 with no visible borders, so the position is 100.
  const def = build([{
    t: 'a', minHeight: 'stretch', position: { vertical: 100, horizontal: 'centre' },
    margin: { top: -STYLE_EPSILON, right: 0, bottom: 0, left: 0 },
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
  }], { shape: { halfHeight: 50, halfWidth: 40 } }).labelWidgetDefs[0];
  assert.ok(Math.abs((def.y2 - def.y1) - 100) < 1e-6,
    `a budget of exactly epsilon is reset to Infinity, so the line keeps its full 100: `
    + `got ${def.y2 - def.y1}`);
}

// --- the layout size includes the label's MARGIN, which is what the next label clears --------------
{
  // `addPaddingToSize(size, margin)` feeds both the placement and the running width budget. The budget
  // is the observable that cannot cancel: an edge-anchored label's own offset moves by half its added
  // width while `offsetPointByPadding` moves it back by the same amount, so a left- or centre-anchored
  // single label sits in exactly the same place either way. A stretching neighbour does not cancel.
  const secondWidth = margin => build([
    { t: 'a', position: { vertical: 'middle', horizontal: 'left' }, ...(margin ? { margin } : {}) },
    { t: 'b', position: { vertical: 'inherit', horizontal: 'next' }, minWidth: 'stretch' },
  ]).labelWidgetDefs[1];
  const bare = secondWidth(null);
  const withMargin = secondWidth({ top: 0, right: 6, bottom: 0, left: 0 });
  assert.strictEqual(bare.x2 - bare.x1, 73, 'the whole row less the first label');
  assert.strictEqual(withMargin.x2 - withMargin.x1, 61,
    "and less the first label's MARGIN too, not just its box");
  // A right-anchored label with a right margin moves by the full margin rather than by half of it,
  // because the anchor offset and the margin nudge pull the same way there.
  const rightWith = build([{
    t: 'aa', position: { vertical: 'middle', horizontal: 'right' },
    margin: { top: 0, right: 6, bottom: 0, left: 0 },
  }]).labelWidgetDefs[0];
  assert.strictEqual(rightWith.x2, 34, 'six clear of the node edge at 40');
}

// --- the legacy shape flag is tested with `===`, not for truthiness -------------------------------
{
  // `legacyAutoSize` is reached only when the item has no `tc` and the node has no content, where it
  // decides below-the-body against centred-on-it. Every other fixture passes `false`, which cannot tell
  // `true === flag` from `!!flag`.
  const midY = (item, options) => {
    const defs = build([{ t: 'abcd' }], { item, options }).labelWidgetDefs;
    return (defs[0].y1 + defs[0].y2) / 2;
  };
  const item = { id: 'n1', t: 'x', w: 10, h: 10 };
  assert.ok(Math.abs(midY(item, { ...OPTIONS, legacyShapeNodeBehaviour: true }) - 32.56) < 1e-9,
    'an exactly-true flag places the label below the body');
  assert.ok(Math.abs(midY(item, { ...OPTIONS, legacyShapeNodeBehaviour: 1 }) - 1.56) < 1e-9,
    'while a TRUTHY-but-not-true flag does not');
  assert.ok(Math.abs(midY(item, { ...OPTIONS, legacyShapeNodeBehaviour: 'yes' }) - 1.56) < 1e-9,
    'nor does a truthy string');
  // AND THE `w`/`h` TEST IS A CONJUNCTION: one valid dimension is not enough.
  assert.ok(Math.abs(midY({ id: 'n1', t: 'x', w: 10 },
    { ...OPTIONS, legacyShapeNodeBehaviour: true }) - 1.56) < 1e-9,
    'a width with no height does not qualify as legacy auto-sized');
  assert.ok(Math.abs(midY({ id: 'n1', t: 'x', h: 10 },
    { ...OPTIONS, legacyShapeNodeBehaviour: true }) - 1.56) < 1e-9, 'nor a height with no width');
  assert.ok(Math.abs(midY({ id: 'n1', t: 'x', w: 'auto', h: 'auto' },
    { ...OPTIONS, legacyShapeNodeBehaviour: true }) - 32.56) < 1e-9,
    "and `'auto'` counts as valid on both axes");
  assert.ok(Math.abs(midY({ id: 'n1', t: 'x', w: Number.NaN, h: 10 },
    { ...OPTIONS, legacyShapeNodeBehaviour: true }) - 1.56) < 1e-9, 'while a NaN dimension does not');
}

// --- the glyph term, as a value ------------------------------------------------------------------
{
  // Deep glyphs: `max(halfHeight + halfLabel + allowance, glyphBottom + lineGap + halfLabel)`, plus the
  // one-pixel nudge. Asserting only that the label moved DOWN leaves both the line gap and the guard
  // free -- the term is 500 against a body term of 31.56, so almost any arithmetic still wins the max.
  const deep = build([{ t: 'abcd' }], {
    item: { id: 'n1', t: 'x', tc: false }, glyphBounds: { bottom: 500, right: 0 },
  }).labelWidgetDefs[0];
  const halfLabel = (deep.y2 - deep.y1) / 2;
  assert.ok(Math.abs(((deep.y1 + deep.y2) / 2) - (500 + LINE_GAP + halfLabel + 1)) < 1e-9,
    `the glyph term carries the line gap: got ${(deep.y1 + deep.y2) / 2}`);

  // THE GUARD ON THE GLYPH TERM. With no `bottom` at all the term must not be computed, and a `|| 0`
  // fallback is only distinguishable where `0 + lineGap + halfLabel` BEATS the body term -- which needs
  // a node whose own half-height plus border is smaller than the line gap. halfHeight 1 and bw 1 give a
  // body term of 2 against a fallback term of 3.
  const shallowShape = { halfHeight: 1, bw: 1 };
  const noGlyphs = build([{ t: 'abcd' }], {
    item: { id: 'n1', t: 'x', tc: false }, shape: shallowShape,
  }).labelWidgetDefs[0];
  assert.ok(Math.abs(((noGlyphs.y1 + noGlyphs.y2) / 2) - (1 + halfLabel + 1 + 1)) < 1e-9,
    `no glyph bounds, so the body term stands: got ${(noGlyphs.y1 + noGlyphs.y2) / 2}`);
  // Glyph bounds PRESENT but with no `bottom`: same answer, which is what the `undefined !==` test says
  // and a `|| 0` does not.
  const rightOnly = build([{ t: 'abcd' }], {
    item: { id: 'n1', t: 'x', tc: false }, shape: shallowShape, glyphBounds: { right: 5 },
  }).labelWidgetDefs[0];
  assert.strictEqual((rightOnly.y1 + rightOnly.y2) / 2, (noGlyphs.y1 + noGlyphs.y2) / 2,
    'a glyphBounds without a bottom contributes nothing');
}

// --- the horizontal glyph arm needs the horizontal to have been INFERRED ---------------------------
{
  // A bodyless node with glyphs tucks its label against them -- but only when the caller left the
  // horizontal unpositioned. An explicit position gets exactly what was asked for. Every glyph fixture
  // above leaves the position unset, where the flag is true and can be deleted unnoticed.
  const positioned = { t: 'abcd', position: { vertical: 'middle', horizontal: 'centre' } };
  const centreX = defs => (defs[0].x1 + defs[0].x2) / 2;
  assert.strictEqual(
    centreX(build([positioned], { shape: { hasBody: false }, glyphBounds: { right: 100 } })
      .labelWidgetDefs),
    0, 'an explicitly centred label is not tucked against the glyphs');
  assert.strictEqual(
    centreX(build([positioned], { shape: { hasBody: false } }).labelWidgetDefs), 0,
    'with or without them');
}

// --- the two *WasUndefined flags reach the arms that need them, in that order ----------------------
{
  // `shiftForBody(definitions, horizontalWasUndefined, verticalWasUndefined)` -- the horizontal flag
  // comes SECOND in the call and is used by the horizontal arm, the vertical flag third. With both flags
  // equal, which every fully-unpositioned single-label fixture has, swapping them is invisible.
  //
  // A label that names ONLY its vertical has `verticalWasUndefined: false` and
  // `horizontalWasUndefined: true`, so the body arm must not fire and only the one-pixel nudge remains.
  const def = build([{ t: 'abcd', position: { vertical: 'middle' } }],
    { item: { id: 'n1', t: 'x', tc: false } }).labelWidgetDefs[0];
  assert.strictEqual((def.y1 + def.y2) / 2, 1,
    'an explicit vertical means no body shift, whatever the horizontal flag says');
}

// --- placeLabel takes the GROUP's horizontal, which is the walked one -----------------------------
{
  // The override is not defensive: the group's horizontal is `getLastDefinedHorizontal()`, a WALK, while
  // the label's own is the raw resolved value. They differ whenever a row's first label has an
  // `'inherit'` horizontal -- which is every bare `'next'` vertical, since `resolveHorizontal` rewrites
  // `'next'` to `'inherit'`. The label's own value would fall through `horizontalLabelOffset` to 0.
  const stacked = build([
    { t: 'aaa', position: { vertical: 'top', horizontal: 'left' } },
    { t: 'bbb', position: { vertical: 'next' } },
  ]).labelWidgetDefs;
  assert.strictEqual(stacked[1].x1, -40,
    "the second line inherits the LEFT anchor through the walk, rather than falling through to centre");
  assert.strictEqual(stacked[1].x1, stacked[0].x1, 'so the two lines share a left edge');
}
{
  // ...and the rest of the alignment is load-bearing too: `horizontalLabelOffset` reads `vertical` and
  // `verticalWasUndefined` for its one special case -- an outside-anchored label whose vertical was
  // INFERRED as `'next'` is centred on the previous box instead of pushed clear of the node. Replacing
  // the whole object with just the horizontal loses that.
  const pair = build([
    { t: 'aaa', position: { vertical: 'middle', horizontal: 'centre' } },
    { t: 'bbb', position: { horizontal: 'outside-left' } },
  ]).labelWidgetDefs;
  assert.strictEqual(pair[1].x1, -7,
    'the outside label is centred on the previous box, not pushed clear of the node');
  assert.strictEqual((pair[1].x1 + pair[1].x2) / 2, (pair[0].x1 + pair[0].x2) / 2,
    'which is what "continue the previous column" means');
}
console.log('MODULE: all assertions passed');
