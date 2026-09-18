/**
 * Persisted suite for `src/anchorTransforms.js` (6 importers).
 *
 * Six renderers depend on this module, and everything it does is either a mutating write into a
 * caller-supplied buffer or a deliberate asymmetry. Neither survives casual tidying, so the suite leans
 * hard on the parts that look like mistakes and are not:
 *
 *  - **`transformSegmentByAnchor` does not rotate.** The point and rectangle versions do. This one only
 *    translates and hands the angle back in `out[4]` for the caller to apply. Preserved deviation, GAPS.md
 *    §5 -- adding the "missing" rotation would double-apply it.
 *  - **The net rotation is by `+angle`, not `-angle`.** The trig is taken of `-angle` and substituted into a
 *    transposed matrix, so the signs cancel. The original doc comment said `-angle`; that was a misreading
 *    of the code, corrected in the source and pinned numerically here.
 *  - **`add` advances the read cursor**, so a list can be built and walked in one pass and `getPrevious`
 *    returns the shape just added. `reset` keeps the anchors and keeps `dirty`.
 *  - **`isOutsideViewport` is deliberately conservative** -- it tests each edge independently, so a segment
 *    crossing a corner diagonally is reported visible even when it is not. A false "visible" wastes a draw;
 *    a false "hidden" loses something the user should see.
 *
 * The anchor buffer double below reproduces the real `createAnchorBuffer` contract, including that `add()`
 * may REALLOCATE the backing array, which is why `setAnchorPosition` must call `getData()` after `add()`.
 * (Getting a double's initial state wrong is what let a live mutant through in `core-graph-traversal.mjs`,
 * so the growth behaviour is modelled rather than assumed away.)
 *
 * Run: node core-anchor-transforms.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  createShapeList, transformPointByAnchor, transformRectByAnchor,
  transformSegmentByAnchor, isOutsideViewport,
} from '../src/geometry/anchorTransforms.js';

const FLOATS_PER_ANCHOR = 3;

/**
 * A stand-in for `createAnchorBuffer`, matching its contract:
 * `getUsedSize()` before `add()` tells you the offset you are about to claim, `add()` reserves three floats
 * and may replace the backing array, and `getData()` returns whatever the current array is.
 *
 * @param {number} capacity floats before a growth is needed
 */
const createBufferDouble = (capacity = 30) => {
  let data = new Float32Array(capacity);
  let usedSize = 0;
  let reallocations = 0;
  return {
    getData: () => data,
    add() {
      if (usedSize + FLOATS_PER_ANCHOR > data.length) {
        const previous = data;
        data = new Float32Array(Math.max(data.length * 2, FLOATS_PER_ANCHOR));
        data.set(previous);
        reallocations++;
      }
      usedSize += FLOATS_PER_ANCHOR;
    },
    getUsedSize: () => usedSize,
    reallocations: () => reallocations,
  };
};

/** A viewport double for `isOutsideViewport`. `scale` is applied to width and height. */
const createViewport = (width, height, scale = 1) => ({
  scale: n => n * scale,
  width: () => width,
  height: () => height,
});

/**
 * Rounds for comparison, normalising `-0` to `0`.
 *
 * The `-0` matters: `assert.deepStrictEqual` distinguishes the two, and the rotation path genuinely
 * produces `-0` for a component that cancels (`1 * cos(-pi/2)` is `-0`), while the zero-angle shortcut
 * produces `+0`. That asymmetry is real but has no effect on any renderer -- `-0 === 0`, and it draws at the
 * same pixel -- so it is normalised here and recorded rather than asserted over. The one place the sign IS
 * checked is the zero-angle shortcut, which must not leak `-0` where the unrotated value is exactly zero.
 */
const round = (values, places = 6) => [...values].map(v => Number(v.toFixed(places)) + 0);

