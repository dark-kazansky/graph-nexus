/**
 * Persisted suite for `src/glyphWidgets.js` (1 importer), artifact 23046-23159:
 * `ZI -> describeGlyphWidget`, `DI -> glyphOffsetsAndSelfLink`, `OI -> describeNodeGlyphs`,
 * `FI -> describeBubbleGlyphs`, `CI`/`SI` -> `BASE_GLYPH_INSET`/`NON_AUTO_EXTRA_INSET`,
 * `PI` -> the sub-id separator.
 *
 * This module turns a glyph's *position* into a *widget*, and produces the self-link anchor the
 * glyphs displace. Almost everything in it is a pair of numbers that a wrong answer would also
 * produce, so every fixture is asserted as an exact tuple and none as "finite" or "positive".
 *
 * Fixture policy:
 *  - **`halfWidth` is 80 and `halfHeight` 40**, never equal. Half the arithmetic here reads one
 *    extent where it means the other, and a square node hides all of it. The round-open-combo path
 *    overwrites `halfHeight` with `halfWidth`, which is only visible on a non-square node.
 *  - **`xoff` is 3 and `yoff` 7**, never equal, for the same reason — and both differ from the
 *    `secondaryCardinalAdjust` pair, so a widget cannot pick up the right number from the wrong slot.
 *  - **`comboScale` is asserted at both 0 and 1.** The three `interpolate(comboScale, 0, 1, …, 0)`
 *    calls run *to zero*, so at full scale each adjustment vanishes; a fixture at one end only cannot
 *    tell an adjustment that is switched off from one that is absent.
 *  - **`e` is 2 or 3, never 1**, wherever a scale is threaded, and the item's own `e` differs from the
 *    glyph's.
 *
 * Two things that read as surprising are pinned deliberately:
 *  1. `hasUsableDimensions` is **not** "is auto-sized" — it is true for a fixed size too. It is the
 *     corrected predicate described in the header of `tests/node-widgets.mjs`, and it decides the
 *     extra glyph inset and the legacy one-pixel nudge, so a sized node gets the *smaller* inset.
 *  2. A **fully-dimensioned open combo still moves with `comboScale`**, by half a glyph radius at
 *     full scale. The extent shrink is gated on the node being unsized; the radial inset is not.
 *     Asserted both ways, because "such combos ignore comboScale" is the natural and wrong reading.
 *
 * Run: node core-glyph-widgets.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  describeGlyphWidget, glyphOffsetsAndSelfLink, describeNodeGlyphs, describeBubbleGlyphs,
} from '../src/render/glyphWidgets.js';
import {
  PrimitiveType, ID_SUFFIX_SEPARATOR, STYLE, DEFAULT_OPEN_COMBO_STYLE,
} from '../src/core/constants.js';
import { NAMED_COLORS } from '../src/core/color.js';

globalThis.document = {
  body: { appendChild() {}, removeChild() {} },
  createElement() {
    return {
      style: {}, appendChild() {}, removeChild() {},
      set innerHTML(_v) {}, offsetHeight: 10, parentNode: null, parentElement: null,
    };
  },
};

/** Six pixels per character at the 26pt reference size, as in `node-widgets.mjs`. */
const ctx = { font: '', measureText: text => ({ width: String(text).length * 6 }) };
const FONTS = { text: 'T-Face', icon: 'I-Face' };
const near = (actual, expected, what) => assert.ok(
  Math.abs(actual - expected) < 1e-9,
  `${what}: expected ${expected}, got ${actual}`,
);

/** The offsets pair, with every one of the four numbers distinct. */
const OFFSETS = { xoff: 3, yoff: 7, secondaryCardinalAdjust: { dx: 11, dy: 13 } };
/** A bordered glyph's radius: base 9 plus half the 2px border. */
const R = 10;
const HALF_W = 80;
const HALF_H = 40;

const shapeOf = (over = {}) => ({
  isRect: true, isOpenCombo: false, halfWidth: HALF_W, halfHeight: HALF_H, e: 1, ...over,
});
/** An open combo at a given `comboScale`, with the item's own scale distinct from the glyph's. */
const comboShape = (comboScale, over = {}) => shapeOf({
  isOpenCombo: true, openCombo: { comboScale, meanRadius: 0 }, ...over,
});

// --- exported constants used below ----------------------------------------------------------------
{
  assert.strictEqual(STYLE.baseRadius, 27, 'the nominal node radius the combo maths scales against');
  assert.strictEqual(STYLE.selfLinkOff, 34);
  assert.strictEqual(STYLE.glyphBorderWidth, 2);
  assert.strictEqual(STYLE.glyphBaseRadius, 9);
  assert.strictEqual(DEFAULT_OPEN_COMBO_STYLE.w, 0);
  assert.strictEqual(DEFAULT_OPEN_COMBO_STYLE.bw, 1);
}

// =================================================================================================
// describeGlyphWidget
// =================================================================================================

// --- a plain rectangular node ---------------------------------------------------------------------
{
  const RECT = shapeOf();
  // The extents are the half-extents net of the insets, per axis: 80 - 3 and 40 - 7.
  // A CORNER additionally picks up the secondary adjustment, and the vertical negation for north is
  // applied after it — so `ne` is -(33 + 13) and 77 + 11.
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 'ne', c: '#f00' }, OFFSETS, RECT, 0, 'g1', true),
    { id: 'g1', type: PrimitiveType.circle, x: HALF_W - 3 + 11, y: -(HALF_H - 7) - 13, r: R },
  );
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 'sw', c: '#f00' }, OFFSETS, RECT, 0, 'g2', true),
    { id: 'g2', type: PrimitiveType.circle, x: -(HALF_W - 3 + 11), y: HALF_H - 7 + 13, r: R },
  );
  // A CARDINAL takes no secondary adjustment, and each axis reads its own inset.
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, RECT, 0, 'g3', true),
    { id: 'g3', type: PrimitiveType.circle, x: 77, y: 0, r: R },
  );
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 'n', c: '#f00' }, OFFSETS, RECT, 0, 'g4', true),
    { id: 'g4', type: PrimitiveType.circle, x: 0, y: -33, r: R },
  );
  // The id is passed straight through, and the radius is the glyph's — 18 for an unbordered pair,
  // 20 at `e` of 2, so the widget's `r` is not a constant.
  assert.strictEqual(describeGlyphWidget({ p: 'n', c: '#f00', b: null }, OFFSETS, RECT, 0, 'g', true).r, 9);
  assert.strictEqual(describeGlyphWidget({ p: 'n', c: '#f00', e: 2 }, OFFSETS, RECT, 0, 'g', true).r, 20);
}

