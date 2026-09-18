/**
 * Persisted suite for `src/itemStyleRendering.js` and `src/styleAnimation.js`: the primitive
 * descriptors an item style is turned into, and the interpolation that carries one style into another
 * over a transition.
 *
 * Why its own file. The first-wave queue nominated `tests/cross-check.mjs` as the owner of both
 * modules, alphabetically. `cross-check.mjs` is the two-independent-ports comparison harness: it
 * asserts that this reconstruction and a second, separately-derived port agree with each other, which
 * is a different question from what either of them does. Turning it into a characterisation suite
 * would blunt the comparison it exists for. So the characterisation goes here.
 *
 * The two modules share a file because they are one pipeline over one data shape -- an item style
 * object -- and both are driven by `ALL_HALO_KEYS` from `styleProperties.js`. `styleChangeSeverity`
 * classifies a change, `PROPERTY_INTERPOLATORS` animates it, and `applyItemStyleToWidget` paints the
 * result; the halo fixture is the same for all three.
 *
 * Artifact provenance:
 *
 *   itemStyleRendering (20583-20632):
 *     `YM` -> `makeCircleDescriptor`     `ZM` -> `makeRectangleDescriptor`
 *     `DM` -> `hasVisibleBorder`         `OM` -> `makeBorderDescriptor`
 *     `PM` -> `ID_SUFFIX_SEPARATOR`      `FM` -> `makeHaloDescriptors`
 *     `GM` -> `applyItemStyleToWidget`
 *   styleAnimation (20512-20582):
 *     `AM` -> `prepareStyleColours`      `wM` -> `prepareAnimationColours`
 *     `MM` -> `interpolateStyleValue`    `IM` -> `interpolateDonutStyle`
 *     `EM` -> `interpolateNestedStyle`   `SM` -> `styleChangeSeverity`
 *     `LM` -> `ANIMATABLE_PROPERTIES`    `BM` -> `PAINT_REBUILD_PROPERTIES`
 *     `TM` -> `ENDPOINT_PROPERTIES`      `RM` -> `PROPERTY_INTERPOLATORS`
 *
 * A PORT ERROR REPAIRED while writing this suite, recorded here because the assertion that pins it
 * looks arbitrary otherwise. Artifact 20588 clamps a rectangle's corner radii through the shared `ge`
 * helper:
 *
 *     cornerRadii: ge(l, t => Math.min(t, c, u))
 *
 * and `ge` (artifact 412) short-circuits a zero entry without calling the mapper:
 *
 *     return null == t ? undefined : t.map((t, n, o) => 0 === t ? 0 : e(t, n, o));
 *
 * `ge` is already ported, as `mapNonZero` in `src/geometry.js`, and `itemGenerator.js` uses it. The
 * reconstruction had inlined a plain `cornerRadii?.map(...)`, dropping the short-circuit: for an
 * INVERTED rectangle (`x2 < x1` or `y2 < y1`, hence a negative half-extent) a corner radius of zero
 * came out negative instead of zero. Repaired to call `mapNonZero`, and pinned below.
 *
 * The other facts worth pinning, none of them arithmetic:
 *
 *  - `makeHaloDescriptors` iterates `ALL_HALO_KEYS`, so halos come out **internal slots first**, and it
 *    **caches its own negative answer** on `style._noHalos`. That cache is a second early return: once
 *    set, adding a halo to the style has no effect until something clears it.
 *  - The border-or-fill decision for a halo is `width / 2 >= radius`: a halo whose stroke is as thick as
 *    its radius is drawn as a solid disc instead of a ring. Inclusive, and the boundary is asserted.
 *  - `hasVisibleBorder` reads `bw` with a **default of 4**, so a style with a border colour and no width
 *    at all still has a visible border. Removing the default makes every such border vanish.
 *  - `applyItemStyleToWidget`'s label overrides are **per label index**: a text style that names its own
 *    `fc` keeps it. Asserted with two labels of which only one overrides, since a single label cannot
 *    show the indexing.
 *  - `interpolateStyleValue` takes the **short way round the hue circle**, wrapping through 0/1 when the
 *    two hues are more than half a turn apart. That is the one place a plausible simplification
 *    (interpolating the hue linearly) is visibly wrong: red to magenta would travel through green.
 *  - `styleChangeSeverity`'s `fi` clause fires only for a **single-keyed** object carrying `c` -- a font
 *    icon whose glyph also changed needs the deeper rebuild.
 *  - `interpolateNestedStyle` copies a non-animatable property to the END value rather than
 *    interpolating it, and keeps a property the end style does not mention.
 *
 * Recorded, not changed: `interpolateDonutStyle` iterates the START donut, so a property present only
 * on the end donut is dropped from the result. Pinned below.
 *
 * Run: node core-style-rendering.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

import {
  makeCircleDescriptor, makeRectangleDescriptor, hasVisibleBorder, makeBorderDescriptor,
  makeHaloDescriptors, applyItemStyleToWidget,
} from '../src/items/itemStyleRendering.js';
import {
  ANIMATABLE_PROPERTIES, PAINT_REBUILD_PROPERTIES, ENDPOINT_PROPERTIES, PROPERTY_INTERPOLATORS,
  prepareStyleColours, prepareAnimationColours, interpolateStyleValue, interpolateDonutStyle,
  interpolateNestedStyle, styleChangeSeverity,
} from '../src/items/styleAnimation.js';
import {
  ALL_HALO_KEYS, COLOUR_PROPERTIES as COLOUR_PROPERTIES_SAMPLE, INTERNAL_HALO_KEYS, PUBLIC_HALO_KEYS,
} from '../src/items/styleProperties.js';
import { ID_SUFFIX_SEPARATOR, PrimitiveType, STYLE } from '../src/core/constants.js';

// --- makeCircleDescriptor: the argument ORDER is the fact ------------------------------------------
{
  // `(id, x, y, radius, border, fill, content)`. Every value is distinct so a transposed pair cannot
  // pass, and `r` is the field name -- not `radius`, which is what the parameter is called.
  assert.deepStrictEqual(
    makeCircleDescriptor('c1', 1, 2, 3, 'BORDER', 'FILL', 'CONTENT'),
    {
      id: 'c1', type: 'circle', x: 1, y: 2, r: 3,
      border: 'BORDER', fill: 'FILL', content: 'CONTENT',
    },
  );
  assert.strictEqual(makeCircleDescriptor('c1', 1, 2, 3).type, PrimitiveType.circle);
  // Trailing arguments are optional, and come out as present-but-undefined keys rather than absent
  // ones -- consumers spread these descriptors, so the difference is observable.
  assert.deepStrictEqual(Object.keys(makeCircleDescriptor('c1', 0, 0, 1)),
    ['id', 'type', 'x', 'y', 'r', 'border', 'fill', 'content']);
}

// --- makeRectangleDescriptor ----------------------------------------------------------------------
{
  // `(id, x1, y1, x2, y2, content, border, fill, cornerRadii)`. NOTE that `content` comes BEFORE
  // `border` and `fill` in the argument list but AFTER them in the object -- which is exactly the
  // transposition a tidy-up would introduce, so all three are distinct strings here.
  const rect = makeRectangleDescriptor('r1', 10, 20, 40, 70, 'CONTENT', 'BORDER', 'FILL', undefined);
  assert.deepStrictEqual(rect, {
    id: 'r1', type: 'rectangle',
    x1: 10, y1: 20, x2: 40, y2: 70,
    border: 'BORDER', fill: 'FILL', content: 'CONTENT',
    cornerRadii: undefined,
  });
  assert.strictEqual(rect.type, PrimitiveType.rectangle);
  // Absent radii stay absent rather than becoming an array of zeroes -- `<rect>` versus `<path>`
  // downstream turns on exactly that.
  assert.strictEqual(makeRectangleDescriptor('r1', 0, 0, 1, 1).cornerRadii, undefined);
  assert.strictEqual(makeRectangleDescriptor('r1', 0, 0, 1, 1, null, null, null, null).cornerRadii,
    undefined, 'null too, since the helper tests for nullish');
}
{
  // EACH RADIUS IS CLAMPED TO BOTH HALF-EXTENTS, so a corner cannot swallow the rectangle. 60 wide and
  // 20 tall gives halves of 30 and 10, and the two are deliberately different: a square fixture cannot
  // tell "clamped to half the height" from "clamped to half the width".
  const clamped = makeRectangleDescriptor('r1', 0, 0, 60, 20, null, null, null, [5, 15, 40, 100]);
  assert.deepStrictEqual(clamped.cornerRadii, [5, 10, 10, 10],
    'under the limit passes through; over it is capped at the smaller half-extent, 10');
  // Half-height 30, half-width 10: now the OTHER one binds, which a single clamp would get wrong.
  const tall = makeRectangleDescriptor('r1', 0, 0, 20, 60, null, null, null, [5, 15, 40, 100]);
  assert.deepStrictEqual(tall.cornerRadii, [5, 10, 10, 10]);
  // The array is a NEW array, so a caller's radii are not clamped in place.
  const radii = [100, 100, 100, 100];
  const fresh = makeRectangleDescriptor('r1', 0, 0, 10, 10, null, null, null, radii);
  assert.notStrictEqual(fresh.cornerRadii, radii);
  assert.deepStrictEqual(radii, [100, 100, 100, 100]);
  // Arrays of other lengths are mapped as given rather than padded or truncated to four.
  assert.deepStrictEqual(
    makeRectangleDescriptor('r1', 0, 0, 100, 100, null, null, null, [1, 2]).cornerRadii, [1, 2]);
  assert.deepStrictEqual(
    makeRectangleDescriptor('r1', 0, 0, 100, 100, null, null, null, []).cornerRadii, []);
}
{
  // THE PORT REPAIR, and the only fixture that can see it. `mapNonZero` returns a zero radius as zero
  // WITHOUT clamping it, so an inverted rectangle -- whose half-extents are negative -- keeps its
  // square corners square. A plain `.map(...)` would clamp 0 against a negative half-extent and hand
  // back a negative radius, which SVG rejects and the canvas renderer draws as a flipped arc.
  const inverted = makeRectangleDescriptor('r1', 10, 20, 0, 0, null, null, null, [0, 5, 0, 3]);
  assert.strictEqual(inverted.cornerRadii[0], 0, 'a zero radius is never clamped');
  assert.strictEqual(inverted.cornerRadii[2], 0);
  assert.strictEqual(inverted.cornerRadii[1], -10, 'while a non-zero one is, negative half-extent and all');
  assert.strictEqual(inverted.cornerRadii[3], -10);
  // For a well-formed rectangle the short-circuit is invisible, which is why this needed the inverted
  // case: here both spellings agree.
  assert.deepStrictEqual(
    makeRectangleDescriptor('r1', 0, 0, 10, 10, null, null, null, [0, 2, 0, 3]).cornerRadii,
    [0, 2, 0, 3]);
}

// --- hasVisibleBorder -----------------------------------------------------------------------------
{
  // BOTH a colour AND a positive width. The width DEFAULTS to 4, so a style naming only a colour still
  // has a border -- dropping the default is the plausible simplification and it makes every such
  // border disappear.
  assert.strictEqual(hasVisibleBorder({ b: 'red' }), true, 'colour alone, width defaulted');
  assert.strictEqual(STYLE.defaultBorderWidth, 4, 'and the default is 4');
  assert.strictEqual(hasVisibleBorder({ b: 'red', bw: 2 }), true);
  // Zero width is no border, and the test is strictly greater than zero.
  assert.strictEqual(hasVisibleBorder({ b: 'red', bw: 0 }), false);
  assert.strictEqual(hasVisibleBorder({ b: 'red', bw: -1 }), false);
  assert.strictEqual(hasVisibleBorder({ b: 'red', bw: 0.5 }), true, 'a hairline is still a border');
  // No colour is no border however wide.
  assert.strictEqual(hasVisibleBorder({ bw: 10 }), false);
  assert.strictEqual(hasVisibleBorder({ b: '', bw: 10 }), false, 'an empty colour is no colour');
  assert.strictEqual(hasVisibleBorder({}), false);
  // A REAL BOOLEAN, not the width. The `!!` matters: callers put this straight into a descriptor.
  assert.strictEqual(hasVisibleBorder({ b: 'red', bw: 3 }), true);
  assert.strictEqual(typeof hasVisibleBorder({ b: 'red' }), 'boolean');
  // An explicitly undefined width takes the default rather than reading as absent-and-invisible.
  assert.strictEqual(hasVisibleBorder({ b: 'red', bw: undefined }), true);
}

// --- makeBorderDescriptor -------------------------------------------------------------------------
{
  // The width is SCALED, and the scale defaults to 1. `style` is the field name, `bs` the source, and
  // the border style defaults to solid.
  assert.deepStrictEqual(makeBorderDescriptor({ b: 'red', bw: 3 }),
    { colour: 'red', style: 'solid', width: 3 });
  assert.strictEqual(STYLE.defaultBorderStyle, 'solid');
  assert.deepStrictEqual(makeBorderDescriptor({ b: 'red', bw: 3, bs: 'dashed' }),
    { colour: 'red', style: 'dashed', width: 3 });
  // A scale of 2 doubles the width -- and only the width. A fixture with scale 1 is a disabled branch,
  // so the multiply is asserted with a scale that is not 1, and one that shrinks.
  assert.deepStrictEqual(makeBorderDescriptor({ b: 'red', bw: 3 }, 2),
    { colour: 'red', style: 'solid', width: 6 });
  assert.strictEqual(makeBorderDescriptor({ b: 'red', bw: 3 }, 0.5).width, 1.5);
  assert.strictEqual(makeBorderDescriptor({ b: 'red', bw: 3 }, 0).width, 0,
    'a zero scale still yields a descriptor, because visibility was decided before scaling');
  // The DEFAULTED width is scaled too, so a colour-only style at scale 2 is 8 wide rather than 4.
  assert.strictEqual(makeBorderDescriptor({ b: 'red' }, 2).width, 8);
  // UNDEFINED, not a zero-width descriptor, when the border is invisible -- consumers test the
  // descriptor for presence.
  assert.strictEqual(makeBorderDescriptor({ b: 'red', bw: 0 }), undefined);
  assert.strictEqual(makeBorderDescriptor({ bw: 3 }), undefined);
  assert.strictEqual(makeBorderDescriptor({}), undefined);
  assert.deepStrictEqual(Object.keys(makeBorderDescriptor({ b: 'red' })), ['colour', 'style', 'width']);
}

// --- makeHaloDescriptors --------------------------------------------------------------------------
{
  // ORDER IS ALL_HALO_KEYS' ORDER: internal slots first. Two halos in reverse declaration order in the
  // style object, so a builder driven by `Object.keys(style)` would emit them the other way round.
  const style = { id: 'n1', ha0: { r: 10, w: 2, c: 'blue' }, _ha1: { r: 5, w: 2, c: 'red' } };
  const halos = makeHaloDescriptors(style);
  assert.strictEqual(halos.length, 2);
  assert.strictEqual(halos[0].id, `n1${ID_SUFFIX_SEPARATOR}_ha1`, 'the internal slot comes first');
  assert.strictEqual(halos[1].id, `n1${ID_SUFFIX_SEPARATOR}ha0`);
  assert.strictEqual(ID_SUFFIX_SEPARATOR, '\u2704', 'the scissors separator, artifact 20597');
  // Circles at the origin: the descriptor is relative to the item, positioned by the caller.
  halos.forEach(halo => {
    assert.strictEqual(halo.type, PrimitiveType.circle);
    assert.strictEqual(halo.x, 0);
    assert.strictEqual(halo.y, 0);
    assert.strictEqual(halo.content, undefined, 'a halo has no content');
  });
  // RADIUS IS THE OUTER EDGE: the halo's own radius plus half its stroke, so the stroke sits outside
  // the nominal radius rather than straddling it.
  assert.strictEqual(halos[0].r, 6, '5 + 2/2');
  assert.strictEqual(halos[1].r, 11, '10 + 2/2');
}
{
  // THE BORDER-OR-FILL DECISION: `width / 2 >= radius`. A stroke at least as thick as the radius is a
  // solid disc (fill, no border); anything thinner is a ring (border, no fill). Both sides of the
  // boundary, and the boundary itself, which is INCLUSIVE.
  const build = halo => makeHaloDescriptors({ id: 'n', ha0: halo })[0];
  const ring = build({ r: 10, w: 4, c: 'red' });
  assert.deepStrictEqual(ring.border, { colour: 'red', width: 4 });
  assert.strictEqual(ring.fill, undefined, 'a ring is not filled');
  const disc = build({ r: 1, w: 10, c: 'blue' });
  assert.strictEqual(disc.border, undefined, 'a disc has no border');
  assert.strictEqual(disc.fill, 'blue', 'and the halo colour becomes the fill');
  // Exactly at the boundary -- w/2 === r -- the disc branch wins.
  const boundary = build({ r: 5, w: 10, c: 'green' });
  assert.strictEqual(boundary.fill, 'green');
  assert.strictEqual(boundary.border, undefined);
  // A hair under, and it is a ring again.
  const under = build({ r: 5.001, w: 10, c: 'green' });
  assert.deepStrictEqual(under.border, { colour: 'green', width: 10 });
  assert.strictEqual(under.fill, undefined);
  // A zero-radius, zero-width halo -- what `defaultForProperty` clears one to -- is the disc branch,
  // and comes out as an invisible zero-radius circle rather than being skipped.
  const cleared = build({ r: 0, w: 0, c: 'rgba(0, 0, 0, 0)' });
  assert.strictEqual(cleared.r, 0);
  assert.strictEqual(cleared.fill, 'rgba(0, 0, 0, 0)');
}
{
  // FALSY SLOTS ARE SKIPPED, so an empty style yields an empty array rather than fifteen descriptors.
  const style = { id: 'n1' };
  assert.deepStrictEqual(makeHaloDescriptors(style), []);
  // AND THE ABSENCE IS CACHED on the style. That cache is a second early return: the next call sees
  // `_noHalos` and bails, so a halo added afterwards is ignored until something clears the flag. Odd,
  // and deliberate -- it is what makes the per-frame halo check free.
  assert.strictEqual(style._noHalos, true, 'the negative answer is cached');
  style.ha0 = { r: 1, w: 1, c: 'red' };
  assert.strictEqual(makeHaloDescriptors(style), undefined, 'the cache short-circuits the new halo');
  delete style._noHalos;
  assert.strictEqual(makeHaloDescriptors(style).length, 1, 'and clearing it lets the halo through');
  assert.strictEqual(style._noHalos, false, 'a style WITH halos records false, not true');
  // `false` is falsy, so a style that has had halos is re-examined every time.
  assert.strictEqual(makeHaloDescriptors(style).length, 1);
}
{
  // AN OPEN COMBO HAS NO HALOS AT ALL, and unlike the empty case it returns undefined WITHOUT caching
  // -- the combo may close again, and a cached `_noHalos` would then suppress its halos.
  const open = { id: 'c1', _combo: { open: true }, ha0: { r: 5, w: 2, c: 'red' } };
  assert.strictEqual(makeHaloDescriptors(open), undefined);
  assert.strictEqual('_noHalos' in open, false, 'and nothing is cached');
  // A CLOSED combo is treated like any other item.
  const closed = { id: 'c1', _combo: { open: false }, ha0: { r: 5, w: 2, c: 'red' } };
  assert.strictEqual(makeHaloDescriptors(closed).length, 1);
  // No `_combo` at all is not an open combo, which is the `?.` in `style._combo?.open`.
  assert.strictEqual(makeHaloDescriptors({ id: 'n', ha0: { r: 5, w: 2, c: 'red' } }).length, 1);
}
{
  // Every one of the fifteen slots is honoured, in order, and the id suffix is the SLOT NAME rather
  // than an index -- a caller looks a halo up by that id.
  const style = { id: 'x' };
  for (const key of ALL_HALO_KEYS) style[key] = { r: 1, w: 1, c: key };
  const halos = makeHaloDescriptors(style);
  assert.strictEqual(halos.length, 15);
  assert.deepStrictEqual(halos.map(halo => halo.id),
    ALL_HALO_KEYS.map(key => `x${ID_SUFFIX_SEPARATOR}${key}`));
  assert.strictEqual(halos[0].id, `x${ID_SUFFIX_SEPARATOR}${INTERNAL_HALO_KEYS[0]}`);
  assert.strictEqual(halos[5].id, `x${ID_SUFFIX_SEPARATOR}${PUBLIC_HALO_KEYS[0]}`);
}

// --- applyItemStyleToWidget -----------------------------------------------------------------------
/** A widget with a body, a border, a fill and two labels of one fragment each. */
const widgetFixture = () => ({
  body: { border: { colour: 'ORIGINAL-BORDER' }, fill: 'ORIGINAL-FILL' },
  labels: [
    { fill: 'L0-FILL', content: [{ colour: 'L0-COLOUR' }] },
    { fill: 'L1-FILL', content: [{ colour: 'L1-COLOUR' }] },
  ],
});

