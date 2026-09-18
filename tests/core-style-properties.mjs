/**
 * Persisted suite for `src/styleProperties.js`: the item-style property taxonomy, the per-property
 * defaults an update falls back to when it clears a value, and the propagation of boolean flags from
 * nodes through links to combo links.
 *
 * Why its own file. The first-wave queue nominated `tests/core-label-alignment.mjs` as this module's
 * owner, on the strength of a single `import { LABEL_BOX_DEFAULTS }`. That import is incidental: the
 * label-alignment suite is about label boxes and never touches `defaultForProperty`,
 * `maxLabelLength` or the combo-flag propagation, which is where all the decisions live. The other
 * three files that import this module (`suite-items-chart.mjs`, `suite-links.mjs`,
 * `regression.mjs`) reach for one constant each for the same reason. So the coverage goes here
 * rather than being wedged into a suite about something else.
 *
 * Artifact provenance (1412-1500):
 *
 *   `Yi` -> `NON_NEGATIVE_PROPERTIES`   `Zi` -> `NUMERIC_PROPERTIES`
 *   `Di` -> `STRING_PROPERTIES`         `Oi` -> `COLOUR_PROPERTIES`
 *   `Pi` -> `NUMBER_OR_STRING_PROPERTIES`
 *   `Fi` -> `BOOLEAN_PROPERTIES`        `Gi` -> `GLYPH_PROPERTIES`
 *   `zi` -> `POSITION_PROPERTIES`       `Vi` -> `MAP_POSITION_PROPERTIES`
 *   `Xi` -> `ENUM_PROPERTY_VALUES`      `Wi` -> `PUBLIC_HALO_KEYS`
 *   `Ni` -> `INTERNAL_HALO_KEYS`        `Ui` -> `ALL_HALO_KEYS`
 *   `ji` -> `RESERVED_HALO_KEYS`        `Ki` -> `STYLABLE_PROPERTIES`
 *   `Hi` -> `DONUT_DEFAULTS`            `Qi` -> `defaultForProperty`
 *   `Ji` -> `LABEL_BOX_DEFAULTS`        `$i` -> `maxLabelLength`
 *   `tr` -> `propagateFlagThroughCombos`
 *   `nr` -> `flagLinksTouchingFlaggedNodes`
 *   `er` -> `resolveComboLinkFlags`
 *
 * The facts worth pinning here, none of them arithmetic:
 *
 *  - The **key sets are membership tables, and a missing or extra key is a silent miscoercion**, not a
 *    crash: the normaliser asks each table `is this property mine?` and coerces accordingly. Asserted
 *    by exact key list, not by spot checks, because a table is only as pinned as its least-asserted
 *    entry.
 *  - `ALL_HALO_KEYS` is **internal-first**: `Ui = Ni.concat(Wi)` in the artifact. `makeHaloDescriptors`
 *    iterates it in order and pushes one circle per slot, so reversing the two halves reorders the
 *    painted halos. Asserted as an exact array.
 *  - `defaultForProperty`'s **`_ha0`-`_ha4` return `undefined`**, not a halo default. The artifact
 *    enumerates `case "ha0"` through `case "ha9"` explicitly and the internal slots are not among them.
 *    The reconstruction folds those cases into `default:` behind `PUBLIC_HALO_KEYS.includes(...)`,
 *    which reproduces the omission -- so this is the assertion that keeps the fold honest.
 *  - The **donut default is deep-cloned per call**, and fading an existing donut only overwrites the
 *    colours the caller actually had. A shared frozen object would be mutated by the fade.
 *  - `maxLabelLength` rejects zero and negatives *and* returns `undefined` rather than a falsy number,
 *    because callers test it with `if`.
 *  - Combo-link flag resolution is **all-or-nothing and asymmetric**: a combo link gets the flag only
 *    when every aggregated link has it, and otherwise the flag is `delete`d rather than set false --
 *    but only when it was present, so an untouched combo link is not reported as changed.
 *
 * Recorded, not changed:
 *
 *  - `propagateFlagThroughCombos` returns `changed`; the artifact's `tr` returns nothing. Neither of
 *    its two call sites (artifact 6716, 20961) reads a return value, so the addition is unobservable
 *    in the bundle. Asserted below on the out-parameter, which is what the artifact actually offers,
 *    with the return value checked only for identity.
 *  - `maxLabelLength` drops the artifact's leading `t.maxLength` truthiness test
 *    (`if (t && t.maxLength && xt(t.maxLength) && t.maxLength > 0)`). It is redundant: any finite
 *    number greater than zero is truthy. Both rejected shapes are asserted anyway.
 *
 * Run: node core-style-properties.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

import {
  ALL_HALO_KEYS, BOOLEAN_PROPERTIES, COLOUR_PROPERTIES, DONUT_DEFAULTS, ENUM_PROPERTY_VALUES,
  GLYPH_PROPERTIES, INTERNAL_HALO_KEYS, LABEL_BOX_DEFAULTS, MAP_POSITION_PROPERTIES,
  NON_NEGATIVE_PROPERTIES, NUMBER_OR_STRING_PROPERTIES, NUMERIC_PROPERTIES, POSITION_PROPERTIES,
  PUBLIC_HALO_KEYS, RESERVED_HALO_KEYS, STRING_PROPERTIES, STYLABLE_PROPERTIES,
  defaultForProperty, maxLabelLength, propagateFlagThroughCombos,
} from '../src/items/styleProperties.js';
import { DEFAULT_OPEN_COMBO_STYLE, STYLE } from '../src/core/constants.js';

/** Every table is a frozen `name -> true` lookup, so membership is the only question asked. */
const keysOf = table => Object.keys(table);