// --- createShapeList: the list as a cursor ---------------------------------------------------------
{
  const list = createShapeList(createBufferDouble());
  // The documented initial state. `positionIndex` is three unassigned slots, and the flags start where the
  // renderer expects them.
  assert.deepStrictEqual(list.positionIndex, [-1, -1, -1], 'three unassigned anchor slots');
  assert.strictEqual(list.bg, false);
  assert.strictEqual(list.gh, false);
  assert.strictEqual(list.dirty, 0);
  assert.strictEqual(list.hiddenByGenerator, false);
  assert.strictEqual(list.isHitTested, true, 'hit tested unless told otherwise');
}
{
  // ADD ADVANCES THE READ CURSOR. This is the module's central oddity: after adding, `getPrevious` returns
  // the shape just added and `getNext` is already past the end. It is what lets a caller build and walk in
  // one pass, and a "fix" that left the cursor at 0 would make `getPrevious` return null mid-build.
  // A fresh list per case, because every read here MOVES the cursor and so changes the fixture. Bundling
  // them into one sequence is what made an earlier version of this block assert the wrong values.
  const built = createShapeList(createBufferDouble());
  assert.strictEqual(built.getPrevious(), null, 'nothing added yet: null, not undefined');
  built.add('a');
  assert.strictEqual(built.getPrevious(), 'a', 'the shape just added is "previous"');
  built.add('b');
  assert.strictEqual(built.getPrevious(), 'b', 'and again after the next add');
}
{
  // `getNext` immediately after `add` is already past the end, precisely because `add` advanced the cursor.
  const list = createShapeList(createBufferDouble());
  list.add('a');
  assert.strictEqual(list.getNext(), undefined, 'the cursor is level with the write position');
}
{
  // Rewinding makes the whole list readable again -- how shapes are re-read for hit testing after drawing.
  const list = createShapeList(createBufferDouble());
  list.add('a');
  list.add('b');
  list.goToBeginning();
  assert.strictEqual(list.getNext(), 'a');
  assert.strictEqual(list.getNext(), 'b');
  assert.strictEqual(list.getNext(), undefined, 'then off the end');
  // `getPrevious` is a raw read at `cursor - 1` with no bound check, so once the cursor has run past the
  // end it reports `undefined` rather than the last shape. Only the empty-list case returns `null`.
  assert.strictEqual(list.getPrevious(), undefined, 'no clamping at the top');
}
{
  // A read between two adds is not neutral: `getNext` advances the cursor, so the following `add` leaves
  // `getPrevious` pointing at a gap. Recorded because it is the trap the earlier fixture fell into, and
  // because it shows the cursor is genuinely shared between reading and writing rather than two counters.
  const list = createShapeList(createBufferDouble());
  list.add('a');
  list.getNext();
  list.add('b');
  assert.strictEqual(list.getPrevious(), undefined, 'the interleaved read left the cursor ahead');
  list.goToBeginning();
  assert.deepStrictEqual([list.getNext(), list.getNext()], ['a', 'b'], 'though both shapes are stored');
}
{
  // `dirty` tracks the count as of the last mutation, so the renderer can compare it against its own
  // record. It is a count, not a boolean.
  const list = createShapeList(createBufferDouble());
  list.add('a');
  assert.strictEqual(list.dirty, 1);
  list.add('b');
  assert.strictEqual(list.dirty, 2);
}
{
  // RESET KEEPS THE ANCHORS AND KEEPS `dirty`. It clears the count, the cursor, and `hiddenByGenerator`,
  // and nothing else -- the whole point is to reuse the slots next frame rather than reallocate.
  const buffer = createBufferDouble();
  const list = createShapeList(buffer);
  list.add('a');
  list.add('b');
  list.setAnchorPosition(5, 6, 0, 0);
  list.hiddenByGenerator = true;
  list.bg = true;
  list.isHitTested = false;
  const anchorOffset = list.positionIndex[0];

  list.reset();

  assert.strictEqual(list.hiddenByGenerator, false, 'cleared');
  assert.deepStrictEqual(list.positionIndex, [anchorOffset, -1, -1], 'anchors deliberately kept');
  assert.deepStrictEqual(list.getAnchorPosition(0), { x: 5, y: 6 }, 'and still readable');
  assert.strictEqual(list.dirty, 2, 'dirty is NOT reset -- it still reads 2 after emptying');
  assert.strictEqual(list.bg, true, 'nor are the layer flags');
  assert.strictEqual(list.isHitTested, false);
  // The count is what was cleared: nothing is visited, and the cursor is rewound.
  let visited = 0;
  list.forEach(() => { visited++; });
  assert.strictEqual(visited, 0, 'the list is empty');
  assert.strictEqual(list.getNext(), 'a',
    'though the backing array is NOT cleared, so a stale slot is still readable past the count');
}
{
  // Slots are reused rather than reallocated: adding after a reset overwrites index 0.
  const list = createShapeList(createBufferDouble());
  list.add('a');
  list.reset();
  list.add('z');
  const seen = [];
  list.forEach(shape => seen.push(shape));
  assert.deepStrictEqual(seen, ['z'], 'one shape, in the reused slot');
  assert.strictEqual(list.dirty, 1);
}
{
  // `forEach` walks the whole list independently of the cursor, and does not disturb it.
  const list = createShapeList(createBufferDouble());
  ['a', 'b', 'c'].forEach(shape => list.add(shape));
  list.goToBeginning();
  list.getNext();
  const seen = [];
  list.forEach(shape => seen.push(shape));
  assert.deepStrictEqual(seen, ['a', 'b', 'c'], 'all of them, from the start');
  assert.strictEqual(list.getNext(), 'b', 'and the cursor is where it was');
}

