/**
 * Persisted suite for `src/nodeShape.js` (9 importers).
 *
 * Refactored from the minified bundle at artifact 8987–9037: `Tg -> cornerRadiiToPadding`,
 * `Og -> resolveNodeShape`, `Pg -> isOpenCombo`, `Fg -> effectiveScaleFactor`,
 * `Gg -> createHaloScratch`, `zg -> writeHaloBounds`.
 *
 * Three things in this module decide something, and each is pinned as an exact tuple rather than a
 * relation, because every side of every padding result is a plausible-looking positive number:
 *
 *  - `cornerRadiiToPadding` maps four *corner* radii onto four *side* paddings, so the fixtures are
 *    chosen so no two of the four results agree (`[1, 2, 3, 4]` and `[10, 0, 0, 1]` together
 *    distinguish every permutation of the side names). A separate over-cap fixture forces the
 *    iterative solver to actually iterate: with radii of 20 in a 10x10 box the fixed point is
 *    `5 / (1 - sagitta)`, so a solver that runs zero rounds, or a bounded number of them, lands on
 *    a measurably different number.
 *  - `hasUsableDimensions` carries a **correction** to the reconstruction (see the header of
 *    `node-widgets.mjs`): the original port had the predicate inverted. It is asserted from both
 *    sides here — true for a fixed numeric size, true for `'auto'`, false for `NaN`/missing — so
 *    re-introducing the inverted form fails, not just weakening it.
 *  - `writeHaloBounds` is asserted on a fixture with `halfWidth !== halfHeight`, a negative `dy` and
 *    a scale other than 1, so an x/y swap or a dropped offset cannot pass.
 *
 * Run: node core-node-shape.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  NODE_SHAPE, cornerRadiiToPadding, resolveNodeShape, isOpenCombo,
  hasUsableDimensions, effectiveScaleFactor, createHaloScratch, writeHaloBounds,
} from '../src/layout-core/nodeShape.js';
import { STYLE } from '../src/core/constants.js';

/** `1 - 1/sqrt(2)`, the sagitta of a quarter-circle corner. */
const S = STYLE.borderRadiusFactor;
const near = (actual, expected, what) => assert.ok(
  Math.abs(actual - expected) < 1e-9,
  `${what}: expected ${expected}, got ${actual}`,
);

// --- the shape enum -------------------------------------------------------------------------------
{
  assert.deepStrictEqual(NODE_SHAPE, { box: 'box', circle: 'circle' });
  assert.ok(Object.isFrozen(NODE_SHAPE));
}

// --- corner radii -> side padding, uncapped -------------------------------------------------------
{
  // 100x80 box, cap 40: every radius is already inside the cap, so the first answer is final.
  // Each side takes the sagitta of its LARGER adjacent corner.
  const padding = cornerRadiiToPadding({ width: 100, height: 80 }, [1, 2, 3, 4]);
  near(padding.top, 2 * S, 'top = max(topLeft, topRight)');
  near(padding.right, 3 * S, 'right = max(topRight, bottomRight)');
  near(padding.bottom, 4 * S, 'bottom = max(bottomRight, bottomLeft)');
  near(padding.left, 4 * S, 'left = max(bottomLeft, topLeft)');
  assert.deepStrictEqual(Object.keys(padding), ['top', 'right', 'bottom', 'left']);

  // A second mapping fixture, where `bottom` and `left` disagree — they coincide above.
  const skewed = cornerRadiiToPadding({ width: 100, height: 80 }, [10, 0, 0, 1]);
  near(skewed.top, 10 * S, 'top from topLeft');
  near(skewed.right, 0, 'right from two zero corners');
  near(skewed.bottom, 1 * S, 'bottom from bottomLeft');
  near(skewed.left, 10 * S, 'left from topLeft');

  // Zero radii mean zero padding on every side.
  assert.deepStrictEqual(
    cornerRadiiToPadding({ width: 50, height: 50 }, [0, 0, 0, 0]),
    { top: 0, right: 0, bottom: 0, left: 0 },
  );
}