// --- the taxonomy tables --------------------------------------------------------------------------
{
  // EXACT key lists, in the artifact's own order. A spot check on one or two entries leaves the rest
  // free to be added or dropped, and a wrong table means the normaliser coerces a property the wrong
  // way round -- a string where a number was meant -- with no error anywhere.
  assert.deepStrictEqual(keysOf(NON_NEGATIVE_PROPERTIES), ['w', 'x', 'y', 'bw', 'b1', 'b2']);
  assert.deepStrictEqual(keysOf(NUMERIC_PROPERTIES),
    ['b1', 'b2', 'bw', 'e', 'fs', 'h', 'off', 'w', 'x', 'y']);
  assert.deepStrictEqual(keysOf(STRING_PROPERTIES),
    ['bs', 'ff', 'id1', 'id2', 'id', 'ls', 'sh', 'u']);
  assert.deepStrictEqual(keysOf(COLOUR_PROPERTIES), ['b', 'c2', 'c', 'fbc', 'fc']);
  assert.deepStrictEqual(keysOf(NUMBER_OR_STRING_PROPERTIES), ['p']);
  assert.deepStrictEqual(keysOf(BOOLEAN_PROPERTIES),
    ['hi', 'bg', 'ci', 'du', 'fb', 'a1', 'a2', 're', 'tc', 'a']);
  assert.deepStrictEqual(keysOf(GLYPH_PROPERTIES), ['gh']);
  assert.deepStrictEqual(keysOf(POSITION_PROPERTIES), ['pos']);
  assert.deepStrictEqual(keysOf(MAP_POSITION_PROPERTIES), ['x', 'y', 'off', 'lat', 'lng']);

  // Every value is exactly `true`, not merely truthy: consumers write `if (TABLE[p])` but at least one
  // (`prepareStyleColours`) tests two tables together, so a `1` would still work while an object
  // would silently pass a membership test it should fail.
  for (const table of [
    NON_NEGATIVE_PROPERTIES, NUMERIC_PROPERTIES, STRING_PROPERTIES, COLOUR_PROPERTIES,
    NUMBER_OR_STRING_PROPERTIES, BOOLEAN_PROPERTIES, GLYPH_PROPERTIES, POSITION_PROPERTIES,
    MAP_POSITION_PROPERTIES, RESERVED_HALO_KEYS,
  ]) {
    assert.strictEqual(Object.isFrozen(table), true);
    Object.values(table).forEach(value => assert.strictEqual(value, true));
    // A lookup is a bare data bag, so an absent key reads `undefined` rather than inheriting anything.
    assert.strictEqual(table.nonesuch, undefined);
  }

  // THE OVERLAPS ARE DELIBERATE and load-bearing, so they are asserted rather than left to chance.
  // `x`, `y`, `off` are numeric AND map positions; `w`, `x`, `y`, `bw`, `b1`, `b2` are numeric AND
  // non-negative; `bs` is a string AND enum-restricted. Collapsing any pair of tables into one, which
  // reads like an obvious simplification, changes what the normaliser does to the difference.
  for (const property of ['x', 'y', 'off']) {
    assert.strictEqual(NUMERIC_PROPERTIES[property], true, `${property} is numeric`);
    assert.strictEqual(MAP_POSITION_PROPERTIES[property], true, `${property} is a map position`);
  }
  assert.strictEqual(MAP_POSITION_PROPERTIES.lat, true, 'and lat/lng are map-only');
  assert.strictEqual(NUMERIC_PROPERTIES.lat, undefined);
  assert.strictEqual(NON_NEGATIVE_PROPERTIES.x, true, 'x cannot go negative');
  assert.strictEqual(NON_NEGATIVE_PROPERTIES.off, undefined, 'but an offset can');
  assert.strictEqual(NON_NEGATIVE_PROPERTIES.e, undefined, 'and so can a scale');
  assert.strictEqual(STRING_PROPERTIES.bs, true);
  assert.strictEqual(STRING_PROPERTIES.c, undefined, 'a colour is not a free-form string');
  assert.strictEqual(COLOUR_PROPERTIES.c, true);
  assert.strictEqual(COLOUR_PROPERTIES.c2, true, 'the gradient second stop is a colour too');
  assert.strictEqual(BOOLEAN_PROPERTIES.a, true, 'the bare `a` flag, distinct from a1/a2');
  assert.strictEqual(BOOLEAN_PROPERTIES.a1, true);
}
{
  // The enum tables are the only nested ones: property -> allowed value -> true. `ls` admits dotted,
  // `bs` does NOT -- a dotted border is silently rejected, and merging the two lists would accept it.
  assert.deepStrictEqual(Object.keys(ENUM_PROPERTY_VALUES), ['ls', 'bs']);
  assert.deepStrictEqual(keysOf(ENUM_PROPERTY_VALUES.ls), ['solid', 'dashed', 'dotted']);
  assert.deepStrictEqual(keysOf(ENUM_PROPERTY_VALUES.bs), ['solid', 'dashed']);
  assert.strictEqual(ENUM_PROPERTY_VALUES.bs.dotted, undefined, 'no dotted borders');
  assert.strictEqual(ENUM_PROPERTY_VALUES.ls.dotted, true, 'but dotted lines are fine');
  assert.strictEqual(Object.isFrozen(ENUM_PROPERTY_VALUES), true);
  assert.strictEqual(Object.isFrozen(ENUM_PROPERTY_VALUES.ls), true);
}