{
  // Border and fill are overwritten from `b` and `c`, and the widget is returned -- the same object,
  // mutated, not a copy, which is what the caller relies on.
  const widget = widgetFixture();
  const returned = applyItemStyleToWidget(widget, { b: 'NEW-BORDER', c: 'NEW-FILL' });
  assert.strictEqual(returned, widget, 'mutated in place');
  assert.strictEqual(widget.body.border.colour, 'NEW-BORDER');
  assert.strictEqual(widget.body.fill, 'NEW-FILL');
  // The two are INDEPENDENT: `b` alone leaves the fill, and `c` alone leaves the border. A style
  // setting both cannot tell them apart.
  const borderOnly = widgetFixture();
  applyItemStyleToWidget(borderOnly, { b: 'NEW-BORDER' });
  assert.strictEqual(borderOnly.body.border.colour, 'NEW-BORDER');
  assert.strictEqual(borderOnly.body.fill, 'ORIGINAL-FILL');
  const fillOnly = widgetFixture();
  applyItemStyleToWidget(fillOnly, { c: 'NEW-FILL' });
  assert.strictEqual(fillOnly.body.border.colour, 'ORIGINAL-BORDER');
  assert.strictEqual(fillOnly.body.fill, 'NEW-FILL');
}
{
  // A widget with NO EXISTING BORDER COLOUR is not given one. The guard is on the widget, not the
  // style: a borderless shape stays borderless rather than gaining a stroke from the item style.
  const widget = { body: { fill: 'F' }, labels: [] };
  applyItemStyleToWidget(widget, { b: 'NEW-BORDER', c: 'NEW-FILL' });
  assert.strictEqual('border' in widget.body, false, 'no border is created');
  assert.strictEqual(widget.body.fill, 'NEW-FILL');
  // Same for a body with no fill, and for no body at all -- the optional chains have to hold.
  const unfilled = { body: { border: { colour: 'B' } }, labels: [] };
  applyItemStyleToWidget(unfilled, { b: 'NEW', c: 'NEW-FILL' });
  assert.strictEqual('fill' in unfilled.body, false);
  const bodyless = { labels: [] };
  applyItemStyleToWidget(bodyless, { b: 'NEW', c: 'NEW', fi: { c: 'x' } });
  assert.deepStrictEqual(bodyless.halos, []);
  // A body whose border exists but carries no colour is also left alone.
  const colourless = { body: { border: {} }, labels: [] };
  applyItemStyleToWidget(colourless, { b: 'NEW' });
  assert.strictEqual('colour' in colourless.body.border, false);
}
{
  // LABEL COLOURS, and the PER-INDEX override. `fbc` sets each label's fill and `fc` recolours every
  // fragment -- UNLESS that label's own text style names the same property. Two labels, only the
  // second overriding, so the indexing is genuinely exercised.
  const widget = widgetFixture();
  applyItemStyleToWidget(widget, {
    fbc: 'NEW-LABEL-FILL',
    fc: 'NEW-TEXT-COLOUR',
    t: [{ t: 'first' }, { t: 'second', fbc: 'OWN-FILL', fc: 'OWN-COLOUR' }],
  });
  assert.strictEqual(widget.labels[0].fill, 'NEW-LABEL-FILL');
  assert.strictEqual(widget.labels[0].content[0].colour, 'NEW-TEXT-COLOUR');
  assert.strictEqual(widget.labels[1].fill, 'L1-FILL', 'its own fbc wins');
  assert.strictEqual(widget.labels[1].content[0].colour, 'L1-COLOUR', 'and its own fc');
  // The two overrides are independent of each other, too.
  const half = widgetFixture();
  applyItemStyleToWidget(half, {
    fbc: 'NEW-FILL', fc: 'NEW-COLOUR', t: [{ t: 'a', fc: 'OWN' }, { t: 'b' }],
  });
  assert.strictEqual(half.labels[0].fill, 'NEW-FILL', 'no own fbc, so the style fill applies');
  assert.strictEqual(half.labels[0].content[0].colour, 'L0-COLOUR', 'but its own fc is respected');
  assert.strictEqual(half.labels[1].fill, 'NEW-FILL');
  assert.strictEqual(half.labels[1].content[0].colour, 'NEW-COLOUR');
}
{
  // A STRING `t` is wrapped as a single text style, which carries no `fbc`/`fc`, so both apply. A
  // wrapping that produced `[{ fbc: t }]` or dropped the wrap would change the FIRST label only.
  const widget = widgetFixture();
  applyItemStyleToWidget(widget, { fbc: 'F', fc: 'C', t: 'plain text' });
  assert.strictEqual(widget.labels[0].fill, 'F');
  assert.strictEqual(widget.labels[0].content[0].colour, 'C');
  // And beyond the wrapped single style there is no entry at all, so label 1 is unguarded too.
  assert.strictEqual(widget.labels[1].fill, 'F');
  assert.strictEqual(widget.labels[1].content[0].colour, 'C');
  // No `t` at all: `toArray(undefined)` yields nothing to override with.
  const bare = widgetFixture();
  applyItemStyleToWidget(bare, { fbc: 'F', fc: 'C' });
  assert.strictEqual(bare.labels[0].fill, 'F');
  assert.strictEqual(bare.labels[0].content[0].colour, 'C');
  // A single OBJECT `t` is wrapped by `toArray` and applies to label 0 only.
  const single = widgetFixture();
  applyItemStyleToWidget(single, { fbc: 'F', fc: 'C', t: { t: 'x', fbc: 'OWN' } });
  assert.strictEqual(single.labels[0].fill, 'L0-FILL', 'label 0 overrode its fill');
  assert.strictEqual(single.labels[1].fill, 'F', 'label 1 had no entry');
}
{
  // The label pass runs only when `fbc` OR `fc` is present. Neither, and the labels are untouched --
  // which matters because the pass would otherwise walk every fragment of every label per frame.
  const widget = widgetFixture();
  applyItemStyleToWidget(widget, { b: 'NEW-BORDER' });
  assert.strictEqual(widget.labels[0].fill, 'L0-FILL');
  assert.strictEqual(widget.labels[0].content[0].colour, 'L0-COLOUR');
  // `fc` recolours EVERY fragment of a label, not just the first -- a multi-fragment label is a
  // mixed-format label and all of it takes the item colour.
  const multi = {
    body: {},
    labels: [{ fill: 'F', content: [{ colour: 'a' }, { colour: 'b' }, { colour: 'c' }] }],
  };
  applyItemStyleToWidget(multi, { fc: 'ONE' });
  assert.deepStrictEqual(multi.labels[0].content.map(f => f.colour), ['ONE', 'ONE', 'ONE']);
}
{
  // THE FONT ICON. `fi.c` recolours the body content, but ONLY when the content is a font icon and NOT
  // when it is an image record -- an image is identified by a plain object carrying `url`, and
  // recolouring it would be meaningless.
  const icon = { body: { content: { isFontIcon: true, colour: 'OLD' } }, labels: [] };
  applyItemStyleToWidget(icon, { fi: { c: 'NEW-ICON' } });
  assert.strictEqual(icon.body.content.colour, 'NEW-ICON');
  // An image record is skipped, even one that also claims to be a font icon -- the url test comes
  // first, so this fixture separates the two conditions.
  const image = { body: { content: { url: 'a.png', isFontIcon: true, colour: 'OLD' } }, labels: [] };
  applyItemStyleToWidget(image, { fi: { c: 'NEW' } });
  assert.strictEqual(image.body.content.colour, 'OLD', 'an image is never recoloured');
  // Content that is NOT a font icon is skipped, url or no url.
  const plain = { body: { content: { colour: 'OLD' } }, labels: [] };
  applyItemStyleToWidget(plain, { fi: { c: 'NEW' } });
  assert.strictEqual(plain.body.content.colour, 'OLD');
  // AN ARRAY of content bypasses the url test entirely -- `!Array.isArray(content)` -- so an array
  // that reports itself a font icon IS recoloured, even with a `url` property on it. That is the
  // artifact's own shape and it is the reason the two tests are combined rather than separate.
  const arrayContent = Object.assign([{ colour: 'x' }], { isFontIcon: true, url: 'a.png' });
  const arrayWidget = { body: { content: arrayContent }, labels: [] };
  applyItemStyleToWidget(arrayWidget, { fi: { c: 'NEW' } });
  assert.strictEqual(arrayWidget.body.content.colour, 'NEW');
  // No `fi` leaves the content alone.
  const untouched = { body: { content: { isFontIcon: true, colour: 'OLD' } }, labels: [] };
  applyItemStyleToWidget(untouched, { c: 'X' });
  assert.strictEqual(untouched.body.content.colour, 'OLD');
}
{
  // Halos are REPLACED wholesale on the widget, from the item style rather than from the widget, and an
  // open combo's `undefined` is written through as `undefined` rather than left as the old array.
  const widget = widgetFixture();
  widget.halos = ['STALE'];
  applyItemStyleToWidget(widget, { id: 'n', ha0: { r: 5, w: 2, c: 'red' } });
  assert.strictEqual(widget.halos.length, 1);
  assert.strictEqual(widget.halos[0].id, `n${ID_SUFFIX_SEPARATOR}ha0`);
  const combo = widgetFixture();
  combo.halos = ['STALE'];
  applyItemStyleToWidget(combo, { id: 'c', _combo: { open: true }, ha0: { r: 5, w: 2, c: 'red' } });
  assert.strictEqual(combo.halos, undefined, 'an open combo clears them');
}

