/**
 * Persisted suite for `src/glyphSizing.js` (5 importers) and `src/glyphPlacement.js` (1 importer).
 *
 * Artifact provenance: glyph sizing is `Ip -> glyphBorderColour`, `Ep -> glyphRadius`,
 * `Bp -> effectiveScale`, `Tp -> glyphContent`, `Rp -> glyphStyle`; placement is artifact
 * 22986-23040, `LI -> compassGlyphOffset`, `BI -> glyphOffset`, `TI -> growDirectionFor`,
 * `RI -> rectEdgeOffset`, `YI -> circleEdgeOffset`.
 *
 * The two halves are tested together because they are the same feature: what a glyph *is* and where
 * it *goes*.
 *
 * Fixtures are deliberately lopsided. Placement geometry is full of chances to swap x for y or width
 * for height, and every one of them is invisible on a square node with a glyph due north — so the
 * rectangle fixtures use `halfWidth !== halfHeight`, the angles avoid multiples of 90 where possible,
 * and the offsets are asserted as exact pairs rather than as "finite" or "positive". The suite pins
 * the two documented oddities rather than working around them: `effectiveScale` discards the item's
 * own `e` when `comboScale` is 0, and `glyphOffset`'s final case sizes a circle from `halfWidth`
 * alone, ignoring `halfHeight`.
 *
 * Run: node core-glyph-sizing.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  GLYPH_BORDER_RADIUS_STEPS, GLYPH_MIN_SCALE,
  glyphBorderColour, effectiveScale, glyphRadius, glyphStyle, glyphContent,
} from '../src/core/glyphSizing.js';
import {
  growDirectionFor, circleEdgeOffset, rectEdgeOffset, compassGlyphOffset, glyphOffset,
  GLYPH_ID_SEPARATOR,
} from '../src/core/glyphPlacement.js';
import { NAMED_COLORS } from '../src/core/color.js';
import { STYLE, COMPASS_DIRECTIONS, ID_SUFFIX_SEPARATOR } from '../src/core/constants.js';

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
const FONTS = { text: 'Text-Face', icon: 'Icon-Face' };

/** `measureText`'s own rounding, so expected widths are derived rather than guessed. */
const widthOf = (text, fontSize) => Math.round(text.length * 6 * (fontSize / 26));
const near = (actual, expected, what) => assert.ok(
  Math.abs(actual - expected) < 1e-9,
  `${what}: expected ${expected}, got ${actual}`,
);
const nearPair = (offset, gdx, gdy, what) => {
  near(offset.gdx, gdx, `${what} gdx`);
  near(offset.gdy, gdy, `${what} gdy`);
};

// --- exported constants ---------------------------------------------------------------------------
{
  assert.strictEqual(GLYPH_BORDER_RADIUS_STEPS, 3);
  assert.strictEqual(GLYPH_MIN_SCALE, 1);
  assert.strictEqual(GLYPH_ID_SEPARATOR, ID_SUFFIX_SEPARATOR);
  assert.strictEqual(STYLE.glyphBaseRadius, 9);
  assert.strictEqual(STYLE.glyphBorderWidth, 2);
  assert.deepStrictEqual(STYLE.glyphFontSizes, [12, 9, 7, 7]);
}

// --- border colour --------------------------------------------------------------------------------
{
  // Absent `b` takes the default...
  assert.strictEqual(glyphBorderColour({}), NAMED_COLORS.graphviz);
  // ...while a present-but-falsy `b` means "no border", and must not fall back.
  assert.strictEqual(glyphBorderColour({ b: null }), null);
  assert.strictEqual(glyphBorderColour({ b: undefined }), undefined);
  assert.strictEqual(glyphBorderColour({ b: '' }), '');
  assert.strictEqual(glyphBorderColour({ b: false }), false);
  assert.strictEqual(glyphBorderColour({ b: '#0f0' }), '#0f0');
}