// --- halo slots: the ORDER is the fact ------------------------------------------------------------
{
  assert.deepStrictEqual(PUBLIC_HALO_KEYS,
    ['ha0', 'ha1', 'ha2', 'ha3', 'ha4', 'ha5', 'ha6', 'ha7', 'ha8', 'ha9']);
  assert.deepStrictEqual(INTERNAL_HALO_KEYS, ['_ha0', '_ha1', '_ha2', '_ha3', '_ha4']);
  // TEN public and FIVE internal, generated from `Array.from({length})` -- so an off-by-one in either
  // length silently adds or removes a slot that no style can then use.
  assert.strictEqual(PUBLIC_HALO_KEYS.length, 10);
  assert.strictEqual(INTERNAL_HALO_KEYS.length, 5);
  // INTERNAL FIRST. `Ui = Ni.concat(Wi)`. `makeHaloDescriptors` walks this array in order and emits one
  // circle per populated slot, so the concat order is the painting order: selection and hover halos
  // are drawn before the caller's own. Asserted as the whole array, because a `[...public, ...internal]`
  // has the same length and the same members.
  assert.deepStrictEqual(ALL_HALO_KEYS, [
    '_ha0', '_ha1', '_ha2', '_ha3', '_ha4',
    'ha0', 'ha1', 'ha2', 'ha3', 'ha4', 'ha5', 'ha6', 'ha7', 'ha8', 'ha9',
  ]);
  assert.strictEqual(ALL_HALO_KEYS.length, 15);
  assert.strictEqual(ALL_HALO_KEYS[0], '_ha0', 'internal slots come first');
  assert.strictEqual(ALL_HALO_KEYS[5], 'ha0');
  for (const frozen of [PUBLIC_HALO_KEYS, INTERNAL_HALO_KEYS, ALL_HALO_KEYS]) {
    assert.strictEqual(Object.isFrozen(frozen), true);
  }
  // The reserved lookup is exactly `ALL_HALO_KEYS` as a membership table -- both halves, so a private
  // slot cannot be set from a public update either.
  assert.deepStrictEqual(keysOf(RESERVED_HALO_KEYS), ALL_HALO_KEYS);
  assert.strictEqual(RESERVED_HALO_KEYS._ha0, true);
  assert.strictEqual(RESERVED_HALO_KEYS.ha9, true);
  assert.strictEqual(RESERVED_HALO_KEYS.ha10, undefined);
}
{
  // STYLABLE_PROPERTIES is a Set, not a lookup, and it carries the PUBLIC halo slots only -- the
  // internal ones are not stylable or animatable through this path.
  assert.ok(STYLABLE_PROPERTIES instanceof Set);
  assert.deepStrictEqual([...STYLABLE_PROPERTIES], [
    'b', 'bs', 'bw', 'c', 'e', 'fb', 'fbc', 'fc', 'ff', 'fi', 'fs', 're', 'tc', 'u',
    'ha0', 'ha1', 'ha2', 'ha3', 'ha4', 'ha5', 'ha6', 'ha7', 'ha8', 'ha9',
  ]);
  assert.strictEqual(STYLABLE_PROPERTIES.size, 24);
  assert.strictEqual(STYLABLE_PROPERTIES.has('_ha0'), false, 'internal slots are not stylable');
  assert.strictEqual(STYLABLE_PROPERTIES.has('ha0'), true);
  // Positions and sizes are NOT in it: they animate, but they are not "style".
  assert.strictEqual(STYLABLE_PROPERTIES.has('x'), false);
  assert.strictEqual(STYLABLE_PROPERTIES.has('w'), false);
  assert.strictEqual(STYLABLE_PROPERTIES.has('donut'), false);
}

