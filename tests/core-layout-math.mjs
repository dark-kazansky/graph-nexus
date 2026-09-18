/**
 * Persisted suite for `src/layoutMath.js` (1 importer).
 *
 * This module implements almost nothing. It is the **reconciliation** between the descriptive names earlier modules
 * were ported under and the original public names the bundle's `wl` object records — so its correctness is entirely a
 * question of whether each alias points at the right implementation.
 *
 * That makes identity the only useful assertion. A suite that called `layoutMath.dot({x:1,y:0}, {x:1,y:0})` and got 1
 * would prove nothing: several of these could be wired to the wrong thing and still return a plausible number, and
 * two of them are documented as *deliberately* counter-intuitive pairings that a reader would "correct":
 *
 *  - **`LinearQuadTree` is `Quadtree`.** The "linear" refers to the Morton/Z-order linearisation it is built on, not
 *    to a different class.
 *  - **`circleIntersecting` is `circumcircle`.** The original public name describes a different operation from the one
 *    performed. The descriptive name stays primary in `delaunay.js` and the original is aliased here, so anyone
 *    reading only this file would reasonably assume the mapping was a mistake.
 *
 * Every entry is therefore checked with `strictEqual` against the module it came from. Nineteen namespace members and
 * seven top-level aliases, each pinned to its source — which is what turns "the mapping table in the doc comment" into
 * something a change can fail.
 *
 * Two things here are not pass-throughs and get real tests:
 *
 *  - **`dot2d` is a reconstruction.** Its declaration was lost, and **nothing in the artifact calls it** — which is
 *    why the loss went unnoticed, since the neighbouring `fastStress` computes its own dot product inline. So there is
 *    no call site to constrain it. The evidence for the reading is positional: it is exported as `dot` beside `unit`
 *    and `lerp2d`, both of which take `{x, y}` points. The assertions below record that as the assumption it is, and
 *    pin the algebraic identities any dot product must satisfy so a wrong-but-plausible variant — a cross product, a
 *    3D dot reading a `z` that is not there — is separated. Checking that evidence turned up a small
 *    correction: the module says `dot` sits "beside `unit` and `lerp2d`, all of which take the same `{x, y}`
 *    points", but `unit` takes two **scalars** and `lerp2d` **mutates in place** and returns nothing. So the
 *    positional argument is narrower than stated, and the suite records what actually holds.
 *  - **`Rect` is a getter, not a value.** Preserved from the artifact. Asserted as a property descriptor, because a
 *    plain value would behave identically at every call site and the difference is only visible here.
 *
 * The namespace also has a **null prototype**, which is worth pinning: it means a lookup of `toString` or
 * `constructor` on it is `undefined` rather than an inherited function, so the object is safe to probe with a
 * user-supplied name.
 *
 * Run: node core-layout-math.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  layoutMath, dot2d,
  LinearQuadTree, unit, lerp2d, circleIntersecting, pointExtents, circleExtents, rectExtents,
} from '../src/layout-core/layoutMath.js';
import { Quadtree, quadtrees } from '../src/geometry/quadtree.js';
import { boxes } from '../src/geometry/box.js';
import { binPacking } from '../src/packing-core/binPacking.js';
import { circlePacking } from '../src/packing-core/circlePacking.js';
import { concavity } from '../src/geometry/concavity.js';
import { dbscan } from '../src/core/dbscan.js';
import { fastStress, radialExtents } from '../src/geometry/enclosingCircle.js';
import {
  ORIGIN, boundsOfBoxes, boundsOfCircles, boundsOfPoints, circumcircle, delaunay, lerpTowards,
  normalise,
} from '../src/geometry/delaunay.js';

// --- the namespace: every member, pinned to its source --------------------------------------------
{
  // Identity, not behaviour. Several of these would return plausible values if wired to the wrong
  // implementation, so `strictEqual` against the source module is the only assertion that means anything.
  const expected = {
    nbody: quadtrees,
    delaunay,
    hull: concavity,
    circlePacking,
    binPacking,
    radialExtents,
    dbscan,
    LinearQuadTree: Quadtree,
    Rect: boxes,
    fastStress,
    origin: ORIGIN,
    unit: normalise,
    dot: dot2d,
    lerp2d: lerpTowards,
    circleIntersecting: circumcircle,
    pointExtents: boundsOfPoints,
    circleExtents: boundsOfCircles,
    rectExtents: boundsOfBoxes,
  };
  for (const [name, implementation] of Object.entries(expected)) {
    assert.strictEqual(layoutMath[name], implementation, `layoutMath.${name}`);
  }
  // THE MEMBERSHIP IS ITSELF THE RECOVERED FACT -- this is the bundle's `wl` object, so a member missing
  // or a member added would both be wrong. Asserted as an exact key set.
  assert.deepStrictEqual(Object.keys(layoutMath).sort(), Object.keys(expected).sort());
  assert.strictEqual(Object.keys(layoutMath).length, 18);
}
{
  // THE TWO COUNTER-INTUITIVE PAIRINGS, called out separately so that "fixing" either has to argue with a
  // test rather than look like tidying up a mistake.
  //
  // `LinearQuadTree` is the `Quadtree` class. "Linear" is the Morton/Z-order linearisation it is built on,
  // not a different structure.
  assert.strictEqual(layoutMath.LinearQuadTree, Quadtree);
  assert.strictEqual(typeof layoutMath.LinearQuadTree, 'function', 'a class, not a namespace');
  assert.notStrictEqual(layoutMath.LinearQuadTree, quadtrees,
    'and NOT the quadtrees namespace, which is `nbody`');
  assert.strictEqual(layoutMath.nbody, quadtrees);

  // `circleIntersecting` performs a CIRCUMCIRCLE. The original public name describes something else; the
  // descriptive name stays primary in delaunay.js and the original is aliased here.
  assert.strictEqual(layoutMath.circleIntersecting, circumcircle);
  assert.strictEqual(typeof layoutMath.circleIntersecting, 'function');
}
{
  // `Rect` IS A GETTER, not a value. Preserved from the artifact -- it behaves identically at every call
  // site, so this is the only place the difference is visible, which is exactly why it needs pinning.
  const descriptor = Object.getOwnPropertyDescriptor(layoutMath, 'Rect');
  assert.strictEqual(typeof descriptor.get, 'function');
  assert.strictEqual('value' in descriptor, false, 'no value slot -- it really is an accessor');
  assert.strictEqual(descriptor.set, undefined, 'read-only');
  // And it resolves to the boxes namespace, consistently across reads.
  assert.strictEqual(layoutMath.Rect, boxes);
  assert.strictEqual(layoutMath.Rect, layoutMath.Rect);
  // Every other member is a plain value, so the getter is the exception rather than the pattern.
  for (const name of Object.keys(layoutMath)) {
    if (name === 'Rect') continue;
    const other = Object.getOwnPropertyDescriptor(layoutMath, name);
    assert.strictEqual('value' in other, true, `${name} is a plain value`);
  }
}
{
  // A NULL PROTOTYPE, so a lookup of an inherited name is `undefined` rather than a function. That makes
  // the namespace safe to probe with a user-supplied key -- which matters, since this object is reached
  // from the public API.
  assert.strictEqual(Object.getPrototypeOf(layoutMath), null);
  for (const inherited of ['toString', 'valueOf', 'constructor', 'hasOwnProperty', 'isPrototypeOf']) {
    assert.strictEqual(layoutMath[inherited], undefined, `${inherited} is not inherited`);
  }
  // `__proto__` is an ordinary miss rather than an accessor, which is the practical consequence.
  assert.strictEqual(layoutMath.__proto__, undefined);
  // It is NOT frozen -- transcribed as found. Worth knowing, since the namespace is publicly reachable.
  assert.strictEqual(Object.isFrozen(layoutMath), false);
}

// --- the top-level aliases ------------------------------------------------------------------------
{
  // Seven names are also re-exported directly, for call sites that use them without the namespace. Each
  // must be the same function the namespace holds -- two routes to one implementation, not two
  // implementations.
  const aliases = {
    LinearQuadTree: [LinearQuadTree, Quadtree, 'LinearQuadTree'],
    unit: [unit, normalise, 'unit'],
    lerp2d: [lerp2d, lerpTowards, 'lerp2d'],
    circleIntersecting: [circleIntersecting, circumcircle, 'circleIntersecting'],
    pointExtents: [pointExtents, boundsOfPoints, 'pointExtents'],
    circleExtents: [circleExtents, boundsOfCircles, 'circleExtents'],
    rectExtents: [rectExtents, boundsOfBoxes, 'rectExtents'],
  };
  for (const [name, [alias, source, member]] of Object.entries(aliases)) {
    assert.strictEqual(alias, source, `the ${name} alias points at its implementation`);
    assert.strictEqual(alias, layoutMath[member], `and agrees with layoutMath.${member}`);
  }
  // `dot2d` is exported under its module-scope name as well, and is the namespace's `dot`. The rename
  // exists because `tensor.js` already exports a `dot` for tensor views, so the two would collide in the
  // barrel -- and the original name is preserved on the namespace rather than lost.
  assert.strictEqual(layoutMath.dot, dot2d);
  // The namespace members WITHOUT a top-level alias are the ones whose descriptive name is already the
  // public one, so there is nothing to reconcile. Asserted as a set so a future addition is deliberate.
  const aliased = new Set(Object.keys(aliases));
  const unaliased = Object.keys(layoutMath).filter(name => !aliased.has(name));
  assert.deepStrictEqual(unaliased.sort(), [
    'Rect', 'binPacking', 'circlePacking', 'dbscan', 'delaunay', 'dot', 'fastStress', 'hull',
    'nbody', 'origin', 'radialExtents',
  ]);
}

// --- dot2d: a reconstruction with no call site ----------------------------------------------------
/*
 * UNVERIFIED, in the sense `core-box.mjs` uses the word. `La`'s declaration was lost and NOTHING in the
 * artifact calls it -- which is why the loss went unnoticed, since the neighbouring `fastStress` computes
 * its own dot product inline.
 *
 * So no call site constrains this. The evidence for the reading is positional: it is exported as `dot`
 * beside `unit` and `lerp2d`, both of which take `{x, y}` points, so a 2D dot product is what belongs
 * there. The assertions below record that assumption and pin the identities any dot product must satisfy,
 * which is what separates it from the plausible alternatives rather than merely restating the formula.
 */
{
  // The formula, on values chosen so that a cross product would give a different answer.
  assert.strictEqual(dot2d({ x: 1, y: 2 }, { x: 3, y: 4 }), 11, '1*3 + 2*4');
  // A CROSS PRODUCT of the same pair is 1*4 - 2*3 = -2, so this input separates the two.
  assert.notStrictEqual(dot2d({ x: 1, y: 2 }, { x: 3, y: 4 }), -2);
  // And a version that only multiplied the x components would give 3.
  assert.notStrictEqual(dot2d({ x: 1, y: 2 }, { x: 3, y: 4 }), 3);
}
{
  // SYMMETRIC. Any dot product is, and a cross product is antisymmetric -- so this is a second, structural
  // separation from the most likely wrong reading.
  const pairs = [[{ x: 1, y: 2 }, { x: 3, y: 4 }], [{ x: -1, y: 5 }, { x: 2, y: -3 }]];
  for (const [a, b] of pairs) {
    assert.strictEqual(dot2d(a, b), dot2d(b, a));
  }
}
{
  // ORTHOGONAL vectors give zero, PARALLEL ones give the product of the magnitudes, and a vector with
  // itself gives its squared length. Together these are the geometric content, and they hold for the 2D
  // dot product and for nothing else of the same shape.
  assert.strictEqual(dot2d({ x: 1, y: 0 }, { x: 0, y: 1 }), 0, 'orthogonal');
  assert.strictEqual(dot2d({ x: 3, y: 4 }, { x: -4, y: 3 }), 0, 'and a rotated pair');
  assert.strictEqual(dot2d({ x: 3, y: 4 }, { x: 3, y: 4 }), 25, 'the squared length');
  assert.strictEqual(dot2d({ x: 1, y: 1 }, { x: 2, y: 2 }), 4, 'parallel');
  assert.strictEqual(dot2d({ x: 1, y: 0 }, { x: -1, y: 0 }), -1, 'antiparallel is negative');
  // Bilinear: scaling one argument scales the result.
  assert.strictEqual(dot2d({ x: 2, y: 4 }, { x: 3, y: 4 }), 2 * dot2d({ x: 1, y: 2 }, { x: 3, y: 4 }));
  // The zero vector annihilates.
  assert.strictEqual(dot2d({ x: 0, y: 0 }, { x: 99, y: -99 }), 0);
}
{
  // TWO COMPONENTS ONLY. A `z` on either argument is ignored, which is the assertion that would fail if
  // this were quietly generalised to three dimensions -- a change that would look harmless and would break
  // nothing else, since nothing calls it.
  assert.strictEqual(dot2d({ x: 1, y: 0, z: 100 }, { x: 1, y: 0, z: 100 }), 1);
  assert.strictEqual(dot2d.length, 2, 'two arguments');
  // A missing component gives NaN rather than treating it as zero -- there is no defaulting, which is
  // consistent with the other point functions in `delaunay.js`.
  assert.ok(Number.isNaN(dot2d({ x: 1 }, { x: 1, y: 1 })));
  assert.ok(Number.isNaN(dot2d({ x: 1, y: 1 }, {})));
}
{
  // THE POSITIONAL EVIDENCE IS WEAKER THAN THE MODULE CLAIMS, and that is worth recording rather than
  // repeating.
  //
  // `layoutMath.js` justifies the reconstruction by noting that `dot` is "exported as `dot` beside `unit`
  // and `lerp2d`, all of which take the same `{x, y}` points". Two of those three do not:
  assert.strictEqual(normalise.length, 2, '`unit` takes two SCALARS, not a point');
  assert.deepStrictEqual(normalise(3, 4), { x: 0.6, y: 0.8 }, 'x and y separately, returning a point');
  // Handed a point it produces nonsense rather than failing, which is how the claim survived unnoticed.
  assert.deepStrictEqual(normalise({ x: 3, y: 4 }), { x: { x: 3, y: 4 }, y: undefined });

  // And `lerp2d` MUTATES IN PLACE and returns nothing, so it is not a point-in/point-out function either.
  // Note also its weight is inverted from the usual reading: 1 leaves the point alone.
  const start = { x: 0, y: 0 };
  const target = { x: 4, y: 8 };
  assert.strictEqual(lerpTowards(start, target, 0.5), undefined, 'no return value');
  assert.deepStrictEqual(start, { x: 2, y: 4 }, 'the first argument was moved');
  const unmoved = { x: 1, y: 1 };
  lerpTowards(unmoved, { x: 99, y: 99 }, 1);
  assert.deepStrictEqual(unmoved, { x: 1, y: 1 }, 'weight 1 is the identity, not a full move');

  // So the surviving argument for `dot2d` taking two points is narrower: it is the ONLY reading under
  // which a function named `dot`, grouped with 2D geometry helpers, is meaningful at all -- and there is
  // no call site to check it against. The two identities below are what a caller could rely on if one ever
  // appeared.
  const normalised = normalise(3, 4);
  assert.ok(Math.abs(dot2d(normalised, normalised) - 1) < 1e-12,
    'a normalised vector has unit squared length');
  assert.ok(Math.abs(dot2d(normalised, { x: -normalised.y, y: normalised.x })) < 1e-12,
    'and its perpendicular is orthogonal to it');
}

