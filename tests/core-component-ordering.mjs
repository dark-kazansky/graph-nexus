/**
 * Persisted suite for `src/componentOrdering.js` (1 importer).
 *
 * Two functions deciding which disconnected components get arranged deliberately and in what left-to-right order.
 * Almost nothing here is arithmetic; it is all partitioning and sort semantics, and each of the interesting
 * properties is one a plausible tidy-up would flatten.
 *
 *  - **The ordered group is packed as a single block.** `partitionComponentsForPacking` merges every ordered
 *    component's vertices into one synthetic pseudo-component and `unshift`es it onto the packing list, so the packer
 *    treats the deliberate arrangement as indivisible and cannot shuffle its members. That the block is at the
 *    *front*, and that it is *always* present even when nothing else is, are both asserted.
 *  - **Its `edges` is deliberately empty.** The packer only needs vertices to compute an outline; the real edges stay
 *    on the individual components. An empty array reads like an oversight, so it is pinned with a comment saying it
 *    is not.
 *  - **First mention wins among seeds.** A later seed lying in an already-claimed component does not move it. The
 *    case below seeds two nodes of the same component in the opposite order to prove the order is the seeds' and not
 *    the components'.
 *  - **No seeds means *everything* is ordered**, which is the opposite of the natural reading of "the seeds pick the
 *    ordered ones, so no seeds picks none". Asserted directly because getting it backwards produces an empty ordered
 *    group and a plausible-looking packing list.
 *  - **Three-way sort with a documented tie-break.** Unscored components sort last and keep their incoming order
 *    among themselves, which is why the incoming index is captured before sorting. `Array.prototype.sort` is stable
 *    in modern V8, so the explicit tie-break is *redundant* on this engine — and that is precisely why it needs a
 *    test: nothing would fail if someone deleted it, until the comparator was reused somewhere order mattered
 *    differently.
 *  - **Dummies and unmapped nodes are excluded from the score**, for different reasons: a dummy's position is an
 *    interpolated artefact, and an unmapped node is in the model but not the view. Each exclusion is asserted on its
 *    own, since a fixture exercising only one would pass an implementation checking only that one.
 *
 * One invariant the module relies on is asserted rather than assumed: **scores are collected by array position and
 * read back by component key**, which only works because `components` is an array indexed by its own keys
 * (`components[k].c === k`). Every fixture here honours that, and the case at the end shows what happens when it is
 * violated — the scores silently come out as `undefined` and everything sorts as unscored.
 *
 * Run: node core-component-ordering.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  partitionComponentsForPacking, orderComponentsByPosition,
} from '../src/graph-core/componentOrdering.js';

/**
 * Builds the fixture triple the two functions read.
 *
 * `spec` is a list of components, each a list of node descriptors. Component keys are assigned as array indices, so
 * the `components[k].c === k` invariant holds.
 *
 * @param {Array<Array<{id: string, x?: number, y?: number, dummy?: boolean, unmapped?: boolean}>>} spec
 */
const graphOf = spec => {
  const components = [];
  const itemsById = {};
  const vertexIndexById = new Map();
  const vMap = new Map();
  let nextVertex = 0;

  spec.forEach((nodes, componentKey) => {
    const vertices = {};
    nodes.forEach(({ id, x = 0, y = 0, dummy = false, unmapped = false }) => {
      vertices[id] = true;
      itemsById[id] = { id, x, y, c: componentKey };
      // A dummy carries `duType`; a real node does not. That absence is the test the module makes.
      if (dummy) itemsById[id].duType = 'chain';
      const vertex = nextVertex;
      nextVertex += 1;
      vertexIndexById.set(id, vertex);
      // A negative vMap entry means "in the model but not in the current view".
      vMap.set(vertex, unmapped ? -1 : vertex);
    });
    components.push({ c: componentKey, vertices, edges: [`edge-of-${componentKey}`] });
  });

  const model = { state: { vertexMap: { getUniqueInverse: id => vertexIndexById.get(id) } } };
  return { components, itemsById, model, view: { vMap } };
};