// --- the diagonal correction, and the sized flag --------------------------------------------------
{
  const CIRCLE = shapeOf({ isRect: false });
  // `sized` is passed to `compassGlyphOffset` as `skipDiagonalCorrection`, so a SIZED node gets no
  // correction and an UNSIZED one has its cardinals pushed out to the circle through the corners.
  assert.strictEqual(describeGlyphWidget({ p: 'n', c: '#f00' }, OFFSETS, CIRCLE, 0, 'g', true).y, -33);
  near(
    describeGlyphWidget({ p: 'n', c: '#f00' }, OFFSETS, CIRCLE, 0, 'g', false).y,
    -33 * Math.SQRT2,
    'an unsized circular node scales its cardinals by root 2',
  );
  // ...and the correction is on the CARDINAL's own axis, so `e` moves in x by the x extent.
  near(
    describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, CIRCLE, 0, 'g', false).x,
    77 * Math.SQRT2,
    'the horizontal cardinal scales in x',
  );
  // A corner is already on that circle and is left alone, sized or not.
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 'ne', c: '#f00' }, OFFSETS, CIRCLE, 0, 'g', false),
    describeGlyphWidget({ p: 'ne', c: '#f00' }, OFFSETS, CIRCLE, 0, 'g', true),
  );
  // A rectangle never gets the correction, whatever `sized` says.
  assert.strictEqual(describeGlyphWidget({ p: 'n', c: '#f00' }, OFFSETS, shapeOf(), 0, 'g', false).y, -33);
}

// --- a numeric position goes through glyphOffset ---------------------------------------------------
{
  const CIRCLE = shapeOf({ isRect: false });
  // A finite `p` is an ANGLE, not a compass point, so it reaches `glyphOffset`. On a non-rect node
  // with `sized` true, `useMinExtent` is set and the circle takes the SMALLER extent: min(77, 33).
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 90, c: '#f00' }, OFFSETS, CIRCLE, 0, 'g', true),
    // `-0`, not `0`: the y component is negated after `sin`, and `sin(0)` is `+0`. Recorded as found,
    // because `deepStrictEqual` distinguishes them and the compass branch gives `+0` here.
    { id: 'g', type: PrimitiveType.circle, x: 33, y: -0, r: R },
  );
  // Unsized, the same node takes root-2 times the WIDTH — which is the branch that ignores
  // `halfHeight` entirely, and only a non-square fixture can tell the two apart.
  near(
    describeGlyphWidget({ p: 90, c: '#f00' }, OFFSETS, CIRCLE, 0, 'g', false).x,
    Math.SQRT2 * 77,
    'the unsized circle is sized from the width alone',
  );
  // Due north, so the negation for screen y shows.
  near(describeGlyphWidget({ p: 0, c: '#f00' }, OFFSETS, CIRCLE, 0, 'g', true).y, -33, 'north is negative y');
  // 0 is a finite position: it must NOT fall through to the compass branch, where `'n'` would be
  // looked for in the number. The trigonometric route leaves a floating-point residue in x that the
  // compass route does not, which is itself the evidence that this went through `glyphOffset`.
  const atZero = describeGlyphWidget({ p: 0, c: '#f00' }, OFFSETS, CIRCLE, 0, 'g', true);
  assert.strictEqual(atZero.y, -33, 'due north on the min extent');
  assert.strictEqual(atZero.x, 2.0206672185931327e-15, 'via cos, not via the compass table');
  assert.notStrictEqual(atZero.x, 0, 'so a compass reading of 0 would be visible');
  // A rectangular node with a numeric position goes to `rectEdgeOffset` instead: at 90 degrees x is
  // pinned to the extent and y is exactly 0 rather than a negative hair.
  const onRect = describeGlyphWidget({ p: 90, c: '#f00' }, OFFSETS, shapeOf(), 0, 'g', true);
  assert.strictEqual(onRect.x, 77);
  assert.ok(Object.is(onRect.y, 0), 'the due-east guard gives exactly +0');

  // An explicit `r` overrides the node's geometry entirely — but only when the node is NOT an open
  // combo, because that argument is forced to `undefined` for a combo.
  assert.strictEqual(describeGlyphWidget({ p: 90, c: '#f00', r: 50 }, OFFSETS, CIRCLE, 0, 'g', true).x, 50);
  assert.strictEqual(
    describeGlyphWidget({ p: 0, c: '#f00', r: 50 }, OFFSETS, CIRCLE, 0, 'g', true).y, -50,
    'the explicit radius is used in both axes',
  );
}

// --- the open-combo shrink ------------------------------------------------------------------------
{
  // A SIZED open combo: the extent shrink is skipped, so the extents stay at 80 - 3 and 40 - 7 —
  // but the radial inset is NOT skipped, so the glyph still moves with `comboScale`. At full scale
  // it is pushed out by half a glyph radius.
  assert.strictEqual(
    describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, comboShape(1), 0, 'g', true).x,
    77 + R / 2,
    'a sized open combo still moves with comboScale',
  );
  assert.strictEqual(
    describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, comboShape(0), 0, 'g', true).x,
    77,
    'and sits at the plain offset at zero scale',
  );
  // The inset scales with the glyph, since it is half the glyph's own radius.
  assert.strictEqual(
    describeGlyphWidget({ p: 'e', c: '#f00', e: 2 }, OFFSETS, comboShape(1), 0, 'g', true).x,
    77 + 20 / 2,
  );
  // The inset follows the radial direction, so on a corner it splits between the axes rather than
  // moving x alone.
  const corner = describeGlyphWidget({ p: 'ne', c: '#f00' }, OFFSETS, comboShape(1), 0, 'g', true);
  const plainCorner = describeGlyphWidget({ p: 'ne', c: '#f00' }, OFFSETS, comboShape(0), 0, 'g', true);
  assert.ok(corner.x > plainCorner.x && corner.y < plainCorner.y, 'the inset pushes out diagonally');
  near(
    Math.hypot(corner.x - plainCorner.x, corner.y - plainCorner.y), R / 2,
    'and by exactly half a radius',
  );

  // An UNSIZED rectangular open combo: the extents are rewritten. At full scale the interpolation
  // returns 0 and the extents become the plain half-extents — the insets are added back.
  assert.strictEqual(
    describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, comboShape(1), 0, 'g', false).x,
    HALF_W + R / 2,
    'at full scale the shrink vanishes and the inset remains',
  );
  assert.strictEqual(
    describeGlyphWidget({ p: 'n', c: '#f00' }, OFFSETS, comboShape(1), 0, 'g', false).y,
    -(HALF_H + R / 2),
  );
  // At zero scale the extents are shrunk by `(off / baseRadius) * halfExtent`, per axis. The two
  // axes use their own offsets, so 3/27 of 80 horizontally and 7/27 of 40 vertically.
  near(
    describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, comboShape(0), 0, 'g', false).x,
    HALF_W - (3 / 27) * HALF_W,
    'the horizontal shrink is xoff / baseRadius of the half-width',
  );
  near(
    describeGlyphWidget({ p: 'n', c: '#f00' }, OFFSETS, comboShape(0), 0, 'g', false).y,
    -(HALF_H - (7 / 27) * HALF_H),
    'and the vertical shrink uses yoff and the half-height',
  );
}