// --- the cap, and the fixed-point solver ----------------------------------------------------------
{
  // All four radii are 4x the cap of 5, so all four are clamped and the loop must run. The fixed
  // point is m = 5 + S*m, i.e. 5 / (1 - S); the padding is S*m.
  const settled = 5 / (1 - S);
  const padding = cornerRadiiToPadding({ width: 10, height: 10 }, [20, 20, 20, 20]);
  for (const side of ['top', 'right', 'bottom', 'left']) {
    // Tolerance is the solver's own convergence threshold, not a fudge factor.
    assert.ok(
      Math.abs(padding[side] - S * settled) < STYLE.epsilon,
      `${side}: expected the fixed point ${S * settled}, got ${padding[side]}`,
    );
  }
  // The un-iterated first answer, which a solver that never loops would return.
  assert.ok(padding.top > S * 5 + 0.5, 'the solver iterated past its first answer');

  // One corner over the cap and three under: the cap grows, but only the two sides adjacent to the
  // big corner move. m = (10 + S*m + 2*S) / 2.
  const mixed = cornerRadiiToPadding({ width: 10, height: 10 }, [20, 2, 2, 2]);
  near(mixed.top, 1.8162338050278541, 'top grows with the cap');
  near(mixed.left, 1.8162338050278541, 'left grows with the cap');
  near(mixed.right, 2 * S, 'right is unaffected by the cap');
  near(mixed.bottom, 2 * S, 'bottom is unaffected by the cap');

  // Two big corners on the same side: the padded WIDTH and the padded HEIGHT now differ, since
  // `top + bottom` (S*5 + S*2 at the first round) is not `left + right` (S*5 + S*5). A solver that
  // measures one axis with the other axis's sides settles somewhere else.
  const lopsided = cornerRadiiToPadding({ width: 10, height: 10 }, [20, 20, 2, 2]);
  near(lopsided.top, 1.8162338050278541, 'top between two capped corners');
  near(lopsided.right, 1.8162338050278541, 'right adjacent to one capped corner');
  near(lopsided.bottom, 2 * S, 'bottom between two small corners');
  near(lopsided.left, 1.8162338050278541, 'left adjacent to one capped corner');

  // A fixture where the solver's two axes disagree in the OTHER direction: `top + bottom` exceeds
  // `left + right`, so the padded WIDTH is the smaller dimension and sets the cap. Every fixture
  // above has the padded height as the minimum, which lets a `paddedWidth` computed from the
  // vertical paddings answer identically. Corners are top-left 20, bottom-left 10, the other two 0.
  const widthBound = cornerRadiiToPadding({ width: 10, height: 10 }, [20, 0, 0, 10]);
  near(widthBound.top, 1.7157287447533993, 'top when the padded width sets the cap');
  near(widthBound.right, 0, 'right between two zero corners');
  near(widthBound.bottom, 1.7157287447533993, 'bottom when the padded width sets the cap');
  near(widthBound.left, 1.7157287447533993, 'left when the padded width sets the cap');
  // The cap settled at 5.857, below the 10 of the bottom-left corner, so that corner is still
  // clamped at the fixed point — a solver measuring the width off `top + bottom` settles at
  // 5 / (1 - S) = 7.071 instead and pads by 2.071.
  assert.ok(widthBound.top < 2, 'the padded width, not the padded height, bounded the cap');

  // The cap is set by the SMALLER dimension, so a taller box with the same width answers the same.
  assert.deepStrictEqual(cornerRadiiToPadding({ width: 10, height: 30 }, [20, 2, 2, 2]), mixed);
  // ...and a wider box with the same height, i.e. min not max, and not width alone.
  assert.deepStrictEqual(cornerRadiiToPadding({ width: 30, height: 10 }, [20, 2, 2, 2]), mixed);
  // Widening past the small dimension does change the answer, so the cap is live.
  assert.notDeepStrictEqual(cornerRadiiToPadding({ width: 30, height: 30 }, [20, 2, 2, 2]), mixed);

  // Exactly at the cap: nothing is clamped, so the early return applies and the answer is the
  // plain sagitta. This is the `<=` boundary of the "nothing was capped" test.
  const atCap = cornerRadiiToPadding({ width: 10, height: 10 }, [5, 5, 5, 5]);
  for (const side of ['top', 'right', 'bottom', 'left']) near(atCap[side], 5 * S, `at-cap ${side}`);
  // One step over it, and the solver runs.
  const overCap = cornerRadiiToPadding({ width: 10, height: 10 }, [5.5, 5.5, 5.5, 5.5]);
  assert.ok(overCap.top > 5 * S, 'a radius above the cap is solved for, not clamped and returned');
}