/** A three-component fixture reused where the INPUTS have to be inspected after the call. */
const partitionInputs = () => graphOf([[{ id: 'a' }, { id: 'b' }], [{ id: 'c' }], [{ id: 'd' }]]);
/** The merged pseudo-component's vertex ids, sorted for comparison. */
const blockVertices = packingComponents => Object.keys(packingComponents[0].vertices).sort();

// --- partitionComponentsForPacking: the merged block ----------------------------------------------
{
  // THE COMPONENTS' OWN VERTEX OBJECTS ARE NOT MUTATED. `mergeInto(target, source)` copies source into
  // TARGET and returns it, so the accumulator has to be the first argument -- with the two swapped the
  // merge still produces the right *content*, because it is the same union either way, but it writes every
  // other component's vertices into the FIRST component's object. The graph is corrupted and the returned
  // block looks perfect.
  //
  // Only visible by inspecting the inputs afterwards, which no assertion about the output can do.
  const { components, itemsById } = partitionInputs();
  const before = components.map(component => Object.keys(component.vertices).sort());
  const { packingComponents } = partitionComponentsForPacking(components, itemsById, []);
  assert.deepStrictEqual(blockVertices(packingComponents), ['a', 'b', 'c', 'd'], 'the block is right');
  assert.deepStrictEqual(components.map(component => Object.keys(component.vertices).sort()), before,
    'and no component\'s own vertices were written to');
  // Also on the seeded path, which merges through a different line.
  const seeded = partitionInputs();
  const seededBefore = seeded.components.map(component => Object.keys(component.vertices).sort());
  partitionComponentsForPacking(seeded.components, seeded.itemsById, ['a', 'c']);
  assert.deepStrictEqual(
    seeded.components.map(component => Object.keys(component.vertices).sort()), seededBefore);
  // And the block is not an alias of any component's vertices, which is the other way the same bug shows.
  const aliased = partitionInputs();
  const result = partitionComponentsForPacking(aliased.components, aliased.itemsById, []);
  for (const component of aliased.components) {
    assert.notStrictEqual(result.packingComponents[0].vertices, component.vertices);
  }
}
{
  // With no seeds, EVERY component is ordered and the packing list holds nothing but the block. The
  // opposite of the natural reading -- "no seeds picks none" -- so it is asserted first and directly.
  const { components, itemsById } = graphOf([
    [{ id: 'a' }, { id: 'b' }],
    [{ id: 'c' }],
    [{ id: 'd' }],
  ]);
  const { orderedComponents, packingComponents } = partitionComponentsForPacking(
    components, itemsById, []);

  assert.deepStrictEqual(orderedComponents, [0, 1, 2], 'all three, in storage order');
  assert.strictEqual(packingComponents.length, 1, 'only the merged block');
  assert.deepStrictEqual(blockVertices(packingComponents), ['a', 'b', 'c', 'd'],
    'and it holds every vertex');
  // ITS `edges` IS DELIBERATELY EMPTY: the packer only needs vertices to compute an outline, and the real
  // edges stay on the individual components. This reads like an oversight and is not.
  assert.deepStrictEqual(packingComponents[0].edges, []);
  assert.deepStrictEqual(Object.keys(packingComponents[0]).sort(), ['edges', 'vertices']);
  // The originals are untouched -- they keep their own edges, and their vertices are not stolen.
  assert.deepStrictEqual(components[0].edges, ['edge-of-0']);
  assert.deepStrictEqual(Object.keys(components[0].vertices), ['a', 'b']);
}
{
  // With seeds, the seeded components are ordered and every other one goes to the packer -- and the block
  // is at the FRONT, so the packer places the deliberate arrangement before it starts filling space.
  const { components, itemsById } = graphOf([
    [{ id: 'a' }],
    [{ id: 'b' }],
    [{ id: 'c' }],
  ]);
  const { orderedComponents, packingComponents } = partitionComponentsForPacking(
    components, itemsById, ['b']);

  assert.deepStrictEqual(orderedComponents, [1]);
  assert.strictEqual(packingComponents.length, 3, 'the block, plus the two free components');
  assert.deepStrictEqual(blockVertices(packingComponents), ['b'], 'the block is the seeded one');
  assert.strictEqual(packingComponents[0].edges.length, 0, 'and it is the block that is first');
  assert.deepStrictEqual(packingComponents.slice(1).map(component => component.c), [0, 2],
    'then the unseeded components, in storage order');
  // The free components are the ORIGINAL objects, by reference -- not copies -- so the packer sees their
  // real edges.
  assert.strictEqual(packingComponents[1], components[0]);
  assert.strictEqual(packingComponents[2], components[2]);
}
{
  // FIRST MENTION WINS. Two seeds in the same component claim it once, and a later seed in an
  // already-claimed component does not move it. The fixture seeds in the opposite order to storage, so a
  // version that ordered by component index rather than by seed order would fail.
  const { components, itemsById } = graphOf([
    [{ id: 'a1' }, { id: 'a2' }],
    [{ id: 'b1' }],
  ]);
  const seededSecondFirst = partitionComponentsForPacking(components, itemsById, ['b1', 'a1']);
  assert.deepStrictEqual(seededSecondFirst.orderedComponents, [1, 0],
    'the seeds\' order, not the components\'');
  // And a repeat of an already-claimed component is ignored rather than duplicating it.
  const repeated = partitionComponentsForPacking(components, itemsById, ['a1', 'a2', 'b1']);
  assert.deepStrictEqual(repeated.orderedComponents, [0, 1], 'a2 did not re-claim component 0');
  const doubled = partitionComponentsForPacking(components, itemsById, ['a1', 'a1']);
  assert.deepStrictEqual(doubled.orderedComponents, [0]);
}
{
  // Seeding EVERY component skips the scan for unclaimed ones -- the `orderedComponents.length <
  // components.length` guard -- and the result is the same as the no-seed case except for the ordering.
  const { components, itemsById } = graphOf([[{ id: 'a' }], [{ id: 'b' }]]);
  const { orderedComponents, packingComponents } = partitionComponentsForPacking(
    components, itemsById, ['b', 'a']);
  assert.deepStrictEqual(orderedComponents, [1, 0]);
  assert.strictEqual(packingComponents.length, 1, 'nothing left to pack freely');
  assert.deepStrictEqual(blockVertices(packingComponents), ['a', 'b']);
}
{
  // THE BLOCK IS ALWAYS PRESENT, even when there is nothing in it. An empty graph still yields a
  // one-element packing list, so a caller can index `[0]` unconditionally.
  const { components, itemsById } = graphOf([]);
  const empty = partitionComponentsForPacking(components, itemsById, []);
  assert.deepStrictEqual(empty.orderedComponents, []);
  assert.strictEqual(empty.packingComponents.length, 1);
  assert.deepStrictEqual(empty.packingComponents[0], { vertices: {}, edges: [] });
  // And with components but no seeds reaching them -- impossible here, since no seeds means all ordered,
  // but the shape is the same for a single empty component.
  const oneEmpty = graphOf([[]]);
  const result = partitionComponentsForPacking(oneEmpty.components, oneEmpty.itemsById, []);
  assert.deepStrictEqual(result.orderedComponents, [0]);
  assert.deepStrictEqual(result.packingComponents[0].vertices, {});
}
{
  // The merged vertices are a FRESH object -- merging does not write into the first component's own
  // vertex dict, which would corrupt the component the block was built from.
  const { components, itemsById } = graphOf([[{ id: 'a' }], [{ id: 'b' }]]);
  const { packingComponents } = partitionComponentsForPacking(components, itemsById, []);
  assert.notStrictEqual(packingComponents[0].vertices, components[0].vertices);
  assert.deepStrictEqual(Object.keys(components[0].vertices), ['a'], 'still just its own');
  assert.deepStrictEqual(Object.keys(components[1].vertices), ['b']);
}