// --- the round open combo -------------------------------------------------------------------------
{
  // A ROUND open combo gets an extra radial-slack term, and then `halfHeight` is overwritten with
  // `halfWidth` so the box is squared up. It also goes through `glyphOffset` rather than the compass
  // branch, even for a compass position.
  const round = (comboScale, itemScale = 1) =>
    comboShape(comboScale, { isRect: false, e: itemScale });

  // At zero scale: the shrunk width, plus `(root2 - 1) * (baseRadius - xoff)` scaled by the item's
  // own `e`. Both extents then equal that, which is what a due-east and a due-north glyph agreeing
  // in magnitude demonstrates — on a node whose half-extents are 80 and 40.
  const slack = (Math.SQRT2 - 1) * (STYLE.baseRadius - 3);
  const shrunkWidth = HALF_W - (3 / 27) * HALF_W;
  const east = describeGlyphWidget({ p: 90, c: '#f00' }, OFFSETS, round(0), 0, 'g', false);
  const north = describeGlyphWidget({ p: 0, c: '#f00' }, OFFSETS, round(0), 0, 'g', false);
  near(east.x, shrunkWidth + slack, 'the radial slack is added to the width');
  near(north.y, -(shrunkWidth + slack), 'and the height is overwritten with it');
  near(east.x, -north.y, 'a round combo is square, whatever the node measured');

  // The slack term carries the ITEM's scale, unlike the shrink terms.
  near(
    describeGlyphWidget({ p: 90, c: '#f00' }, OFFSETS, round(0, 3), 0, 'g', false).x,
    shrunkWidth + 3 * slack,
    "the slack is scaled by the item's own e",
  );
  // At full scale every combo term vanishes except the inset. Note the glyph's RADIUS is itself
  // scaled by the combo context — `effectiveScale` ramps it by the combo's `e` — so at an item scale
  // of 3 the radius is 30 and the inset 15, not 5.
  near(
    describeGlyphWidget({ p: 90, c: '#f00' }, OFFSETS, round(1, 3), 0, 'g', false).x,
    HALF_W + (3 * R) / 2,
    'at full scale only the inset survives, at the combo-scaled radius',
  );
  assert.strictEqual(describeGlyphWidget({ p: 90, c: '#f00' }, OFFSETS, round(1, 3), 0, 'g', false).r, 30);
  near(
    describeGlyphWidget({ p: 90, c: '#f00' }, OFFSETS, round(1, 1), 0, 'g', false).x,
    HALF_W + R / 2,
    'and at an item scale of 1 the inset is half the plain radius',
  );
  // A round open combo takes the `glyphOffset` path even for a COMPASS position, so `'e'` is read as
  // 90 degrees and lands on the circle rather than on the corner-adjusted edge. `useMinExtent` is
  // irrelevant there because `isOpenCombo` forces the min branch anyway, and the two extents agree.
  const compassOnRound = describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, round(0), 0, 'g', false);
  near(compassOnRound.x, east.x, 'a compass point on a round combo is treated as an angle');
  near(compassOnRound.y, 0);
  // A SIZED round open combo skips the shrink but keeps the angle treatment and the inset.
  near(
    describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, round(1), 0, 'g', true).x,
    Math.min(77, 33) + R / 2,
    'a sized round combo takes the min of its unrewritten extents',
  );
}

// --- pill geometry --------------------------------------------------------------------------------
{
  const RECT = shapeOf();
  // A `glyphWidth` makes the widget a rounded rect of that width and twice the radius in height,
  // positioned so it grows AWAY from the node.
  //
  // `right` (the default): the LEFT edge sits at the anchor minus a radius.
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, RECT, 50, 'g', true),
    {
      id: 'g',
      type: PrimitiveType.rectangle,
      x1: 77 - R, y1: -R, x2: 77 - R + 50, y2: R,
      cornerRadii: [R, R, R, R],
    },
  );
  // `left`: the RIGHT edge sits at the anchor plus a radius, so the pill extends leftward.
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 'w', c: '#f00' }, OFFSETS, RECT, 50, 'g', true),
    {
      id: 'g',
      type: PrimitiveType.rectangle,
      x1: -77 + R - 50, y1: -R, x2: -77 + R, y2: R,
      cornerRadii: [R, R, R, R],
    },
  );
  // `centre`: centred on the anchor. The vertical bounds come from the anchor's own y.
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 'n', c: '#f00' }, OFFSETS, RECT, 50, 'g', true),
    {
      id: 'g',
      type: PrimitiveType.rectangle,
      x1: -25, y1: -33 - R, x2: 25, y2: -33 + R,
      cornerRadii: [R, R, R, R],
    },
  );
  // The three cases are genuinely different: no two of the three left edges agree, and the centred
  // one is the only one whose extent is symmetric about the anchor.
  const eastPill = describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, RECT, 50, 'g', true);
  const northPill = describeGlyphWidget({ p: 'n', c: '#f00' }, OFFSETS, RECT, 50, 'g', true);
  assert.strictEqual(eastPill.x2 - eastPill.x1, 50, 'the pill is exactly glyphWidth wide');
  assert.strictEqual(northPill.x1 + northPill.x2, 0);
  assert.strictEqual(eastPill.y2 - eastPill.y1, 2 * R, 'and twice the radius tall');
  // The corner radii scale with the glyph, all four of them.
  assert.deepStrictEqual(
    describeGlyphWidget({ p: 'e', c: '#f00', e: 2 }, OFFSETS, RECT, 50, 'g', true).cornerRadii,
    [20, 20, 20, 20],
  );
  // A falsy `glyphWidth` is a circle, not a zero-width pill — the test is on the value, not on
  // whether the argument was supplied.
  assert.strictEqual(describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, RECT, 0, 'g', true).type,
    PrimitiveType.circle);
  assert.strictEqual(describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, RECT, undefined, 'g', true).type,
    PrimitiveType.circle);
  assert.strictEqual(describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, RECT, 1, 'g', true).type,
    PrimitiveType.rectangle);
  assert.deepStrictEqual(
    Object.keys(describeGlyphWidget({ p: 'e', c: '#f00' }, OFFSETS, RECT, 0, 'g', true)),
    ['id', 'type', 'x', 'y', 'r'],
  );
}

// =================================================================================================
// glyphOffsetsAndSelfLink
// =================================================================================================