// --- setAnchorPosition: claiming space in the shared buffer ----------------------------------------
{
  // The offset comes from `getUsedSize()` BEFORE `add()`, which is how the caller learns the slot it just
  // claimed. Two lists therefore get non-overlapping offsets in one shared buffer.
  const buffer = createBufferDouble();
  const first = createShapeList(buffer);
  const second = createShapeList(buffer);
  first.setAnchorPosition(1, 2, 0, 0);
  second.setAnchorPosition(3, 4, 0, 0);
  assert.strictEqual(first.positionIndex[0], 0, 'the first claim is at 0');
  assert.strictEqual(second.positionIndex[0], FLOATS_PER_ANCHOR, 'the second is three floats along');
  assert.deepStrictEqual(first.getAnchorPosition(0), { x: 1, y: 2 });
  assert.deepStrictEqual(second.getAnchorPosition(0), { x: 3, y: 4 }, 'no overlap');
}
{
  // Three independent slots on one list, each claiming its own space, stored as [x, y, angle].
  const buffer = createBufferDouble();
  const list = createShapeList(buffer);
  list.setAnchorPosition(1, 2, 0.5, 0);
  list.setAnchorPosition(3, 4, 1.5, 2);
  assert.deepStrictEqual(list.positionIndex, [0, -1, FLOATS_PER_ANCHOR], 'slot 1 was never claimed');
  assert.deepStrictEqual(list.getAnchorPosition(0), { x: 1, y: 2 });
  assert.ok(Math.abs(list.getAnchorAngle(0) - 0.5) < 1e-6);
  assert.deepStrictEqual(list.getAnchorPosition(2), { x: 3, y: 4 });
  assert.ok(Math.abs(list.getAnchorAngle(2) - 1.5) < 1e-6);
}
{
  // Re-setting an already-claimed slot OVERWRITES IN PLACE and claims nothing new. This is what makes it
  // safe to call every frame.
  const buffer = createBufferDouble();
  const list = createShapeList(buffer);
  list.setAnchorPosition(1, 2, 0, 0);
  assert.strictEqual(buffer.getUsedSize(), FLOATS_PER_ANCHOR);
  list.setAnchorPosition(9, 8, 7, 0);
  assert.strictEqual(buffer.getUsedSize(), FLOATS_PER_ANCHOR, 'no second claim');
  assert.strictEqual(list.positionIndex[0], 0, 'same offset');
  assert.deepStrictEqual(list.getAnchorPosition(0), { x: 9, y: 8 });
  assert.strictEqual(list.getAnchorAngle(0), 7);
}
{
  // THE getData() ORDERING. `add()` may replace the backing array, so `getData()` has to be called after
  // it -- a hoisted read would write the anchor into the abandoned buffer and silently lose it.
  //
  // Forced here with a buffer sized to exactly one anchor, so the second claim reallocates.
  const buffer = createBufferDouble(FLOATS_PER_ANCHOR);
  const first = createShapeList(buffer);
  const second = createShapeList(buffer);
  first.setAnchorPosition(1, 2, 0, 0);
  assert.strictEqual(buffer.reallocations(), 0, 'the first claim fits');
  second.setAnchorPosition(3, 4, 0, 0);
  assert.strictEqual(buffer.reallocations(), 1, 'the second forces a growth');
  // Both anchors must be readable from the NEW array: the old one was copied forward, and the new write
  // landed in the current array rather than the discarded one.
  assert.deepStrictEqual(first.getAnchorPosition(0), { x: 1, y: 2 }, 'the pre-growth anchor survived');
  assert.deepStrictEqual(second.getAnchorPosition(0), { x: 3, y: 4 }, 'and the post-growth one landed');
}
{
  // `dirty` is set to the SHAPE COUNT by `setAnchorPosition`, not incremented -- so moving an anchor on a
  // list with no shapes leaves it at 0.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(1, 2, 0, 0);
  assert.strictEqual(list.dirty, 0, 'no shapes, so nothing for the renderer to redraw');
  list.add('a');
  list.setAnchorPosition(3, 4, 0, 0);
  assert.strictEqual(list.dirty, 1);
}
{
  // ASYMMETRY WORTH RECORDING: `setAnchorPosition` writes through the CLOSED-OVER `anchorBuffer`, while
  // `getAnchorPosition` and `getAnchorAngle` read through the PUBLIC `list.anchorBuffer` property. They are
  // the same object as constructed, so this is invisible in normal use -- but reassigning the property
  // splits reads from writes rather than redirecting both.
  //
  // Transcribed as found. There is no call site in `src/` that reassigns it, so there is no evidence about
  // intent, and "unifying" the two would be a behaviour change made on a guess.
  const original = createBufferDouble();
  const replacement = createBufferDouble();
  const list = createShapeList(original);
  list.setAnchorPosition(1, 2, 0, 0);
  replacement.add();
  list.anchorBuffer = replacement;
  list.setAnchorPosition(9, 9, 0, 0);
  assert.deepStrictEqual(list.getAnchorPosition(0), { x: 0, y: 0 },
    'the read follows the swapped-in buffer, which never received the write');
  assert.strictEqual(original.getData()[0], 9, 'the write went to the original');
}