// --- orderComponentsByPosition: scoring by mean position ------------------------------------------
{
  // Components are ordered by the MEAN coordinate of their real, mapped nodes along the given axis. The
  // point is stability: on a re-layout, components stay roughly where the user last saw them rather than
  // being reshuffled into storage order.
  const graph = graphOf([
    [{ id: 'right', x: 100 }],
    [{ id: 'left', x: 0 }],
    [{ id: 'middle', x: 50 }],
  ]);
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(orderedComponents, [1, 2, 0], 'left, middle, right');
  // The axis is a property name, so the same graph orders differently on `y`.
  const byY = orderComponentsByPosition(
    graph.components, 'y', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(byY.orderedComponents, [0, 1, 2], 'all y = 0, so the incoming order stands');
}
{
  // IT IS A MEAN, not a minimum or a first-node position. A component whose nodes straddle another's
  // single node is placed by its average -- so this fixture, where a naive "leftmost node" rule would
  // give the opposite answer, separates the two.
  const graph = graphOf([
    [{ id: 'wide-left', x: 0 }, { id: 'wide-right', x: 100 }],   // mean 50
    [{ id: 'narrow', x: 40 }],                                    // mean 40
  ]);
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(orderedComponents, [1, 0], 'mean 40 before mean 50');
  // Whereas the leftmost node of component 0 is at 0, which would have put it first.
}
{
  // The packing list is passed straight through from the partition step, unsorted and unaltered -- only
  // the ordered keys are sorted.
  const graph = graphOf([[{ id: 'a', x: 10 }], [{ id: 'b', x: 0 }], [{ id: 'c', x: 5 }]]);
  const partitioned = partitionComponentsForPacking(graph.components, graph.itemsById, ['a']);
  const ordered = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, ['a'], graph.model, graph.view);
  assert.deepStrictEqual(
    ordered.packingComponents.map(component => component.c),
    partitioned.packingComponents.map(component => component.c));
  assert.deepStrictEqual(ordered.orderedComponents, [0], 'one seed, so nothing to reorder');
}

