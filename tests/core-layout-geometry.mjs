/**
 * Persisted suite for `src/layoutGeometry.js` — 20 importers, second only to `geometry.js`.
 *
 * Every layout algorithm asks this module the same three questions before it places anything: how much
 * room does a node really occupy, what is connected to what, and which parts are independent. So a
 * regression here does not break one layout, it skews all of them, and it skews them *plausibly* — the
 * result still looks like a graph.
 *
 * Three things carry most of the risk and get most of the assertions:
 *
 *  - **`nodeLayoutWidth`**, which is the recurring theme of the module: a node's layout size is not its
 *    body size. It also contains a repaired corruption (the glyph span), so the repaired expression is
 *    pinned term by term.
 *  - **`splitIntoComponents`**, which mutates its inputs by design — every node and link is stamped with
 *    its component index — and is run against the real `analysisGraph` and `connectedComponents`, not
 *    stubs, because the stamping is the contract later passes rely on.
 *  - **`bodyRadiusAndHeight`**, where a rectangle's radius is half its *diagonal*, not half its width.
 *
 * Run: node core-layout-geometry.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  DEFAULT_NODE_RADIUS, BASE_RADIUS, DUMMY_ID_PREFIX, DUMMY_ID_PATTERN, LINK_LENGTH_MODES,
  defaultDummyBounds, clampTightness, jitterPositions, splitIntoComponents, buildAdjacencyMap,
  boxCentre, boxCorners, asRect, bodyRadiusAndHeight, nodeLayoutWidth,
} from '../src/layout-core/layoutGeometry.js';
import { PrimitiveType } from '../src/core/constants.js';

const rect = (x1, y1, x2, y2) => ({ type: PrimitiveType.rectangle, x1, y1, x2, y2 });
const circle = (x, y, r) => ({ type: PrimitiveType.circle, x, y, r });

// --- constants ------------------------------------------------------------------------------------
{
  assert.strictEqual(DEFAULT_NODE_RADIUS, 10);
  assert.strictEqual(BASE_RADIUS, 27, 'the standard node radius, from STYLE.baseRadius');
  assert.notStrictEqual(BASE_RADIUS, DEFAULT_NODE_RADIUS,
    'the two are different numbers for different jobs -- a fallback size and a spacing unit');
  assert.deepStrictEqual(LINK_LENGTH_MODES,
    ['ratio', 'absoluteFixed', 'pinToFirstFixed', 'expanding']);
  assert.throws(() => { LINK_LENGTH_MODES.push('x'); }, 'frozen');
}
{
  assert.strictEqual(DUMMY_ID_PREFIX, '_dummy');
  assert.strictEqual(DUMMY_ID_PATTERN.test('_dummy1'), true);
  assert.strictEqual(DUMMY_ID_PATTERN.test('x_dummy'), false,
    'anchored at the start, so a real id merely containing the prefix is not a dummy');
  assert.strictEqual(DUMMY_ID_PATTERN.test('_dummy'), true);
}
{
  // A dummy has no extent of its own, so it borrows the default radius in all four directions.
  assert.deepStrictEqual(defaultDummyBounds(), { x1: -10, y1: -10, x2: 10, y2: 10 });
  assert.notStrictEqual(defaultDummyBounds(), defaultDummyBounds(),
    'a fresh object each call, since callers mutate the bounds they get');
}

// --- clampTightness -------------------------------------------------------------------------------
{
  assert.strictEqual(clampTightness(5), 5);
  assert.strictEqual(clampTightness(0), 0, 'zero is in range, not "unusable"');
  assert.strictEqual(clampTightness(10), 10);
  assert.strictEqual(clampTightness(-5), 0, 'clamped, not rejected');
  assert.strictEqual(clampTightness(11), 10);
  assert.strictEqual(clampTightness(3.7), 3.7, 'not rounded -- the dial is continuous');

  // Anything unusable becomes the MIDDLE of the range, not an end of it. A default of 0 or 10 would be
  // a silent instruction to the layout; 5 is the absence of one.
  for (const value of [undefined, null, NaN, Infinity, -Infinity, 'a', '5', {}, [], true]) {
    assert.strictEqual(clampTightness(value), 5, `clampTightness(${JSON.stringify(value)})`);
  }
}

// --- jitterPositions ------------------------------------------------------------------------------
{
  // A generator returning 0 then 1 gives the extremes of the jitter: -half spread, then +half.
  const nodes = {
    loose: { x: 0, y: 0 },
    pinned: { x: 0, y: 0, fixed: true },
  };
  const sequence = [0, 1];
  let at = 0;
  const random = { next: () => sequence[at++ % sequence.length] };

  jitterPositions(nodes, random);
  assert.deepStrictEqual(nodes.loose, { x: -15, y: 15 },
    'centred on zero: the default spread of 30 reaches +/-15, so the graph does not drift');
  assert.deepStrictEqual(nodes.pinned, { x: 0, y: 0, fixed: true },
    'a fixed node is the caller\'s instruction and is left exactly alone');
}
{
  // The spread scales the nudge, and 0 falls back to the default rather than disabling the jitter --
  // which matters, because a zero jitter would leave stacked nodes stacked forever.
  const half = { a: { x: 0, y: 0 } };
  jitterPositions(half, { next: () => 1 }, 100);
  assert.deepStrictEqual(half.a, { x: 50, y: 50 });

  const zero = { a: { x: 0, y: 0 } };
  jitterPositions(zero, { next: () => 1 }, 0);
  assert.deepStrictEqual(zero.a, { x: 15, y: 15 }, '0 is falsy, so the default applies');
}
{
  // It ADDS to the existing position rather than replacing it.
  const nodes = { a: { x: 100, y: 200 } };
  jitterPositions(nodes, { next: () => 0.5 });
  assert.deepStrictEqual(nodes.a, { x: 100, y: 200 }, 'a mid-range draw is no movement');
}
{
  // x and y draw SEPARATELY, or every node would move along the same diagonal and the symmetry the
  // jitter exists to break would survive it.
  const nodes = { a: { x: 0, y: 0 } };
  const draws = [1, 0];
  let at = 0;
  jitterPositions(nodes, { next: () => draws[at++] });
  assert.deepStrictEqual(nodes.a, { x: 15, y: -15 }, 'two draws per node, not one');
}

// --- splitIntoComponents --------------------------------------------------------------------------
{
  // Real `analysisGraph` and `connectedComponents`, because the stamping is the contract.
  const node = (id, x, y) => ({ id, x, y });
  const nodes = {
    a: node('a', 0, 0), b: node('b', 1, 0),
    c: node('c', 5, 5), d: node('d', 6, 5),
    lonely: node('lonely', 9, 9),
  };
  const links = [{ id: 'l1', id1: 'a', id2: 'b' }, { id: 'l2', id1: 'c', id2: 'd' }];

  const parts = splitIntoComponents(nodes, links);
  assert.strictEqual(parts.length, 3, 'two linked pairs and one isolated node');

  const byIds = new Map(parts.map(part => [Object.keys(part.vertices).sort().join(','), part]));
  const pair = byIds.get('a,b');
  const other = byIds.get('c,d');
  const alone = byIds.get('lonely');
  assert.ok(pair && other && alone, 'the split is by connectivity, not by position');

  assert.deepStrictEqual(pair.edges.map(edge => edge.id), ['l1'],
    'each component carries only its own links');
  assert.deepStrictEqual(other.edges.map(edge => edge.id), ['l2']);
  assert.deepStrictEqual(alone.edges, [], 'and an isolated node carries none');

  // The stamping: every node and every link knows its component index without re-deriving the split.
  assert.strictEqual(nodes.a.c, pair.c);
  assert.strictEqual(nodes.b.c, pair.c);
  assert.strictEqual(nodes.c.c, other.c);
  assert.strictEqual(nodes.lonely.c, alone.c);
  assert.strictEqual(links[0].c, pair.c, 'links too, taken from either endpoint');
  assert.strictEqual(links[1].c, other.c);
  assert.notStrictEqual(pair.c, other.c, 'and the indices distinguish the components');

  // The vertices map holds the CALLER's node objects, not copies -- the layout moves these.
  assert.strictEqual(pair.vertices.a, nodes.a);
}
{
  // No links means every node is its own component.
  const nodes = { a: { id: 'a', x: 0, y: 0 }, b: { id: 'b', x: 1, y: 1 } };
  const parts = splitIntoComponents(nodes, []);
  assert.strictEqual(parts.length, 2);
  assert.deepStrictEqual(parts.map(part => Object.keys(part.vertices)).flat().sort(), ['a', 'b']);
  assert.notStrictEqual(nodes.a.c, nodes.b.c);
}
{
  assert.deepStrictEqual(splitIntoComponents({}, []), [], 'an empty graph has no components');
}
{
  // A chain is ONE component, not three: connectivity is transitive.
  const nodes = { a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } };
  const parts = splitIntoComponents(nodes,
    [{ id: 'l1', id1: 'a', id2: 'b' }, { id: 'l2', id1: 'b', id2: 'c' }]);
  assert.strictEqual(parts.length, 1);
  assert.strictEqual(parts[0].edges.length, 2);
  assert.strictEqual(nodes.a.c, nodes.c.c, 'the ends of the chain share a component');
}

// --- buildAdjacencyMap ---------------------------------------------------------------------------
{
  // UNDIRECTED: both directions recorded, because a layout cares about connectivity, not direction.
  const map = buildAdjacencyMap([{ id1: 'a', id2: 'b' }, { id1: 'b', id2: 'c' }]);
  assert.deepStrictEqual(map.a, ['b']);
  assert.deepStrictEqual(map.b.sort(), ['a', 'c'], 'b is reachable from both sides');
  assert.deepStrictEqual(map.c, ['b']);
  assert.strictEqual(Object.keys(map).length, 3, 'and only nodes that appear in a link are listed');
}
{
  assert.deepStrictEqual(buildAdjacencyMap([]), {}, 'no links, no entries');
  // Parallel links are NOT de-duplicated: the neighbour appears once per link, which is what weights a
  // repulsion by multiplicity.
  assert.deepStrictEqual(buildAdjacencyMap([{ id1: 'a', id2: 'b' }, { id1: 'a', id2: 'b' }]).a,
    ['b', 'b']);
  // A self-link records the node against itself twice, once per direction. Transcribed.
  assert.deepStrictEqual(buildAdjacencyMap([{ id1: 'a', id2: 'a' }]), { a: ['a', 'a'] });
}

// --- boxes ---------------------------------------------------------------------------------------
{
  assert.deepStrictEqual(boxCentre({ x1: 0, y1: 0, x2: 10, y2: 4 }), { x: 5, y: 2 });
  assert.deepStrictEqual(boxCentre({ x1: -10, y1: -4, x2: -2, y2: 0 }), { x: -6, y: -2 },
    'negative coordinates average the same way');
}
{
  // Clockwise from the top-left, as ZERO-RADIUS CIRCLES: that is what lets one code path handle a
  // corner and a circular obstacle without branching.
  assert.deepStrictEqual(boxCorners({ x1: 0, y1: 1, x2: 2, y2: 3 }), [
    { x: 0, y: 1, r: 0 },
    { x: 2, y: 1, r: 0 },
    { x: 2, y: 3, r: 0 },
    { x: 0, y: 3, r: 0 },
  ]);
}
{
  // A rectangle passes through untouched -- the same object, not a copy.
  const shape = rect(0, 0, 4, 4);
  assert.strictEqual(asRect(shape), shape);
  // A circle becomes its bounding box.
  assert.deepStrictEqual(asRect(circle(1, 2, 3)), { x1: -2, y1: -1, x2: 4, y2: 5 });
  // Anything that is not explicitly a rectangle takes the circle path, so the test is on `rectangle`
  // rather than against `circle`.
  assert.deepStrictEqual(asRect({ type: 'something-else', x: 0, y: 0, r: 1 }),
    { x1: -1, y1: -1, x2: 1, y2: 1 });
}

// --- bodyRadiusAndHeight -------------------------------------------------------------------------
{
  assert.deepStrictEqual(bodyRadiusAndHeight({}), { radius: 0, height: 0 },
    'no body, no extent -- zeroes rather than a default radius');
  assert.deepStrictEqual(bodyRadiusAndHeight({ body: null }), { radius: 0, height: 0 });
}
{
  // HALF THE DIAGONAL, not half the width: it is the radius of the circle enclosing the body, which is
  // what keeps a repulsion from overlapping the body at any orientation. A 6x8 rectangle has a diagonal
  // of 10, so the radius is 5 -- deliberately a 3-4-5 fixture, where half-width (3) and half-height (4)
  // are both different from the right answer.
  assert.deepStrictEqual(bodyRadiusAndHeight({ body: rect(0, 0, 6, 8) }), { radius: 5, height: 8 });
  assert.deepStrictEqual(bodyRadiusAndHeight({ body: rect(-3, -4, 3, 4) }), { radius: 5, height: 8 },
    'position does not matter, only the span');
}
{
  // A circle's radius is its own, and its height is the DIAMETER.
  assert.deepStrictEqual(bodyRadiusAndHeight({ body: circle(0, 0, 5) }), { radius: 5, height: 10 });
}
{
  // The floor on the distance shows through: a degenerate rectangle gets half the minimum length rather
  // than zero, so nothing downstream divides by zero. Transcribed as observable.
  assert.deepStrictEqual(bodyRadiusAndHeight({ body: rect(0, 0, 0, 0) }),
    { radius: 0.00005, height: 0 });
}

// --- nodeLayoutWidth -----------------------------------------------------------------------------
{
  assert.strictEqual(nodeLayoutWidth(null, true), DEFAULT_NODE_RADIUS,
    'no node at all falls back to the default radius, and is NOT scaled');
  assert.strictEqual(nodeLayoutWidth(undefined, false), DEFAULT_NODE_RADIUS);
}
{
  // Body only: the body radius, scaled by the node's own factor.
  assert.strictEqual(nodeLayoutWidth({ body: circle(0, 0, 5), scaleFactorToApply: 1 }, true), 5);
  assert.strictEqual(nodeLayoutWidth({ body: circle(0, 0, 5), scaleFactorToApply: 2 }, true), 10,
    'the scale factor multiplies the result');
  // Rounded BEFORE scaling, so the scale factor multiplies a whole number. The fixture needs a radius
  // whose fraction is at least a half, or both orderings agree: a 0-by-9.2 body has a radius of 4.6,
  // which rounds UP to 5 and scales to 10, where scaling first would give 9.2 and round to 9.
  assert.strictEqual(nodeLayoutWidth({ body: rect(0, 0, 0, 9.2), scaleFactorToApply: 2 }, true), 10);
}
{
  const node = () => ({
    hasLabel: true,
    labels: [{ x1: -5, y1: -2, x2: 20, y2: 6 }],
    body: circle(0, 0, 5),
    scaleFactorToApply: 1,
  });
  // A label reaching to x=20, y=6 puts its furthest corner about 21 away, which beats the body's 5.
  assert.strictEqual(nodeLayoutWidth(node(), true), 21);
  // And with labels excluded, the same node is just its body. This is the flag's whole purpose.
  assert.strictEqual(nodeLayoutWidth(node(), false), 5);
}
{
  // `hasLabel` gates it independently of the array: a node carrying labels but flagged false is sized
  // by its body.
  assert.strictEqual(nodeLayoutWidth({
    hasLabel: false, labels: [{ x1: -5, y1: -2, x2: 20, y2: 6 }],
    body: circle(0, 0, 5), scaleFactorToApply: 1,
  }, true), 5);
  // An empty label array is the same as no labels.
  assert.strictEqual(nodeLayoutWidth({
    hasLabel: true, labels: [], body: circle(0, 0, 5), scaleFactorToApply: 1,
  }, true), 5);
}
{
  // The label's reach is its furthest CORNER from the node centre, so a label offset up and left counts
  // as much as one offset down and right. An asymmetric fixture, since a centred one cannot tell.
  const left = nodeLayoutWidth({
    hasLabel: true, labels: [{ x1: -20, y1: -6, x2: -5, y2: 2 }],
    body: circle(0, 0, 5), scaleFactorToApply: 1,
  }, true);
  const right = nodeLayoutWidth({
    hasLabel: true, labels: [{ x1: 5, y1: -2, x2: 20, y2: 6 }],
    body: circle(0, 0, 5), scaleFactorToApply: 1,
  }, true);
  assert.strictEqual(left, right, 'a label on either side reaches equally far');
  assert.strictEqual(left, 21);
}
{
  // Several labels: the widest wins, and the body is a floor.
  assert.strictEqual(nodeLayoutWidth({
    hasLabel: true,
    labels: [{ x1: 0, y1: 0, x2: 3, y2: 3 }, { x1: 0, y1: 0, x2: 30, y2: 0 }],
    body: circle(0, 0, 5), scaleFactorToApply: 1,
  }, true), 30);
  assert.strictEqual(nodeLayoutWidth({
    hasLabel: true, labels: [{ x1: 0, y1: 0, x2: 1, y2: 1 }],
    body: circle(0, 0, 50), scaleFactorToApply: 1,
  }, true), 50, 'a small label never shrinks a node below its body');
}
{
  // THE REPAIRED CORRUPTION. A bodyless node is sized by its glyphs. The span runs from the first
  // glyph's leading edge to the last glyph's trailing edge:
  //   (last.x + last.r) - (first.x - first.r) = (10 + 3) - (0 - 2) = 15
  // and with no label the width is half of it: 7.5, rounded to 8. Each term is separately load-bearing,
  // which is why the fixture gives the two glyphs different radii and neither is at the origin.
  assert.strictEqual(nodeLayoutWidth({
    glyphs: [{ x: 0, r: 2 }, { x: 10, r: 3 }], scaleFactorToApply: 1,
  }, true), 8);
  // A single glyph: the span is its own diameter.
  assert.strictEqual(nodeLayoutWidth({
    glyphs: [{ x: 0, r: 4 }], scaleFactorToApply: 1,
  }, true), 4);
}
{
  // With a label, the glyph branch instead takes whichever is greater: the label's overhang past the
  // last glyph, or the glyph span less the last glyph's radius.
  //   labelRight - last.x = 40 - 10 = 30   vs   span - last.r = 15 - 3 = 12
  assert.strictEqual(nodeLayoutWidth({
    hasLabel: true, labels: [{ x1: -5, y1: -2, x2: 40, y2: 6 }],
    glyphs: [{ x: 0, r: 2 }, { x: 10, r: 3 }], scaleFactorToApply: 1,
  }, true), 30);
  // And when the glyphs are the wider of the two, they win.
  assert.strictEqual(nodeLayoutWidth({
    hasLabel: true, labels: [{ x1: 0, y1: 0, x2: 11, y2: 0 }],
    glyphs: [{ x: 0, r: 2 }, { x: 10, r: 3 }], scaleFactorToApply: 1,
  }, true), 12);
}
{
  // The glyph branch runs only for a BODYLESS node: a node with a body ignores its glyphs entirely.
  assert.strictEqual(nodeLayoutWidth({
    body: circle(0, 0, 5), glyphs: [{ x: 0, r: 2 }, { x: 100, r: 3 }], scaleFactorToApply: 1,
  }, true), 5);
  // No glyphs and no body is zero, not the default radius -- the default is only for a missing node.
  assert.strictEqual(nodeLayoutWidth({ scaleFactorToApply: 1 }, true), 0);
  assert.strictEqual(nodeLayoutWidth({ glyphs: [], scaleFactorToApply: 1 }, true), 0);
}
{
  // The glyph branch OVERWRITES what the labels computed rather than taking the larger of the two. That
  // is worth pinning precisely because it looks like an oversight: a tall label on a bodyless node with
  // glyphs does not widen it, only a label reaching past the last glyph does.
  const tallLabel = nodeLayoutWidth({
    hasLabel: true, labels: [{ x1: 0, y1: 0, x2: 5, y2: 500 }],
    glyphs: [{ x: 0, r: 2 }, { x: 10, r: 3 }], scaleFactorToApply: 1,
  }, true);
  assert.strictEqual(tallLabel, 12,
    'the vertical reach is discarded by the glyph branch -- transcribed, not fixed');
}

console.log('MODULE: all assertions passed');