// --- effective scale ------------------------------------------------------------------------------
{
  // Outside a combo: the item's own `e`, defaulting to 1. `??` not `||`, so 0 survives.
  assert.strictEqual(effectiveScale({}), 1);
  assert.strictEqual(effectiveScale({ e: 2.5 }), 2.5);
  assert.strictEqual(effectiveScale({ e: 0 }), 0);
  assert.strictEqual(effectiveScale({ e: 3 }, undefined), 3);
  assert.strictEqual(effectiveScale({ e: 3 }, {}), 3);
  // A context without an OPEN combo is not a combo context.
  assert.strictEqual(effectiveScale({ e: 3 }, { openCombo: null, e: 10 }), 3);

  // Inside an open combo, the ramp. At meanRadius 0 the logistic is exactly 0.5, so growth is 1x
  // and the whole expression reduces to contextScale * ownScale.
  const zeroRamp = effectiveScale({ e: 2 }, { e: 5, openCombo: { meanRadius: 0, comboScale: 1 } });
  near(zeroRamp, 5 * 2, 'meanRadius 0 -> no growth');

  // The knee: 1000 is one unit into the logistic, ~1.9242x.
  const logistic1 = 1 / (1 + Math.pow(Math.E, -1));
  const growth1 = 4 * (logistic1 - 0.5) + 1;
  near(growth1, 1.9242343145200141, 'the documented multiplier at meanRadius 1000');
  near(
    effectiveScale({ e: 1 }, { e: 1, openCombo: { meanRadius: 1000, comboScale: 1 } }),
    growth1,
    'ramp at 1000',
  );
  // Saturation is 3x, not 4x: the range spans 1..3 because the logistic only covers half of it.
  near(
    effectiveScale({ e: 1 }, { e: 1, openCombo: { meanRadius: 1e9, comboScale: 1 } }),
    3,
    'the ramp saturates at 3x',
  );
  // A negative mean radius runs the ramp the other way, below 1x — the logistic is not clamped.
  assert.ok(
    effectiveScale({ e: 1 }, { e: 1, openCombo: { meanRadius: -1000, comboScale: 1 } }) < 1,
    'the ramp is symmetric about zero',
  );

  // `comboScale` interpolates from 1 (no growth) to the ramped value. PRESERVED ASYMMETRY: at 0 the
  // interpolation returns exactly 1, so the item's own `e` of 2 is discarded and only the combo's
  // `e` of 5 applies.
  assert.strictEqual(effectiveScale({ e: 2 }, { e: 5, openCombo: { meanRadius: 1000, comboScale: 0 } }), 5);
  // Half way, with both scales distinct so neither can stand in for the other.
  near(
    effectiveScale({ e: 2 }, { e: 5, openCombo: { meanRadius: 1000, comboScale: 0.5 } }),
    5 * (1 + 0.5 * (2 * growth1 - 1)),
    'comboScale interpolates between 1 and the ramped scale',
  );
  // Not clamped: a comboScale above 1 extrapolates.
  assert.ok(
    effectiveScale({ e: 1 }, { e: 1, openCombo: { meanRadius: 1000, comboScale: 2 } }) > growth1,
    'comboScale is not clamped to 1',
  );
}

// --- radius ---------------------------------------------------------------------------------------
{
  // Bordered: base 9 plus half of the 2px border.
  assert.strictEqual(glyphRadius({}), 10);
  // Unbordered: base only.
  assert.strictEqual(glyphRadius({ b: null }), 9);
  // Scaled, border included before scaling.
  assert.strictEqual(glyphRadius({ e: 2 }), 20);
  assert.strictEqual(glyphRadius({ b: null, e: 2 }), 18);
  assert.strictEqual(glyphRadius({ e: 0.5 }), 5);
  // A non-positive scale leaves the radius alone rather than collapsing the glyph.
  assert.strictEqual(glyphRadius({ e: 0 }), 10);
  assert.strictEqual(glyphRadius({ e: -3 }), 10);
  // The combo context reaches the radius.
  assert.strictEqual(glyphRadius({ e: 2 }, { e: 3, openCombo: { meanRadius: 0, comboScale: 1 } }), 60);
}

// --- fill and border ------------------------------------------------------------------------------
{
  assert.deepStrictEqual(glyphStyle({ c: '#abc' }), {
    fill: '#abc',
    border: { colour: NAMED_COLORS.graphviz, width: 2 },
  });
  // The stroke scales with the glyph.
  assert.deepStrictEqual(glyphStyle({ c: '#abc', e: 3, b: '#f00' }), {
    fill: '#abc',
    border: { colour: '#f00', width: 6 },
  });
  // Suppressed border: no border object at all, and the fill still comes through.
  assert.deepStrictEqual(glyphStyle({ c: '#abc', b: null }), { fill: '#abc', border: undefined });
  // No fill declared: `undefined`, not a default.
  assert.deepStrictEqual(glyphStyle({ b: '' }), { fill: undefined, border: undefined });
  // Unlike the radius, the border width is NOT guarded against a non-positive scale.
  assert.deepStrictEqual(glyphStyle({ c: '#abc', e: 0 }).border, { colour: NAMED_COLORS.graphviz, width: 0 });
}

// --- content: nothing to show ---------------------------------------------------------------------
{
  // Text needs BOTH a fill and a label, since the text sits on the glyph's disc.
  assert.deepStrictEqual(glyphContent({ t: 'AB' }, ctx, true, FONTS), {});
  assert.deepStrictEqual(glyphContent({ c: '#fff' }, ctx, true, FONTS), {});
  assert.deepStrictEqual(glyphContent({}, ctx, true, FONTS), {});
  // A font icon with no text is nothing to show either.
  assert.deepStrictEqual(glyphContent({ fi: { c: '#f00' } }, ctx, true, FONTS), {});
}