// --- the two exclusions from the score ------------------------------------------------------------
{
  // DUMMIES ARE EXCLUDED, because their positions are interpolated artefacts of the chain they belong to
  // rather than places the user put anything. This fixture puts a dummy far out on one side, so counting
  // it would flip the order.
  const graph = graphOf([
    [{ id: 'real-a', x: 10 }, { id: 'dummy-a', x: 1000, dummy: true }],
    [{ id: 'real-b', x: 20 }],
  ]);
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(orderedComponents, [0, 1],
    'scored 10 and 20 -- the dummy at 1000 was ignored');
  // Counting it would have made component 0 score 505 and sort second, which is the failure this catches.
}
{
  // UNMAPPED NODES ARE EXCLUDED, for a different reason: they are in the model but not the current view,
  // and their `vMap` entry is negative. Asserted separately from the dummy case, because a fixture
  // exercising only one would pass an implementation checking only that one.
  const graph = graphOf([
    [{ id: 'shown-a', x: 10 }, { id: 'hidden-a', x: 1000, unmapped: true }],
    [{ id: 'shown-b', x: 20 }],
  ]);
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(orderedComponents, [0, 1], 'the unmapped node at 1000 was ignored');
}
{
  // The test is `>= 0`, so vertex ZERO counts. That boundary matters because vertex indices start at 0
  // and a truthiness test would silently drop the first node of every graph.
  const graph = graphOf([[{ id: 'first', x: 100 }], [{ id: 'second', x: 0 }]]);
  // `first` is vertex 0, mapped to 0.
  assert.strictEqual(graph.view.vMap.get(0), 0);
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(orderedComponents, [1, 0],
    'vertex 0 was counted, so component 0 scored 100 and sorts last');
}
{
  // BOTH conditions have to hold: a node that is real but unmapped, or mapped but a dummy, is excluded
  // either way. A component of nothing but such nodes therefore scores nothing.
  const graph = graphOf([
    [{ id: 'only-dummy', x: 5, dummy: true }],
    [{ id: 'only-hidden', x: 5, unmapped: true }],
    [{ id: 'countable', x: 500 }],
  ]);
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  // The one scored component sorts FIRST despite having the largest coordinate, because the other two
  // are unscored and unscored sorts last.
  assert.deepStrictEqual(orderedComponents, [2, 0, 1]);
}