// --- styleAnimation: the property tables ----------------------------------------------------------
{
  // ANIMATABLE_PROPERTIES is the whitelist `interpolateNestedStyle` consults, and it carries EVERY halo
  // slot plus the geometry and colour properties. A property missing from it snaps to its end value
  // instead of animating, which looks like a rendering bug rather than a table bug.
  assert.deepStrictEqual(Object.keys(ANIMATABLE_PROPERTIES), [
    ...ALL_HALO_KEYS,
    'b', 'b1', 'b2', 'bw', 'c', 'c2', 'donut', 'e', 'fbc', 'fc', 'fi', 'fs',
    'h', 'n', 'oc', 'off', 'r', 'w', 'x', 'y', '_combo', 't1', 't2',
    'comboScale', 'v',
  ]);
  assert.strictEqual(Object.keys(ANIMATABLE_PROPERTIES).length, 40);
  Object.values(ANIMATABLE_PROPERTIES).forEach(value => assert.strictEqual(value, true));
  assert.strictEqual(Object.isFrozen(ANIMATABLE_PROPERTIES), true);
  // Text and its properties are NOT animatable -- a label cannot be tweened.
  assert.strictEqual(ANIMATABLE_PROPERTIES.t, undefined);
  assert.strictEqual(ANIMATABLE_PROPERTIES.ff, undefined, 'nor a font family');
  assert.strictEqual(ANIMATABLE_PROPERTIES.bs, undefined, 'nor a border style');
  assert.strictEqual(ANIMATABLE_PROPERTIES._ha0, true, 'but internal halos animate');
}
{
  // PAINT_REBUILD_PROPERTIES is the much smaller set that only needs a repaint: every halo slot and
  // the four colours. It is a STRICT SUBSET of the animatable set, and the difference is what
  // `styleChangeSeverity` uses to tell a repaint from a rebuild.
  assert.deepStrictEqual(Object.keys(PAINT_REBUILD_PROPERTIES),
    [...ALL_HALO_KEYS, 'b', 'c', 'fbc', 'fc']);
  assert.strictEqual(Object.keys(PAINT_REBUILD_PROPERTIES).length, 19);
  assert.strictEqual(Object.isFrozen(PAINT_REBUILD_PROPERTIES), true);
  // Geometry is NOT a repaint: a size or position change needs the widget rebuilt.
  for (const geometry of ['w', 'h', 'x', 'y', 'e', 'bw', 'fs', 'donut']) {
    assert.strictEqual(PAINT_REBUILD_PROPERTIES[geometry], undefined, `${geometry} is not a repaint`);
    assert.strictEqual(ANIMATABLE_PROPERTIES[geometry], true, `${geometry} still animates`);
  }
  // `c2`, the gradient's second stop, animates but is NOT in the repaint set -- a gradient change
  // rebuilds. Asserted because it is the one colour that differs between the two tables.
  assert.strictEqual(ANIMATABLE_PROPERTIES.c2, true);
  assert.strictEqual(PAINT_REBUILD_PROPERTIES.c2, undefined);
}
{
  assert.deepStrictEqual({ ...ENDPOINT_PROPERTIES }, { t1: true, t2: true });
  assert.strictEqual(Object.isFrozen(ENDPOINT_PROPERTIES), true);
}
{
  // PROPERTY_INTERPOLATORS maps a property to the interpolator for its SHAPE. Every halo slot, plus
  // `fi`, `oc`, `_combo` and the two endpoint styles, are nested objects; `donut` is special. Anything
  // absent falls back to `interpolateStyleValue` at the call site.
  assert.deepStrictEqual(Object.keys(PROPERTY_INTERPOLATORS),
    [...ALL_HALO_KEYS, 'fi', 'oc', '_combo', 't1', 't2', 'donut']);
  for (const key of [...ALL_HALO_KEYS, 'fi', 'oc', '_combo', 't1', 't2']) {
    assert.strictEqual(PROPERTY_INTERPOLATORS[key], interpolateNestedStyle, key);
  }
  // DONUT IS THE ONE OVERRIDE, and it comes second in the `Object.assign` so it wins. `donut` is not
  // in the nested list, so the ordering is not load-bearing here -- but the value is.
  assert.strictEqual(PROPERTY_INTERPOLATORS.donut, interpolateDonutStyle);
  assert.strictEqual(PROPERTY_INTERPOLATORS.c, undefined, 'a plain colour has no entry');
  assert.strictEqual(PROPERTY_INTERPOLATORS.x, undefined);
}