// --- the constant tables -------------------------------------------------------------------------
{
  // Twelve-colour ColorBrewer Paired ramp, in order, written as literals rather than counted.
  assert.deepStrictEqual({ ...DONUT_DEFAULTS, c: [...DONUT_DEFAULTS.c] }, {
    b: 'rgb(255, 255, 255)',
    bw: 2,
    c: [
      '#a6cee3', '#1f78b4', '#b2df8a', '#33a02c', '#fb9a99', '#e31a1c',
      '#fdbf6f', '#ff7f00', '#cab2d6', '#6a3d9a', '#ffff99', '#b15928',
    ],
    w: 10,
  });
  assert.strictEqual(DONUT_DEFAULTS.c.length, 12);
  assert.strictEqual(Object.isFrozen(DONUT_DEFAULTS), true);
  assert.strictEqual(Object.isFrozen(DONUT_DEFAULTS.c), true, 'the ramp is frozen too');
  // The border colour is a spaced `rgb()` string, exactly as the artifact writes it. It is fed to
  // `fade`, whose parser is strict about the format -- so respelling it as `#fff` is not cosmetic.
  assert.strictEqual(DONUT_DEFAULTS.b, 'rgb(255, 255, 255)');
}
{
  // Label box margin and padding come from `STYLE`, so a caller reading these gets the same numbers
  // the renderer uses. Note the asymmetry: padding has no bottom.
  assert.deepStrictEqual(LABEL_BOX_DEFAULTS, {
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    padding: { top: 2, right: 2, bottom: 0, left: 2 },
  });
  assert.strictEqual(LABEL_BOX_DEFAULTS.margin, STYLE.defaultLabelMargin, 'shared, not copied');
  assert.strictEqual(LABEL_BOX_DEFAULTS.padding, STYLE.defaultLabelPadding);
  assert.strictEqual(Object.isFrozen(LABEL_BOX_DEFAULTS), true);
  assert.deepStrictEqual(Object.keys(LABEL_BOX_DEFAULTS), ['margin', 'padding']);
}