// --- the three-way comparator ----------------------------------------------------------------------
{
  // UNSCORED SORTS LAST, whichever side of the comparison it lands on. Both orders of the same pair are
  // exercised, because a comparator that returned the wrong sign on one branch would be right half the
  // time and the fixture order would decide.
  const scoredFirst = graphOf([
    [{ id: 'scored', x: 10 }],
    [{ id: 'unscored', x: 0, dummy: true }],
  ]);
  assert.deepStrictEqual(
    orderComponentsByPosition(scoredFirst.components, 'x', scoredFirst.itemsById, [],
      scoredFirst.model, scoredFirst.view).orderedComponents,
    [0, 1]);

  const unscoredFirst = graphOf([
    [{ id: 'unscored', x: 0, dummy: true }],
    [{ id: 'scored', x: 10 }],
  ]);
  assert.deepStrictEqual(
    orderComponentsByPosition(unscoredFirst.components, 'x', unscoredFirst.itemsById, [],
      unscoredFirst.model, unscoredFirst.view).orderedComponents,
    [1, 0], 'the scored one is promoted past it');
}
{
  // TWO UNSCORED COMPONENTS KEEP THEIR INCOMING ORDER, which is why the incoming index is captured
  // before sorting.
  //
  // Note this is only *observably* the explicit tie-break on an engine whose sort is unstable. V8's is
  // stable, so deleting the tie-break would change nothing here -- which is exactly why it needs a test:
  // the redundancy is invisible until the comparator is reused somewhere order is derived differently.
  // The assertion is written against the incoming order the partition step produced, so it pins the
  // intent regardless.
  const graph = graphOf([
    [{ id: 'd1', x: 0, dummy: true }],
    [{ id: 'd2', x: 0, dummy: true }],
    [{ id: 'd3', x: 0, dummy: true }],
  ]);
  const partitioned = partitionComponentsForPacking(graph.components, graph.itemsById, []);
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(orderedComponents, partitioned.orderedComponents,
    'all unscored, so the incoming order is preserved exactly');
  assert.deepStrictEqual(orderedComponents, [0, 1, 2]);
  // Seeded in a non-storage order, the incoming order is the SEEDS' order and the tie-break preserves
  // that instead -- which is the case where "incoming" and "storage" differ.
  const seeded = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, ['d3', 'd1', 'd2'], graph.model, graph.view);
  assert.deepStrictEqual(seeded.orderedComponents, [2, 0, 1]);
}
{
  // EQUAL SCORES compare as 0, so they too keep their relative order on a stable sort. Distinct from the
  // unscored tie-break, which takes the explicit branch.
  const graph = graphOf([
    [{ id: 'a', x: 50 }],
    [{ id: 'b', x: 50 }],
    [{ id: 'c', x: 50 }],
  ]);
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(orderedComponents, [0, 1, 2]);
}
{
  // Negative and fractional coordinates order correctly -- it is a numeric subtraction, not a string
  // comparison, which is the classic sort bug and would put -100 after 50.
  const graph = graphOf([
    [{ id: 'a', x: 50 }],
    [{ id: 'b', x: -100 }],
    [{ id: 'c', x: 0.5 }],
    [{ id: 'd', x: -0.5 }],
  ]);
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(orderedComponents, [1, 3, 2, 0]);
}
{
  // THE SORT DOES NOT MUTATE the partition step's array -- `slice()` is taken first. Verified by
  // comparing against a fresh partition of the same input, since the two calls must agree on the
  // incoming order.
  const graph = graphOf([[{ id: 'a', x: 100 }], [{ id: 'b', x: 0 }]]);
  const partitioned = partitionComponentsForPacking(graph.components, graph.itemsById, []);
  const before = partitioned.orderedComponents.slice();
  const ordered = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  assert.deepStrictEqual(partitioned.orderedComponents, before);
  assert.deepStrictEqual(ordered.orderedComponents, [1, 0], 'and the returned one is sorted');
  assert.notDeepStrictEqual(ordered.orderedComponents, before);
}