// --- content: round text --------------------------------------------------------------------------
{
  // One character -> 12pt from `glyphFontSizes[0]`. The budget is 1.7 * 9 = 15.3 and the text
  // measures round(1*6*12/26) = 3, so no shrinking.
  const one = glyphContent({ c: '#fff', t: 'A', fc: '#000' }, ctx, true, FONTS);
  assert.deepStrictEqual(one, {
    content: {
      text: 'A', fontFamily: 'Text-Face', size: 12, colour: '#000', bold: true,
      width: widthOf('A', 12), wmargin: 4,
    },
    glyphWidth: undefined,
  });

  // Two characters -> 9pt, three and four -> 7pt: the size comes from the LENGTH, not from fitting.
  assert.strictEqual(glyphContent({ c: '#fff', t: 'AB' }, ctx, true, FONTS).content.size, 9);
  assert.strictEqual(glyphContent({ c: '#fff', t: 'ABC' }, ctx, true, FONTS).content.size, 7);
  assert.strictEqual(glyphContent({ c: '#fff', t: 'ABCD' }, ctx, true, FONTS).content.size, 7);
  // Truncated at four characters, so a longer label never indexes past the table.
  const long = glyphContent({ c: '#fff', t: 'ABCDEFGH' }, ctx, true, FONTS);
  assert.strictEqual(long.content.text, 'ABCD');
  assert.strictEqual(long.content.size, 7);

  // Non-string labels are coerced, then truncated.
  assert.strictEqual(glyphContent({ c: '#fff', t: 1234567 }, ctx, true, FONTS).content.text, '1234');

  // Bold unless explicitly disabled; `fb: false` is honoured, absent `fb` is not.
  assert.strictEqual(glyphContent({ c: '#fff', t: 'A' }, ctx, true, FONTS).content.bold, true);
  assert.strictEqual(glyphContent({ c: '#fff', t: 'A', fb: false }, ctx, true, FONTS).content.bold, false);
  assert.strictEqual(glyphContent({ c: '#fff', t: 'A', fb: 0 }, ctx, true, FONTS).content.bold, 0);
  // The glyph's own font family wins over the default.
  assert.strictEqual(glyphContent({ c: '#fff', t: 'A', ff: 'Mine' }, ctx, true, FONTS).content.fontFamily, 'Mine');

  // The margin scales with the glyph, and so does the font size — 12 * 2.
  const scaled = glyphContent({ c: '#fff', t: 'A', e: 2 }, ctx, true, FONTS);
  assert.strictEqual(scaled.content.wmargin, 8);
  assert.strictEqual(scaled.content.size, 24);

  // The shrink loop. It needs text that genuinely overflows, which the 6px-per-character stub never
  // produces at these sizes, so this uses a 60px-per-character face — under its own family name,
  // since text measurement caches on text and family rather than on the context.
  const wideFace = { font: '', measureText: text => ({ width: String(text).length * 60 }) };
  const shrunk = glyphContent({ c: '#fff', t: 'ABCD', ff: 'Fat-Face' }, wideFace, true, FONTS);
  const budget = 1.7 * 9;
  const fatWidth = (text, size) => Math.round(text.length * 60 * (size / 26));
  assert.ok(shrunk.content.width <= budget, `shrunk width ${shrunk.content.width} fits ${budget}`);
  // ...and it shrank by whole 0.85 steps from 7, not to an arbitrary fitted size.
  const steps = Math.round(Math.log(shrunk.content.size / 7) / Math.log(0.85));
  near(shrunk.content.size, 7 * Math.pow(0.85, steps), 'the size is a power of the shrink step');
  assert.strictEqual(steps, 9, 'the loop took exactly the steps needed');
  // One step less would not have fitted, which is what makes the loop's bound the tight one.
  assert.ok(
    fatWidth('ABCD', shrunk.content.size / 0.85) > budget,
    'the loop stopped at the first size that fits',
  );
  assert.strictEqual(shrunk.content.width, fatWidth('ABCD', shrunk.content.size));
  // A face whose shrink sequence steps *across* the 1.7 budget rather than over it: the widths run
  // 19, 16, 14, so a budget of 15.3 takes one more step than a budget of 17.1 would. Without a
  // fixture like this the overflow factor can be changed without changing any answer.
  const midFace = { font: '', measureText: text => ({ width: String(text).length * 40 }) };
  const midShrunk = glyphContent({ c: '#fff', t: 'ABCD', ff: 'Mid-Face' }, midFace, true, FONTS);
  assert.strictEqual(midShrunk.content.width, 14, 'the last width below a budget of 1.7 * 9');
  near(midShrunk.content.size, 7 * 0.85 ** 7, 'seven shrink steps, one more than a wider budget');

  // The budget scales with the glyph, so a bigger glyph keeps more of its font size.
  const shrunkBig = glyphContent({ c: '#fff', t: 'ABCD', ff: 'Fat-Face', e: 4 }, wideFace, true, FONTS);
  assert.ok(shrunkBig.content.size > shrunk.content.size * 4 * 0.85 ** 2, 'a bigger glyph shrinks less');
}