// --- defaultForProperty --------------------------------------------------------------------------
{
  // The numeric defaults, one per property, as literals. `1` and `0` are not interchangeable here:
  // a scale, width or height of 0 collapses the item, and an offset or arrow size of 1 nudges it.
  assert.strictEqual(defaultForProperty('e'), 1, 'scale');
  assert.strictEqual(defaultForProperty('w'), 1, 'width');
  assert.strictEqual(defaultForProperty('h'), 1, 'height');
  assert.strictEqual(defaultForProperty('off'), 0);
  assert.strictEqual(defaultForProperty('b1'), 0);
  assert.strictEqual(defaultForProperty('b2'), 0);
  assert.strictEqual(defaultForProperty('x'), 0);
  assert.strictEqual(defaultForProperty('y'), 0);
  // Font size and border width come from the shared constants, and the artifact writes `4` inline for
  // the border (artifact 1423, `case "bw": return 4;`). Both numbers are asserted as literals so a
  // change to either constant surfaces here rather than in a rendering diff.
  assert.strictEqual(defaultForProperty('fs'), 14);
  assert.strictEqual(defaultForProperty('bw'), 4);
  assert.strictEqual(defaultForProperty('bw'), STYLE.defaultBorderWidth);
}
{
  // The colour defaults. Three different named colours, so a table that returned the same one for all
  // three would be visible: a cleared border and fill go grey, a cleared font goes black, and a
  // cleared font background goes to the semi-transparent white the renderer uses behind text.
  assert.strictEqual(defaultForProperty('c'), 'rgb(145, 146, 149)', 'midgrey');
  assert.strictEqual(defaultForProperty('b'), 'rgb(145, 146, 149)');
  assert.strictEqual(defaultForProperty('fc'), 'rgb(0, 0, 0)', 'black');
  assert.strictEqual(defaultForProperty('fbc'), 'rgba(255,255,255,0.6)', 'textback');
  assert.notStrictEqual(defaultForProperty('fc'), defaultForProperty('fbc'));
  // The `existing` argument is IGNORED for plain colours -- only donuts and halos fade.
  assert.strictEqual(defaultForProperty('c', { c: '#ff0000' }), 'rgb(145, 146, 149)');
}
{
  // A font icon clears to black-with-no-glyph, and the open-combo default is the shared object
  // itself rather than a copy.
  assert.deepStrictEqual(defaultForProperty('fi'), { c: 'black', t: '' });
  assert.strictEqual(defaultForProperty('oc'), DEFAULT_OPEN_COMBO_STYLE, 'the shared constant');
  // A fresh object each call, so a caller mutating one default does not poison the next.
  const first = defaultForProperty('fi');
  first.c = 'red';
  assert.strictEqual(defaultForProperty('fi').c, 'black');
}
{
  // A cleared donut is the defaults plus an EMPTY VALUE LIST, which is what collapses the ring.
  const donut = defaultForProperty('donut');
  assert.deepStrictEqual(donut.v, [], 'no segments');
  assert.deepStrictEqual(Object.keys(donut), ['v', 'b', 'bw', 'c', 'w'], 'v is merged in first');
  assert.strictEqual(donut.b, 'rgb(255, 255, 255)');
  assert.strictEqual(donut.bw, 2);
  assert.strictEqual(donut.w, 10);
  assert.deepStrictEqual(donut.c, [...DONUT_DEFAULTS.c]);
  // DEEP-CLONED, not shared: the frozen ramp would throw or silently ignore the fade below.
  assert.notStrictEqual(donut.c, DONUT_DEFAULTS.c);
  assert.strictEqual(Object.isFrozen(donut.c), false);
  donut.c[0] = 'mutated';
  assert.strictEqual(DONUT_DEFAULTS.c[0], '#a6cee3', 'the frozen table is untouched');
  assert.strictEqual(defaultForProperty('donut').c[0], '#a6cee3', 'and so is the next call');
}
{
  // WITH an existing donut, the colours FADE TO TRANSPARENT instead of snapping to the ramp, so a
  // removed ring animates out. Only the colours the caller actually had are overwritten -- index 2
  // onwards keeps the default ramp, which is what makes this a fade of the old ring rather than a
  // replacement.
  // The existing border is deliberately NOT white: faded, `DONUT_DEFAULTS.b` also comes out
  // `rgba(255,255,255,0)`, so a white fixture cannot tell "fade the caller's border" from "fade the
  // default one".
  const faded = defaultForProperty('donut', { b: '#0000ff', c: ['#ff0000', '#00ff00'] });
  assert.strictEqual(faded.b, 'rgba(0,0,255,0)', 'the CALLER\'S border fades, not the default');
  assert.strictEqual(faded.c[0], 'rgba(255,0,0,0)');
  assert.strictEqual(faded.c[1], 'rgba(0,255,0,0)');
  assert.strictEqual(faded.c[2], '#b2df8a', 'beyond the existing colours, the default ramp stands');
  assert.strictEqual(faded.c.length, 12);
  assert.deepStrictEqual(faded.v, [], 'and the ring still collapses');
  // A donut whose colours are longer than the ramp extends it rather than truncating.
  const many = defaultForProperty('donut', { c: new Array(14).fill('#000000') });
  assert.strictEqual(many.c.length, 14);
  assert.strictEqual(many.c[13], 'rgba(0,0,0,0)');
  // A NON-ARRAY `c` is ignored rather than iterated -- the guard is `Array.isArray`, and a string
  // would otherwise be walked character by character.
  const stringColour = defaultForProperty('donut', { c: '#ff0000' });
  assert.deepStrictEqual(stringColour.c, [...DONUT_DEFAULTS.c]);
  // No border on the existing donut leaves the default white border, not `undefined`.
  assert.strictEqual(defaultForProperty('donut', { c: ['#ff0000'] }).b, 'rgb(255, 255, 255)');
}
{
  // A PUBLIC halo slot clears to a transparent, zero-size circle. Both `r` and `w` are zero: the
  // descriptor builder reads them separately, and a non-zero `w` alone would still paint a ring.
  assert.deepStrictEqual(defaultForProperty('ha0'), { c: 'rgba(0, 0, 0, 0)', r: 0, w: 0 });
  assert.deepStrictEqual(defaultForProperty('ha9'), { c: 'rgba(0, 0, 0, 0)', r: 0, w: 0 });
  // With an existing halo, the colour fades from the halo's own rather than snapping to black.
  assert.deepStrictEqual(defaultForProperty('ha3', { c: '#123456' }),
    { c: 'rgba(18,52,86,0)', r: 0, w: 0 });
  // An existing halo with no colour falls back to the literal transparent black. Note the SPACED
  // spelling, which is what the artifact writes -- `rgba(0,0,0,0)` would be a different string.
  assert.strictEqual(defaultForProperty('ha1', { r: 5, w: 2 }).c, 'rgba(0, 0, 0, 0)');
  assert.strictEqual(defaultForProperty('ha1', {}).c, 'rgba(0, 0, 0, 0)');
  // THE INTERNAL SLOTS ARE NOT HERE. The artifact enumerates `case "ha0"` .. `case "ha9"` and stops;
  // `_ha0`-`_ha4` fall through to `default:` and get nothing. The reconstruction reproduces that by
  // testing PUBLIC_HALO_KEYS rather than ALL_HALO_KEYS, and this is the assertion that holds it.
  for (const internal of INTERNAL_HALO_KEYS) {
    assert.strictEqual(defaultForProperty(internal), undefined, `${internal} has no default`);
  }
  // Anything unrecognised also has no default, which is how the caller tells "clear to this" from
  // "leave alone".
  assert.strictEqual(defaultForProperty('ha10'), undefined);
  assert.strictEqual(defaultForProperty('t'), undefined);
  assert.strictEqual(defaultForProperty(''), undefined);
  assert.strictEqual(defaultForProperty(undefined), undefined);
}

