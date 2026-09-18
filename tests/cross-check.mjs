/**
 * Cross-check: runs the behavioural assertions written for `styleInterpolation.js` and
 * `itemShapeDescriptions.js` against the parallel ports of the *same* artifact functions in
 * `styleAnimation.js` and `itemStyleRendering.js`.
 *
 * Both pairs reconstruct artifact 20511-20632. Two independent ports of one source is a rare
 * opportunity: my suite is mutation-tested, so pointing it at the other implementation turns it into
 * a differential oracle. Any disagreement is a real finding in one port or the other.
 *
 * Deliberately narrow — it checks the behaviours that mutation testing proved *load-bearing*, not
 * every assertion, because the two ports differ in field names and argument spellings by design.
 */
import assert from 'node:assert';
import * as theirsInterp from '../src/items/styleAnimation.js';
import * as theirsShapes from '../src/items/itemStyleRendering.js';
import { toHsla, hslaToRgbaString } from '../src/core/color.js';

const findings = [];
function check(label, run) {
  try {
    run();
    console.log(`  agree    ${label}`);
  } catch (error) {
    findings.push(`${label}: ${error.message}`);
    console.log(`  DIFFER   ${label}\n           ${error.message}`);
  }
}

console.log('interpolation');

check('hue wraps the short way at the midpoint', () => {
  // 0.95 -> 0.05 is more than half the wheel, so it must travel FORWARD through red rather
  // than backwards through cyan. At the midpoint that is hue 0.
  const wrapped = theirsInterp.interpolateStyleValue([0.95, 1, 0.5, 1], [0.05, 1, 0.5, 1], 0.5);
  assert.strictEqual(wrapped, hslaToRgbaString([0, 1, 0.5, 1]), 'expected red');
  assert.notStrictEqual(wrapped, hslaToRgbaString([0.5, 1, 0.5, 1]), 'not cyan');
});

check('hue wraps by lifting the START, observable at quarter progress', () => {
  // Lifting the start gives 1.05 -> 0.95, which at quarter progress is 1.025 -> hue 0.025.
  // Lifting the target instead would give 0.05 -> 1.95, reaching 0.525 -- the far side.
  const quarter = theirsInterp.interpolateStyleValue([0.05, 1, 0.5, 1], [0.95, 1, 0.5, 1], 0.25);
  assert.strictEqual(quarter, hslaToRgbaString([0.025, 1, 0.5, 1]), 'expected near red');
  assert.notStrictEqual(quarter, hslaToRgbaString([0.525, 1, 0.5, 1]), 'not the far side');
});

check('a gap of exactly 0.5 does not wrap -- the test is > 0.5, not >=', () => {
  const half = theirsInterp.interpolateStyleValue([0.25, 1, 0.5, 1], [0.75, 1, 0.5, 1], 0.5);
  assert.strictEqual(half, hslaToRgbaString([0.5, 1, 0.5, 1]), 'interpolates directly');
});

check('numeric interpolation is unclamped, so easings may overshoot', () => {
  assert.strictEqual(theirsInterp.interpolateStyleValue(0, 10, 1.5), 15);
  assert.strictEqual(theirsInterp.interpolateStyleValue(0, 10, -0.5), -5);
});

check('non-interpolable values snap to the target', () => {
  assert.strictEqual(theirsInterp.interpolateStyleValue('solid', 'dashed', 0), 'dashed');
});

check('the cross-fallback fills a missing endpoint from the other side', () => {
  const from = {};
  const to = { c: 'rgb(0,0,255)' };
  theirsInterp.prepareStyleColours(from, to);
  assert.deepStrictEqual(from.c, toHsla('rgb(0,0,255)'));
});

check('the colour array pass PADS the shorter side', () => {
  const from = { c: ['rgb(255,0,0)', 'rgb(0,255,0)', 'rgb(0,0,255)'] };
  const to = { c: ['rgb(0,0,255)'] };
  theirsInterp.prepareStyleColours(from, to);
  assert.strictEqual(to.c.length, 3, `to.c length ${to.c.length}, expected 3`);
  assert.deepStrictEqual(to.c[2], from.c[2]);
});