// --- transformPointByAnchor -----------------------------------------------------------------------
{
  // With no anchor the point passes through unchanged, with an angle of 0. Both the "no slot" and the
  // "slot never claimed" routes must behave this way.
  const out = [9, 9, 9];
  const list = createShapeList(createBufferDouble());
  transformPointByAnchor(out, 3, 4, list, -1);
  assert.deepStrictEqual(out, [3, 4, 0], 'slot -1: unchanged');
  transformPointByAnchor(out, 5, 6, list, 0);
  assert.deepStrictEqual(out, [5, 6, 0], 'slot 0, never claimed: also unchanged');
  // Any slot at or below -1 counts as absent.
  transformPointByAnchor(out, 7, 8, list, -5);
  assert.deepStrictEqual(out, [7, 8, 0]);
}
{
  // A pure translation: with a zero angle the rotation is skipped and the anchor is simply added.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(100, 200, 0, 0);
  const out = [0, 0, 0];
  transformPointByAnchor(out, 3, 4, list, 0);
  assert.deepStrictEqual(out, [103, 204, 0], 'translated, angle passed through as 0');
}
{
  // THE ROTATION IS BY +angle. The trig is taken of `-angle`, but the matrix is transposed relative to the
  // usual arrangement, so the two sign flips cancel. The concrete statement -- `(1, 0)` maps to
  // `(cos a, sin a)` -- is what pins the direction, and it is the check that showed the original
  // "rotation by -angle" comment to be a misreading.
  const buffer = createBufferDouble();
  const list = createShapeList(buffer);
  const angle = Math.PI / 6;
  list.setAnchorPosition(0, 0, angle, 0);
  const out = [0, 0, 0];
  transformPointByAnchor(out, 1, 0, list, 0);
  assert.deepStrictEqual(round(out.slice(0, 2)), round([Math.cos(angle), Math.sin(angle)]),
    '(1,0) -> (cos a, sin a), i.e. rotation by +a');
  assert.ok(Math.abs(out[2] - angle) < 1e-6, 'and the angle is handed back');
  // A quarter turn, where a sign error is unmistakable: (1,0) -> (0,1), not (0,-1).
  list.setAnchorPosition(0, 0, Math.PI / 2, 1);
  transformPointByAnchor(out, 1, 0, list, 1);
  assert.deepStrictEqual(round(out.slice(0, 2)), [0, 1], 'a quarter turn takes +x to +y');
  // And the other axis, so the full matrix is pinned rather than one column.
  transformPointByAnchor(out, 0, 1, list, 1);
  assert.deepStrictEqual(round(out.slice(0, 2)), [-1, 0], 'and +y to -x');
}
{
  // ROTATE THEN TRANSLATE, in that order. The reverse order gives a different point whenever both are
  // non-zero, so an asymmetric fixture separates them: rotating (1,0) a quarter turn gives (0,1), then
  // translating by (10, 20) gives (10, 21). Translating first would give (0, 11) rotated -> (-11, 0)...
  // wholly different.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(10, 20, Math.PI / 2, 0);
  const out = [0, 0, 0];
  transformPointByAnchor(out, 1, 0, list, 0);
  assert.deepStrictEqual(round(out.slice(0, 2)), [10, 21], 'rotation is about the origin, then translate');
}
{
  // A zero angle SKIPS the trig, and must give exactly the same answer as the rotation path would. Pinned
  // because the shortcut is an optimisation whose equivalence is easy to break: `Math.sin(-0)` is `-0`,
  // and the untaken branch must not introduce a signed zero either.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(7, 8, 0, 0);
  const out = [0, 0, 0];
  transformPointByAnchor(out, 3, 4, list, 0);
  assert.deepStrictEqual(out, [10, 12, 0]);
  assert.ok(!Object.is(out[0], -0) && !Object.is(out[1], -0), 'no signed zero leaks through');
  //
  // TWO EQUIVALENT MUTANTS, recorded rather than chased: deleting the `if (angle)` shortcut from either
  // this function or `transformRectByAnchor` -- always doing the trig -- cannot be separated by any
  // meaningful fixture, and the reason is worth writing down because it is not obvious.
  //
  // `Math.cos(-0)` is `1` and `Math.sin(-0)` is `-0`, so the rotation collapses to
  // `x * 1 + y * -0` = `x` and `y * 1 - x * -0` = `y`. Exact, not approximate: multiplying by `-0` and
  // adding gives the original back for every finite input. Verified across positive, negative, and
  // zero-component points.
  //
  // The ONLY input that separates them is `(-0, -0)`, where the shortcut preserves `-0` and the rotation
  // path yields `+0`. Since `-0 === 0` and both round to the same pixel, no renderer -- and no honest
  // assertion -- can tell. So the shortcut is a pure optimisation worth two trig calls per shape per frame,
  // and asserting over it would mean asserting the sign of zero, which pins nothing anyone depends on.
}
{
  // Writes in place into the caller's array and returns nothing -- the whole point is to avoid allocating
  // per shape per frame.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(1, 1, 0, 0);
  const out = [0, 0, 0, 'untouched'];
  assert.strictEqual(transformPointByAnchor(out, 1, 1, list, 0), undefined, 'no return value');
  assert.deepStrictEqual(out, [2, 2, 0, 'untouched'], 'writes exactly three slots');
}