// --- maxLabelLength ------------------------------------------------------------------------------
{
  assert.strictEqual(maxLabelLength({ maxLength: 12 }), 12);
  assert.strictEqual(maxLabelLength({ maxLength: 0.5 }), 0.5, 'fractional is fine');
  // STRICTLY POSITIVE, and the rejected cases return `undefined` rather than the falsy value itself --
  // callers write `if (limit)` but also `limit !== undefined`, so 0 leaking through would truncate
  // every label to nothing.
  assert.strictEqual(maxLabelLength({ maxLength: 0 }), undefined, 'zero is not a limit');
  assert.strictEqual(maxLabelLength({ maxLength: -1 }), undefined);
  assert.strictEqual(maxLabelLength({ maxLength: -0 }), undefined);
  // Non-finite and non-numeric are rejected by `isFiniteNumber`, so a stringly-typed option does not
  // become a limit of `'12'` that the truncator would then compare with `<`.
  assert.strictEqual(maxLabelLength({ maxLength: Infinity }), undefined);
  assert.strictEqual(maxLabelLength({ maxLength: NaN }), undefined);
  assert.strictEqual(maxLabelLength({ maxLength: '12' }), undefined, 'a numeric string is not a number');
  assert.strictEqual(maxLabelLength({ maxLength: true }), undefined);
  assert.strictEqual(maxLabelLength({ maxLength: null }), undefined);
  assert.strictEqual(maxLabelLength({}), undefined, 'unset');
  // And a missing options bag is tolerated rather than throwing, since the option is optional.
  assert.strictEqual(maxLabelLength(undefined), undefined);
  assert.strictEqual(maxLabelLength(null), undefined);
}

// --- propagateFlagThroughCombos ------------------------------------------------------------------
/**
 * Two nodes and one link between them, plus whatever extras the case needs.
 *
 * Built fresh per case because propagation MUTATES the link records, and the point of several of the
 * assertions below is which records it left alone.
 */
const linkFixture = () => ({
  nodes: { n1: {}, n2: {}, n3: {}, n4: {} },
  links: {
    l1: { id1: 'n1', id2: 'n2' },
    l2: { id1: 'n3', id2: 'n4' },
  },
});