// --- content: wide text ---------------------------------------------------------------------------
{
  // `w` plus the caller's permission -> wide mode: a fixed 9pt base, 25 characters, and a
  // `glyphWidth` for the pill.
  const wide = glyphContent({ c: '#fff', t: 'ABCDEFGH', w: true }, ctx, true, FONTS);
  assert.strictEqual(wide.content.size, 9, 'wide mode uses the fixed 9pt size, not the length table');
  assert.strictEqual(wide.content.text, 'ABCDEFGH');
  const wideWidth = widthOf('ABCDEFGH', 9);
  assert.strictEqual(wide.content.width, wideWidth);
  // maxWidth is max(measured, scaledRadius) = max(17, 9) = 17, plus the bordered radius of 10.
  assert.strictEqual(wide.glyphWidth, Math.max(wideWidth, 9) + 10);

  // Short text in wide mode: the budget floors at the scaled radius, so `glyphWidth` stops shrinking.
  const short = glyphContent({ c: '#fff', t: 'A', w: true }, ctx, true, FONTS);
  assert.strictEqual(short.glyphWidth, 9 + 10, 'the glyph never narrows past its own radius');
  // The shrink loop never runs in wide mode, however long the text.
  const veryLong = glyphContent({ c: '#fff', t: 'M'.repeat(40), w: true }, ctx, true, FONTS);
  assert.strictEqual(veryLong.content.text, 'M'.repeat(25), 'wide text is capped at 25 characters');
  assert.strictEqual(veryLong.content.size, 9, 'no shrinking in wide mode');
  assert.strictEqual(veryLong.glyphWidth, widthOf('M'.repeat(25), 9) + 10);

  // Wide mode scales its font size, unlike the round table lookup.
  assert.strictEqual(glyphContent({ c: '#fff', t: 'AB', w: true, e: 2 }, ctx, true, FONTS).content.size, 18);

  // The floor under `maxWidth` is the SCALED radius, not the base one. Short text on a scaled glyph
  // is the only fixture that separates them: at `e: 2` the floor is 18 rather than 9, and the text
  // measures 4, so the pill is 18 + the bordered radius of 20. Every other wide fixture either runs
  // at scale 1 or has text wider than both candidates.
  const shortScaled = glyphContent({ c: '#fff', t: 'A', w: true, e: 2 }, ctx, true, FONTS);
  assert.strictEqual(shortScaled.content.width, widthOf('A', 18), 'the text is far narrower than the floor');
  assert.strictEqual(shortScaled.glyphWidth, 18 + 20, 'the floor is the scaled radius');

  // Denied by the caller -> round mode, four characters and the length table.
  const denied = glyphContent({ c: '#fff', t: 'ABCDEFGH', w: true }, ctx, false, FONTS);
  assert.strictEqual(denied.content.text, 'ABCD');
  assert.strictEqual(denied.content.size, 7);
  assert.strictEqual(denied.glyphWidth, undefined);
  // ...and `w` absent means round mode even when the caller permits wide.
  assert.strictEqual(glyphContent({ c: '#fff', t: 'ABCDEFGH' }, ctx, true, FONTS).glyphWidth, undefined);
}

// --- content: image and font icon -----------------------------------------------------------------
{
  // With a fill, the box is the square inscribed in the circle: radius / 1.41421.
  const inscribed = 9 / 1.41421;
  const image = glyphContent({ c: '#fff', u: 'pic.png' }, ctx, true, FONTS);
  assert.strictEqual(image.content.url, 'pic.png');
  near(image.content.halfWidth, inscribed, 'inscribed halfWidth');
  near(image.content.halfHeight, inscribed, 'inscribed halfHeight');
  assert.strictEqual(image.glyphWidth, undefined);

  // Without a fill there is no disc to stay inside, so the full radius is used.
  near(glyphContent({ u: 'pic.png' }, ctx, true, FONTS).content.halfWidth, 9, 'unfilled uses the full radius');
  // Scaled.
  near(glyphContent({ u: 'pic.png', e: 2 }, ctx, true, FONTS).content.halfWidth, 18, 'scaled radius');
  // The base radius, not the bordered radius: the border is excluded from the content box.
  assert.notStrictEqual(glyphContent({ u: 'p' }, ctx, true, FONTS).content.halfWidth, 10);

  // An image wins over a font icon.
  const both = glyphContent({ u: 'pic.png', fi: { t: '\ue001' } }, ctx, true, FONTS);
  assert.strictEqual(both.content.url, 'pic.png');
  assert.strictEqual(both.content.isFontIcon, undefined);

  // Font icon: `size` is the half-extent, and the icon default font applies only when unset.
  assert.deepStrictEqual(glyphContent({ fi: { t: '\ue001', c: '#f0f' } }, ctx, true, FONTS), {
    content: { isFontIcon: true, text: '\ue001', size: 9, colour: '#f0f', fontFamily: 'Icon-Face' },
  });
  assert.strictEqual(
    glyphContent({ fi: { t: 'x', ff: 'Own-Icons' } }, ctx, true, FONTS).content.fontFamily,
    'Own-Icons',
  );
  // A filled font icon is inscribed too.
  near(glyphContent({ c: '#fff', fi: { t: 'x' } }, ctx, true, FONTS).content.size, inscribed, 'inscribed icon');
  // Text wins over a font icon when there is a fill.
  assert.strictEqual(
    glyphContent({ c: '#fff', t: 'A', fi: { t: 'x' } }, ctx, true, FONTS).content.text,
    'A',
  );
}