// --- interpolateStyleValue ------------------------------------------------------------------------
{
  // Numbers interpolate linearly on 0..1, and the ends are exact.
  assert.strictEqual(interpolateStyleValue(0, 10, 0), 0);
  assert.strictEqual(interpolateStyleValue(0, 10, 1), 10);
  assert.strictEqual(interpolateStyleValue(0, 10, 0.25), 2.5);
  assert.strictEqual(interpolateStyleValue(10, 0, 0.25), 7.5, 'and downwards');
  assert.strictEqual(interpolateStyleValue(-5, 5, 0.5), 0, 'across zero');
  // BOTH have to be numbers. A number-to-string transition snaps to the end value rather than
  // producing NaN, which is what keeps `w: 'auto'` from poisoning a frame.
  assert.strictEqual(interpolateStyleValue(5, 'auto', 0.5), 'auto');
  assert.strictEqual(interpolateStyleValue('auto', 5, 0.5), 5);
  // Anything that is neither a number pair nor an array is the end value at every progress, including
  // progress 0 -- so a non-animatable value changes on the first frame.
  assert.strictEqual(interpolateStyleValue('a', 'b', 0), 'b');
  assert.strictEqual(interpolateStyleValue(true, false, 0.5), false);
  assert.strictEqual(interpolateStyleValue(undefined, 'x', 0.5), 'x');
  const endObject = { a: 1 };
  assert.strictEqual(interpolateStyleValue({ a: 0 }, endObject, 0.5), endObject, 'the object itself');
}
{
  // HSLA TUPLES come back as an `rgba()` STRING, not as a tuple -- the renderer wants a colour, and the
  // tuple form only exists between `prepareStyleColours` and here.
  assert.strictEqual(interpolateStyleValue([0, 1, 0.5, 1], [0, 1, 0.5, 1], 0.5), 'rgba(255,0,0,1)');
  // Saturation, lightness and alpha each interpolate independently. Red (h 0, s 1, l 0.5) to white
  // (s 0, l 1) halfway is hsl(0, 0.5, 0.75): chroma 0.25, minimum 0.625, so 223/159/159 -- worked out
  // from the HSL definition rather than read off the converter.
  assert.strictEqual(interpolateStyleValue([0, 1, 0.5, 1], [0, 0, 1, 0], 0.5), 'rgba(223,159,159,0.5)');
  // Alpha alone: fading red out. This is the shape `defaultForProperty` sets up for a removed item.
  assert.strictEqual(interpolateStyleValue([0, 1, 0.5, 1], [0, 1, 0.5, 0], 0.5), 'rgba(255,0,0,0.5)');
  assert.strictEqual(interpolateStyleValue([0, 1, 0.5, 1], [0, 1, 0.5, 0], 1), 'rgba(255,0,0,0)');
}
{
  // THE HUE CIRCLE. Hues are 0..1 and wrap, so the interpolation takes the SHORT way round. Red (0) to
  // magenta (5/6) is a sixth of a turn backwards through 0, not five sixths forwards through green.
  // Interpolating the hue linearly -- the obvious simplification -- would travel through green, cyan
  // and blue, which is visibly wrong and arithmetically plausible.
  const red = [0, 1, 0.5, 1];
  const magenta = [5 / 6, 1, 0.5, 1];
  // Halfway the short way is hue 11/12 -- sector 5 of the six, so (r, g, b) = (C, 0, X) with C = 1 and
  // X = 0.5, i.e. 255/0/127.5, which the converter truncates to 127. The long way would land on hue
  // 5/12, a green: nothing like it.
  assert.strictEqual(interpolateStyleValue(red, magenta, 0.5), 'rgba(255,0,127,1)');
  // And the same journey the other way round is symmetric.
  assert.strictEqual(interpolateStyleValue(magenta, red, 0.5), 'rgba(255,0,127,1)');
  // Under the half-turn threshold, no wrapping: red (0) to green (1/3) goes forwards through yellow.
  assert.strictEqual(interpolateStyleValue(red, [1 / 3, 1, 0.5, 1], 0.5), 'rgba(255,255,0,1)');
  // The threshold is STRICTLY GREATER THAN 0.5: exactly half a turn round does NOT wrap, so red to
  // cyan goes FORWARDS and halfway is hue 0.25, a chartreuse. Wrapping would give hue 0.75, a violet.
  assert.strictEqual(interpolateStyleValue(red, [0.5, 1, 0.5, 1], 0.5), 'rgba(128,255,0,1)');
  // The wrapped hue is brought back into 0..1 by subtracting its floor, so the endpoints are exact
  // rather than 1-and-a-bit.
  assert.strictEqual(interpolateStyleValue(red, magenta, 1), 'rgba(255,0,255,1)');
  assert.strictEqual(interpolateStyleValue(red, magenta, 0), 'rgba(255,0,0,1)');
}
{
  // OFF THE HALFWAY POINT, because at progress 0.5 the wrap is SYMMETRIC: red-to-magenta and
  // magenta-to-red both land on 11/12, and so does the wrap computed in the opposite direction. Every
  // mutation of the direction test and of the two wrap expressions is invisible at 0.5. At a quarter of
  // the way it is not.
  const red = [0, 1, 0.5, 1];
  const magenta = [5 / 6, 1, 0.5, 1];
  // A quarter of the way from red BACKWARDS to magenta is hue 23/24: sector 5 of six, X = 0.25, so
  // 255/0/63.75 -> 64. Interpolating forwards would give hue 5/24, a yellow-green.
  assert.strictEqual(interpolateStyleValue(red, magenta, 0.25), 'rgba(255,0,64,1)');
  // And a quarter of the way from magenta FORWARDS to red is hue 7/8: sector 5, X = 0.75, so
  // 255/0/191.25 -> 191. The two are different journeys, which is the point.
  assert.strictEqual(interpolateStyleValue(magenta, red, 0.25), 'rgba(255,0,191,1)');
}
{
  // THE `hue -= Math.floor(hue)` WRAP-BACK. When the start hue is non-zero the wrapped interpolation
  // starts ABOVE 1 -- from 1 + startHue -- so without the floor subtraction the endpoint would be a hue
  // greater than 1 and the converter would read it as a different sector entirely. Hue 0.1 to hue 0.9
  // is 0.8 apart, so it wraps; at progress 0 the answer must be hue 0.1 exactly.
  const from = [0.1, 1, 0.5, 1];
  const to = [0.9, 1, 0.5, 1];
  // Hue 0.1 is sector 0 with X = 0.6, so 255/153/0, an orange.
  assert.strictEqual(interpolateStyleValue(from, to, 0), 'rgba(255,153,0,1)');
  // And at progress 1, hue 0.9: sector 5 with X = 0.6 on the blue channel, so 255/0/153.
  assert.strictEqual(interpolateStyleValue(from, to, 1), 'rgba(255,0,153,1)');
}
{
  // AN ARRAY END WITH A NON-ARRAY START takes the fallback, returning the end value AS THE TUPLE rather
  // than an rgba string -- the array test is on the START value. Odd, and preserved: it only arises
  // when one side of a transition was prepared and the other was not.
  const tuple = [0, 1, 0.5, 1];
  assert.strictEqual(interpolateStyleValue('x', tuple, 0.5), tuple, 'the tuple itself, unconverted');
}
{
  // An array START with a non-array END still takes the array branch, indexing into the end value --
  // which is how a colour that failed to parse degrades rather than throwing. Pinned as behaviour.
  assert.strictEqual(typeof interpolateStyleValue([0, 1, 0.5, 1], [0, 1, 0.5, 1], 0.5), 'string');
}