// --- transformRectByAnchor ------------------------------------------------------------------------
{
  // Eight values: TL, TR, BL, BR. With no anchor the rectangle is expanded into corners unchanged, which
  // is the conversion callers rely on even in the untransformed case.
  const out = new Array(8).fill(99);
  const list = createShapeList(createBufferDouble());
  transformRectByAnchor(out, 1, 2, 3, 4, list, -1);
  assert.deepStrictEqual(out, [1, 2, 3, 2, 1, 4, 3, 4], 'TL, TR, BL, BR');
  // Unclaimed slot takes the same route.
  transformRectByAnchor(out, 0, 0, 1, 1, list, 0);
  assert.deepStrictEqual(out, [0, 0, 1, 0, 0, 1, 1, 1]);
}
{
  // A pure translation moves all four corners by the anchor.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(10, 20, 0, 0);
  const out = new Array(8).fill(0);
  transformRectByAnchor(out, 1, 2, 3, 4, list, 0);
  assert.deepStrictEqual(out, [11, 22, 13, 22, 11, 24, 13, 24]);
}
{
  // A ROTATED RECTANGLE IS NO LONGER AXIS-ALIGNED, which is why four corners are reported rather than two
  // bounds. A quarter turn of the unit square makes that concrete and pins each corner to the right slot:
  // every corner (x,y) becomes (-y, x), so TL(0,0)->(0,0), TR(1,0)->(0,1), BL(0,1)->(-1,0), BR(1,1)->(-1,1).
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(0, 0, Math.PI / 2, 0);
  const out = new Array(8).fill(0);
  transformRectByAnchor(out, 0, 0, 1, 1, list, 0);
  assert.deepStrictEqual(round(out), [0, 0, 0, 1, -1, 0, -1, 1]);
  // The two diagonals still bisect each other, which is true of any affine image of a rectangle and would
  // break if a single corner were computed with a transposed term.
  const midpoint = (ax, ay, bx, by) => [(ax + bx) / 2, (ay + by) / 2];
  assert.deepStrictEqual(
    round(midpoint(out[0], out[1], out[6], out[7])),
    round(midpoint(out[2], out[3], out[4], out[5])),
    'TL-BR and TR-BL share a midpoint',
  );
}
{
  // A rotation by a non-special angle, checked against `transformPointByAnchor` corner by corner. That is
  // an independent derivation rather than a restatement: if the two functions disagree about any corner,
  // one of them has a transposed term.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(13, 17, 0.7, 0);
  const rect = new Array(8).fill(0);
  transformRectByAnchor(rect, 2, 3, 11, 19, list, 0);
  const corners = [[2, 3], [11, 3], [2, 19], [11, 19]];
  corners.forEach(([x, y], index) => {
    const point = [0, 0, 0];
    transformPointByAnchor(point, x, y, list, 0);
    assert.deepStrictEqual(round(rect.slice(index * 2, index * 2 + 2)), round(point.slice(0, 2)),
      `corner ${index} agrees with transformPointByAnchor`);
  });
  // Rotation preserves side lengths, so the transformed rectangle still has the original's dimensions.
  const distance = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
  assert.ok(Math.abs(distance(rect[0], rect[1], rect[2], rect[3]) - 9) < 1e-6, 'the width survives');
  assert.ok(Math.abs(distance(rect[0], rect[1], rect[4], rect[5]) - 16) < 1e-6, 'and the height');
}
{
  // Writes exactly eight slots, in place.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(0, 0, 0, 0);
  const out = [...new Array(8).fill(0), 'untouched'];
  assert.strictEqual(transformRectByAnchor(out, 0, 0, 1, 1, list, 0), undefined);
  assert.strictEqual(out[8], 'untouched');
}