check('donut values pad to the LONGER side with zeros', () => {
  const result = theirsInterp.interpolateDonutStyle({ v: [10, 20] }, { v: [20, 40, 60] }, 0.5);
  assert.strictEqual(result.v.length, 3);
  assert.strictEqual(result.v[2], 30);
});

check('an absent from.v yields all zeros at every progress', () => {
  const atEnd = theirsInterp.interpolateDonutStyle(
    { v: undefined, c: ['red'] }, { v: [10, 20], c: ['red'] }, 1,
  );
  assert.deepStrictEqual(atEnd.v, [0, 0]);
});

check('the nested-style pass walks the SOURCE keys, dropping target-only ones', () => {
  const result = theirsInterp.interpolateNestedStyle({ x: 0 }, { x: 10, y: 99 }, 1);
  assert.deepStrictEqual(Object.keys(result), ['x']);
});

check('a non-animatable property snaps on the first frame', () => {
  const result = theirsInterp.interpolateNestedStyle(
    { bs: 'solid', w: 0 }, { bs: 'dashed', w: 10 }, 0.01,
  );
  assert.strictEqual(result.bs, 'dashed');
});

check('donut values are not mistaken for colours', () => {
  const from = { v: [0, 5] };
  const to = { v: [0, 10] };
  theirsInterp.prepareStyleColours(from, to);
  assert.deepStrictEqual(from.v, [0, 5]);
});

check('recursion needs both sides to be plain objects', () => {
  const from = {};
  const to = { oc: { b: 'rgb(255,0,0)' } };
  theirsInterp.prepareStyleColours(from, to);
  assert.strictEqual(from.oc, undefined);
});

check('a Date source is not descended into', () => {
  const when = new Date(0);
  const from = { oc: when };
  const to = { oc: { b: 'rgb(255,0,0)' } };
  theirsInterp.prepareStyleColours(from, to);
  assert.strictEqual(from.oc.b, undefined);
});

check('severity tiers are ordered position < visibility < colour < geometry', () => {
  const t = theirsInterp.styleChangeSeverity;
  assert.strictEqual(t('x'), 1);
  assert.strictEqual(t('e'), 2);
  assert.strictEqual(t('c'), 3);
  assert.strictEqual(t('w'), 4);
});

check('a lone non-null fi colour is a recolour, anything more is not', () => {
  const t = theirsInterp.styleChangeSeverity;
  assert.strictEqual(t('fi', { c: 'red' }), 3);
  assert.strictEqual(t('fi', { c: 'red', t: 'icon' }), 4);
  assert.strictEqual(t('fi', { c: null }), 4);
});

check('c2 is excluded from the paint-rebuild table', () => {
  assert.ok(!theirsInterp.PAINT_REBUILD_PROPERTIES.c2);
  assert.strictEqual(theirsInterp.styleChangeSeverity('c2'), 4);
});

console.log('\nshape descriptions');

check('corner radii clamp to half the SHORTER side', () => {
  const r = theirsShapes.makeRectangleDescriptor(
    'r', 0, 0, 100, 50, null, null, null, [100, 100, 100, 100],
  );
  assert.deepStrictEqual(r.cornerRadii, [25, 25, 25, 25]);
});

check('exact-zero corner radii are preserved', () => {
  const r = theirsShapes.makeRectangleDescriptor('r', 0, 0, 10, 10, null, null, null, [0, 99]);
  assert.strictEqual(r.cornerRadii[0], 0);
});

check('a border needs both a colour and a positive width', () => {
  assert.strictEqual(theirsShapes.hasVisibleBorder({ b: 'red' }), true);
  assert.strictEqual(theirsShapes.hasVisibleBorder({ bw: 5 }), false);
  assert.strictEqual(theirsShapes.hasVisibleBorder({ b: 'red', bw: 0 }), false);
});

check('no visible border yields undefined, not a zero-width object', () => {
  assert.strictEqual(theirsShapes.makeBorderDescriptor({ bw: 4 }), undefined);
});