// --- grow direction -------------------------------------------------------------------------------
{
  // Both boundaries are exclusive: the poles have no side to favour.
  assert.strictEqual(growDirectionFor(0), 'centre');
  assert.strictEqual(growDirectionFor(180), 'centre');
  assert.strictEqual(growDirectionFor(1), 'right');
  assert.strictEqual(growDirectionFor(90), 'right');
  assert.strictEqual(growDirectionFor(179), 'right');
  assert.strictEqual(growDirectionFor(181), 'left');
  assert.strictEqual(growDirectionFor(270), 'left');
  assert.strictEqual(growDirectionFor(359), 'left');
  // Outside a turn nothing wraps — transcribed as found.
  assert.strictEqual(growDirectionFor(360), 'left');
  assert.strictEqual(growDirectionFor(-90), 'centre');
}

// --- circle edge ----------------------------------------------------------------------------------
{
  // North is straight up in screen coordinates, which is negative y.
  nearPair(circleEdgeOffset(0, 10), 0, -10, 'north');
  nearPair(circleEdgeOffset(90, 10), 10, 0, 'east');
  nearPair(circleEdgeOffset(180, 10), 0, 10, 'south');
  nearPair(circleEdgeOffset(270, 10), -10, 0, 'west');
  // 30 degrees clockwise from north: mostly up, somewhat right. Distinguishes the `90 - degrees`
  // rotation from a bare `degrees`, which would put this mostly right and somewhat up.
  nearPair(circleEdgeOffset(30, 10), 10 * Math.sin(Math.PI / 6), -10 * Math.cos(Math.PI / 6), 'ne-ish');
  assert.ok(circleEdgeOffset(30, 10).gdx < -circleEdgeOffset(30, 10).gdy, '30 degrees is nearer north than east');
  // The grow direction travels with the offset.
  assert.strictEqual(circleEdgeOffset(30, 10).growDirection, 'right');
  assert.strictEqual(circleEdgeOffset(200, 10).growDirection, 'left');
  assert.strictEqual(circleEdgeOffset(0, 10).growDirection, 'centre');
  // The radius scales both components, and a negative radius mirrors.
  nearPair(circleEdgeOffset(30, -10), -10 * Math.sin(Math.PI / 6), 10 * Math.cos(Math.PI / 6), 'mirrored');
  assert.deepStrictEqual(Object.keys(circleEdgeOffset(0, 1)), ['gdx', 'gdy', 'growDirection']);
}

