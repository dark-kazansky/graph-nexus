/**
 * Persisted suite for `src/geometry.js` — the most widely imported module in the tree (22 importers).
 *
 * ### Why this exists
 * The original protocol mutation-tested each module and then **deleted** the suite. Of 251 modules, 33
 * are exercised by a persisted suite and 218 are not, so a regression in a module this central would be
 * silent — and there is no git anywhere in this workspace to fall back on. This is the first of the
 * highest-fan-in modules to get a standing test.
 *
 * ### What is pinned
 * Everything here is a pure function, so the interesting content is not the arithmetic but the **edge
 * conventions** that callers depend on and that a plausible "tidy-up" would change:
 *
 *  - the empty box is `createUniformBox()`'s **inverted** box (`x1: Infinity`, `x2: -Infinity`), which is
 *    what makes it a valid seed for a min/max accumulation;
 *  - `unionBoxList([])` is `null`, not an empty box;
 *  - `toQuad` follows CSS shorthand, including the 3-value form, and returns `undefined` rather than
 *    throwing for anything unparseable;
 *  - `normalizeVector` clamps the divisor rather than special-casing zero.
 *
 * Run: node core-geometry.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  createUniformBox, createPadding, createSize,
  boxAroundCenter, boxAroundCircle, boxAroundTriangle, boxAroundPoints,
  unionBoxes, unionBoxList, expandBox, expandBoxByPadding, translateBox,
  scaleBox, scaleCircle, scaleTriangle, scaleDelta, scalePadding, growPadding,
  addPaddingToSize, offsetPointByPadding, mapNonZero,
  normalizeVector, cosineBetween, toQuad, toPadding,
} from '../src/geometry/geometry.js';

// --- factories ------------------------------------------------------------------------------------
{
  // The default is INVERTED: an empty box that any real point widens. That is the whole point of the
  // default, and it is why `boxAroundPoints` can seed with it and just take minima and maxima.
  assert.deepStrictEqual(createUniformBox(),
    { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity });
  assert.ok(createUniformBox().x1 > createUniformBox().x2, 'inverted, so it contains nothing');

  assert.deepStrictEqual(createUniformBox(5), { x1: -5, y1: -5, x2: 5, y2: 5 },
    'a positive extent gives a box centred on the origin');
  // A zero extent gives a degenerate box at the origin rather than the empty one. Note the `-0` on the
  // negated fields: harmless arithmetically, but `deepStrictEqual` distinguishes it, so it is recorded
  // here rather than left to surprise the next person to write a test against this.
  assert.deepStrictEqual(createUniformBox(0), { x1: -0, y1: -0, x2: 0, y2: 0 });
}
{
  assert.deepStrictEqual(createPadding(), { top: 0, right: 0, bottom: 0, left: 0 });
  assert.deepStrictEqual(createPadding(3), { top: 3, right: 3, bottom: 3, left: 3 });
}
{
  assert.deepStrictEqual(createSize(), { width: 0, height: 0 });
  assert.deepStrictEqual(createSize(3), { width: 3, height: 3 },
    'height defaults to width, so one argument means a square');
  assert.deepStrictEqual(createSize(3, 4), { width: 3, height: 4 });
  assert.deepStrictEqual(createSize(0, 4), { width: 0, height: 4 },
    'a zero width does not fall back to the default');
}

// --- conversion to boxes --------------------------------------------------------------------------
{
  // `rect` is a CENTRE plus dimensions, so the box straddles it.
  assert.deepStrictEqual(boxAroundCenter({ x: 10, y: 20, width: 4, height: 6 }),
    { x1: 8, y1: 17, x2: 12, y2: 23 });
  // The offsets move the box, they do not resize it.
  assert.deepStrictEqual(boxAroundCenter({ x: 0, y: 0, width: 2, height: 2 }, 100, 200),
    { x1: 99, y1: 199, x2: 101, y2: 201 });
  assert.deepStrictEqual(boxAroundCenter({ x: 0, y: 0, width: 0, height: 0 }),
    { x1: 0, y1: 0, x2: 0, y2: 0 });
}
{
  assert.deepStrictEqual(boxAroundCircle({ x: 10, y: 20, r: 3 }),
    { x1: 7, y1: 17, x2: 13, y2: 23 });
  assert.deepStrictEqual(boxAroundCircle({ x: 0, y: 0, r: 0 }), { x1: 0, y1: 0, x2: 0, y2: 0 });
}
{
  // Min/max per axis, so the vertex ORDER does not matter — which is what a triangle from a layout
  // cannot guarantee.
  const triangle = { x1: 5, y1: 9, x2: -1, y2: 2, x3: 3, y3: 20 };
  assert.deepStrictEqual(boxAroundTriangle(triangle), { x1: -1, y1: 2, x2: 5, y2: 20 });
  const reordered = { x1: 3, y1: 20, x2: 5, y2: 9, x3: -1, y3: 2 };
  assert.deepStrictEqual(boxAroundTriangle(reordered), boxAroundTriangle(triangle));
}
{
  // No points means the empty box comes straight back, so a caller can union it with anything.
  assert.deepStrictEqual(boxAroundPoints([]), createUniformBox());
  assert.deepStrictEqual(boxAroundPoints([{ x: 1, y: 2 }]), { x1: 1, y1: 2, x2: 1, y2: 2 });
  assert.deepStrictEqual(boxAroundPoints([{ x: 1, y: 2 }, { x: -3, y: 4 }]),
    { x1: -3, y1: 2, x2: 1, y2: 4 });
  // It iterates VALUES, so a keyed object of points works as well as an array. Several callers hold
  // points in a dictionary keyed by id.
  assert.deepStrictEqual(boxAroundPoints({ a: { x: 1, y: 2 }, b: { x: -3, y: 4 } }),
    { x1: -3, y1: 2, x2: 1, y2: 4 });
}

// --- box algebra ----------------------------------------------------------------------------------
{
  const first = { x1: 0, y1: 0, x2: 10, y2: 10 };
  const second = { x1: -5, y1: 4, x2: 6, y2: 20 };
  assert.deepStrictEqual(unionBoxes(first, [second]), { x1: -5, y1: 0, x2: 10, y2: 20 });
  assert.deepStrictEqual(unionBoxes(first, []), first, 'nothing to union with is a copy');
  assert.notStrictEqual(unionBoxes(first, []), first,
    'and it IS a copy -- the seed is spread, so the caller\'s box is never mutated');
  assert.deepStrictEqual(first, { x1: 0, y1: 0, x2: 10, y2: 10 }, 'confirmed unmutated');

  // Order-independent, and it grows only outward.
  assert.deepStrictEqual(unionBoxes(second, [first]), unionBoxes(first, [second]));
  const inner = { x1: 2, y1: 2, x2: 3, y2: 3 };
  assert.deepStrictEqual(unionBoxes(first, [inner]), first, 'a contained box changes nothing');
}
{
  assert.strictEqual(unionBoxList([]), null,
    'null, NOT an empty box -- callers branch on it to mean "nothing to measure"');
  const only = { x1: 1, y1: 2, x2: 3, y2: 4 };
  assert.deepStrictEqual(unionBoxList([only]), only);
  assert.deepStrictEqual(unionBoxList([only, { x1: 0, y1: 0, x2: 1, y2: 1 }]),
    { x1: 0, y1: 0, x2: 3, y2: 4 });
  // Note: passing the first box to `unionBoxes` a second time would be undetectable here, and no fixture
  // can detect it — min/max is idempotent. Recorded as an equivalent mutant rather than chased.
  assert.deepStrictEqual(unionBoxes(only, [only]), only);
  assert.deepStrictEqual(only, { x1: 1, y1: 2, x2: 3, y2: 4 }, 'the first entry is not mutated');
}
{
  assert.deepStrictEqual(expandBox({ x1: 0, y1: 0, x2: 10, y2: 10 }, 2),
    { x1: -2, y1: -2, x2: 12, y2: 12 }, 'outward on all four sides');
  assert.deepStrictEqual(expandBox({ x1: 0, y1: 0, x2: 10, y2: 10 }, -2),
    { x1: 2, y1: 2, x2: 8, y2: 8 }, 'a negative amount shrinks it');
}
{
  // Each side takes its own value, and `top` goes with `y1` — mixing these up is the classic error and
  // is invisible on symmetric padding, so this fixture is deliberately asymmetric on all four.
  assert.deepStrictEqual(
    expandBoxByPadding({ x1: 0, y1: 0, x2: 10, y2: 10 },
      { top: 1, right: 2, bottom: 3, left: 4 }),
    { x1: -4, y1: -1, x2: 12, y2: 13 },
  );
}
{
  assert.deepStrictEqual(translateBox({ x1: 0, y1: 0, x2: 1, y2: 2 }, 10, 20),
    { x1: 10, y1: 20, x2: 11, y2: 22 });
  assert.deepStrictEqual(translateBox({ x1: 0, y1: 0, x2: 1, y2: 2 }, -1, 0),
    { x1: -1, y1: 0, x2: 0, y2: 2 }, 'and the shape is unchanged');
}

// --- scaling: every field, and nothing else -------------------------------------------------------
{
  // A box scales about the ORIGIN, not about its own centre. Asymmetric fixtures, so a mutant that
  // scales the wrong field or forgets one is visible.
  assert.deepStrictEqual(scaleBox({ x1: 1, y1: 2, x2: 3, y2: 4 }, 3),
    { x1: 3, y1: 6, x2: 9, y2: 12 });
  assert.deepStrictEqual(scaleCircle({ x: 1, y: 2, r: 3 }, 2), { x: 2, y: 4, r: 6 },
    'the radius scales too, or a scaled node would keep its original size');
  assert.deepStrictEqual(scaleTriangle({ x1: 1, y1: 2, x2: 3, y2: 4, x3: 5, y3: 6 }, 2),
    { x1: 2, y1: 4, x2: 6, y2: 8, x3: 10, y3: 12 });
  assert.deepStrictEqual(scaleDelta({ dx: 3, dy: -4 }, 0.5), { dx: 1.5, dy: -2 });
  assert.deepStrictEqual(scalePadding({ top: 1, right: 2, bottom: 3, left: 4 }, 10),
    { top: 10, right: 20, bottom: 30, left: 40 });
  assert.deepStrictEqual(scaleBox({ x1: 1, y1: 2, x2: 3, y2: 4 }, 0),
    { x1: 0, y1: 0, x2: 0, y2: 0 }, 'a zero factor collapses to the origin');
}
{
  // Grow ADDS a constant, which is not the same as scaling — the two are easy to confuse at a call site
  // and a `1` factor or a `0` amount would hide it.
  assert.deepStrictEqual(growPadding({ top: 1, right: 2, bottom: 3, left: 4 }, 10),
    { top: 11, right: 12, bottom: 13, left: 14 });
  assert.deepStrictEqual(growPadding({ top: 1, right: 2, bottom: 3, left: 4 }, -1),
    { top: 0, right: 1, bottom: 2, left: 3 }, 'a negative amount shrinks it');
  // NOT clamped at zero: padding is allowed to go negative, and callers rely on that to pull content
  // outside its box. A `Math.max(0, …)` here would be invisible on the fixture above.
  assert.deepStrictEqual(growPadding({ top: 1, right: 2, bottom: 3, left: 4 }, -5),
    { top: -4, right: -3, bottom: -2, left: -1 });
}
{
  // Horizontal padding adds to WIDTH, vertical to height.
  assert.deepStrictEqual(
    addPaddingToSize({ width: 100, height: 50 }, { top: 1, right: 2, bottom: 3, left: 4 }),
    { width: 106, height: 54 },
  );
}
{
  // Asymmetric padding shifts the centre by HALF the difference, so the content stays centred inside
  // the padded box. Symmetric padding cannot tell a correct implementation from several wrong ones.
  assert.deepStrictEqual(
    offsetPointByPadding({ x: 0, y: 0 }, { top: 10, right: 0, bottom: 0, left: 4 }),
    { x: 2, y: 5 },
  );
  assert.deepStrictEqual(
    offsetPointByPadding({ x: 0, y: 0 }, { top: 0, right: 4, bottom: 10, left: 0 }),
    { x: -2, y: -5 }, 'and the sign follows which side is larger');
  assert.deepStrictEqual(
    offsetPointByPadding({ x: 7, y: 9 }, { top: 2, right: 2, bottom: 2, left: 2 }),
    { x: 7, y: 9 }, 'symmetric padding moves nothing');
}

// --- mapNonZero -----------------------------------------------------------------------------------
{
  // Zero is preserved rather than transformed: these tuples are CSS-style quads where 0 means "none",
  // and scaling "none" by a zoom factor would turn an absent border into a hairline.
  assert.deepStrictEqual(mapNonZero([0, 2, 0, 3], value => value * 10), [0, 20, 0, 30]);
  assert.strictEqual(mapNonZero(null), undefined, 'null in, undefined out -- not an empty array');
  assert.strictEqual(mapNonZero(undefined), undefined);
  assert.deepStrictEqual(mapNonZero([], () => 1), [], 'but an empty array maps to an empty array');
  // The transform gets the full map callback signature.
  assert.deepStrictEqual(mapNonZero([7, 8], (value, index, all) => `${value}:${index}:${all.length}`),
    ['7:0:2', '8:1:2']);
  // -0 is `=== 0`, so it takes the zero path.
  assert.deepStrictEqual(mapNonZero([-0], () => 'TRANSFORMED'), [0]);
}

// --- vectors --------------------------------------------------------------------------------------
{
  assert.deepStrictEqual(normalizeVector(3, 4), [0.6, 0.8], 'a 3-4-5 triangle');
  assert.deepStrictEqual(normalizeVector(-3, 4), [-0.6, 0.8], 'sign preserved');
  assert.deepStrictEqual(normalizeVector(0, 0), [0, 0],
    'the zero vector does not divide by zero: the divisor is clamped, not special-cased');
  // The clamp is a MINIMUM on the divisor, so a vector shorter than it is left alone rather than
  // stretched to unit length. That is deliberate and observable.
  const [x] = normalizeVector(0.00001, 0);
  assert.strictEqual(x, 0.1, 'a very short vector is divided by the clamp, not by its own length');
  const [ux, uy] = normalizeVector(10, 0);
  assert.strictEqual(Math.hypot(ux, uy), 1, 'anything longer than the clamp comes out unit length');
}
{
  assert.strictEqual(cosineBetween(1, 0, 1, 0), 1, 'parallel');
  assert.strictEqual(cosineBetween(1, 0, -1, 0), -1, 'opposite');
  assert.strictEqual(cosineBetween(1, 0, 0, 1), 0, 'perpendicular');
  assert.strictEqual(cosineBetween(2, 0, 5, 0), 1, 'magnitude does not matter');
  assert.ok(Math.abs(cosineBetween(1, 0, 1, 1) - Math.SQRT1_2) < 1e-12, '45 degrees');
  assert.strictEqual(cosineBetween(0, 0, 1, 0), 0,
    'a zero vector normalises to [0, 0], so the cosine is 0 rather than NaN');
  // Both components non-zero in BOTH vectors, or a `-` in place of the `+` in the dot product agrees
  // with the right answer: any fixture with an axis-aligned vector has a zero term to hide behind.
  assert.ok(Math.abs(cosineBetween(1, 1, 1, 1) - 1) < 1e-12, 'a diagonal against itself');
  assert.ok(Math.abs(cosineBetween(1, 2, 3, 4) - 0.98386991) < 1e-8, 'and two arbitrary diagonals');
}

// --- toQuad: CSS shorthand ------------------------------------------------------------------------
{
  assert.deepStrictEqual(toQuad(5), [5, 5, 5, 5], 'a number applies to all four sides');
  assert.deepStrictEqual(toQuad(0), [0, 0, 0, 0], 'including zero');
  assert.deepStrictEqual(toQuad(-2), [-2, -2, -2, -2]);
}
{
  // The four CSS forms, in [top, right, bottom, left] order. The 3-value form is the one worth pinning:
  // the middle value is the HORIZONTAL pair and the third is the bottom.
  assert.deepStrictEqual(toQuad('1'), [1, 1, 1, 1]);
  assert.deepStrictEqual(toQuad('1 2'), [1, 2, 1, 2], 'vertical, horizontal');
  assert.deepStrictEqual(toQuad('1 2 3'), [1, 2, 3, 2], 'top, horizontal, bottom');
  assert.deepStrictEqual(toQuad('1 2 3 4'), [1, 2, 3, 4], 'top, right, bottom, left');
  assert.deepStrictEqual(toQuad(' 1  2 '), [1, 2, 1, 2], 'trimmed, and runs of space collapse');
  assert.deepStrictEqual(toQuad('1.5 -2'), [1.5, -2, 1.5, -2], 'decimals and negatives parse');
}
{
  // The same four forms as an array, so a caller can skip the string.
  assert.deepStrictEqual(toQuad([1]), [1, 1, 1, 1]);
  assert.deepStrictEqual(toQuad([1, 2]), [1, 2, 1, 2]);
  assert.deepStrictEqual(toQuad([1, 2, 3]), [1, 2, 3, 2]);
  assert.deepStrictEqual(toQuad([1, 2, 3, 4]), [1, 2, 3, 4]);
  // The 4-element array is returned AS IS, not copied. Transcribed: a caller that mutates the result
  // mutates its own input.
  const input = [1, 2, 3, 4];
  assert.strictEqual(toQuad(input), input, 'the 4-value array is passed straight through');
}
{
  // Unparseable is `undefined`, never a throw and never a partial quad — callers use it to fall back
  // on a default.
  for (const value of ['', '   ', 'a', '1 2 3 4 5', 'top right', [1, 2, 3, 4, 5], [], [1, 'a'],
    null, undefined, true, false, {}, NaN, Infinity, -Infinity, [NaN]]) {
    assert.strictEqual(toQuad(value), undefined, `toQuad(${JSON.stringify(value)}) is undefined`);
  }
}
{
  // TRANSCRIBED QUIRK: a comma-separated string is not rejected. `parseFloat('1,2')` is 1, so the whole
  // thing reads as a single value and silently becomes uniform padding. Pinned so the behaviour is a
  // recorded fact rather than a surprise.
  assert.deepStrictEqual(toQuad('1,2'), [1, 1, 1, 1]);
  assert.deepStrictEqual(toQuad('1px'), [1, 1, 1, 1], 'and a unit suffix is ignored, not rejected');
}
{
  assert.deepStrictEqual(toPadding('1 2 3 4'), { top: 1, right: 2, bottom: 3, left: 4 },
    'toPadding names the same four in the same order');
  assert.deepStrictEqual(toPadding(2), { top: 2, right: 2, bottom: 2, left: 2 });
  assert.strictEqual(toPadding('nonsense'), undefined, 'and it propagates the undefined');
  assert.strictEqual(toPadding(null), undefined);
}

console.log('MODULE: all assertions passed');