// --- the insets -----------------------------------------------------------------------------------
{
  const shape = (over = {}) => ({
    halfWidth: HALF_W, halfHeight: HALF_H, hasContent: false,
    isOpenCombo: false, isRect: false, e: 1, ...over,
  });
  const offsetsFor = (item, over, legacy = false) =>
    glyphOffsetsAndSelfLink(item, shape(over), legacy).glyphOffsetInfo;

  // The base inset is 3 on both axes. An UNSIZED non-rectangular node gains 2 more, because the
  // outline bows away from the box corners.
  assert.deepStrictEqual(offsetsFor({}, {}), {
    xoff: 5, yoff: 5, secondaryCardinalAdjust: { dx: 0, dy: 0 },
  });
  // A SIZED node does NOT — this is the corrected predicate, which is true for a fixed size. A node
  // with real dimensions takes the smaller inset, which is the behaviour the inverted port got
  // backwards.
  assert.deepStrictEqual(offsetsFor({ w: 10, h: 20 }, {}), {
    xoff: 3, yoff: 3, secondaryCardinalAdjust: { dx: 0, dy: 0 },
  });
  assert.deepStrictEqual(offsetsFor({ w: 'auto', h: 'auto' }, {}).xoff, 3, "'auto' counts as usable");
  // ...and one missing, non-numeric or NaN dimension makes it unsized again — EITHER one, so the
  // predicate cannot be reading the same axis twice.
  assert.strictEqual(offsetsFor({ w: 10 }, {}).xoff, 5, 'a missing height is enough');
  assert.strictEqual(offsetsFor({ h: 10 }, {}).xoff, 5, 'and so is a missing width');
  assert.strictEqual(offsetsFor({ w: 10, h: NaN }, {}).xoff, 5);
  assert.strictEqual(offsetsFor({ w: NaN, h: 10 }, {}).xoff, 5);
  assert.strictEqual(offsetsFor({ w: 10, h: '20' }, {}).xoff, 5);
  assert.strictEqual(offsetsFor({ w: '10', h: 20 }, {}).xoff, 5);
  // A RECTANGLE never gains the extra inset, sized or not.
  assert.strictEqual(offsetsFor({}, { isRect: true }).xoff, 3);

  // Content lifts corner glyphs by a flat -8, and an unsized non-rect node with content also gains
  // the extra inset on BOTH components of the secondary adjustment.
  assert.deepStrictEqual(offsetsFor({}, { hasContent: true }).secondaryCardinalAdjust, { dx: 2, dy: -6 });
  assert.deepStrictEqual(
    offsetsFor({ w: 10, h: 20 }, { hasContent: true }).secondaryCardinalAdjust,
    { dx: 0, dy: -8 },
    'a sized node gets the lift but not the extra inset',
  );
  assert.deepStrictEqual(offsetsFor({}, { isRect: true, hasContent: true }).secondaryCardinalAdjust,
    { dx: 0, dy: -8 });

  // The legacy nudge: one further pixel on each axis, for a fully-dimensioned NON-combo only.
  assert.strictEqual(offsetsFor({ w: 10, h: 20 }, {}, true).xoff, 4);
  assert.strictEqual(offsetsFor({ w: 10, h: 20 }, {}, true).yoff, 4);
  assert.strictEqual(offsetsFor({}, {}, true).xoff, 5, 'not for an unsized node');
  assert.strictEqual(
    offsetsFor({ w: 10, h: 20, oc: { w: 60, bw: 4 } }, { isOpenCombo: true }, true).xoff, 3,
    'and not for an open combo',
  );
}

// --- the self-link anchor, ordinary shape ---------------------------------------------------------
{
  const shape = (over = {}) => ({
    halfWidth: HALF_W, halfHeight: HALF_H, hasContent: false,
    isOpenCombo: false, isRect: false, e: 1, ...over,
  });
  const linkFor = (item, over, legacy = false) =>
    glyphOffsetsAndSelfLink(item, shape(over), legacy).selfLinkInfo;

  // The node's top-left corner, moved in by the insets net of the secondary adjustment. The two axes
  // use their own numbers, so a non-square node shows an axis swap.
  assert.deepStrictEqual(linkFor({}, {}), { e: 1, x: -HALF_W + 5, y: -HALF_H + 5, w: false });
  assert.deepStrictEqual(linkFor({ w: 10, h: 20 }, {}), { e: 1, x: -77, y: -37, w: false });
  // The secondary adjustment is SUBTRACTED, so the content lift of -8 moves the anchor DOWN by 8 and
  // the dx of 2 moves it left by 2.
  // (The lift is -8 plus the extra inset of 2, so `dy` is -6 by the time it is read here.)
  assert.deepStrictEqual(linkFor({}, { hasContent: true }),
    { e: 1, x: -HALF_W + (5 - 2), y: -HALF_H + (5 - -6), w: false });
  // A SIZED node with content gets the full -8, which separates the lift from the extra inset.
  assert.deepStrictEqual(linkFor({ w: 10, h: 20 }, { hasContent: true }),
    { e: 1, x: -HALF_W + 3, y: -HALF_H + (3 - -8), w: false });
  // A rectangular OPEN COMBO takes this branch too, because the combo branch also requires non-rect.
  assert.deepStrictEqual(
    linkFor({ oc: { w: 60, bw: 4 } }, { isOpenCombo: true, isRect: true }),
    { e: 1, x: -77, y: -37, w: false },
  );
  assert.deepStrictEqual(Object.keys(linkFor({}, {})), ['e', 'x', 'y', 'w']);
}

// --- the self-link anchor, round open combo -------------------------------------------------------
{
  const roundCombo = (oc) => glyphOffsetsAndSelfLink(
    { oc },
    { halfWidth: HALF_W, halfHeight: HALF_H, hasContent: false, isOpenCombo: true, isRect: false, e: 1 },
    false,
  ).selfLinkInfo;

  // Derived independently: the combo's own border, taken as a half-diagonal, scaled by the ratio of
  // the node's half-width to the nominal radius over the ratio of the combo's own half-width to it.
  const nodeWidthRatio = HALF_W / STYLE.baseRadius;
  const expected = (w, bw) => {
    const borderHalfDiagonal = (w + bw) / 2 / Math.SQRT2;
    const pushOut = (borderHalfDiagonal * nodeWidthRatio) / (w / 2 / STYLE.baseRadius);
    // The insets are the OUTER ones with the extra inset taken back off: 5 - 2 on each axis.
    return { e: nodeWidthRatio, x: -pushOut - 3, y: -pushOut - 3, w: false };
  };
  const built = roundCombo({ w: 60, bw: 4 });
  near(built.e, nodeWidthRatio, 'the anchor scales with the node');
  near(built.x, expected(60, 4).x, 'pushed out along the diagonal');
  near(built.y, expected(60, 4).y);
  near(built.x, built.y, 'the push-out is diagonal, so both axes move alike');
  assert.strictEqual(built.w, false);
  // The two axes are equal here, so a separate fixture proves the inset really is subtracted: a
  // wider border pushes further out.
  assert.ok(roundCombo({ w: 60, bw: 40 }).x < built.x, 'a thicker combo border pushes further');
  // The border width defaults to the shared open-combo style rather than to zero.
  near(roundCombo({ w: 60 }).x, expected(60, DEFAULT_OPEN_COMBO_STYLE.bw).x,
    'an absent bw takes the shared default of 1');
  // A wider combo lowers the ratio it is divided by, so the push-out shrinks.
  assert.ok(roundCombo({ w: 120, bw: 4 }).x > built.x, 'a wider combo pushes less, per unit of border');
  // The half-diagonal is the point: it is the border over root 2, not the border itself.
  near(
    roundCombo({ w: 60, bw: 4 }).x,
    -((64 / 2 / Math.SQRT2) * nodeWidthRatio) / (60 / 2 / STYLE.baseRadius) - 3,
    'the border is halved and divided by root 2',
  );
}