// --- rectangle edge -------------------------------------------------------------------------------
{
  // A WIDE rectangle: 40 x 10 half-extents. Corner angles are atan2(40, 10) = 75.96 degrees and so
  // on, so a 45 degree ray leaves through the TOP, not the side. This is the fixture that a
  // square would hide.
  const top45 = rectEdgeOffset(45, 40, 10, 0);
  nearPair(top45, 10, -10, 'wide rect at 45 leaves the north edge');
  // A TALL rectangle with the extents swapped: the same ray now leaves the EAST edge.
  const east45 = rectEdgeOffset(45, 10, 40, 0);
  nearPair(east45, 10, -10, 'tall rect at 45 leaves the east edge');
  // The two agree at 45 degrees by symmetry, so probe an angle where they cannot.
  nearPair(rectEdgeOffset(60, 40, 10, 0), 10 / Math.tan(Math.PI / 6), -10, 'wide rect at 60, still north');
  nearPair(rectEdgeOffset(60, 10, 40, 0), 10, -10 / Math.tan(Math.PI / 3), 'tall rect at 60, east');

  // The cardinals, on a lopsided rectangle. Due east and due west go through the guards.
  nearPair(rectEdgeOffset(0, 40, 10, 0), 0, -10, 'north edge midpoint');
  nearPair(rectEdgeOffset(90, 40, 10, 0), 40, 0, 'east edge midpoint, exactly on the axis');
  nearPair(rectEdgeOffset(180, 40, 10, 0), 0, 10, 'south edge midpoint');
  nearPair(rectEdgeOffset(270, 40, 10, 0), -40, 0, 'west edge midpoint, exactly on the axis');
  // Without the guards these two would sit a negative hair off the axis rather than exactly on it.
  assert.strictEqual(rectEdgeOffset(90, 40, 10, 0).gdy, 0);
  assert.strictEqual(rectEdgeOffset(270, 40, 10, 0).gdy, 0);
  // Both are exactly zero, not merely tiny, and not the same sign of tiny.
  assert.ok(Object.is(rectEdgeOffset(90, 40, 10, 0).gdy, 0));

  // Each of the four edges is reached, and each pins the coordinate it is supposed to pin.
  assert.strictEqual(rectEdgeOffset(20, 40, 10, 0).gdy, -10, 'north edge pins y');
  // The edge boundaries are the CORNER angles, atan2(40, 10) = 75.96 degrees here — not multiples of
  // 45. So 100 degrees is still the east edge and 120 is already the south one.
  assert.strictEqual(rectEdgeOffset(100, 40, 10, 0).gdx, 40, 'east edge pins x');
  assert.strictEqual(rectEdgeOffset(120, 40, 10, 0).gdy, 10, 'south edge pins y');
  assert.strictEqual(rectEdgeOffset(200, 40, 10, 0).gdy, 10, 'still the south edge');
  assert.strictEqual(rectEdgeOffset(340, 40, 10, 0).gdy, -10, 'back on the north edge past 284');
  assert.strictEqual(rectEdgeOffset(260, 40, 10, 0).gdx, -40, 'west edge pins x');
  near(rectEdgeOffset(260, 40, 10, 0).gdy, 40 / Math.tan(260 * Math.PI / 180), 'west edge y follows');
  // The south edge's x follows from the tangent, and the sign matters: at 120 degrees the point is
  // to the RIGHT of centre, at 200 to the left. Asserted exactly, since a sign flip here still
  // lands on the correct edge.
  near(rectEdgeOffset(120, 40, 10, 0).gdx, 10 * Math.tan(Math.PI / 3), 'south edge x at 120');
  near(rectEdgeOffset(200, 40, 10, 0).gdx, -3.639702342662023, 'south edge x at 200');
  assert.ok(rectEdgeOffset(120, 40, 10, 0).gdx > 0 && rectEdgeOffset(200, 40, 10, 0).gdx < 0);

  // The corner-angle comparison is EXCLUSIVE, and on a square node 45 degrees hits the corner angle
  // exactly — `45 * (Math.PI / 180)` and `Math.atan2(1, 1)` are the same double. So the ray is
  // handled by the EAST branch, which pins x to exactly 10 and leaves y a hair over; the north
  // branch would pin y to exactly -10 instead. The exact tuple is the only thing that can tell
  // these apart.
  const corner = rectEdgeOffset(45, 10, 10, 0);
  assert.strictEqual(corner.gdx, 10, 'the corner ray leaves through the east edge, pinning x');
  assert.strictEqual(corner.gdy, -10.000000000000002, 'y is derived, not pinned');
  // The SECOND corner angle is exclusive in the same way, and 135 degrees on a square hits it
  // exactly too (`135 * (PI / 180)` and `Math.atan2(1, -1)` are the same double). So the ray is
  // handled by the SOUTH branch, pinning y and deriving x — the mirror image of the case above.
  const corner2 = rectEdgeOffset(135, 10, 10, 0);
  assert.strictEqual(corner2.gdy, 10, 'the second corner ray leaves through the south edge');
  assert.strictEqual(corner2.gdx, 10.000000000000002, 'x is derived there, not pinned');

  // A DEGENERATE zero-width rectangle at due north. Transcribed as found: the corner angles collapse
  // onto +0 and -0, the north branch is skipped because both comparisons are exclusive, and the east
  // branch divides zero by `tan(0)`. The NaN then spreads through the radial inset step. Pinned
  // rather than fixed.
  const degenerate = rectEdgeOffset(0, 0, 10, 0);
  assert.ok(Number.isNaN(degenerate.gdy), 'a zero-width rect at 0 degrees yields NaN y');
  assert.ok(Number.isNaN(degenerate.gdx), 'and NaN x, via the radial direction');
  // A zero-width rect at any other angle is fine, so the NaN is specific to the collapsed corner.
  nearPair(rectEdgeOffset(200, 0, 10, 0), 3.639702342662023, -10, 'zero width elsewhere');

  // Just either side of the first corner angle, the pinned coordinate changes.
  assert.strictEqual(rectEdgeOffset(75, 40, 10, 0).gdy, -10, 'inside the north edge');
  assert.strictEqual(rectEdgeOffset(77, 40, 10, 0).gdx, 40, 'past the corner, on the east edge');

  // The inset pushes the point outward along its own radial direction. At 45 degrees on the wide
  // rectangle the radial direction is 45 degrees, so both components move by inset/sqrt(2).
  const inset = rectEdgeOffset(45, 40, 10, Math.SQRT2);
  nearPair(inset, 11, -11, 'the inset follows the radial direction');
  // Along an axis the inset is purely axial.
  nearPair(rectEdgeOffset(90, 40, 10, 5), 45, 0, 'the inset on the east axis');
  nearPair(rectEdgeOffset(0, 40, 10, 5), 0, -15, 'the inset on the north axis');
  nearPair(rectEdgeOffset(180, 40, 10, 5), 0, 15, 'the inset on the south axis');
  // A negative inset pulls in, so the sign is not absolute.
  nearPair(rectEdgeOffset(0, 40, 10, -5), 0, -5, 'a negative inset pulls in');

  assert.strictEqual(rectEdgeOffset(120, 40, 10, 0).growDirection, 'right');
  assert.strictEqual(rectEdgeOffset(250, 40, 10, 0).growDirection, 'left');
  assert.strictEqual(rectEdgeOffset(180, 40, 10, 0).growDirection, 'centre');
}