{
  // The flag spreads from a node onto every link that touches it, on EITHER end. Two links here, only
  // one touching the flagged node, so a propagation that flagged everything is visible.
  const { nodes, links } = linkFixture();
  nodes.n1.hi = true;
  const changed = new Set();
  propagateFlagThroughCombos(nodes, links, 'hi', changed);
  assert.strictEqual(links.l1.hi, true, 'the touching link is flagged');
  assert.strictEqual('hi' in links.l2, false, 'and the other link is untouched');
  assert.deepStrictEqual([...changed], ['l1'], 'only the changed link is reported');
}
{
  // `id2` reaches it too, so an implementation that only read `id1` is caught.
  const { nodes, links } = linkFixture();
  nodes.n2.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual(links.l1.hi, true, 'flagged from the far endpoint');
  assert.deepStrictEqual([...changed], ['l1']);
}
{
  // STRICT `=== true`, not truthiness. A node carrying a truthy non-boolean -- which the normaliser
  // can produce before coercion -- does NOT propagate. That is the artifact's `true === e[r.id1][t]`.
  const { nodes, links } = linkFixture();
  nodes.n1.hi = 1;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual('hi' in links.l1, false, 'a truthy 1 is not a flag');
  assert.deepStrictEqual([...changed], []);
  // And a falsy flag on both ends leaves the link alone rather than writing `false`.
  const clean = linkFixture();
  clean.nodes.n1.hi = false;
  propagateFlagThroughCombos(clean.nodes, clean.links, 'hi');
  assert.strictEqual('hi' in clean.links.l1, false);
}
{
  // An ALREADY-FLAGGED link is not re-reported. The guard is `link[flag] === true`, so the changed set
  // is a genuine changelog rather than a list of everything examined -- callers redraw from it.
  const { nodes, links } = linkFixture();
  nodes.n1.hi = true;
  links.l1.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.deepStrictEqual([...changed], [], 'nothing changed');
  assert.strictEqual(links.l1.hi, true, 'and it is still flagged');
}
{
  // The flag name is a PARAMETER, so the same machinery does selection, hover and filtering. A
  // hardcoded property would pass every assertion above.
  const { nodes, links } = linkFixture();
  nodes.n1.sel = true;
  propagateFlagThroughCombos(nodes, links, 'sel');
  assert.strictEqual(links.l1.sel, true);
  assert.strictEqual('hi' in links.l1, false, 'and only that flag');
}
{
  // A caller-supplied set ACCUMULATES across calls rather than being replaced, which is how a batch of
  // flags is collected into one redraw. The return value is the same set object.
  const { nodes, links } = linkFixture();
  nodes.n1.hi = true;
  nodes.n3.hi = true;
  const changed = new Set(['pre-existing']);
  const returned = propagateFlagThroughCombos(nodes, links, 'hi', changed);
  assert.strictEqual(returned, changed, 'the accumulator is returned, not a copy');
  assert.deepStrictEqual([...changed].sort(), ['l1', 'l2', 'pre-existing']);
  // A default set is created when none is passed, and it is a real Set.
  const fresh = propagateFlagThroughCombos(...Object.values(linkFixture()), 'hi');
  assert.ok(fresh instanceof Set);
  assert.strictEqual(fresh.size, 0, 'nothing flagged, nothing reported');
}

/**
 * A combo link `c1` aggregating `l1` and `l2`, over four nodes.
 *
 * `parentId` on a child is what puts its combo on the recheck list, and `_combo.linkIds` is what the
 * combo is judged by. Both are needed: a child pointing at a combo that is not in `links` is skipped.
 */
const comboFixture = () => ({
  nodes: { n1: {}, n2: {}, n3: {}, n4: {}, c1a: {}, c1b: {} },
  links: {
    l1: { id1: 'n1', id2: 'n2', parentId: 'c1' },
    l2: { id1: 'n3', id2: 'n4', parentId: 'c1' },
    // The combo link's OWN endpoints are the combo nodes, which are never flagged in these cases. A
    // combo link is itself walked by the first pass, so giving it the children's endpoints would let it
    // pick the flag up directly and hide whether the aggregation rule ran at all.
    c1: { id1: 'c1a', id2: 'c1b', _combo: { linkIds: ['l1', 'l2'] } },
  },
});

