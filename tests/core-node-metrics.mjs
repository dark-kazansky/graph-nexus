/**
 * Persisted suite for `src/nodeMetrics.js` (9 importers).
 *
 * Four different ways to measure one node, and the differences between them are the content: a box for
 * packing and view-fitting, a circle for layouts that rotate, a body-only radius for collision, and a
 * legacy blend kept because older layouts calibrated their spacing against it. Getting one of them subtly
 * wrong does not throw — it produces a layout that looks almost right.
 *
 * Most of the assertions are about **what each mode includes**, because that matrix is the whole design:
 *
 *   glyphs   included unless there is a body and the mode is below EVERYTHING
 *   labels   included unless there is a body and the mode is BODY; a `disjoint` label only at EVERYTHING
 *   extras   halos, donuts, bubbles only at EVERYTHING
 *
 * It also pins **a defect that is faithful to the artifact**: `createNodeMetrics`'s `bodyRadius` accessor
 * passes `includeLabels` into `nodeBodyRadius`'s `tightness` parameter. Verified against the bundle at
 * 8890 — `bodyRadius: t => o(t, vg)` — so it is the original's, not the port's, and it is transcribed.
 *
 * Run: node core-node-metrics.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  DETAIL, nodeLayoutHeight, nodeBox, nodeCircle, nodeBodyRadius, createNodeMetrics,
  nodeBoxAt, boundsOfNodes, centreOfNodes, boundsOfCachedBoxes,
} from '../src/layout-core/nodeMetrics.js';
import { PrimitiveType } from '../src/core/constants.js';
import { BASE_RADIUS, DEFAULT_NODE_RADIUS } from '../src/layout-core/layoutGeometry.js';

const rect = (x1, y1, x2, y2) => ({ type: PrimitiveType.rectangle, x1, y1, x2, y2 });
const circle = (x, y, r) => ({ type: PrimitiveType.circle, x, y, r });
const label = (x1, y1, x2, y2, extra = {}) => ({ x1, y1, x2, y2, ...extra });

// --- DETAIL ---------------------------------------------------------------------------------------
{
  // Ordered, and used as an ordering: `mode !== DETAIL.BODY` and `mode === DETAIL.EVERYTHING` are both
  // written against these values, so the numbers matter and not just the names.
  assert.deepStrictEqual({ ...DETAIL }, { BODY: 0, WITH_LABELS: 1, EVERYTHING: 2 });
  assert.ok(DETAIL.BODY < DETAIL.WITH_LABELS && DETAIL.WITH_LABELS < DETAIL.EVERYTHING);
  assert.ok(Object.isFrozen(DETAIL));
}

// --- nodeBox: the inclusion matrix ----------------------------------------------------------------
{
  // No node at all is a ZERO box; a node with nothing measurable is the MINIMUM box. Two different
  // answers for two different situations, and the minimum is what stops a layout dividing by zero or
  // stacking an unlimited number of nodes on one point.
  assert.deepStrictEqual(nodeBox(null), { x1: -0, y1: -0, x2: 0, y2: 0 });
  assert.deepStrictEqual(nodeBox({ scaleFactorToApply: 1 }),
    { x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 });
}
{
  const body = { body: rect(-5, -5, 5, 5), scaleFactorToApply: 1 };
  assert.deepStrictEqual(nodeBox(body), { x1: -5, y1: -5, x2: 5, y2: 5 });
  // The default mode is EVERYTHING, which is the widest -- so a caller who forgets the argument gets a
  // box that is too big rather than one that clips.
  assert.deepStrictEqual(nodeBox(body), nodeBox(body, DETAIL.EVERYTHING));
  // Scaled last, so the node's own factor multiplies the union.
  assert.deepStrictEqual(nodeBox({ ...body, scaleFactorToApply: 2 }),
    { x1: -10, y1: -10, x2: 10, y2: 10 });
}
{
  // A BODY plus glyphs and labels, measured at each mode. The fixture is asymmetric on every axis so a
  // mode that includes the wrong thing cannot coincide with the right answer.
  const node = {
    body: rect(-5, -5, 5, 5),
    glyphs: [circle(10, 0, 3)],
    hasLabel: true,
    labels: [label(-20, 6, 20, 12)],
    scaleFactorToApply: 1,
  };
  assert.deepStrictEqual(nodeBox(node, DETAIL.BODY), { x1: -5, y1: -5, x2: 5, y2: 5 },
    'body only: no glyphs, no labels');
  assert.deepStrictEqual(nodeBox(node, DETAIL.WITH_LABELS), { x1: -20, y1: -5, x2: 20, y2: 12 },
    'labels count, glyphs do not -- the glyph at x=13 is outside this box');
  assert.deepStrictEqual(nodeBox(node, DETAIL.EVERYTHING), { x1: -20, y1: -5, x2: 20, y2: 12 },
    'and here the glyphs are included, though the label already reaches further');
}
{
  // Glyphs at EVERYTHING, shown with a glyph that reaches past the labels.
  const node = {
    body: rect(-5, -5, 5, 5),
    glyphs: [circle(50, 0, 3)],
    hasLabel: true,
    labels: [label(-6, 6, 6, 12)],
    scaleFactorToApply: 1,
  };
  assert.strictEqual(nodeBox(node, DETAIL.WITH_LABELS).x2, 6, 'the glyph is excluded');
  assert.strictEqual(nodeBox(node, DETAIL.EVERYTHING).x2, 53, 'and included');
}
{
  // A BODYLESS node is DEFINED by its glyphs, so they count at every mode -- including BODY, which
  // would otherwise measure nothing at all.
  const node = { glyphs: [circle(10, 0, 3)], scaleFactorToApply: 1 };
  for (const mode of [DETAIL.BODY, DETAIL.WITH_LABELS, DETAIL.EVERYTHING]) {
    assert.deepStrictEqual(nodeBox(node, mode), { x1: 7, y1: -3, x2: 13, y2: 3 },
      `glyphs count at mode ${mode}`);
  }
}
{
  // Likewise its labels: with no body, BODY mode still includes them, because the alternative is a node
  // that measures 0.5 across.
  const node = { hasLabel: true, labels: [label(-20, 6, 20, 12)], scaleFactorToApply: 1 };
  assert.deepStrictEqual(nodeBox(node, DETAIL.BODY), { x1: -20, y1: 6, x2: 20, y2: 12 });
}
{
  // A DISJOINT label is positioned away from its node, so counting it would inflate the box wildly.
  // Only EVERYTHING asks for that.
  const node = {
    body: rect(-5, -5, 5, 5),
    hasLabel: true,
    labels: [label(100, 100, 120, 110, { disjoint: true })],
    scaleFactorToApply: 1,
  };
  assert.deepStrictEqual(nodeBox(node, DETAIL.BODY), { x1: -5, y1: -5, x2: 5, y2: 5 });
  assert.deepStrictEqual(nodeBox(node, DETAIL.WITH_LABELS), { x1: -5, y1: -5, x2: 5, y2: 5 },
    'excluded even though labels are otherwise included at this mode');
  assert.deepStrictEqual(nodeBox(node, DETAIL.EVERYTHING), { x1: -5, y1: -5, x2: 120, y2: 110 });
}
{
  // `hasLabel` gates the labels independently of the array, so a node carrying stale labels with the
  // flag down is measured without them.
  const node = {
    body: rect(-5, -5, 5, 5), hasLabel: false, labels: [label(-50, 0, 50, 10)],
    scaleFactorToApply: 1,
  };
  assert.deepStrictEqual(nodeBox(node, DETAIL.EVERYTHING), { x1: -5, y1: -5, x2: 5, y2: 5 });
}
{
  // The extras -- halo, donut, bubble -- only at EVERYTHING. A bubble contributes BOTH its own box and
  // its tail triangle, which is the only place the triangle is measured.
  const node = {
    body: rect(-5, -5, 5, 5),
    halos: [circle(0, 0, 30)],
    donut: [circle(0, 0, 40)],
    bubble: {
      x1: -60, y1: -70, x2: 60, y2: -50,
      triangle: { x1: -5, y1: -50, x2: 5, y2: -50, x3: 0, y3: -200 },
    },
    scaleFactorToApply: 1,
  };
  assert.deepStrictEqual(nodeBox(node, DETAIL.WITH_LABELS), { x1: -5, y1: -5, x2: 5, y2: 5 },
    'none of them at WITH_LABELS');
  const everything = nodeBox(node, DETAIL.EVERYTHING);
  assert.strictEqual(everything.x1, -60, 'the bubble widens it');
  assert.strictEqual(everything.y1, -200, 'and the bubble TAIL is what reaches furthest up');
  assert.strictEqual(everything.x2, 60);
  assert.strictEqual(everything.y2, 40, 'while the donut ring sets the bottom');
}
{
  // A halo alone, so its contribution is not masked by the donut.
  const node = { body: rect(-5, -5, 5, 5), halos: [circle(0, 0, 30)], scaleFactorToApply: 1 };
  assert.deepStrictEqual(nodeBox(node, DETAIL.EVERYTHING), { x1: -30, y1: -30, x2: 30, y2: 30 });
}

// --- nodeCircle -----------------------------------------------------------------------------------
{
  // No node is the minimum circle at the origin, not a zero-radius one.
  assert.deepStrictEqual(nodeCircle(null), { x: 0, y: 0, r: 0.5 });
  assert.deepStrictEqual(nodeCircle({ scaleFactorToApply: 1 }), { x: 0, y: 0, r: 0.5 });
}
{
  // A circular body contributes itself; a rectangle contributes its four CORNERS, because the enclosing
  // circle of a point set is exact where the enclosing circle of a box would have to be approximated.
  // A 6x8 rectangle therefore gives radius 5 -- half its diagonal, not half its width.
  assert.deepStrictEqual(nodeCircle({ body: circle(0, 0, 5), scaleFactorToApply: 1 }),
    { x: 0, y: 0, r: 5 });
  const fromRect = nodeCircle({ body: rect(-3, -4, 3, 4), scaleFactorToApply: 1 });
  assert.ok(Math.abs(fromRect.r - 5) < 1e-9, `half the diagonal (${fromRect.r})`);
  assert.ok(Math.abs(fromRect.x) < 1e-9 && Math.abs(fromRect.y) < 1e-9, 'centred on the body');
}
{
  // The default mode is WITH_LABELS -- NOT everything, unlike `nodeBox`. The two defaults differ because
  // a rotating layout wants a stable circle, and glyphs and halos come and go.
  const node = {
    body: rect(-5, -5, 5, 5),
    glyphs: [circle(50, 0, 3)],
    hasLabel: true,
    labels: [label(-6, 6, 6, 12)],
    scaleFactorToApply: 1,
  };
  assert.deepStrictEqual(nodeCircle(node), nodeCircle(node, DETAIL.WITH_LABELS));
  assert.ok(nodeCircle(node, DETAIL.EVERYTHING).r > nodeCircle(node).r,
    'the glyph is only included at EVERYTHING, so the circle grows there');
  assert.ok(nodeCircle(node, DETAIL.BODY).r < nodeCircle(node).r,
    'and BODY drops the labels, so it shrinks');
}
{
  // A disjoint label is skipped below EVERYTHING here too, so the two measurements agree about it.
  const node = {
    body: rect(-5, -5, 5, 5),
    hasLabel: true,
    labels: [label(100, 100, 120, 110, { disjoint: true })],
    scaleFactorToApply: 1,
  };
  assert.ok(nodeCircle(node, DETAIL.WITH_LABELS).r < 10);
  assert.ok(nodeCircle(node, DETAIL.EVERYTHING).r > 50);
}
{
  // A bodyless node's glyphs count at every mode, as with the box.
  const node = { glyphs: [circle(0, 0, 4)], scaleFactorToApply: 1 };
  assert.ok(Math.abs(nodeCircle(node, DETAIL.BODY).r - 4) < 1e-9);
}
{
  // Scaled by the node's factor, and never below the minimum radius.
  const node = { body: circle(0, 0, 5), scaleFactorToApply: 3 };
  assert.strictEqual(nodeCircle(node).r, 15);
  const tiny = { body: circle(0, 0, 0.01), scaleFactorToApply: 1 };
  assert.strictEqual(nodeCircle(tiny).r, 0.5, 'clamped up to the minimum');
}

// --- nodeBodyRadius -------------------------------------------------------------------------------
{
  // A circular body is its own radius, scaled, and the tightness never enters into it.
  assert.strictEqual(nodeBodyRadius({ body: circle(0, 0, 5), scaleFactorToApply: 1 }), 5);
  assert.strictEqual(nodeBodyRadius({ body: circle(0, 0, 5), scaleFactorToApply: 2 }), 10);
  assert.strictEqual(nodeBodyRadius({ body: circle(0, 0, 5), scaleFactorToApply: 1 }, 0),
    nodeBodyRadius({ body: circle(0, 0, 5), scaleFactorToApply: 1 }, 10));
  assert.strictEqual(nodeBodyRadius({ body: circle(0, 0, 0.001), scaleFactorToApply: 1 }), 0.5,
    'and it is clamped to the minimum');
}
{
  // A long thin body, 20 by 2. The blend runs from tightness 3 (no reduction, so the LARGER half-extent,
  // 10) to tightness 8 (halfway to the mean, 5.5), and is clamped outside that. A loose layout keeps
  // nodes clear of one another; a tight one accepts slight overlap at the ends for a denser result.
  const node = { body: rect(-10, -1, 10, 1), scaleFactorToApply: 1 };
  assert.strictEqual(nodeBodyRadius(node, 0), 10, 'clamped below 3');
  assert.strictEqual(nodeBodyRadius(node, 3), 10, 'the bottom of the blend');
  assert.strictEqual(nodeBodyRadius(node, 5), 8.2, 'the default, part way along');
  assert.strictEqual(nodeBodyRadius(node, 8), 5.5, 'the top of the blend');
  assert.strictEqual(nodeBodyRadius(node, 10), 5.5, 'clamped above 8');
  // Monotonic in between, which is what makes it a dial rather than a switch.
  const radii = [3, 4, 5, 6, 7, 8].map(tightness => nodeBodyRadius(node, tightness));
  assert.deepStrictEqual(radii, [...radii].sort((left, right) => right - left));
  assert.strictEqual(new Set(radii).size, 6, 'and every step changes the answer');
}
{
  // A SQUARE body is unaffected by tightness, since there is no long axis to trade away.
  const square = { body: rect(-5, -5, 5, 5), scaleFactorToApply: 1 };
  assert.strictEqual(nodeBodyRadius(square, 0), nodeBodyRadius(square, 10));
  assert.strictEqual(nodeBodyRadius(square, 5), 5);
}
{
  // With no body it falls back to the WITH_LABELS box, so a bodyless node is sized by its labels and
  // glyphs rather than reporting nothing.
  const node = {
    hasLabel: true, labels: [label(-30, 0, 30, 4)], scaleFactorToApply: 1,
  };
  assert.ok(nodeBodyRadius(node, 3) > 20, 'measured from the label box');
  const nothing = { scaleFactorToApply: 1 };
  assert.strictEqual(nodeBodyRadius(nothing), 0.5, 'and an empty node is the minimum');

  // The fallback is the WITH_LABELS box, NOT everything: a bodyless node's halo must not inflate its
  // collision radius, or two haloed nodes could never be placed near each other. (For a bodyless node
  // BODY and WITH_LABELS agree by construction -- labels and glyphs both count when there is no body --
  // so only the EVERYTHING direction is observable, and it is the one that matters.)
  const haloed = {
    hasLabel: true, labels: [label(-5, 0, 5, 4)], halos: [circle(0, 0, 500)],
    scaleFactorToApply: 1,
  };
  assert.ok(nodeBodyRadius(haloed, 3) < 20,
    `the halo is excluded from the collision radius (${nodeBodyRadius(haloed, 3)})`);

  // And the result is clamped up, so a sub-unit body still occupies something a layout can divide by.
  const tiny = { body: rect(-0.1, -0.1, 0.1, 0.1), scaleFactorToApply: 1 };
  assert.strictEqual(nodeBodyRadius(tiny), 0.5, 'clamped to the minimum extent');
}

// --- nodeLayoutHeight: the legacy blend -----------------------------------------------------------
{
  assert.strictEqual(nodeLayoutHeight(null), DEFAULT_NODE_RADIUS,
    'no node falls back to the default radius, unscaled');
}
{
  // Body only: the body radius, rounded then scaled.
  assert.strictEqual(nodeLayoutHeight({ body: circle(0, 0, 5), scaleFactorToApply: 1 }, true), 5);
  assert.strictEqual(nodeLayoutHeight({ body: circle(0, 0, 5), scaleFactorToApply: 2 }, true), 10);
}
{
  // WITH labels, the reach is measured from the body's LOWER EDGE rather than its centre, because a
  // label sits below the node. A 10-tall body with a label 6 high therefore reaches further than the
  // label's own distance from the origin.
  const node = {
    body: rect(-5, -5, 5, 5), hasLabel: true, labels: [label(-20, 6, 20, 12)],
    scaleFactorToApply: 1,
  };
  assert.strictEqual(nodeLayoutHeight(node, true), 22);
  // The body is a FLOOR, not merely a starting point. Showing that needs a body whose RADIUS is much
  // larger than its half-HEIGHT, since the label's reach is measured from the lower edge: a wide flat
  // rectangle has a radius of about 100 and a half-height of 1, so a small label reaches only ~3 and the
  // body must win. A circular body cannot show this -- its reach always exceeds its own radius.
  const wideFlatBody = {
    body: rect(-100, -1, 100, 1), hasLabel: true, labels: [label(-2, 1, 2, 3)],
    scaleFactorToApply: 1,
  };
  assert.strictEqual(nodeLayoutHeight(wideFlatBody, true), 100,
    'the body radius stands, rather than the node shrinking to its label');
  // Without labels it instead adds HALF THE LABEL STACK'S HEIGHT, which spaces rows apart rather than
  // columns -- a different geometry, not merely a smaller number.
  assert.strictEqual(nodeLayoutHeight(node, false), 13);
}
{
  // A BODYLESS node with labels included assumes a nominal body, and divides the label width down
  // heavily -- a long label should not push its neighbours far apart horizontally.
  const wide = {
    hasLabel: true, labels: [label(-200, 0, 200, 10)], scaleFactorToApply: 1,
  };
  const narrow = {
    hasLabel: true, labels: [label(-10, 0, 10, 10)], scaleFactorToApply: 1,
  };
  const wideReach = nodeLayoutHeight(wide, true);
  const narrowReach = nodeLayoutHeight(narrow, true);
  assert.ok(wideReach > narrowReach, 'a wider label does reach further');
  assert.ok(wideReach < narrowReach * 3,
    `but far less than proportionally (${narrowReach} -> ${wideReach})`);
}
{
  // A bodyless node with labels EXCLUDED gets a base-radius allowance, scaled by the factor argument --
  // otherwise it would measure only its labels, which are excluded, and come out at zero.
  const node = { hasLabel: false, scaleFactorToApply: 1 };
  assert.strictEqual(nodeLayoutHeight(node, false), BASE_RADIUS);
  assert.strictEqual(nodeLayoutHeight(node, false, 2), BASE_RADIUS * 2, 'the factor scales it');
  assert.strictEqual(nodeLayoutHeight(node, false, 0), 0, 'and a factor of 0 removes it');
  // A node WITH a body gets no allowance.
  assert.strictEqual(nodeLayoutHeight({ body: circle(0, 0, 5), scaleFactorToApply: 1 }, false), 5);
}
{
  // The label span is measured from a 0-seeded accumulator, so a label entirely below the node
  // contributes its full extent from the origin rather than only its own height.
  const node = {
    body: circle(0, 0, 10), hasLabel: true, labels: [label(-5, 20, 5, 30)], scaleFactorToApply: 1,
  };
  assert.strictEqual(nodeLayoutHeight(node, false), 25, '10 + 30/2');
}

// --- createNodeMetrics ----------------------------------------------------------------------------
{
  const nodes = {
    a: {
      id: 'a', body: rect(-10, -1, 10, 1), glyphs: [circle(40, 0, 2)], hasLabel: false,
      scaleFactorToApply: 1,
    },
  };
  const metrics = createNodeMetrics(nodes, { a: { e: 1 } }, true);

  // Every accessor takes an ID and returns null for an unknown one, so a layout holding ids for nodes
  // that have since been removed can query freely without guarding.
  assert.strictEqual(metrics.box('missing'), null);
  assert.strictEqual(metrics.circle('missing'), null);
  assert.strictEqual(metrics.bodyRadius('missing'), null);
  assert.strictEqual(metrics.legacyRadius('missing'), null);

  assert.deepStrictEqual(metrics.box('a', DETAIL.BODY), nodeBox(nodes.a, DETAIL.BODY));
  assert.deepStrictEqual(metrics.circle('a', DETAIL.BODY), nodeCircle(nodes.a, DETAIL.BODY));
  // The mode reaches the circle accessor too, which needs a LABELLED node to show: without labels,
  // BODY and the WITH_LABELS default agree.
  const labelled = {
    b: {
      id: 'b', body: rect(-5, -5, 5, 5), hasLabel: true, labels: [label(-40, 6, 40, 12)],
      scaleFactorToApply: 1,
    },
  };
  const labelledMetrics = createNodeMetrics(labelled, { b: { e: 1 } }, true);
  assert.ok(labelledMetrics.circle('b', DETAIL.BODY).r < labelledMetrics.circle('b').r,
    'BODY excludes the label, the default includes it');
  assert.deepStrictEqual(labelledMetrics.circle('b', DETAIL.WITH_LABELS),
    nodeCircle(labelled.b, DETAIL.WITH_LABELS));
  // The mode reaches through, so the accessor is not hard-wired to one detail level.
  assert.notDeepStrictEqual(metrics.box('a', DETAIL.BODY), metrics.box('a', DETAIL.EVERYTHING));
}
{
  // `legacyRadius` defaults to NOT including labels, whatever the bundle was constructed with -- the
  // accessor's own parameter wins over the constructor's.
  const nodes = {
    a: {
      id: 'a', body: rect(-5, -5, 5, 5), hasLabel: true, labels: [label(-20, 6, 20, 12)],
      scaleFactorToApply: 1,
    },
  };
  const metrics = createNodeMetrics(nodes, { a: { e: 1 } }, true);
  assert.strictEqual(metrics.legacyRadius('a'), nodeLayoutHeight(nodes.a, false, 1));
  assert.strictEqual(metrics.legacyRadius('a', true), nodeLayoutHeight(nodes.a, true, 1));
  // And the per-node `e` factor is read from the options bag, per id.
  const scaled = createNodeMetrics(
    { a: { id: 'a', hasLabel: false, scaleFactorToApply: 1 } }, { a: { e: 3 } }, false,
  );
  assert.strictEqual(scaled.legacyRadius('a'), BASE_RADIUS * 3);
}
{
  // DEFECT, TRANSCRIBED, and faithful to the artifact (`bodyRadius: t => o(t, vg)` at 8890): the
  // accessor passes the bundle's `includeLabels` into `nodeBodyRadius`'s `tightness` parameter. A
  // boolean tightness is always at or below 3 once the blend clamps it, so every caller reaching
  // `nodeBodyRadius` through a metrics bundle gets the LOOSEST radius, whatever tightness the layout
  // was configured with. Pinned both ways so the defect cannot be "tidied" into a behaviour change.
  const nodes = {
    a: { id: 'a', body: rect(-10, -1, 10, 1), hasLabel: false, scaleFactorToApply: 1 },
  };
  const withLabels = createNodeMetrics(nodes, { a: { e: 1 } }, true);
  const withoutLabels = createNodeMetrics(nodes, { a: { e: 1 } }, false);
  assert.strictEqual(withLabels.bodyRadius('a'), 10, 'the larger half-extent, i.e. tightness <= 3');
  assert.strictEqual(withoutLabels.bodyRadius('a'), 10, 'and the flag makes no difference either');
  assert.notStrictEqual(withLabels.bodyRadius('a'), nodeBodyRadius(nodes.a),
    'which is NOT what the default tightness of 5 would give');
  assert.strictEqual(nodeBodyRadius(nodes.a), 8.2, 'called directly, the default applies');
}

// --- position: where node-local measurements meet the world ---------------------------------------
{
  // The measurement functions all work in node-local coordinates centred on the origin, because a
  // node's size does not depend on where it is. This is the only place position is applied.
  const boxFor = () => ({ x1: -1, y1: -2, x2: 3, y2: 4 });
  assert.deepStrictEqual(nodeBoxAt({ id: 'a', x: 10, y: 20 }, boxFor),
    { x1: 9, y1: 18, x2: 13, y2: 24 });
  // It asks for EVERYTHING, since a bounding box for fitting the view must not clip decoration.
  let requestedMode;
  nodeBoxAt({ id: 'a', x: 0, y: 0 }, (id, mode) => { requestedMode = mode; return boxFor(); });
  assert.strictEqual(requestedMode, DETAIL.EVERYTHING);
  // An unmeasurable node is null rather than a box at the origin, so it can be skipped.
  assert.strictEqual(nodeBoxAt({ id: 'a', x: 10, y: 20 }, () => null), null);
}
{
  const boxFor = () => ({ x1: -1, y1: -1, x2: 1, y2: 1 });
  assert.deepStrictEqual(
    boundsOfNodes({ a: { id: 'a', x: 100, y: 0 }, b: { id: 'b', x: -100, y: 50 } }, boxFor),
    { x1: -101, y1: -1, x2: 101, y2: 51 },
  );
  // Unmeasurable nodes are skipped rather than dragging the bounds to the origin.
  assert.deepStrictEqual(
    boundsOfNodes({ a: { id: 'a', x: 100, y: 0 }, b: { id: 'b', x: -100, y: 50 } },
      (id) => ('a' === id ? boxFor() : null)),
    { x1: 99, y1: -1, x2: 101, y2: 1 },
  );
  assert.strictEqual(boundsOfNodes({}, boxFor), null, 'and no nodes is null');
  assert.strictEqual(boundsOfNodes({ a: { id: 'a', x: 0, y: 0 } }, () => null), null);
}
{
  // The centre is measured on BODIES ALONE, deliberately: including labels would drag it toward
  // whichever side the labels happen to sit on.
  const nodeFor = () => ({ body: circle(0, 0, 1), hasLabel: true, labels: [label(0, 0, 1000, 10)], scaleFactorToApply: 1 });
  assert.deepStrictEqual(centreOfNodes([{ x: 0, y: 0 }, { x: 10, y: 0 }], nodeFor), { x: 5, y: 0 },
    'the huge label to one side does not move the centre');
  assert.strictEqual(centreOfNodes([], nodeFor), undefined, 'no nodes is undefined, not the origin');
}
{
  // Cached boxes, from either an array or a keyed object, because callers hold node collections both
  // ways. The cached box is in node-local coordinates too, so it is translated.
  const items = [{ bb: { x1: -1, y1: -1, x2: 1, y2: 1 }, x: 10, y: 0 }];
  assert.deepStrictEqual(boundsOfCachedBoxes(items), { x1: 9, y1: -1, x2: 11, y2: 1 });
  assert.deepStrictEqual(boundsOfCachedBoxes({ a: items[0] }), { x1: 9, y1: -1, x2: 11, y2: 1 },
    'the keyed form agrees with the array form');
  assert.deepStrictEqual(
    boundsOfCachedBoxes([items[0], { bb: { x1: 0, y1: 0, x2: 2, y2: 2 }, x: -20, y: 5 }]),
    { x1: -20, y1: -1, x2: 11, y2: 7 },
  );
  assert.strictEqual(boundsOfCachedBoxes([]), null);
}

console.log('MODULE: all assertions passed');