// --- compass placement ----------------------------------------------------------------------------
{
  const RECT = { isRect: true, isOpenCombo: false };
  const CIRCLE = { isRect: false, isOpenCombo: false };
  const COMBO = { isRect: false, isOpenCombo: true };
  const adjust = { dx: 3, dy: 7 };

  // On a rectangle the compass points are the box's own edges and corners. Lopsided half-extents.
  nearPair(compassGlyphOffset('n', 40, 10, adjust, false, RECT, 0), 0, -10, 'rect n');
  nearPair(compassGlyphOffset('s', 40, 10, adjust, false, RECT, 0), 0, 10, 'rect s');
  nearPair(compassGlyphOffset('e', 40, 10, adjust, false, RECT, 0), 40, 0, 'rect e');
  nearPair(compassGlyphOffset('w', 40, 10, adjust, false, RECT, 0), -40, 0, 'rect w');

  // Corners pick up the secondary adjustment, on both axes, and the negation for north and west is
  // applied AFTER it — so 'ne' is -(10 + 7) vertically and 40 + 3 horizontally.
  nearPair(compassGlyphOffset('ne', 40, 10, adjust, false, RECT, 0), 43, -17, 'rect ne');
  nearPair(compassGlyphOffset('nw', 40, 10, adjust, false, RECT, 0), -43, -17, 'rect nw');
  nearPair(compassGlyphOffset('se', 40, 10, adjust, false, RECT, 0), 43, 17, 'rect se');
  nearPair(compassGlyphOffset('sw', 40, 10, adjust, false, RECT, 0), -43, 17, 'rect sw');

  // Grow direction comes from the horizontal component only.
  assert.strictEqual(compassGlyphOffset('n', 40, 10, adjust, false, RECT, 0).growDirection, 'centre');
  assert.strictEqual(compassGlyphOffset('s', 40, 10, adjust, false, RECT, 0).growDirection, 'centre');
  assert.strictEqual(compassGlyphOffset('e', 40, 10, adjust, false, RECT, 0).growDirection, 'right');
  assert.strictEqual(compassGlyphOffset('ne', 40, 10, adjust, false, RECT, 0).growDirection, 'right');
  assert.strictEqual(compassGlyphOffset('w', 40, 10, adjust, false, RECT, 0).growDirection, 'left');
  assert.strictEqual(compassGlyphOffset('sw', 40, 10, adjust, false, RECT, 0).growDirection, 'left');

  // The diagonal correction: on a plain circular node the CARDINALS are pushed out to the circle
  // through the corners, the corners are not.
  nearPair(compassGlyphOffset('n', 40, 10, adjust, false, CIRCLE, 0), 0, -10 * Math.SQRT2, 'circle n scaled');
  nearPair(compassGlyphOffset('s', 40, 10, adjust, false, CIRCLE, 0), 0, 10 * Math.SQRT2, 'circle s scaled');
  nearPair(compassGlyphOffset('e', 40, 10, adjust, false, CIRCLE, 0), 40 * Math.SQRT2, 0, 'circle e scaled');
  nearPair(compassGlyphOffset('w', 40, 10, adjust, false, CIRCLE, 0), -40 * Math.SQRT2, 0, 'circle w scaled');
  nearPair(compassGlyphOffset('ne', 40, 10, adjust, false, CIRCLE, 0), 43, -17, 'circle ne unscaled');

  // ...and it is suppressed for a rectangle, an open combo, or on request.
  nearPair(compassGlyphOffset('n', 40, 10, adjust, true, CIRCLE, 0), 0, -10, 'correction skipped');
  nearPair(compassGlyphOffset('n', 40, 10, adjust, false, COMBO, 0), 0, -10, 'open combo, no correction');

  // The inset, on a corner where it is not axis-aligned.
  const insetNe = compassGlyphOffset('ne', 40, 40, { dx: 0, dy: 0 }, false, RECT, Math.SQRT2);
  nearPair(insetNe, 41, -41, 'the inset on a diagonal');
  nearPair(compassGlyphOffset('e', 40, 10, adjust, true, RECT, 5), 45, 0, 'the inset due east');
  nearPair(compassGlyphOffset('w', 40, 10, adjust, true, RECT, 5), -45, 0, 'the inset due west');

  // A position naming neither axis leaves the offset at the origin; the inset then has no direction
  // to follow and atan2(-0, 0) is 0, so it lands on the +x axis. Transcribed as found.
  nearPair(compassGlyphOffset('', 40, 10, adjust, false, RECT, 0), 0, 0, 'no axis named');
  nearPair(compassGlyphOffset('', 40, 10, adjust, false, RECT, 5), 5, 0, 'an insetted origin goes east');
}