// --- styleChangeSeverity -------------------------------------------------------------------------
{
  // FOUR LEVELS, in increasing cost. Position is cheapest (1), scale next (2), a repaint (3), and
  // anything else needs the full rebuild (4). The numbers are compared with `<`/`>` downstream, so
  // their ORDER is the contract and each is asserted as a literal.
  assert.strictEqual(styleChangeSeverity('x'), 1);
  assert.strictEqual(styleChangeSeverity('y'), 1);
  assert.strictEqual(styleChangeSeverity('e'), 2, 'a scale change is not just a move');
  assert.strictEqual(styleChangeSeverity('c'), 3, 'a colour is a repaint');
  assert.strictEqual(styleChangeSeverity('b'), 3);
  assert.strictEqual(styleChangeSeverity('fc'), 3);
  assert.strictEqual(styleChangeSeverity('fbc'), 3);
  assert.strictEqual(styleChangeSeverity('ha0'), 3, 'and so is a halo');
  assert.strictEqual(styleChangeSeverity('_ha4'), 3);
  assert.strictEqual(styleChangeSeverity('w'), 4, 'a size needs the rebuild');
  assert.strictEqual(styleChangeSeverity('t'), 4);
  assert.strictEqual(styleChangeSeverity('donut'), 4);
  assert.strictEqual(styleChangeSeverity('bw'), 4, 'a border width changes the geometry');
  assert.strictEqual(styleChangeSeverity('c2'), 4, 'a gradient stop is not a flat repaint');
  // `x` and `y` are checked BEFORE the repaint set, and they are not in it -- so their 1 is not an
  // accident of table membership.
  assert.strictEqual(PAINT_REBUILD_PROPERTIES.x, undefined);
}
{
  // THE `fi` CLAUSE. A font-icon change is only a repaint when the change is JUST the colour: a
  // single-keyed object whose key is `c`. Anything else -- a glyph change, or a colour alongside one --
  // needs the rebuild, because the glyph's metrics change the widget.
  assert.strictEqual(styleChangeSeverity('fi', { c: 'red' }), 3, 'colour only');
  assert.strictEqual(styleChangeSeverity('fi', { c: 'red', t: 'x' }), 4, 'colour AND glyph');
  assert.strictEqual(styleChangeSeverity('fi', { t: 'x' }), 4, 'glyph only');
  assert.strictEqual(styleChangeSeverity('fi', {}), 4, 'an empty object is not a colour change');
  // A single key that is not `c` fails the `value.c` test, so the key COUNT alone is not enough.
  assert.strictEqual(styleChangeSeverity('fi', { colour: 'red' }), 4);
  // `c: null` and `c: undefined` are explicitly excluded -- clearing the colour is a rebuild, because
  // the icon reverts to its own.
  assert.strictEqual(styleChangeSeverity('fi', { c: null }), 4);
  assert.strictEqual(styleChangeSeverity('fi', { c: undefined }), 4);
  // But `c: ''` and `c: 0` ARE colour changes: the guard is `!== null && !== undefined`, not
  // truthiness.
  assert.strictEqual(styleChangeSeverity('fi', { c: '' }), 3);
  assert.strictEqual(styleChangeSeverity('fi', { c: 0 }), 3);
  // A non-object value fails `isPlainObject`, and so do the shapes it excludes by name.
  assert.strictEqual(styleChangeSeverity('fi', 'red'), 4);
  assert.strictEqual(styleChangeSeverity('fi', undefined), 4);
  assert.strictEqual(styleChangeSeverity('fi', null), 4);
  assert.strictEqual(styleChangeSeverity('fi', ['red']), 4, 'an array is not a plain object');
  // A DATE is excluded by name, and a bare `new Date()` has no own keys so it would fail the key-count
  // test anyway. A Date CARRYING a `c` passes every other test, so it is the fixture that shows the
  // `instanceof Date` exclusion is doing work.
  assert.strictEqual(styleChangeSeverity('fi', new Date()), 4, 'nor is a Date');
  assert.strictEqual(styleChangeSeverity('fi', Object.assign(new Date(), { c: 'red' })), 4,
    'a Date with a colour on it is still not a plain object');
  // And the clause is `fi`-ONLY: another property with a colour-shaped value is not promoted.
  assert.strictEqual(styleChangeSeverity('t1', { c: 'red' }), 4);
}