{
  // ALL-OR-NOTHING. Flagging one endpoint flags one child link, which is not every child, so the
  // combo does NOT get the flag. A fixture where every child gets flagged would pass an `every` that
  // had been loosened to `some`.
  const { nodes, links } = comboFixture();
  nodes.n1.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual(links.l1.hi, true);
  assert.strictEqual('hi' in links.l2, false);
  assert.strictEqual('hi' in links.c1, false, 'a partly-flagged combo carries no flag');
  // And the combo is NOT reported as changed, because it had no flag to remove. That is the
  // `!== undefined` guard in the else branch, and it keeps the changelog honest.
  assert.deepStrictEqual([...changed], ['l1']);
}
{
  // EVERY child flagged: now the combo takes the flag and is reported.
  const { nodes, links } = comboFixture();
  nodes.n1.hi = true;
  nodes.n3.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual(links.l1.hi, true);
  assert.strictEqual(links.l2.hi, true);
  assert.strictEqual(links.c1.hi, true, 'a fully-flagged combo carries the flag');
  assert.deepStrictEqual([...changed].sort(), ['c1', 'l1', 'l2']);
}
{
  // THE REMOVAL BRANCH, and the asymmetry. A combo that already carries the flag but whose children no
  // longer all do has the flag `delete`d -- not set to `false`. Downstream code tests `'hi' in link`
  // as well as its value, so `false` and absent are different answers.
  const { nodes, links } = comboFixture();
  links.c1.hi = true;
  nodes.n1.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual('hi' in links.c1, false, 'deleted, not falsified');
  assert.strictEqual(links.c1.hi, undefined);
  assert.deepStrictEqual([...changed].sort(), ['c1', 'l1'], 'and the removal is reported');
}
{
  // A combo carrying `false` is also cleared, because the guard is `!== undefined` rather than a
  // truthiness test.
  const { nodes, links } = comboFixture();
  links.c1.hi = false;
  nodes.n1.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual('hi' in links.c1, false);
  assert.ok(changed.has('c1'));
}
{
  // ONLY COMBOS WITH A CHANGED CHILD ARE RECHECKED. A combo whose children were all already flagged is
  // never visited, so it keeps a stale flag rather than being recomputed -- an artifact behaviour, not
  // an oversight, since the recheck list is built from the changes.
  const { nodes, links } = comboFixture();
  links.l1.hi = true;
  links.l2.hi = true;
  links.c1.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.deepStrictEqual([...changed], [], 'no child changed, so no combo was examined');
  assert.strictEqual(links.c1.hi, true);
}
{
  // A `parentId` pointing at a link that is NOT in the collection is skipped rather than throwing --
  // which happens when a combo link has been filtered out from under its children.
  const { nodes, links } = comboFixture();
  delete links.c1;
  nodes.n1.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual(links.l1.hi, true);
  assert.deepStrictEqual([...changed], ['l1'], 'the orphan child still propagates');
}
{
  // A child with no `parentId` at all never puts anything on the recheck list.
  const { nodes, links } = comboFixture();
  delete links.l1.parentId;
  delete links.l2.parentId;
  nodes.n1.hi = true;
  nodes.n3.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual('hi' in links.c1, false, 'the combo was never reconsidered');
  assert.deepStrictEqual([...changed].sort(), ['l1', 'l2']);
}
{
  // A COMBO LINK IS ITSELF A LINK, so the first pass walks it like any other: flagging its own
  // endpoints flags it directly, without the aggregation rule being consulted at all. Here only ONE
  // child is flagged, so the `every` test would have refused the combo -- and the flag still lands,
  // because the first pass got there first and the second pass then finds `every` false but the flag
  // present, so it DELETES it again. Pinned because it is the one interaction between the two passes.
  const { nodes, links } = comboFixture();
  nodes.c1a.hi = true;
  nodes.n1.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual('hi' in links.c1, false, 'set by the first pass, removed by the second');
  assert.deepStrictEqual([...changed].sort(), ['c1', 'l1']);
  // With EVERY child flagged as well, the two passes agree and the flag stays.
  const both = comboFixture();
  both.nodes.c1a.hi = true;
  both.nodes.n1.hi = true;
  both.nodes.n3.hi = true;
  propagateFlagThroughCombos(both.nodes, both.links, 'hi');
  assert.strictEqual(both.links.c1.hi, true);
}
{
  // An EMPTY combo -- no aggregated links at all -- takes the flag, because `[].every()` is true. Odd,
  // and preserved: it is what `Array.prototype.every` does and the artifact relies on nothing else.
  const nodes = { n1: {}, n2: {}, c1a: {}, c1b: {} };
  const links = {
    l1: { id1: 'n1', id2: 'n2', parentId: 'c1' },
    // Again the combo's own endpoints are unflagged, so the flag can only have come from `[].every()`.
    c1: { id1: 'c1a', id2: 'c1b', _combo: { linkIds: [] } },
  };
  nodes.n1.hi = true;
  const changed = propagateFlagThroughCombos(nodes, links, 'hi');
  assert.strictEqual(links.c1.hi, true, 'vacuously every child is flagged');
  assert.ok(changed.has('c1'));
}
{
  // No links at all, and no nodes flagged, are both no-ops rather than errors.
  assert.strictEqual(propagateFlagThroughCombos({}, {}, 'hi').size, 0);
  const { nodes, links } = linkFixture();
  assert.strictEqual(propagateFlagThroughCombos(nodes, links, 'hi').size, 0);
  assert.strictEqual('hi' in links.l1, false);
}

console.log('MODULE: all assertions passed');