// =================================================================================================
// describeNodeGlyphs
// =================================================================================================

const OPTS = { selfLinks: true, legacyShapeNodeBehaviour: false };
const NODE_SHAPE = {
  halfWidth: HALF_W, halfHeight: HALF_H, hasContent: false,
  isOpenCombo: false, isRect: true, e: 1,
};

// --- no glyphs ------------------------------------------------------------------------------------
{
  // With neither glyphs nor self-links nothing is computed at all — `selfLinkInfo` is absent, and
  // the key is still present so callers can destructure.
  const bare = describeNodeGlyphs({ id: 'n1' }, NODE_SHAPE, ctx, FONTS,
    { selfLinks: false, legacyShapeNodeBehaviour: false });
  assert.deepStrictEqual(bare, { selfLinkInfo: undefined });
  assert.strictEqual('glyphWidgetDefs' in bare, false, 'no widget list when there are no glyphs');
  // With self-links on, the anchor is produced even though there are no glyphs.
  assert.deepStrictEqual(
    describeNodeGlyphs({ id: 'n1' }, NODE_SHAPE, ctx, FONTS, OPTS),
    { selfLinkInfo: { e: 1, x: -77, y: -37, w: false } },
  );
  // An empty glyph LIST is falsy-ish only if absent; `[]` is truthy, so it takes the full path.
  const empty = describeNodeGlyphs({ id: 'n1', g: [] }, NODE_SHAPE, ctx, FONTS, OPTS);
  assert.deepStrictEqual(empty.glyphWidgetDefs, []);
  assert.deepStrictEqual(empty.glyphBounds, { bottom: 0 });
  // An open combo reads its glyphs from `oc.g`, not from `g`.
  const comboShapeHere = { ...NODE_SHAPE, isOpenCombo: true, openCombo: { comboScale: 1, meanRadius: 0 } };
  assert.strictEqual(
    describeNodeGlyphs({ id: 'n1', g: [{ c: '#f00', p: 'n' }], oc: { w: 60, bw: 4 } },
      comboShapeHere, ctx, FONTS, OPTS).glyphWidgetDefs,
    undefined,
    "a combo ignores the item's own glyph list",
  );
  assert.strictEqual(
    describeNodeGlyphs({ id: 'n1', oc: { w: 60, bw: 4, g: [{ c: '#f00', p: 'n' }] } },
      comboShapeHere, ctx, FONTS, OPTS).glyphWidgetDefs.length,
    1,
  );
}

// --- widgets, ids, and the two accumulators -------------------------------------------------------
{
  const built = describeNodeGlyphs(
    {
      id: 'n1',
      w: 10,
      h: 20,
      g: [{ p: 'ne', c: '#f00' }, { p: 'sw', c: '#0f0', r: 50 }, { p: 'n' }],
    },
    NODE_SHAPE, ctx, FONTS, OPTS,
  );
  // The third glyph has no colour, no font icon and no image, so it is a placeholder and is skipped.
  assert.strictEqual(built.glyphWidgetDefs.length, 2);
  // Each of the three properties alone makes a glyph drawable.
  for (const glyph of [{ p: 'n', c: '#f00' }, { p: 'n', fi: { t: 'x' } }, { p: 'n', u: 'pic.png' }]) {
    assert.strictEqual(
      describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [glyph] }, NODE_SHAPE, ctx, FONTS, OPTS)
        .glyphWidgetDefs.length,
      1,
      `a glyph with only ${Object.keys(glyph).filter(k => k !== 'p')} is drawable`,
    );
  }
  assert.strictEqual(
    describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 'n', t: 'text-only' }] },
      NODE_SHAPE, ctx, FONTS, OPTS).glyphWidgetDefs.length,
    0,
    'text alone is not enough',
  );
  // The id is the item id, the separator, the POSITION, and the radius when one was given.
  assert.deepStrictEqual(built.glyphWidgetDefs.map(w => w.id), [
    `n1${ID_SUFFIX_SEPARATOR}ne`, `n1${ID_SUFFIX_SEPARATOR}sw-50`,
  ]);
  // The style is merged onto the widget, and `content` is present even when undefined.
  assert.deepStrictEqual(built.glyphWidgetDefs[0], {
    id: `n1${ID_SUFFIX_SEPARATOR}ne`,
    type: PrimitiveType.circle,
    x: 77, y: -37, r: R,
    fill: '#f00',
    border: { colour: NAMED_COLORS.graphviz, width: 2 },
    content: undefined,
  });
  // The node is sized, so `xoff` is 3 and no secondary adjustment applies — the corner sits at the
  // plain inset extents.
  assert.deepStrictEqual(built.glyphWidgetDefs[1].x, -77);
  assert.deepStrictEqual(built.glyphWidgetDefs[1].y, 37);

  // `bottom` excludes glyphs with an explicit radius, so the `sw` glyph at y 37 does NOT raise it.
  assert.deepStrictEqual(built.glyphBounds, { bottom: 0 });
  // Without the radius, the same glyph does raise it — to its own y plus r.
  const noRadius = describeNodeGlyphs(
    { id: 'n1', w: 10, h: 20, g: [{ p: 'sw', c: '#0f0' }] }, NODE_SHAPE, ctx, FONTS, OPTS,
  );
  assert.deepStrictEqual(noRadius.glyphBounds, { bottom: 37 + R });
  // ...and `bottom` is a maximum seeded at 0, so a glyph entirely above the centre leaves it at 0.
  assert.deepStrictEqual(
    describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 'n', c: '#0f0' }] },
      NODE_SHAPE, ctx, FONTS, OPTS).glyphBounds,
    { bottom: 0 },
  );
  // The largest of several is taken.
  assert.deepStrictEqual(
    describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 's', c: '#0f0' }, { p: 'sw', c: '#0f0', e: 2 }] },
      NODE_SHAPE, ctx, FONTS, OPTS).glyphBounds,
    { bottom: 37 + 20 },
  );

  // `maxOverlapScale`: the largest `e` among glyphs in the TOP-LEFT quadrant multiplies the
  // self-link's `e`.
  assert.strictEqual(
    describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 'nw', c: '#f00', e: 3 }] },
      NODE_SHAPE, ctx, FONTS, OPTS).selfLinkInfo.e,
    3,
  );
  // A glyph with the same `e` anywhere else does NOT, which is what makes the quadrant test load
  // bearing rather than decorative. `n` and `w` are the boundary cases: each has exactly one
  // coordinate at 0, and the test is strict, so neither counts.
  for (const position of ['ne', 'se', 'sw', 'n', 'w', 's', 'e']) {
    assert.strictEqual(
      describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: position, c: '#f00', e: 3 }] },
        NODE_SHAPE, ctx, FONTS, OPTS).selfLinkInfo.e,
      1,
      `a glyph at ${position} does not displace the self-link`,
    );
  }
  // The accumulator starts at 1, so an `e` below 1 cannot shrink the anchor.
  assert.strictEqual(
    describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 'nw', c: '#f00', e: 0.5 }] },
      NODE_SHAPE, ctx, FONTS, OPTS).selfLinkInfo.e,
    1,
  );
  // The largest of several in the quadrant wins, not the last.
  assert.strictEqual(
    describeNodeGlyphs(
      { id: 'n1', w: 10, h: 20, g: [{ p: 'nw', c: '#f00', e: 4 }, { p: 'nw', c: '#0f0', e: 2 }] },
      NODE_SHAPE, ctx, FONTS, OPTS,
    ).selfLinkInfo.e,
    4,
  );
  // With self-links off there is no anchor to multiply, and the widgets are still produced.
  const noLink = describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 'nw', c: '#f00', e: 3 }] },
    NODE_SHAPE, ctx, FONTS, { selfLinks: false, legacyShapeNodeBehaviour: false });
  assert.strictEqual(noLink.glyphWidgetDefs.length, 1);
  assert.strictEqual(noLink.selfLinkInfo.e, 3, 'the offsets are computed for the glyphs anyway');
}