// --- prepareStyleColours -------------------------------------------------------------------------
{
  // MUTATES BOTH TREES, replacing an animatable colour with an HSLA tuple so `interpolateStyleValue`
  // can take the array branch. Red to blue, both ends rewritten.
  const start = { c: '#ff0000' };
  const end = { c: '#0000ff' };
  prepareStyleColours(start, end);
  assert.deepStrictEqual(start.c, [0, 1, 0.5, 1], 'red as hsla');
  assert.deepStrictEqual(end.c, [2 / 3, 1, 0.5, 1], 'blue as hsla');
}
{
  // BOTH TABLES have to admit the property: it must be a COLOUR and it must be ANIMATABLE. `bs` is a
  // string property, `p` is neither, and neither is converted -- so a border style that happens to
  // parse as a colour name is left as a string.
  const start = { bs: 'solid', p: 'top', x: 5 };
  const end = { bs: 'dashed', p: 'bottom', x: 10 };
  prepareStyleColours(start, end);
  assert.strictEqual(start.bs, 'solid', 'untouched');
  assert.strictEqual(end.bs, 'dashed');
  assert.strictEqual(start.x, 5, 'numbers are left alone');
  assert.strictEqual(end.x, 10);
  // AND THE OTHER WAY ROUND: an ANIMATABLE property that is not a COLOUR is not converted either, even
  // when its value parses perfectly well as one. `w` animates and `#ff0000` parses, so relaxing the two
  // tests to either-one would turn a width into an HSLA tuple.
  const widthStart = { w: '#ff0000' };
  const widthEnd = { w: '#00ff00' };
  prepareStyleColours(widthStart, widthEnd);
  assert.strictEqual(widthStart.w, '#ff0000', 'still a string');
  assert.strictEqual(widthEnd.w, '#00ff00');
  assert.strictEqual(ANIMATABLE_PROPERTIES.w, true, 'even though it animates');
  assert.strictEqual(COLOUR_PROPERTIES_SAMPLE.w, undefined, 'because it is not a colour');
}
{
  // AN ARRAY ON ONE SIDE ONLY. The branch is chosen from the START value, so a scalar start against an
  // array end takes the SCALAR branch, where `parseColorChannels` rejects the array and nothing is
  // converted at all. Reading the branch off the end value instead would rewrite the end array in
  // place against a start that has no indices.
  const scalarStart = { c: '#ff0000' };
  const arrayEnd = { c: ['#0000ff'] };
  prepareStyleColours(scalarStart, arrayEnd);
  assert.strictEqual(scalarStart.c, '#ff0000', 'untouched');
  assert.deepStrictEqual(arrayEnd.c, ['#0000ff']);
}
{
  // Driven by the END style's keys, so a colour present only on the START is not converted -- and then
  // interpolates as a plain string, snapping to `undefined`. Preserved.
  const start = { c: '#ff0000', b: '#00ff00' };
  const end = { c: '#0000ff' };
  prepareStyleColours(start, end);
  assert.ok(Array.isArray(start.c));
  assert.strictEqual(start.b, '#00ff00', 'a start-only colour is not prepared');
}
{
  // AN UNPARSEABLE START takes the END's colour as its own, so the transition is a no-op rather than a
  // flash: an item appearing with no previous colour animates from its final colour.
  const start = { c: 'not-a-colour' };
  const end = { c: '#0000ff' };
  prepareStyleColours(start, end);
  assert.deepStrictEqual(start.c, [2 / 3, 1, 0.5, 1], 'start borrows the end colour');
  assert.deepStrictEqual(end.c, [2 / 3, 1, 0.5, 1]);
  // AN UNPARSEABLE END, on the other hand, leaves BOTH alone -- there is nothing to animate towards.
  const badEnd = { c: 'not-a-colour' };
  const goodStart = { c: '#ff0000' };
  prepareStyleColours(goodStart, badEnd);
  assert.strictEqual(goodStart.c, '#ff0000', 'left as a string');
  assert.strictEqual(badEnd.c, 'not-a-colour');
}
{
  // NESTED OBJECTS recurse, which is how a halo's or a font icon's colour gets prepared. BOTH sides
  // have to be plain objects for the recursion to happen.
  const start = { ha0: { c: '#ff0000', r: 1, w: 1 } };
  const end = { ha0: { c: '#0000ff', r: 2, w: 2 } };
  prepareStyleColours(start, end);
  assert.deepStrictEqual(start.ha0.c, [0, 1, 0.5, 1]);
  assert.deepStrictEqual(end.ha0.c, [2 / 3, 1, 0.5, 1]);
  assert.strictEqual(start.ha0.r, 1, 'and the numbers alongside are untouched');
  // ARGUMENT ORDER on the recursive call, which a symmetric fixture cannot see: two parseable colours
  // come out the same whichever tree is treated as the start. An UNPARSEABLE nested start does not --
  // it borrows the end colour, and only if it is passed as the start.
  const badStart = { ha0: { c: 'not-a-colour' } };
  const goodEnd = { ha0: { c: '#0000ff' } };
  prepareStyleColours(badStart, goodEnd);
  assert.deepStrictEqual(badStart.ha0.c, [2 / 3, 1, 0.5, 1], 'the nested start borrowed the end');
  assert.deepStrictEqual(goodEnd.ha0.c, [2 / 3, 1, 0.5, 1]);
  // Recursion happens for ANY nested object pair, not only the animatable ones -- the plain-object
  // test comes FIRST, before the table lookup. So a nested bag under a non-animatable key still gets
  // its colours prepared.
  const oddStart = { whatever: { c: '#ff0000' } };
  const oddEnd = { whatever: { c: '#0000ff' } };
  prepareStyleColours(oddStart, oddEnd);
  assert.deepStrictEqual(oddStart.whatever.c, [0, 1, 0.5, 1]);
  // A nested object on one side only is NOT recursed into; it goes to the colour branch, which rejects
  // it, so both are left as they are.
  const halfStart = { ha0: '#ff0000' };
  const halfEnd = { ha0: { c: '#0000ff' } };
  prepareStyleColours(halfStart, halfEnd);
  assert.strictEqual(halfStart.ha0, '#ff0000');
  assert.deepStrictEqual(halfEnd.ha0, { c: '#0000ff' });
}
{
  // THE ARRAY BRANCH, for a donut's colour ramp. Every index is converted, over the LONGER of the two
  // arrays, and a missing entry on one side borrows from the other -- so growing or shrinking a ramp
  // still animates. Deliberately unequal lengths, since equal ones cannot see the `Math.max`.
  const start = { c: ['#ff0000'] };
  const end = { c: ['#0000ff', '#00ff00'] };
  prepareStyleColours(start, end);
  assert.deepStrictEqual(start.c[0], [0, 1, 0.5, 1]);
  assert.deepStrictEqual(end.c[0], [2 / 3, 1, 0.5, 1]);
  assert.deepStrictEqual(start.c[1], [1 / 3, 1, 0.5, 1], 'the start borrows the end colour');
  assert.deepStrictEqual(end.c[1], [1 / 3, 1, 0.5, 1]);
  assert.strictEqual(start.c.length, 2, 'and the start array grew');
  // The other way round: a shrinking ramp keeps the start colour at the vanishing index.
  const longStart = { c: ['#ff0000', '#00ff00'] };
  const shortEnd = { c: ['#0000ff'] };
  prepareStyleColours(longStart, shortEnd);
  assert.deepStrictEqual(shortEnd.c[1], [1 / 3, 1, 0.5, 1], 'the end borrows the start colour');
  assert.deepStrictEqual(longStart.c[1], [1 / 3, 1, 0.5, 1]);
  // An UNPARSEABLE, PRESENT entry is skipped entirely -- neither side is converted at that index.
  const badStart = { c: ['#ff0000', 'nonsense'] };
  const badEnd = { c: ['#0000ff', 'nonsense'] };
  prepareStyleColours(badStart, badEnd);
  assert.deepStrictEqual(badStart.c[0], [0, 1, 0.5, 1], 'index 0 still converted');
  assert.strictEqual(badStart.c[1], 'nonsense', 'index 1 left alone');
  assert.strictEqual(badEnd.c[1], 'nonsense');
}
{
  // `prepareAnimationColours` walks paired lists, index by index, over the END list's length --
  // argument order is `(start, end)`. Two entries, only the second with a colour, so the pairing is
  // genuinely exercised.
  const starts = [{ x: 1 }, { c: '#ff0000' }];
  const ends = [{ x: 2 }, { c: '#0000ff' }];
  prepareAnimationColours(starts, ends);
  assert.strictEqual(starts[0].x, 1, 'numbers untouched');
  assert.deepStrictEqual(starts[1].c, [0, 1, 0.5, 1]);
  assert.deepStrictEqual(ends[1].c, [2 / 3, 1, 0.5, 1]);
  // A shorter end list stops early rather than reading past the start list.
  const many = [{ c: '#ff0000' }, { c: '#ff0000' }];
  prepareAnimationColours(many, [{ c: '#0000ff' }]);
  assert.ok(Array.isArray(many[0].c));
  assert.strictEqual(many[1].c, '#ff0000', 'the unpaired entry is left alone');
  // THE LOOP IS DRIVEN BY THE END LIST, which is only visible when the END is the longer one: the extra
  // index has no start record, and the very first thing `prepareStyleColours` does is read a property
  // off it. So a longer end list THROWS, and that throw is the evidence for which length is used.
  assert.throws(
    () => prepareAnimationColours([{ c: '#ff0000' }], [{ c: '#0000ff' }, { c: '#00ff00' }]),
    TypeError,
    'the end list drives the loop, so an unpaired end record is a hard error',
  );
  // ARGUMENT ORDER, again invisible with two parseable colours. An unparseable start borrows the end
  // colour; passed the other way round, nothing happens at all.
  const borrows = [{ c: 'not-a-colour' }];
  const supplies = [{ c: '#0000ff' }];
  prepareAnimationColours(borrows, supplies);
  assert.deepStrictEqual(borrows[0].c, [2 / 3, 1, 0.5, 1], 'start borrowed from end');
  assert.deepStrictEqual(supplies[0].c, [2 / 3, 1, 0.5, 1]);
}