// --- shape resolution -----------------------------------------------------------------------------
{
  const circleNode = { sh: NODE_SHAPE.circle, sq: false };
  const boxNode = { sh: NODE_SHAPE.box, sq: false };
  const starNode = { sh: 'star', sq: false };
  const squareStar = { sh: 'star', sq: true };

  // forced: the group's shape wins, whatever the node says.
  assert.strictEqual(resolveNodeShape(circleNode, true, false, 'rectangle'), NODE_SHAPE.box);
  assert.strictEqual(resolveNodeShape(boxNode, true, false, 'circle'), NODE_SHAPE.circle);
  assert.strictEqual(resolveNodeShape(boxNode, true, false, undefined), NODE_SHAPE.circle);
  // forced outranks restricted.
  assert.strictEqual(resolveNodeShape(circleNode, true, true, 'rectangle'), NODE_SHAPE.box);

  // restricted: only a circle survives as a circle.
  assert.strictEqual(resolveNodeShape(circleNode, false, true, 'rectangle'), NODE_SHAPE.circle);
  assert.strictEqual(resolveNodeShape(boxNode, false, true, 'circle'), NODE_SHAPE.box);
  assert.strictEqual(resolveNodeShape(starNode, false, true, 'circle'), NODE_SHAPE.box);
  // ...and `sq` is ignored while restricted.
  assert.strictEqual(resolveNodeShape({ sh: 'star', sq: true }, false, true, ''), NODE_SHAPE.box);

  // explicit: the node names one of the two shapes.
  assert.strictEqual(resolveNodeShape(circleNode, false, false, 'rectangle'), NODE_SHAPE.circle);
  assert.strictEqual(resolveNodeShape(boxNode, false, false, 'circle'), NODE_SHAPE.box);
  // an explicit shape outranks `sq`.
  assert.strictEqual(resolveNodeShape({ sh: NODE_SHAPE.circle, sq: true }, false, false, ''), NODE_SHAPE.circle);

  // inferred: square -> box, otherwise circle.
  assert.strictEqual(resolveNodeShape(squareStar, false, false, 'rectangle'), NODE_SHAPE.box);
  assert.strictEqual(resolveNodeShape(starNode, false, false, 'rectangle'), NODE_SHAPE.circle);
  assert.strictEqual(resolveNodeShape({}, false, false, ''), NODE_SHAPE.circle);
}

// --- combo state ----------------------------------------------------------------------------------
{
  assert.strictEqual(isOpenCombo({ _combo: { open: true } }), true);
  // False rather than undefined: the result is fed to `||` chains and compared strictly.
  assert.strictEqual(isOpenCombo({ _combo: { open: false } }), false);
  assert.strictEqual(isOpenCombo({ _combo: {} }), false);
  assert.strictEqual(isOpenCombo({}), false);
  // A truthy non-boolean `open` is passed through as given by the artifact's `||`.
  assert.strictEqual(isOpenCombo({ _combo: { open: 1 } }), 1);
}

// --- the corrected dimension predicate ------------------------------------------------------------
{
  // TRUE for a real number. The pre-correction port answered false here, and this is the assertion
  // that catches it being put back.
  assert.strictEqual(hasUsableDimensions(0), true);
  assert.strictEqual(hasUsableDimensions(42), true);
  assert.strictEqual(hasUsableDimensions(-7.5), true);
  assert.strictEqual(hasUsableDimensions(Infinity), true);
  // TRUE for the sentinel.
  assert.strictEqual(hasUsableDimensions('auto'), true);
  // FALSE only when the dimension is missing, non-numeric, or NaN.
  assert.strictEqual(hasUsableDimensions(NaN), false);
  assert.strictEqual(hasUsableDimensions(undefined), false);
  assert.strictEqual(hasUsableDimensions(null), false);
  assert.strictEqual(hasUsableDimensions('40'), false);
  assert.strictEqual(hasUsableDimensions('AUTO'), false);
  assert.strictEqual(hasUsableDimensions({}), false);
  // The artifact's comparison is strict (`'auto' === t.w`), so an object that merely stringifies to
  // `'auto'` is not usable. A `==` here would accept it.
  assert.strictEqual(hasUsableDimensions({ toString: () => 'auto' }), false);
  assert.strictEqual(hasUsableDimensions(['auto']), false);
}