// --- transformSegmentByAnchor: the preserved deviation --------------------------------------------
{
  // No anchor: passes through, angle 0.
  const out = new Array(5).fill(9);
  const list = createShapeList(createBufferDouble());
  transformSegmentByAnchor(out, 1, 2, 3, 4, list, -1);
  assert.deepStrictEqual(out, [1, 2, 3, 4, 0]);
  transformSegmentByAnchor(out, 5, 6, 7, 8, list, 0);
  assert.deepStrictEqual(out, [5, 6, 7, 8, 0], 'unclaimed slot too');
}
{
  // IT DOES NOT ROTATE -- the deviation. With a non-zero angle it still only translates, and reports the
  // angle in out[4] for the caller to apply.
  //
  // The fixture is chosen so a rotation would be unmistakable: a quarter turn of (1,0)-(2,0) about the
  // origin would give (0,1)-(0,2), so the answer would be (10,21)-(10,22) instead of (11,20)-(12,20).
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(10, 20, Math.PI / 2, 0);
  const out = new Array(5).fill(0);
  transformSegmentByAnchor(out, 1, 0, 2, 0, list, 0);
  assert.deepStrictEqual(round(out.slice(0, 4)), [11, 20, 12, 20], 'translated only, NOT rotated');
  assert.ok(Math.abs(out[4] - Math.PI / 2) < 1e-6, 'the angle is handed back for the caller to apply');
  // Stated as a property: the segment keeps its original direction, which rotating would change. This is
  // the assertion that fails if someone "completes" the function by adding a rotation.
  const before = Math.atan2(0 - 0, 2 - 1);
  const after = Math.atan2(out[3] - out[1], out[2] - out[0]);
  assert.ok(Math.abs(before - after) < 1e-12, 'direction unchanged by the transform');
  // And its length, which a rotation would also preserve -- so length alone could not tell them apart.
  // Recorded so nobody weakens the direction check to a length check.
  assert.ok(Math.abs(Math.hypot(out[2] - out[0], out[3] - out[1]) - 1) < 1e-12);
}
{
  // Both endpoints move by the SAME anchor offset, so the segment translates rigidly.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(5, 7, 0, 0);
  const out = new Array(5).fill(0);
  transformSegmentByAnchor(out, 1, 2, 3, 4, list, 0);
  assert.deepStrictEqual(out.slice(0, 4), [6, 9, 8, 11]);
  assert.strictEqual(out[4], 0);
}
{
  // Writes exactly five slots.
  const list = createShapeList(createBufferDouble());
  list.setAnchorPosition(0, 0, 0, 0);
  const out = [...new Array(5).fill(0), 'untouched'];
  assert.strictEqual(transformSegmentByAnchor(out, 0, 0, 1, 1, list, 0), undefined);
  assert.strictEqual(out[5], 'untouched');
}