// --- interpolateNestedStyle ----------------------------------------------------------------------
{
  // Driven by the START style's keys. An ANIMATABLE property interpolates; a non-animatable one jumps
  // to the END value; and a property the end style does not mention KEEPS the start value.
  const result = interpolateNestedStyle(
    { r: 0, w: 0, bs: 'solid', ff: 'arial' },
    { r: 10, w: 4, bs: 'dashed' },
    0.5,
  );
  assert.strictEqual(result.r, 5, 'animatable, so interpolated');
  assert.strictEqual(result.w, 2);
  assert.strictEqual(result.bs, 'dashed', 'not animatable, so snapped to the end');
  assert.strictEqual(result.ff, 'arial', 'absent from the end, so the start value stands');
  // A property only the END has is DROPPED, because the iteration is over the start. Preserved.
  assert.strictEqual('c' in interpolateNestedStyle({ r: 0 }, { r: 1, c: 'red' }, 0.5), false);
  // A NON-ANIMATABLE NUMBER is the case that separates "snap to the end" from "interpolate": with two
  // strings both spellings return the end value, so the whitelist looks redundant. `zz` is not in
  // `ANIMATABLE_PROPERTIES`, so it jumps to 10 while `r` -- which is -- passes through 2.5.
  const mixed = interpolateNestedStyle({ zz: 0, r: 0 }, { zz: 10, r: 10 }, 0.25);
  assert.strictEqual(mixed.zz, 10, 'not animatable, so no interpolation at all');
  assert.strictEqual(mixed.r, 2.5, 'and PROGRESS 0.25, not 0.5 -- at 0.5 a swapped start and end agree');
  assert.strictEqual(ANIMATABLE_PROPERTIES.zz, undefined);
  // A FRESH object, not a mutated start.
  const start = { r: 0 };
  const out = interpolateNestedStyle(start, { r: 10 }, 0.5);
  assert.notStrictEqual(out, start);
  assert.strictEqual(start.r, 0);
  // The key order is the start style's.
  assert.deepStrictEqual(Object.keys(interpolateNestedStyle(
    { w: 0, r: 0 }, { w: 1, r: 1 }, 0.5)), ['w', 'r']);
}