// --- placement dispatch ---------------------------------------------------------------------------
{
  const RECT = { isRect: true, isOpenCombo: false };
  const CIRCLE = { isRect: false, isOpenCombo: false };
  const COMBO = { isRect: false, isOpenCombo: true };

  // Compass points are normalised to degrees IN ARRAY ORDER, 45 degrees apart. Here they are
  // treated as angles, unlike in `compassGlyphOffset`.
  assert.deepStrictEqual(COMPASS_DIRECTIONS, ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);
  nearPair(glyphOffset('n', 40, 10, 10, false, CIRCLE, 0), 0, -10, 'n as 0 degrees');
  nearPair(glyphOffset('e', 40, 10, 10, false, CIRCLE, 0), 10, 0, 'e as 90 degrees');
  nearPair(glyphOffset('s', 40, 10, 10, false, CIRCLE, 0), 0, 10, 's as 180 degrees');
  nearPair(glyphOffset('w', 40, 10, 10, false, CIRCLE, 0), -10, 0, 'w as 270 degrees');
  nearPair(glyphOffset('se', 40, 10, 10, false, CIRCLE, 0),
    10 * Math.cos(Math.PI / 4), 10 * Math.cos(Math.PI / 4), 'se as 135 degrees');
  // An unknown position becomes indexOf -1, i.e. -45 degrees, not 0.
  nearPair(glyphOffset('middle', 40, 10, 10, false, CIRCLE, 0),
    -10 * Math.sin(Math.PI / 4), -10 * Math.cos(Math.PI / 4), 'an unknown point is -45 degrees');
  // The "is this already degrees" test is `Number.isFinite`, not a `typeof`: a NaN position is NOT
  // taken as degrees, it falls through to `indexOf` and becomes -45 like any other unknown point.
  // A `typeof` test would place the glyph at NaN instead.
  assert.deepStrictEqual(
    glyphOffset(NaN, 40, 10, undefined, false, CIRCLE, 0),
    glyphOffset('middle', 40, 10, undefined, false, CIRCLE, 0),
    'NaN is not degrees',
  );
  assert.deepStrictEqual(
    glyphOffset(Infinity, 40, 10, undefined, false, CIRCLE, 0),
    glyphOffset('middle', 40, 10, undefined, false, CIRCLE, 0),
    'nor is Infinity',
  );
  // The inset reaches the rectangle branch, which is the only branch that receives it as an argument
  // rather than folding it into a radius.
  nearPair(glyphOffset('e', 40, 10, undefined, false, RECT, 5), 45, 0, 'the inset reaches rectEdgeOffset');
  nearPair(glyphOffset('e', 40, 10, undefined, false, RECT, 0), 40, 0, 'and is zero when not asked for');
  // A numeric position is already degrees.
  nearPair(glyphOffset(90, 40, 10, 10, false, CIRCLE, 0), 10, 0, 'a numeric position is degrees');

  // Case 1: an explicit radius overrides everything, including a rectangular node, and takes NO
  // inset — the only branch that ignores it.
  nearPair(glyphOffset(90, 40, 10, 7, false, RECT, 100), 7, 0, 'an explicit radius wins over isRect');
  nearPair(glyphOffset(90, 40, 10, 7, true, COMBO, 100), 7, 0, 'an explicit radius wins over the combo');
  // A radius of 0 is finite and still wins; only a non-finite radius falls through.
  nearPair(glyphOffset(90, 40, 10, 0, false, RECT, 0), 0, 0, 'a zero radius is still a radius');

  // Case 2: a rectangle uses the box outline, so the answer depends on the aspect ratio.
  nearPair(glyphOffset(45, 40, 10, undefined, false, RECT, 0), 10, -10, 'rect dispatch');
  // 45 degrees cannot see the half-extents being passed the wrong way round — both orders answer
  // (10, -10). 60 degrees can: width-first leaves the north edge, height-first the east edge.
  nearPair(glyphOffset(60, 40, 10, undefined, false, RECT, 0), 10 * Math.tan(Math.PI / 3), -10, 'width first');
  nearPair(glyphOffset(60, 10, 40, undefined, false, RECT, 0), 10, -10 / Math.tan(Math.PI / 3), 'the other way');

  // Case 3: an open combo, or `useMinExtent`, uses the SMALLER half-extent plus the inset.
  nearPair(glyphOffset(90, 40, 10, undefined, false, COMBO, 0), 10, 0, 'combo uses min extent');
  nearPair(glyphOffset(90, 40, 10, undefined, true, CIRCLE, 0), 10, 0, 'useMinExtent uses min extent');
  nearPair(glyphOffset(90, 10, 40, undefined, true, CIRCLE, 0), 10, 0, 'min extent, other way round');
  nearPair(glyphOffset(90, 40, 10, undefined, true, CIRCLE, 5), 15, 0, 'min extent plus inset');

  // Case 4: otherwise sqrt(2) * halfWidth. PRESERVED ODDITY: `halfHeight` is ignored, so a short
  // wide circular node still gets a circle sized from its width.
  nearPair(glyphOffset(90, 40, 10, undefined, false, CIRCLE, 0), 40 * Math.SQRT2, 0, 'corner circle');
  nearPair(glyphOffset(0, 40, 10, undefined, false, CIRCLE, 0), 0, -40 * Math.SQRT2, 'corner circle, north');
  assert.deepStrictEqual(
    glyphOffset(90, 40, 999, undefined, false, CIRCLE, 0),
    glyphOffset(90, 40, 10, undefined, false, CIRCLE, 0),
  );
  nearPair(glyphOffset(90, 40, 10, undefined, false, CIRCLE, 5), 40 * Math.SQRT2 + 5, 0, 'plus inset');
}

console.log('core-glyph-sizing: all assertions passed');