// --- isOutsideViewport ----------------------------------------------------------------------------
{
  const viewport = createViewport(100, 50);
  // Wholly inside: visible.
  assert.strictEqual(isOutsideViewport(10, 10, 20, 20, 0, viewport), false);
  // Wholly off each side in turn. All four edges need their own case, since each is a separate clause.
  assert.strictEqual(isOutsideViewport(-20, 10, -10, 20, 0, viewport), true, 'off left');
  assert.strictEqual(isOutsideViewport(10, -20, 20, -10, 0, viewport), true, 'off top');
  assert.strictEqual(isOutsideViewport(110, 10, 120, 20, 0, viewport), true, 'off right');
  assert.strictEqual(isOutsideViewport(10, 60, 20, 70, 0, viewport), true, 'off bottom');
}
{
  // BOTH endpoints must be off the SAME side. A segment straddling an edge is visible.
  const viewport = createViewport(100, 50);
  assert.strictEqual(isOutsideViewport(-10, 10, 10, 20, 0, viewport), false, 'crosses the left edge');
  assert.strictEqual(isOutsideViewport(90, 10, 110, 20, 0, viewport), false, 'crosses the right edge');
  assert.strictEqual(isOutsideViewport(10, -10, 20, 10, 0, viewport), false, 'crosses the top');
  assert.strictEqual(isOutsideViewport(10, 40, 20, 60, 0, viewport), false, 'crosses the bottom');
  // A segment spanning the whole viewport is obviously visible.
  assert.strictEqual(isOutsideViewport(-50, 25, 150, 25, 0, viewport), false);
}
{
  // CONSERVATIVE BY DESIGN. Each edge is tested independently, so a segment that passes diagonally beyond
  // a corner -- off the right for one endpoint, off the bottom for the other, but off neither side for
  // both -- is reported VISIBLE even though it never enters the viewport.
  //
  // This is the documented trade: a false "visible" costs one wasted draw, a false "hidden" loses
  // something the user should see. Pinned so that "improving" it into an exact test is a deliberate
  // decision rather than an accident.
  const viewport = createViewport(100, 50);
  const outsideTheCorner = isOutsideViewport(110, 10, 10, 60, 0, viewport);
  assert.strictEqual(outsideTheCorner, false, 'beyond the corner, yet reported visible');
}
{
  // LINE WIDTH IS HALVED and used as a margin on every side, because a stroke straddles its path. A line
  // just off the edge by less than half its width is still partly visible.
  const viewport = createViewport(100, 50);
  // At x = -3 with no width, both endpoints are off the left.
  assert.strictEqual(isOutsideViewport(-3, 10, -3, 20, 0, viewport), true);
  // With width 10 the margin is 5, so -3 + 5 = 2, not below zero: visible.
  assert.strictEqual(isOutsideViewport(-3, 10, -3, 20, 10, viewport), false, 'half the stroke reaches in');
  // The margin applies on the right too, where it is subtracted.
  assert.strictEqual(isOutsideViewport(103, 10, 103, 20, 0, viewport), true);
  assert.strictEqual(isOutsideViewport(103, 10, 103, 20, 10, viewport), false);
  // And top and bottom, so all four margin applications are covered.
  assert.strictEqual(isOutsideViewport(10, -3, 20, -3, 10, viewport), false, 'top margin');
  assert.strictEqual(isOutsideViewport(10, 53, 20, 53, 10, viewport), false, 'bottom margin');
}
{
  // The comparisons are STRICT, so a point exactly on the boundary counts as visible. `x + margin < 0`
  // means x = -margin is not off-left.
  const viewport = createViewport(100, 50);
  assert.strictEqual(isOutsideViewport(0, 10, 0, 20, 0, viewport), false, 'exactly on the left edge');
  assert.strictEqual(isOutsideViewport(100, 10, 100, 20, 0, viewport), false, 'exactly on the right edge');
  assert.strictEqual(isOutsideViewport(-5, 10, -5, 20, 10, viewport), false,
    'exactly a half-width off is still visible');
  // One step further out and it is hidden, which shows the boundary is where it is claimed to be.
  assert.strictEqual(isOutsideViewport(-5.001, 10, -5.001, 20, 10, viewport), true);
}
{
  // THE VIEWPORT'S OWN SCALE IS APPLIED to width and height, so the bounds are in the same space as the
  // incoming coordinates. Doubling the scale doubles the visible region.
  const unscaled = createViewport(100, 50, 1);
  const doubled = createViewport(100, 50, 2);
  assert.strictEqual(isOutsideViewport(150, 10, 160, 20, 0, unscaled), true, 'off right at scale 1');
  assert.strictEqual(isOutsideViewport(150, 10, 160, 20, 0, doubled), false, 'inside at scale 2');
  assert.strictEqual(isOutsideViewport(10, 70, 20, 80, 0, unscaled), true, 'off bottom at scale 1');
  assert.strictEqual(isOutsideViewport(10, 70, 20, 80, 0, doubled), false, 'inside at scale 2');
  // Both width and height are scaled, not just one -- a fixture where the two differ catches a copy-paste
  // that scaled width twice.
  assert.strictEqual(isOutsideViewport(10, 110, 20, 120, 0, doubled), true,
    'past twice the height is still off the bottom');
}

console.log('MODULE: all assertions passed');