// --- effective scale factor -----------------------------------------------------------------------
{
  // Both dimensions usable -> the node sizes itself -> factor forced to 1, NOT `e`. This is the
  // consumer the inverted predicate got wrong for every explicitly sized node.
  assert.strictEqual(effectiveScaleFactor({ w: 10, h: 10, e: 3 }), 1);
  assert.strictEqual(effectiveScaleFactor({ w: 'auto', h: 'auto', e: 3 }), 1);
  assert.strictEqual(effectiveScaleFactor({ w: 10, h: 'auto', e: 3 }), 1);

  // One dimension missing -> it does not size itself -> its own factor applies.
  assert.strictEqual(effectiveScaleFactor({ w: 10, e: 3 }), 3);
  assert.strictEqual(effectiveScaleFactor({ h: 10, e: 3 }), 3);
  assert.strictEqual(effectiveScaleFactor({ w: NaN, h: 10, e: 3 }), 3);
  assert.strictEqual(effectiveScaleFactor({ e: 2.5 }), 2.5);
  // ...defaulting to 1 when the factor is absent or zero.
  assert.strictEqual(effectiveScaleFactor({}), 1);
  assert.strictEqual(effectiveScaleFactor({ e: 0 }), 1);

  // An open combo is forced to 1 even with no usable dimensions.
  assert.strictEqual(effectiveScaleFactor({ _combo: { open: true }, e: 3 }), 1);
  assert.strictEqual(effectiveScaleFactor({ _combo: { open: false }, e: 3 }), 3);

  // Both defaults are overridable, and either one alone forces 1.
  assert.strictEqual(effectiveScaleFactor({ e: 3 }, true, false), 1);
  assert.strictEqual(effectiveScaleFactor({ e: 3 }, false, true), 1);
  assert.strictEqual(effectiveScaleFactor({ w: 10, h: 10, e: 3 }, false, false), 3);
}

// --- halo bounds ----------------------------------------------------------------------------------
{
  const scratch = createHaloScratch();
  assert.ok(scratch instanceof Float32Array);
  assert.strictEqual(scratch.length, 6);
  assert.deepStrictEqual(Array.from(scratch), [0, 0, 0, 0, 0, 0]);

  // No halo: the node's own bounds, centred on the origin. Half-extents differ so an x/y swap shows.
  const plain = writeHaloBounds(new Array(6).fill(NaN), undefined, 10, 4);
  assert.deepStrictEqual(plain, [-10, -4, 10, 4, 0, 0]);
  assert.deepStrictEqual(writeHaloBounds(new Array(6).fill(NaN), null, 10, 4), [-10, -4, 10, 4, 0, 0]);

  // With a halo: `dx`/`dy` are PERCENTAGES of the half-extents, `e` scales them. Every value in the
  // fixture is distinct and `dy` is negative, so a sign flip or an axis swap changes the tuple.
  const out = writeHaloBounds(new Array(6).fill(NaN), { dx: 50, dy: -25, e: 2 }, 10, 4);
  assert.deepStrictEqual(out, [-15, -9, 25, 7, 5, -1]);

  // A zero-offset, unit-scale halo reduces to the node's bounds — asserted separately so the
  // fixture above is never the only evidence.
  assert.deepStrictEqual(
    writeHaloBounds(new Array(6).fill(NaN), { dx: 0, dy: 0, e: 1 }, 10, 4),
    [-10, -4, 10, 4, 0, 0],
  );
  // `e` of 0 collapses the halo to its offset centre.
  assert.deepStrictEqual(
    writeHaloBounds(new Array(6).fill(NaN), { dx: 100, dy: 100, e: 0 }, 10, 4),
    [10, 4, 10, 4, 10, 4],
  );

  // `out` is returned, written in place, and only the first six slots are touched.
  const target = new Array(8).fill(99);
  assert.strictEqual(writeHaloBounds(target, { dx: 50, dy: -25, e: 2 }, 10, 4), target);
  assert.deepStrictEqual(target, [-15, -9, 25, 7, 5, -1, 99, 99]);
}

console.log('core-node-shape: all assertions passed');