// --- a wide glyph becomes a pill, with a border allowance ------------------------------------------
{
  const wide = describeNodeGlyphs(
    { id: 'n1', w: 10, h: 20, g: [{ p: 'e', c: '#f00', t: 'HELLO', w: true }] },
    NODE_SHAPE, ctx, FONTS, OPTS,
  );
  const widget = wide.glyphWidgetDefs[0];
  assert.strictEqual(widget.type, PrimitiveType.rectangle);
  // `glyphContent` gives a `glyphWidth` of max(measured, scaledRadius) + the bordered radius. The
  // text measures round(5 * 6 * 9 / 26) = 10, the scaled base radius is 9, and the radius is 10.
  // The widget then adds HALF the border allowance: glyphBorderWidth * scale / 2 = 1.
  assert.strictEqual(widget.x2 - widget.x1, 10 + 10 + 1, 'the pill carries half a border allowance');
  assert.strictEqual(widget.x1, 77 - R, 'and grows rightward from the anchor');
  assert.strictEqual(widget.y2 - widget.y1, 2 * R);
  assert.deepStrictEqual(widget.cornerRadii, [R, R, R, R]);
  // The content travels with it.
  assert.strictEqual(widget.content.text, 'HELLO');
  assert.strictEqual(widget.content.size, 9);
  // The border allowance scales with the glyph, so a doubled glyph gains twice as much.
  const big = describeNodeGlyphs(
    { id: 'n1', w: 10, h: 20, g: [{ p: 'e', c: '#f00', t: 'HELLO', w: true, e: 2 }] },
    NODE_SHAPE, ctx, FONTS, OPTS,
  ).glyphWidgetDefs[0];
  // At `e` of 2 the text measures round(5 * 6 * 18 / 26) = 21, the radius is 20 and half the
  // allowance is 2.
  assert.strictEqual(big.x2 - big.x1, 21 + 20 + 2, 'twice the scale, twice the allowance');
  // A pill IS eligible for the quadrant test and for `bottom`, via its own corners.
  const westPill = describeNodeGlyphs(
    { id: 'n1', w: 10, h: 20, g: [{ p: 'nw', c: '#f00', t: 'HELLO', w: true, e: 3 }] },
    NODE_SHAPE, ctx, FONTS, OPTS,
  );
  assert.strictEqual(westPill.glyphWidgetDefs[0].type, PrimitiveType.rectangle);
  assert.strictEqual(westPill.selfLinkInfo.e, 3, 'a pill in the top-left quadrant counts');
  // ...and a pill's quadrant test reads BOTH of its own top-left coordinates. A `sw` pill has
  // `x1 < 0` but `y1 > 0`, so it does not count — which is the fixture that stops the test being
  // narrowed to x alone, or widened to an `||`.
  assert.strictEqual(
    describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 'sw', c: '#f00', t: 'HI', w: true, e: 3 }] },
      NODE_SHAPE, ctx, FONTS, OPTS).selfLinkInfo.e,
    1,
    'a pill below the centre does not displace the self-link',
  );
  // A CENTRED pill straddles the y axis: `x1 < 0` while `x2 > 0`. It counts, because the test reads
  // the left edge.
  const straddling = describeNodeGlyphs(
    { id: 'n1', w: 10, h: 20, g: [{ p: 'n', c: '#f00', t: 'HELLO', w: true, e: 3 }] },
    NODE_SHAPE, ctx, FONTS, OPTS,
  );
  assert.ok(straddling.glyphWidgetDefs[0].x1 < 0 && straddling.glyphWidgetDefs[0].x2 > 0);
  assert.strictEqual(straddling.selfLinkInfo.e, 3, 'the left edge is what is tested, not the right');
  // A pill entirely to the RIGHT of centre and above it does not count either.
  assert.strictEqual(
    describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 'ne', c: '#f00', t: 'HI', w: true, e: 3 }] },
      NODE_SHAPE, ctx, FONTS, OPTS).selfLinkInfo.e,
    1,
  );
  assert.strictEqual(
    describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 'sw', c: '#f00', t: 'HI', w: true }] },
      NODE_SHAPE, ctx, FONTS, OPTS).glyphBounds.bottom,
    37 + R,
    "a pill's bottom is its own y2",
  );
}