// --- the array-indexed-by-key invariant ------------------------------------------------------------
{
  // Scores are collected by ARRAY POSITION and read back by COMPONENT KEY, which only works because
  // `components` is an array indexed by its own keys. Asserted on the fixture so the invariant is
  // explicit rather than incidental.
  const graph = graphOf([[{ id: 'a', x: 1 }], [{ id: 'b', x: 2 }], [{ id: 'c', x: 3 }]]);
  graph.components.forEach((component, at) => {
    assert.strictEqual(component.c, at, 'components[k].c === k');
  });
}
{
  // WHEN THE INVARIANT IS VIOLATED the scores are looked up at the wrong index and come out `undefined`,
  // so everything sorts as unscored and the deliberate ordering is silently lost. No error, no warning.
  //
  // Pinned as the failure mode rather than as a supported input: this is what would happen if component
  // keys ever became non-numeric, and it is the reason the module's comment flags the assumption.
  const graph = graphOf([[{ id: 'a', x: 100 }], [{ id: 'b', x: 0 }]]);
  graph.components.forEach((component, at) => {
    component.c = `key-${at}`;
    Object.values(graph.itemsById).forEach(item => {
      if (graph.components[at].vertices[item.id]) item.c = `key-${at}`;
    });
  });
  const { orderedComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, [], graph.model, graph.view);
  // The incoming order survives, because every comparison is unscored-versus-unscored -- but the
  // positional information is gone.
  assert.deepStrictEqual(orderedComponents, ['key-0', 'key-1'],
    'string keys: the position-based ordering is silently lost, not reported');
  assert.notDeepStrictEqual(orderedComponents, ['key-1', 'key-0'],
    'which is NOT the order the coordinates called for');
}

// --- interaction between the two functions ---------------------------------------------------------
{
  // Only the ORDERED group is sorted. Seeded components are ordered by position among themselves, and the
  // unseeded ones stay in the packing list untouched -- so seeding is what opts a component into
  // deliberate placement, and position is what decides where within that.
  const graph = graphOf([
    [{ id: 'a', x: 300 }],
    [{ id: 'b', x: 100 }],
    [{ id: 'c', x: 200 }],
    [{ id: 'free', x: 0 }],
  ]);
  const { orderedComponents, packingComponents } = orderComponentsByPosition(
    graph.components, 'x', graph.itemsById, ['a', 'b', 'c'], graph.model, graph.view);
  assert.deepStrictEqual(orderedComponents, [1, 2, 0], 'b at 100, c at 200, a at 300');
  assert.deepStrictEqual(packingComponents.slice(1).map(component => component.c), [3],
    'the unseeded component packs freely, whatever its position');
  assert.deepStrictEqual(blockVertices(packingComponents), ['a', 'b', 'c'],
    'and the block holds exactly the ordered group');
}

{
  // THE SCORE IS A MEAN, not a total, and it starts from ZERO. Both are invisible while every component
  // has the same number of countable nodes -- a total and a mean then differ by a constant factor and sort
  // identically, and a seeded total shifts every score by the same amount. So these two fixtures give the
  // components DIFFERENT node counts, which is the only thing that separates the three formulas.
  //
  // First: a mean versus a total. One node at 100 against three nodes averaging 50.
  const totals = graphOf([
    [{ id: 'p', x: 100 }],
    [{ id: 'q', x: 50 }, { id: 'r', x: 50 }, { id: 's', x: 50 }],
  ]);
  assert.deepStrictEqual(
    orderComponentsByPosition(totals.components, 'x', totals.itemsById, [], totals.model, totals.view)
      .orderedComponents,
    [1, 0], 'component 1 has the smaller MEAN (50 vs 100) though the larger total (150 vs 100)');

  // Second: the accumulator's starting value. A total seeded at 1 shifts a one-node component's mean by a
  // whole unit and a ten-node component's by a tenth, so two components whose means are within that gap
  // swap places. Component 0 averages 10 over one node; component 1 averages 10.5 over ten.
  const seeded = graphOf([
    [{ id: 'one', x: 10 }],
    Array.from({ length: 10 }, (unused, at) => ({ id: `m${at}`, x: at === 0 ? 15 : 10 })),
  ]);
  const meanOfSecond = (15 + 9 * 10) / 10;
  assert.ok(Math.abs(meanOfSecond - 10.5) < 1e-12, 'component 1 averages 10.5');
  assert.deepStrictEqual(
    orderComponentsByPosition(seeded.components, 'x', seeded.itemsById, [], seeded.model, seeded.view)
      .orderedComponents,
    [0, 1], '10 sorts before 10.5');
  // Seeded at 1 the two become 11 and 10.6, which is the other order -- so this fixture is the one that
  // can tell them apart, and the margin is stated rather than assumed.
  assert.ok(10 + 1 / 1 > meanOfSecond + 1 / 10, 'a seeded total really does flip these two');
}

console.log('MODULE: all assertions passed');