check('the border scale multiplies only the width', () => {
  const b = theirsShapes.makeBorderDescriptor({ b: 'red', bs: 'dotted', bw: 3 }, 2);
  assert.strictEqual(b.width, 6);
  assert.strictEqual(b.colour, 'red');
});

const haloKey = (await import('../src/items/styleProperties.js')).ALL_HALO_KEYS[0];

check('a halo whose width swallows its radius becomes a fill, at >=', () => {
  const exact = theirsShapes.makeHaloDescriptors(
    { id: 'n', [haloKey]: { r: 5, w: 10, c: 'blue' } },
  )[0];
  assert.strictEqual(exact.border, undefined, 'expected a fill at the boundary');
  assert.strictEqual(exact.fill, 'blue');
  const under = theirsShapes.makeHaloDescriptors(
    { id: 'n', [haloKey]: { r: 5, w: 9.9, c: 'blue' } },
  )[0];
  assert.ok(under.border, 'expected a stroke just under the boundary');
});

check('halo radius is r + w/2', () => {
  const halo = theirsShapes.makeHaloDescriptors(
    { id: 'n', [haloKey]: { r: 10, w: 4, c: 'red' } },
  )[0];
  assert.strictEqual(halo.r, 12);
});

check('the negative halo cache suppresses later halos until cleared', () => {
  const item = { id: 'n' };
  theirsShapes.makeHaloDescriptors(item);
  assert.strictEqual(item._noHalos, true, 'cache not set');
  item[haloKey] = { r: 10, w: 2, c: 'red' };
  assert.strictEqual(theirsShapes.makeHaloDescriptors(item), undefined,
    'a halo added after the cache was set should stay suppressed');
});

check('an open combo draws no halos', () => {
  const combo = { id: 'c', _combo: { open: true }, [haloKey]: { r: 10, w: 2, c: 'red' } };
  assert.strictEqual(theirsShapes.makeHaloDescriptors(combo), undefined);
});

check('a style override cannot CREATE a border or a fill', () => {
  const noBorder = { body: { fill: 'white' }, labels: [] };
  theirsShapes.applyItemStyleToWidget(noBorder, { b: 'blue' });
  assert.strictEqual(noBorder.body.border, undefined);
  const noFill = { body: { border: { colour: 'red' } }, labels: [] };
  theirsShapes.applyItemStyleToWidget(noFill, { c: 'yellow' });
  assert.strictEqual(noFill.body.fill, undefined);
});

check('a per-label colour beats a whole-item override', () => {
  const d = {
    body: {},
    labels: [
      { fill: 'grey', content: [{ colour: 'black' }] },
      { fill: 'grey', content: [{ colour: 'black' }] },
    ],
  };
  theirsShapes.applyItemStyleToWidget(d, {
    fbc: 'pink', fc: 'navy', t: [{ t: 'a', fbc: 'own' }, { t: 'b', fc: 'own' }],
  });
  assert.strictEqual(d.labels[0].fill, 'grey');
  assert.strictEqual(d.labels[1].fill, 'pink');
  assert.strictEqual(d.labels[1].content[0].colour, 'black');
});

check('an image is not recoloured by fi', () => {
  const image = {
    body: { content: { url: 'a.png', colour: 'black', isFontIcon: true } }, labels: [],
  };
  theirsShapes.applyItemStyleToWidget(image, { fi: { c: 'green' } });
  assert.strictEqual(image.body.content.colour, 'black');
});

check('halos are rebuilt from the override, so an override without them clears them', () => {
  const d = { body: {}, labels: [], halos: [{ id: 'stale' }] };
  theirsShapes.applyItemStyleToWidget(d, { b: 'blue' });
  assert.deepStrictEqual(d.halos, []);
});

console.log(`\n${findings.length} disagreement(s)`);
if (findings.length) {
  console.log('\nDIFFERENCES FOUND:');
  findings.forEach((f) => console.log(`  - ${f}`));
} else {
  console.log('The two independent ports agree on every load-bearing behaviour.');
}