// --- the combo context reaches every sizing call --------------------------------------------------
{
  // A ROUND open combo node, so `effectiveScale` has a context to ramp against. With `comboScale` 1
  // and `meanRadius` 0 the ramp reduces to the combo's own `e`, which is 3 here — so every glyph
  // measurement made *with* the shape differs from one made without it by a factor of 3.
  const COMBO = {
    halfWidth: HALF_W, halfHeight: HALF_H, hasContent: false,
    isOpenCombo: true, isRect: false, e: 3, openCombo: { comboScale: 1, meanRadius: 0 },
  };
  const item = { id: 'n1', oc: { w: 60, bw: 4, g: [{ p: 90, c: '#f00' }] } };
  const built = describeNodeGlyphs(item, COMBO, ctx, FONTS, OPTS);
  // The widget's radius is the glyph's radius under the combo context: 10 * 3.
  assert.strictEqual(built.glyphWidgetDefs[0].r, 30, 'glyphRadius receives the shape');
  // The border width in the merged style is likewise ramped: glyphBorderWidth * 3.
  assert.deepStrictEqual(built.glyphWidgetDefs[0].border, { colour: NAMED_COLORS.graphviz, width: 6 },
    'glyphStyle receives the shape');
  // The style keys sit AFTER the widget keys, so a widget property could not be shadowed by a style
  // one — and the insertion order is fixed.
  assert.deepStrictEqual(
    Object.keys(built.glyphWidgetDefs[0]),
    ['id', 'type', 'x', 'y', 'r', 'fill', 'border', 'content'],
  );

  // The text content is measured under the context too, so its size is the ramped font size.
  const texted = describeNodeGlyphs(
    { id: 'n1', oc: { w: 60, bw: 4, g: [{ p: 90, c: '#f00', t: 'HI', w: true }] } },
    COMBO, ctx, FONTS, OPTS,
  );
  assert.strictEqual(texted.glyphWidgetDefs[0].content.size, 27, 'glyphContent receives the shape');
  assert.strictEqual(texted.glyphWidgetDefs[0].content.wmargin, 12);
  // And the pill's border allowance is `glyphBorderWidth * effectiveScale`, halved — 3 at this scale.
  // The text measures round(2 * 6 * 27 / 26) = 12 and the scaled base radius is 27, so the width
  // budget is 27 and the pill is 27 + 30 + 3 wide.
  assert.strictEqual(texted.glyphWidgetDefs[0].content.width, 12);
  const pill = texted.glyphWidgetDefs[0];
  assert.strictEqual(pill.x2 - pill.x1, 27 + 30 + 3, 'the allowance is scaled by the combo context');

  // `describeNodeGlyphs` passes `sized` on to the widget, and on a NON-rect node that decides the
  // root-2 correction. This combo item has no dimensions, so `sized` is false; adding them flips it.
  const unsizedCombo = describeNodeGlyphs(
    { id: 'n1', oc: { w: 60, bw: 4, g: [{ p: 'n', c: '#f00' }] } }, COMBO, ctx, FONTS, OPTS,
  ).glyphWidgetDefs[0];
  const sizedCombo = describeNodeGlyphs(
    { id: 'n1', w: 10, h: 20, oc: { w: 60, bw: 4, g: [{ p: 'n', c: '#f00' }] } },
    COMBO, ctx, FONTS, OPTS,
  ).glyphWidgetDefs[0];
  assert.notStrictEqual(unsizedCombo.y, sizedCombo.y, 'the sized flag reaches the widget');
  near(unsizedCombo.y, -(HALF_W + 15), 'unsized: the extents are rewritten and squared up');
  // (A sized node also takes the smaller base inset of 3 rather than 5, so its extents are 77 and 37.)
  near(sizedCombo.y, -(Math.min(77, 37) + 15), 'sized: the unrewritten min extent');

  // An explicit glyph radius is IGNORED for an open combo — the argument is forced to `undefined`.
  const withRadius = describeNodeGlyphs(
    { id: 'n1', oc: { w: 60, bw: 4, g: [{ p: 90, c: '#f00', r: 5 }] } }, COMBO, ctx, FONTS, OPTS,
  ).glyphWidgetDefs[0];
  assert.notStrictEqual(withRadius.x, 5, "a combo ignores the glyph's own radius");
  near(withRadius.x, built.glyphWidgetDefs[0].x, 'and places it exactly as if none were given');
  // ...while a non-combo node honours it.
  assert.strictEqual(
    describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: 90, c: '#f00', r: 5 }] },
      { ...NODE_SHAPE, isRect: false }, ctx, FONTS, OPTS).glyphWidgetDefs[0].x,
    5,
  );

  // The overlap scale MULTIPLIES the anchor's own `e` rather than replacing it, which is only visible
  // on a shape whose anchor `e` is not 1 — the round-open-combo branch.
  const displaced = describeNodeGlyphs(
    { id: 'n1', oc: { w: 60, bw: 4, g: [{ p: 315, c: '#f00', e: 3 }] } }, COMBO, ctx, FONTS, OPTS,
  );
  assert.ok(displaced.glyphWidgetDefs[0].x < 0 && displaced.glyphWidgetDefs[0].y < 0,
    'the glyph is in the top-left quadrant');
  near(displaced.selfLinkInfo.e, (HALF_W / STYLE.baseRadius) * 3, 'the two scales multiply');
  assert.notStrictEqual(displaced.selfLinkInfo.e, 3);

  // A NaN position is not finite, so it falls through to the compass branch — where `indexOf` is
  // called on a number and throws. A `typeof` test would send it to `glyphOffset` instead and return
  // a NaN-placed glyph silently.
  assert.throws(
    () => describeNodeGlyphs({ id: 'n1', w: 10, h: 20, g: [{ p: NaN, c: '#f00' }] },
      NODE_SHAPE, ctx, FONTS, OPTS),
    TypeError,
    'a NaN position reaches the compass branch',
  );
}

// =================================================================================================
// describeBubbleGlyphs
// =================================================================================================