// --- the sources really are distinct --------------------------------------------------------------
{
  // Every implementation in the table is a DIFFERENT object, so the identity assertions above are not
  // trivially satisfied by everything being the same thing. This is the check that makes the whole suite
  // load-bearing rather than tautological.
  const implementations = [
    quadtrees, delaunay, concavity, circlePacking, binPacking, radialExtents, dbscan, Quadtree,
    boxes, fastStress, ORIGIN, normalise, dot2d, lerpTowards, circumcircle, boundsOfPoints,
    boundsOfCircles, boundsOfBoxes,
  ];
  assert.strictEqual(new Set(implementations).size, implementations.length,
    'eighteen distinct implementations');
  // And each is defined -- an alias to `undefined` would satisfy `strictEqual` against an equally
  // undefined import, so this is the assertion that rules out a whole missing module.
  implementations.forEach((implementation, at) => {
    assert.notStrictEqual(implementation, undefined, `implementation ${at} is defined`);
  });
  // Spot-check the shapes, since a namespace and a function are not interchangeable at a call site.
  assert.strictEqual(typeof layoutMath.nbody, 'object', 'nbody is a namespace');
  assert.strictEqual(typeof layoutMath.LinearQuadTree, 'function', 'LinearQuadTree is a class');
  assert.strictEqual(typeof layoutMath.origin, 'object', 'origin is a point');
  assert.strictEqual(typeof layoutMath.unit, 'function');
  assert.strictEqual(typeof layoutMath.Rect, 'object', 'Rect is the boxes namespace');
}

console.log('MODULE: all assertions passed');