// --- interpolateDonutStyle -----------------------------------------------------------------------
{
  // The ramp `c` is mapped over the END's colours, pairing each with the start's at the same index.
  // Here the colours have been prepared as HSLA tuples, which is the state this function is called in.
  const start = { c: [[0, 1, 0.5, 1]], v: [10], bw: 0, w: 0 };
  const end = { c: [[2 / 3, 1, 0.5, 1]], v: [20], bw: 4, w: 10 };
  const result = interpolateDonutStyle(start, end, 0.5);
  assert.strictEqual(result.c.length, 1);
  // Halfway from red (hue 0) to blue (hue 2/3) the SHORT way is hue 5/6, pure magenta -- the long way
  // through green would be hue 1/3.
  assert.strictEqual(result.c[0], 'rgba(255,0,255,1)', 'the short way round, through magenta');
  // At progress 0.25 the ramp interpolation is no longer symmetric, so the (start, end) order of the
  // pairing is visible: a quarter from red backwards to magenta is hue 23/24, i.e. 255/0/64.
  const quarter = interpolateDonutStyle(
    { c: [[0, 1, 0.5, 1]] }, { c: [[5 / 6, 1, 0.5, 1]] }, 0.25);
  assert.strictEqual(quarter.c[0], 'rgba(255,0,64,1)');
  assert.deepStrictEqual(result.v, [15], 'the segment values interpolate');
  assert.strictEqual(result.bw, 2, 'and so does everything else');
  assert.strictEqual(result.w, 5);
}
{
  // THE VALUE LIST is walked over the LONGER of the two, with a MISSING entry treated as ZERO -- which
  // is what grows a new segment out of nothing and shrinks a removed one away. Unequal lengths, since
  // equal ones cannot see it.
  const grown = interpolateDonutStyle({ v: [10] }, { v: [10, 20] }, 0.5);
  assert.deepStrictEqual(grown.v, [10, 10], 'the new segment grows from 0 to 20, halfway is 10');
  const shrunk = interpolateDonutStyle({ v: [10, 20] }, { v: [10] }, 0.5);
  assert.deepStrictEqual(shrunk.v, [10, 10], 'and the removed one shrinks to 0');
  assert.deepStrictEqual(interpolateDonutStyle({ v: [10, 20] }, { v: [10] }, 1).v, [10, 0]);
  // A start with NO value list at all yields all zeroes, of the end's length -- so a donut appearing
  // from nothing starts collapsed rather than fully drawn.
  const fromNothing = interpolateDonutStyle({ v: undefined }, { v: [10, 20, 30] }, 0.5);
  assert.deepStrictEqual(fromNothing.v, [0, 0, 0]);
  // An EMPTY start list is not the same as an absent one: `[]` is truthy, so it takes the pairing
  // branch and the segments genuinely grow.
  const fromEmpty = interpolateDonutStyle({ v: [] }, { v: [10] }, 0.5);
  assert.deepStrictEqual(fromEmpty.v, [5]);
}
{
  // A property the END donut lacks keeps the START value untouched, and a property only the END has is
  // DROPPED -- the iteration is over the start donut. Preserved rather than changed.
  const result = interpolateDonutStyle({ bw: 4, b: 'red' }, { bw: 0 }, 0.5);
  assert.strictEqual(result.bw, 2);
  assert.strictEqual(result.b, 'red', 'no end value, so the start stands');
  assert.strictEqual('w' in interpolateDonutStyle({ bw: 0 }, { bw: 1, w: 10 }, 0.5), false,
    'an end-only property is dropped');
  // A fresh object, and the key order is the start's.
  assert.deepStrictEqual(Object.keys(interpolateDonutStyle(
    { w: 0, bw: 0 }, { w: 1, bw: 1 }, 0.5)), ['w', 'bw']);
}
{
  // `c` and `v` are handled SPECIALLY, and everything else goes through the general interpolator. A
  // ramp whose end is shorter than the start is TRUNCATED, because the map is over the end -- unlike
  // `v`, which takes the longer. The asymmetry is the artifact's, and it is asserted from both sides.
  const truncated = interpolateDonutStyle(
    { c: [[0, 1, 0.5, 1], [0, 1, 0.5, 1]] },
    { c: [[2 / 3, 1, 0.5, 1]] },
    1,
  );
  assert.strictEqual(truncated.c.length, 1, 'the ramp follows the END length');
  const extended = interpolateDonutStyle(
    { c: [[0, 1, 0.5, 1]] },
    { c: [[2 / 3, 1, 0.5, 1]], v: [] },
    1,
  );
  assert.strictEqual(extended.c.length, 1);
}

console.log('MODULE: all assertions passed');