// --- the row --------------------------------------------------------------------------------------
{
  const BUBBLE_SHAPE = { ...NODE_SHAPE };
  const row = (item) => describeBubbleGlyphs(item, BUBBLE_SHAPE, ctx, FONTS);

  // No glyphs, or an empty list: `{}`, not `undefined`, so a caller can destructure unconditionally.
  assert.deepStrictEqual(row({ id: 'n1' }), {});
  assert.deepStrictEqual(row({ id: 'n1', g: [] }), {});

  // Two glyphs of DIFFERENT radii, on an item WITH a label so the row is flush right at 0. The gap
  // between them is `GLYPH_MIN_SCALE`, i.e. 1, so the span is 10 + 1 + 20 = 31.
  const two = row({ id: 'n1', t: 'label', g: [{ c: '#f00' }, { c: '#0f0', e: 2 }] });
  assert.deepStrictEqual(two.glyphWidgetDefs.map(w => [w.x, w.r]), [[-31, 10], [0, 20]]);
  // Every widget sits on y = 0, including the ones the cursor has moved away from — the row is
  // horizontal, and the cursor is not the y.
  assert.deepStrictEqual(two.glyphWidgetDefs.map(w => w.y), [0, 0]);
  // The widgets come out LEFT TO RIGHT while the ids are assigned right to left, so the leftmost
  // widget carries the higher index. That asymmetry is the walk order and is pinned deliberately.
  assert.deepStrictEqual(two.glyphWidgetDefs.map(w => w.id), [
    `n1${ID_SUFFIX_SEPARATOR}1`, `n1${ID_SUFFIX_SEPARATOR}0`,
  ]);
  // Every widget is a circle descriptor with the glyph's own style, at y 0.
  assert.deepStrictEqual(two.glyphWidgetDefs[1], {
    id: `n1${ID_SUFFIX_SEPARATOR}0`,
    type: PrimitiveType.circle,
    x: 0, y: 0, r: 20,
    border: { colour: NAMED_COLORS.graphviz, width: 4 },
    fill: '#0f0',
    content: undefined,
  });
  // `right` is the cursor plus the LAST glyph's radius plus the 3-step trailing margin.
  assert.deepStrictEqual(two.glyphBounds, { right: 0 + 20 + 3 });
  // The self-link anchor is the `w: true` form, half of `selfLinkOff` left of the row's start,
  // scaled by the FIRST glyph's `e`.
  assert.deepStrictEqual(two.selfLinkInfo, { w: true, x: 0 - 31 - 34 / 2, y: 0, e: 1 });
  const firstScaled = row({ id: 'n1', t: 'label', g: [{ c: '#f00', e: 3 }, { c: '#0f0' }] });
  assert.strictEqual(firstScaled.selfLinkInfo.e, 3, "the anchor takes the FIRST glyph's scale");
  assert.strictEqual(firstScaled.selfLinkInfo.x, 0 - (30 + 1 + 10) - (3 * 34) / 2);

  // WITHOUT a label the row is centred, by `(span + r(first) - r(last)) / 2`. The correction is
  // asymmetric, so a row whose ends differ in size is the fixture that shows it: 31 + 10 - 20 gives
  // a cursor of 10.5, not 15.5.
  const centred = row({ id: 'n1', g: [{ c: '#f00' }, { c: '#0f0', e: 2 }] });
  assert.deepStrictEqual(centred.glyphWidgetDefs.map(w => w.x), [-20.5, 10.5]);
  assert.deepStrictEqual(centred.glyphBounds, { right: 10.5 + 20 + 3 });
  assert.strictEqual(centred.selfLinkInfo.x, 10.5 - 31 - 17);
  // An empty-string label counts as no label, and so does a non-string falsy one.
  assert.deepStrictEqual(row({ id: 'n1', t: '', g: [{ c: '#f00' }, { c: '#0f0', e: 2 }] }), centred);
  assert.deepStrictEqual(row({ id: 'n1', t: 0, g: [{ c: '#f00' }, { c: '#0f0', e: 2 }] }), centred);
  // A non-empty non-string label counts as a label.
  assert.deepStrictEqual(row({ id: 'n1', t: 7, g: [{ c: '#f00' }, { c: '#0f0', e: 2 }] }).glyphBounds,
    two.glyphBounds);

  // A single glyph: no pairs, so the span is 0 and the centring correction cancels.
  const one = row({ id: 'n1', g: [{ c: '#f00', e: 2 }] });
  assert.deepStrictEqual(one.glyphWidgetDefs.map(w => [w.x, w.r]), [[0, 20]]);
  assert.deepStrictEqual(one.glyphBounds, { right: 23 });
  assert.strictEqual(one.selfLinkInfo.x, -(2 * 34) / 2);

  // THREE glyphs: the span sums PAIRS, so the middle radius is counted twice — 10+1+10 plus
  // 10+1+20 = 52 — while the cursor steps by one gap per glyph.
  const three = row({ id: 'n1', t: 'x', g: [{ c: '#f00' }, { c: '#0f0' }, { c: '#00f', e: 2 }] });
  assert.deepStrictEqual(three.glyphWidgetDefs.map(w => w.x), [-52, -31, 0]);
  assert.strictEqual(three.selfLinkInfo.x, 0 - 52 - 17, 'the span counts the middle radius twice');

  // A PLACEHOLDER glyph is skipped, and — transcribed as found — the cursor does not advance over
  // it, so the row closes up rather than leaving a hole. Ids are sequential over the drawable glyphs
  // only, unlike `describeNodeGlyphs` where they come from the position.
  const skipped = row({ id: 'n1', t: 'x', g: [{ c: '#f00' }, {}, { c: '#00f' }] });
  assert.deepStrictEqual(skipped.glyphWidgetDefs.map(w => [w.id, w.x]), [
    [`n1${ID_SUFFIX_SEPARATOR}1`, -21], [`n1${ID_SUFFIX_SEPARATOR}0`, 0],
  ]);
  // ...but the SPAN and `right` still count it, because they are measured before the walk.
  assert.strictEqual(skipped.selfLinkInfo.x, 0 - (10 + 1 + 10 + 10 + 1 + 10) - 17,
    'the span includes the placeholder even though the row does not');
  assert.deepStrictEqual(skipped.glyphBounds, { right: 13 });

  // The bubble path denies wide glyphs, so a `w` glyph with text is still a circle of its own radius
  // rather than a pill.
  const withText = row({ id: 'n1', t: 'x', g: [{ c: '#f00', t: 'HELLO', w: true }] });
  assert.strictEqual(withText.glyphWidgetDefs[0].type, PrimitiveType.circle);
  assert.strictEqual(withText.glyphWidgetDefs[0].r, R);
  assert.strictEqual(withText.glyphWidgetDefs[0].content.text, 'HELL',
    'round mode, so the label is truncated at four characters');
  assert.strictEqual(withText.glyphWidgetDefs[0].content.size, 7,
    'and the size comes from the length table, not the fixed wide size');

  // An open combo reads `oc.g` here too.
  const comboRow = describeBubbleGlyphs(
    { id: 'n1', t: 'x', g: [{ c: '#f00' }], oc: { g: [{ c: '#0f0' }, { c: '#00f' }] } },
    { ...BUBBLE_SHAPE, isOpenCombo: true, openCombo: { comboScale: 1, meanRadius: 0 } },
    ctx, FONTS,
  );
  assert.strictEqual(comboRow.glyphWidgetDefs.length, 2);
  assert.deepStrictEqual(comboRow.glyphWidgetDefs.map(w => w.fill), ['#0f0', '#00f']);

  // The combo CONTEXT reaches the radii and the span, but NOT the content: `glyphContent` is called
  // here without the shape, so a glyph's text is sized from its own `e` alone. With a combo `e` of 3
  // the radii are ramped to 30 and the row's pitch with them, while the label stays at 12pt.
  const RAMPED = {
    halfWidth: HALF_W, halfHeight: HALF_H, hasContent: false,
    isOpenCombo: true, isRect: false, e: 3, openCombo: { comboScale: 1, meanRadius: 0 },
  };
  const ramped = describeBubbleGlyphs(
    { id: 'n1', t: 'x', oc: { g: [{ c: '#f00', t: 'A' }, { c: '#0f0' }] } }, RAMPED, ctx, FONTS,
  );
  assert.deepStrictEqual(ramped.glyphWidgetDefs.map(w => w.r), [30, 30], 'glyphRadius sees the shape');
  assert.deepStrictEqual(ramped.glyphWidgetDefs.map(w => w.x), [-61, 0],
    'and so does the span, whose pitch is 30 + 1 + 30');
  assert.deepStrictEqual(ramped.glyphBounds, { right: 33 });
  assert.strictEqual(ramped.selfLinkInfo.x, 0 - 61 - 34 / 2);
  assert.strictEqual(ramped.glyphWidgetDefs[0].content.size, 12,
    'the content is NOT given the shape, so its size is unramped');
  assert.strictEqual(ramped.glyphWidgetDefs[0].content.wmargin, 4);
  // The border, which does get the shape, is ramped — so the two are demonstrably different calls.
  assert.deepStrictEqual(ramped.glyphWidgetDefs[0].border, { colour: NAMED_COLORS.graphviz, width: 6 });
  assert.deepStrictEqual(
    describeBubbleGlyphs({ id: 'n1', t: 'x', g: [{ c: '#f00' }] },
      { ...BUBBLE_SHAPE, isOpenCombo: true, openCombo: { comboScale: 1, meanRadius: 0 } }, ctx, FONTS),
    {},
    "a combo with no oc glyphs ignores the item's own",
  );
}

console.log('core-glyph-widgets: all assertions passed');
