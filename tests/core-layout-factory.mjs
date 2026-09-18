/**
 * Persisted suite for `src/layoutFactory.js` and `src/layoutProperties.js` (2 importers each).
 *
 * These two are one job split in half: `layoutProperties.js` projects chart items into the flat,
 * index-addressed property bags the layout engine reads, and `layoutFactory.js` translates the chart's
 * user-facing options into the engine's internal ones and starts a run. Testing them together is what makes
 * the interesting assertions possible — several of the factory's decisions are only observable in the
 * property bag it produces, and several of the bag's are only meaningful once a layout has run against it.
 *
 * The suite drives the **real** engine, synchronously, on tiny graphs. No stubs. That is affordable here and
 * it is what lets the pinning assertions be about an actual layout moving actual nodes rather than about a
 * flag being set.
 *
 * ### The fixed corruption
 * `resolveFixed`'s `firstFixed` branch read `vertexMap.getUniqueInverse("combo")` — a literal method name
 * where a node id belongs. Corrected to `fixedIds[0]`, the first fixed node. Pinned by the case that fixes
 * two different nodes in turn and checks `pinTo` follows the first of them: the uncorrected version returns
 * the same junk value either way, so any test that only checked `pinTo` was *set* would pass it.
 *
 * ### What else is worth pinning
 *
 *  - **`position2d` maps each item to itself.** No copy is made, so the layout writes positions back through
 *    the same object references the caller handed in. That is the mechanism by which a layout run mutates the
 *    chart, and it is asserted by running one and reading the input objects.
 *  - **Pinning is expressed as zero speed**, not as a separate flag, so every layout honours it without
 *    knowing what "fixed" means. Asserted both as a property value and as an outcome — a pinned node must
 *    still be where it started after a real run.
 *  - **The size fallback is 0.5, deliberately not 0.** A genuinely zero-sized vertex makes overlap removal
 *    and packing degenerate, because there is no separation to solve for. Asserted as the exact value, since
 *    "some small number" is what a well-meaning change would substitute.
 *  - **Caller-supplied engine options win.** `Object.assign(defaults, request.libgOpts || {})` — the
 *    caller's bag is the *second* argument. Reversing that would silently make every override a no-op, and
 *    nothing else about the call would look different.
 *  - **Overlap-removal padding is *inverted* from tightness**, `(10 - tightness) / 100`, and its maximum is
 *    `Infinity` so a large graph can spread as far as it needs. Both the inversion and the unbounded maximum
 *    are asserted; note that at tightness 10 the proportion is exactly 0, which is a reachable end of the
 *    dial rather than an error.
 *  - **Two spellings of the same idea are preserved.** Organic passes `initializationOptions`; lens passes
 *    `initializationOpts`. The engine reads them per layout, so unifying them — which is exactly what a
 *    reader would do — breaks one of the two.
 *  - **`undefined` rather than `null` for options that do not apply**, so the engine falls back to its own
 *    default instead of having to interpret a value. Worth checking the key's *presence* as well as its
 *    value, and doing so turned up a small discrepancy: the module's comments describe `seed` and `packing`
 *    as left "absent", but they are written by object literals, so the keys are present holding `undefined`.
 *    Harmless where they sit — both are nested inside the merged bag rather than merged themselves — but
 *    `Object.assign` copies own enumerable keys regardless of value, so it would not be harmless if either
 *    moved up a level. Pinned as observed.
 *  - **Overlap removal and lens pin nothing, ever.** Both hardcode an empty fixed config: a pinned node
 *    might be the very thing that has to move for an overlap to clear, and a lens arranges the whole graph
 *    as one figure. Asserted as `fixConfig`, so a future change that threaded the caller's fixed list
 *    through has to argue with a test.
 *  - **The `absolute` group pinning uses the bounding-box centre, not the mean.** With unevenly distributed
 *    fixed nodes a mean is pulled toward whichever side has more of them. The case below uses three nodes
 *    clustered at one end and one at the other, where the two answers differ.
 *
 * One preserved oddity is recorded rather than tidied: **`buildFixedGroupProperties` sizes its bag by vertex
 * count while addressing it by group id.** That is safe, because group ids are themselves vertex indices and
 * so cannot exceed the vertex count, but it over-allocates for a graph with few groups.
 *
 * ### Four spellings that no fixture can distinguish, and why no fixture is attempted
 * Recorded here so a reader does not mistake them for gaps:
 *
 *  - **`fixedLookup[item.id] !== undefined` versus a bare truthiness test.** `toIdLookup`
 *    (coreUtils.js) stores the literal `true` for every id it is given and nothing else, so the only
 *    values the lookup can yield are `true` and `undefined`. The two tests agree on both.
 *  - **`sizes.box(...) ?? fallback` versus `||`.** The two differ only for a left operand that is falsy
 *    but not nullish. The sizer's `box` is `createNodeMetrics.box` (nodeMetrics.js:252), which returns
 *    either `null` -- for an id the chart no longer holds -- or the object `nodeBox` builds, never `0`,
 *    `''`, `false` or `NaN`. Unreachable, so `??` and `||` are the same function here.
 *  - **`fixed.pinOptions?.pinTo` versus a plain member read.** Only `organic` and `pack` read it, and in
 *    both `fixed` is `resolveFixed(request)`, which builds `const pinOptions = {}` unconditionally and
 *    always returns it. The optional chain can never short-circuit. (`reduceOverlaps` and `lens` build a
 *    `fixed` with no `pinOptions` at all -- but neither of them reads `pinTo`, which is the point.)
 *  - **Copying the fixed positions, and pushing each group onto `groupsSeen` only once.**
 *    `buildPropertyBagFrom` (propertyBags.js) applies each property's `map` EAGERLY as it drains the
 *    iterator, so `centreOf` has consumed the point array before the bag is returned: no reference to a
 *    live item outlives the call, and the copy cannot be observed through the bag. (The copy is still
 *    load-bearing documentation, and the "moving the item does not move the pin" case below pins the
 *    behaviour whether or not the copy is what achieves it.) By the same eagerness, a duplicated entry
 *    in `groupsSeen` writes the same slot twice from the same point array, so the second write stores a
 *    deep-equal centre over the first -- and since `count` is passed explicitly, the iterator's length
 *    never reaches the bag either.
 *
 * Run: node core-layout-factory.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createLayoutFactory } from '../src/layout-core/layoutFactory.js';
import {
  buildLayoutProperties, buildFixedGroupProperties, PACKING_PADDING, LENS_BASE,
} from '../src/layout-core/layoutProperties.js';
import { buildAnalysisGraph } from '../src/graph-core/analysisGraph.js';
import { LayoutProperty } from '../src/layout-core/layoutCommon.js';
import { LayoutName, AdaptiveProxy } from '../src/layout-core/layoutRunner.js';
import { ComponentGroups } from '../src/graph-core/connectedComponents.js';

/**
 * A sizer that answers every question, with level-dependent boxes AND circles so the two detail
 * levels are distinguishable.
 *
 * `DETAIL.EVERYTHING` is 2 and `DETAIL.WITH_LABELS` is 1 (nodeMetrics.js), and the real sizer's boxes
 * genuinely differ between them -- level 1 drops glyphs and disjoint labels. A `box` that ignored its
 * level, as this one first did, makes the bag's choice of level invisible.
 */
const sizerOf = ({ box, circle, bodyRadius } = {}) => ({
  box: box || ((id, level) => (level === 2
    ? { x1: -1, y1: -2, x2: 3, y2: 4 }
    : { x1: -0.25, y1: -0.5, x2: 0.75, y2: 1 })),
  circle: circle || ((id, level) => ({ x: 0, y: 0, r: level === 2 ? 7 : 5 })),
  bodyRadius: bodyRadius || (() => 9),
});

/** A sizer that can measure nothing, to reach the fallback branches. */
const blindSizer = () => ({ box: () => null, circle: () => null, bodyRadius: () => undefined });

/** `{ id, x, y }` nodes keyed by id, as a snapshot's `vertices`. */
const verticesOf = nodes => Object.fromEntries(nodes.map(node => [node.id, node]));

/** Runs a synchronous runner to completion and returns the error it reported, if any. */
const runToCompletion = runner => {
  let reported = 'not called';
  runner(error => { reported = error; });
  assert.notStrictEqual(reported, 'not called', 'the completion callback fired');
  return reported;
};

// --- the exported constants -----------------------------------------------------------------------
{
  // Packing padding is PROPORTIONAL with absolute bounds either side, which is what keeps packing
  // sensible for a handful of tiny components and for hundreds of large ones alike. A bare proportion
  // would collapse for small content and a bare absolute would swamp it.
  assert.deepStrictEqual(PACKING_PADDING, { proportion: 0.12, min: 20, max: 200 });
  assert.strictEqual(LENS_BASE, 42);
}

// --- buildLayoutProperties: the bag's contents -----------------------------------------------------
{
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }, { id: 'c', x: 100, y: 100 }];
  const state = buildAnalysisGraph(nodes, [{ id: 'e', id1: 'a', id2: 'b' }]);
  const properties = buildLayoutProperties(state, sizerOf(), { nodeIds: ['a'], absolute: false });

  // The bag carries the four size notions, position, speed, and whatever the analysis pass derives.
  assert.deepStrictEqual(Object.keys(properties).sort(), [
    LayoutProperty.avgNeighbourDegree, LayoutProperty.boundingBox, LayoutProperty.boundingCircle,
    LayoutProperty.circumcircle, LayoutProperty.degree, LayoutProperty.group, LayoutProperty.kcore,
    LayoutProperty.position2d, LayoutProperty.radius, LayoutProperty.speed,
  ].sort());
  // With `absolute: false` there is NO group pinning -- the two group properties are absent entirely
  // rather than present and inert.
  assert.strictEqual(LayoutProperty.groupCenter in properties, false);
  assert.strictEqual(LayoutProperty.groupSpeed in properties, false);

  // THREE SIZE NOTIONS, and they are genuinely different -- level 2 for the full extent including
  // labels, level 1 for the body only. A bag that read the same level for both would be plausible and
  // would make force-directed repulsion use label extents.
  assert.strictEqual(properties[LayoutProperty.boundingCircle].get(0).r, 7, 'level 2');
  assert.strictEqual(properties[LayoutProperty.circumcircle].get(0).r, 5, 'level 1');
  assert.notStrictEqual(
    properties[LayoutProperty.boundingCircle].get(0).r,
    properties[LayoutProperty.circumcircle].get(0).r);
  assert.strictEqual(properties[LayoutProperty.radius].get(0), 9, 'the body radius, as a scalar');

  // THE COORDINATE VOCABULARY IS TRANSLATED: the sizer speaks x1/y1/x2/y2 and the engine speaks tl/br.
  // Asymmetric numbers, so a transposed corner cannot pass.
  assert.deepStrictEqual(properties[LayoutProperty.boundingBox].get(0), {
    tl: { x: -1, y: -2 }, br: { x: 3, y: 4 },
  });
  // AND IT IS THE LEVEL-2 BOX. `boundingBox` is for overlap removal, so it wants the full extent
  // INCLUDING labels and glyphs; the level-1 box is the smaller one the sizer offers. Asserted as a
  // difference rather than a value, because the level is an argument no other assertion can see.
  assert.notDeepStrictEqual(properties[LayoutProperty.boundingBox].get(0), {
    tl: { x: -0.25, y: -0.5 }, br: { x: 0.75, y: 1 },
  }, 'the level-2 box, not the level-1 one');

  // THE ANALYSIS PROPERTIES STAY LAZY. `analysisProps` installs enumerable GETTERS, so degree, kcore
  // and the rest cost nothing for a layout that never reads them -- and the final merge is
  // `Object.assign(withAnalysis, groupPinning)`, the analysed bag FIRST, precisely so those getters
  // survive into the result. Reversing the two operands produces the same key set with the same
  // values, so nothing about the contents can tell them apart; what it destroys is the laziness,
  // because `Object.assign` reads every getter it copies.
  for (const key of [
    LayoutProperty.degree, LayoutProperty.kcore, LayoutProperty.avgNeighbourDegree,
  ]) {
    const descriptor = Object.getOwnPropertyDescriptor(properties, key);
    assert.strictEqual(typeof descriptor.get, 'function', `${key} is still a getter`);
    assert.strictEqual('value' in descriptor, false, `${key} was not forced`);
  }
}
{
  // `position2d` MAPS EACH ITEM TO ITSELF. No copy: the item already has `x` and `y`, so it doubles as
  // its own position record and the layout writes back through the same reference. That identity is the
  // mechanism by which a run mutates the chart, so it is asserted by reference and not by value.
  const a = { id: 'a', x: 0, y: 0 };
  const state = buildAnalysisGraph([a], []);
  const properties = buildLayoutProperties(state, sizerOf(), null);
  assert.strictEqual(properties[LayoutProperty.position2d].get(0), a, 'the item itself');
}
{
  // THE FALLBACK EXTENT IS 0.5, NOT 0. A zero-sized vertex makes overlap removal and packing degenerate,
  // because there is no separation to solve for. The exact value is asserted because "some small number"
  // is precisely what a well-meaning change would substitute.
  const state = buildAnalysisGraph([{ id: 'a', x: 0, y: 0 }], []);
  const properties = buildLayoutProperties(state, blindSizer(), null);
  assert.deepStrictEqual(properties[LayoutProperty.boundingBox].get(0), {
    tl: { x: -0.5, y: -0.5 }, br: { x: 0.5, y: 0.5 },
  }, 'a uniform box of the fallback extent, centred on the origin');
  assert.deepStrictEqual(properties[LayoutProperty.boundingCircle].get(0), { x: 0, y: 0, r: 0.5 });
  assert.deepStrictEqual(properties[LayoutProperty.circumcircle].get(0), { x: 0, y: 0, r: 0.5 });
  assert.notStrictEqual(properties[LayoutProperty.boundingCircle].get(0).r, 0);
  // `radius` has NO fallback -- an unmeasurable body radius comes through as undefined. Transcribed as
  // found, and worth knowing, since it is the one size property that can reach the engine unset.
  assert.strictEqual(properties[LayoutProperty.radius].get(0), undefined);
}
{
  // The fallback is used per-item, so a graph where only some items are measurable gets real sizes for
  // those and the fallback for the rest -- rather than the whole bag falling back together.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 1, y: 1 }];
  const state = buildAnalysisGraph(nodes, []);
  const partial = sizerOf({ circle: id => (id === 'a' ? { x: 0, y: 0, r: 20 } : null) });
  const properties = buildLayoutProperties(state, partial, null);
  const vertexOf = id => state.vertexMap.getUniqueInverse(id);
  assert.strictEqual(properties[LayoutProperty.boundingCircle].get(vertexOf('a')).r, 20);
  assert.strictEqual(properties[LayoutProperty.boundingCircle].get(vertexOf('b')).r, 0.5);
}
{
  // PINNING IS ZERO SPEED. Not a flag -- so every layout honours it without needing to know what
  // "fixed" means, and a layout added later gets it for free.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }];
  const state = buildAnalysisGraph(nodes, []);
  const vertexOf = id => state.vertexMap.getUniqueInverse(id);

  const pinned = buildLayoutProperties(state, sizerOf(), { nodeIds: ['a'], absolute: false });
  assert.strictEqual(pinned[LayoutProperty.speed].get(vertexOf('a')), 0, 'fixed');
  assert.strictEqual(pinned[LayoutProperty.speed].get(vertexOf('b')), 1, 'free');

  // No fixed config at all, and an empty list, both leave everything free.
  for (const fixed of [null, undefined, { nodeIds: [], absolute: false }]) {
    const properties = buildLayoutProperties(state, sizerOf(), fixed);
    assert.strictEqual(properties[LayoutProperty.speed].get(vertexOf('a')), 1);
    assert.strictEqual(properties[LayoutProperty.speed].get(vertexOf('b')), 1);
  }
}
{
  // An explicit `groups` argument is installed as the group property, overriding whatever the analysis
  // pass would have derived. That is how packing and lens force their own grouping.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 100 }];
  const state = buildAnalysisGraph(nodes, []);
  // Disconnected, so the analysis pass would put them in two components.
  const derived = buildLayoutProperties(state, sizerOf(), null);
  assert.notStrictEqual(
    derived[LayoutProperty.group].get(0), derived[LayoutProperty.group].get(1),
    'left to itself, two components');

  const allInOne = ComponentGroups.build(new Int32Array(state.nodeList.length));
  const forced = buildLayoutProperties(state, sizerOf(), null, allInOne);
  assert.strictEqual(forced[LayoutProperty.group], allInOne, 'the supplied groups, by reference');
  assert.strictEqual(
    forced[LayoutProperty.group].get(0), forced[LayoutProperty.group].get(1),
    'and now one group');

  // AN EXPLICIT `null` GROUPS ARGUMENT MUST NOT BE INSTALLED. The guard is `if (groups)`, and the
  // difference between guarding and assigning unconditionally is only visible for a groups argument
  // that is falsy but NOT undefined -- which `reduceOverlaps` supplies, since it forwards whatever its
  // caller passed. Assigning `null` would defeat `defineLazyProperty`, whose presence test is
  // `target[key] !== undefined`: `null` reads as present, so the derived grouping would never be
  // installed at all and every layout would see no groups. `undefined`, by contrast, is invisible to
  // that test, which is why the omitted-argument fixtures above cannot reach this.
  const explicitNullGroups = buildLayoutProperties(state, sizerOf(), null, null);
  assert.strictEqual(explicitNullGroups[LayoutProperty.group] === null, false,
    'null was not installed as the group property');
  assert.notStrictEqual(
    explicitNullGroups[LayoutProperty.group].get(0), explicitNullGroups[LayoutProperty.group].get(1),
    'the derived grouping survived: still two components');
}

// --- buildFixedGroupProperties: the box centre, not the mean ---------------------------------------
{
  // THE CENTRE IS THE MIDDLE OF THE BOUNDING BOX, NOT THE MEAN. The distinction only shows with
  // unevenly distributed fixed nodes, so this fixture clusters three at one end and puts one at the
  // other: the mean x is 25, the box centre is 50.
  const nodes = [
    { id: 'a', x: 0, y: 0 }, { id: 'b', x: 0, y: 0 }, { id: 'c', x: 0, y: 0 },
    { id: 'd', x: 100, y: 0 },
  ];
  // All connected, so they share one group.
  const state = buildAnalysisGraph(nodes, [
    { id: 'e1', id1: 'a', id2: 'b' }, { id: 'e2', id1: 'b', id2: 'c' }, { id: 'e3', id1: 'c', id2: 'd' },
  ]);
  const properties = buildLayoutProperties(state, sizerOf(), {
    nodeIds: ['a', 'b', 'c', 'd'], absolute: true,
  });
  const group = properties[LayoutProperty.group].get(0);
  const centre = properties[LayoutProperty.groupCenter].get(group);
  assert.strictEqual(centre.x, 50, 'the box centre');
  assert.notStrictEqual(centre.x, 25, 'and specifically NOT the mean');
  assert.strictEqual(centre.y, 0);
}
{
  // Groups WITHOUT a fixed node get `groupCenter: null` and `groupSpeed: 1` -- free to move. So those,
  // not the pinned values, are the bag's defaults, and a group is pinned only by being named.
  const nodes = [
    { id: 'a', x: 10, y: 20 },
    { id: 'far', x: 500, y: 500 },
  ];
  const state = buildAnalysisGraph(nodes, []);       // disconnected: two groups
  const properties = buildLayoutProperties(state, sizerOf(), { nodeIds: ['a'], absolute: true });
  const vertexOf = id => state.vertexMap.getUniqueInverse(id);
  const groupOf = id => properties[LayoutProperty.group].get(vertexOf(id));

  assert.deepStrictEqual(properties[LayoutProperty.groupCenter].get(groupOf('a')), { x: 10, y: 20 });
  assert.strictEqual(properties[LayoutProperty.groupSpeed].get(groupOf('a')), 0, 'pinned');
  assert.strictEqual(properties[LayoutProperty.groupCenter].get(groupOf('far')), null);
  assert.strictEqual(properties[LayoutProperty.groupSpeed].get(groupOf('far')), 1, 'free');
}
{
  // THE CENTRE IS COPIED, NOT REFERENCED. `position` is the live item, which the layout is about to
  // move, so a reference would make the pin target drift with the very node it is meant to hold.
  const a = { id: 'a', x: 7, y: 8 };
  const state = buildAnalysisGraph([a], []);
  const properties = buildLayoutProperties(state, sizerOf(), { nodeIds: ['a'], absolute: true });
  const group = properties[LayoutProperty.group].get(0);
  const centre = properties[LayoutProperty.groupCenter].get(group);
  assert.deepStrictEqual(centre, { x: 7, y: 8 });
  a.x = 999;
  a.y = 999;
  assert.deepStrictEqual(properties[LayoutProperty.groupCenter].get(group), { x: 7, y: 8 },
    'moving the item does not move the pin');
}
{
  // Called directly, and the OVER-ALLOCATION is recorded: the bag is sized by vertex count while being
  // addressed by group id. Safe, because group ids are themselves vertex indices and so cannot exceed
  // the vertex count -- but it means a two-group graph of a thousand vertices allocates a thousand
  // slots. Preserved as found.
  const nodes = Array.from({ length: 10 }, (unused, index) => ({ id: `n${index}`, x: index, y: 0 }));
  const state = buildAnalysisGraph(nodes, []);
  const properties = buildLayoutProperties(state, sizerOf(), null);
  const groupProperties = buildFixedGroupProperties(
    state, properties[LayoutProperty.position2d], properties[LayoutProperty.group], ['n0', 'n3'],
  );
  assert.deepStrictEqual(Object.keys(groupProperties).sort(),
    [LayoutProperty.groupCenter, LayoutProperty.groupSpeed].sort());
  // THE OVER-ALLOCATION IS EXACTLY ONE SLOT PER VERTEX -- not one more, not one fewer. `.size` is the
  // only place the count is visible, and it is worth pinning at the exact value rather than merely
  // "enough": the bag is addressed by group id, group ids are vertex indices, so `vertexMap.size`
  // slots is precisely the bound that makes the addressing safe. A count of `size + 1` would be just
  // as safe and just as wrong, and nothing about a `get` could tell.
  assert.strictEqual(groupProperties[LayoutProperty.groupCenter].size, state.vertexMap.size);
  assert.strictEqual(groupProperties[LayoutProperty.groupSpeed].size, state.vertexMap.size);
  assert.strictEqual(state.vertexMap.size, 10, 'ten vertices, so ten slots');
  // Both named groups are pinned; the rest default to free.
  const groupOf = id => properties[LayoutProperty.group].get(state.vertexMap.getUniqueInverse(id));
  assert.strictEqual(groupProperties[LayoutProperty.groupSpeed].get(groupOf('n0')), 0);
  assert.strictEqual(groupProperties[LayoutProperty.groupSpeed].get(groupOf('n3')), 0);
  assert.strictEqual(groupProperties[LayoutProperty.groupSpeed].get(groupOf('n7')), 1);
  assert.strictEqual(groupProperties[LayoutProperty.groupCenter].get(groupOf('n7')), null);
  // POSITIONS ARE LOOKED UP BY VERTEX INDEX, NOT BY POSITION IN THE FIXED LIST. Every fixture above
  // fixes a PREFIX of the node list in order, where the loop counter and the vertex index coincide, so
  // reading `positions.get(at)` instead of `positions.get(vertex)` would give the same answer. This one
  // fixes two nodes from the middle, out of order: `at` is 0 and 1 while the vertices are n7's and n2's.
  // The graph is disconnected, so each node is its own group and each centre is that node's own point.
  const scrambled = buildFixedGroupProperties(
    state, properties[LayoutProperty.position2d], properties[LayoutProperty.group], ['n7', 'n2'],
  );
  assert.deepStrictEqual(scrambled[LayoutProperty.groupCenter].get(groupOf('n7')), { x: 7, y: 0 });
  assert.deepStrictEqual(scrambled[LayoutProperty.groupCenter].get(groupOf('n2')), { x: 2, y: 0 });
  // And the nodes whose positions `at` would have picked up instead are NOT pinned at all, so the
  // wrong-lookup build cannot even accidentally agree by pinning the same set.
  assert.strictEqual(scrambled[LayoutProperty.groupCenter].get(groupOf('n0')), null);
  assert.strictEqual(scrambled[LayoutProperty.groupCenter].get(groupOf('n1')), null);

  // An empty fixed list produces a bag of nothing but defaults, rather than an empty object -- so a
  // caller reading it still gets sensible answers.
  const none = buildFixedGroupProperties(
    state, properties[LayoutProperty.position2d], properties[LayoutProperty.group], [],
  );
  assert.strictEqual(none[LayoutProperty.groupSpeed].get(groupOf('n0')), 1);
}

// --- the factory's surface ------------------------------------------------------------------------
const snapshotOf = (nodes, edges = []) => ({ vertices: verticesOf(nodes), edges });

{
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  assert.deepStrictEqual(Object.keys(factory).sort(),
    ['adaptiveState', 'lens', 'organic', 'pack', 'reduceOverlaps', 'state'].sort());
  // `adaptiveState` is normalised to null rather than left undefined, so a caller can test it directly.
  assert.strictEqual(factory.adaptiveState, null);
  // The analysis graph is built ONCE per factory and shared by every runner it makes, which is the
  // reason the factory exists rather than each layout building its own.
  const first = factory.organic({ klOpts: {} }, true);
  const second = factory.lens({ klOpts: {} }, true);
  assert.strictEqual(first.state, factory.state);
  assert.strictEqual(second.state, factory.state);
}
{
  // THE RUNNER IS A FUNCTION with three things hung off it, so callers can both invoke it and
  // interrogate it. That shape is the contract, so it is asserted rather than assumed.
  const nodes = [{ id: 'a', x: 0, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const runner = factory.organic({ klOpts: {} }, true);
  assert.strictEqual(typeof runner, 'function');
  assert.strictEqual(typeof runner.cancel, 'function');
  assert.strictEqual(typeof runner.state, 'object');
  assert.strictEqual(typeof runner.fixConfig, 'object');
  assert.deepStrictEqual(Object.keys(runner).sort(), ['cancel', 'fixConfig', 'state']);
}

// --- THE FIXED CORRUPTION: firstFixed resolves the first fixed node -------------------------------
{
  // As transcribed, this looked up the literal string `"combo"` as a node id -- so it returned the same
  // junk index whichever nodes were fixed, and would have thrown or given nonsense for any graph
  // without a node called `combo`.
  //
  // The separating assertion is that `pinTo` FOLLOWS the first fixed id. A test that only checked
  // `pinTo` was set would pass the uncorrected version.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }, { id: 'c', x: 20, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const vertexOf = id => factory.state.vertexMap.getUniqueInverse(id);

  const pinnedToA = factory.organic(
    { klOpts: { fixed: ['a', 'c'] }, pinTo: { firstFixed: true } }, true);
  assert.strictEqual(pinnedToA.fixConfig.pinOptions.pinTo, vertexOf('a'));

  const pinnedToC = factory.organic(
    { klOpts: { fixed: ['c', 'a'] }, pinTo: { firstFixed: true } }, true);
  assert.strictEqual(pinnedToC.fixConfig.pinOptions.pinTo, vertexOf('c'));

  // Different answers for different fixed lists -- which is the whole point.
  assert.notStrictEqual(
    pinnedToA.fixConfig.pinOptions.pinTo, pinnedToC.fixConfig.pinOptions.pinTo);
  // And it is genuinely the vertex index, so the value is usable by the engine.
  assert.strictEqual(typeof pinnedToA.fixConfig.pinOptions.pinTo, 'number');
  // A graph with no node called `combo` -- which is every graph here -- still works, which the
  // uncorrected version could not guarantee.
  assert.strictEqual(nodes.some(node => node.id === 'combo'), false);
}
{
  // The `firstFixed` branch is guarded by there BEING a fixed node. With none, the fallback is used;
  // with neither, `pinTo` is absent rather than undefined.
  const nodes = [{ id: 'a', x: 0, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);

  const fallenBack = factory.organic(
    { klOpts: { fixed: [] }, pinTo: { firstFixed: true, fallback: 99 } }, true);
  assert.strictEqual(fallenBack.fixConfig.pinOptions.pinTo, 99);

  const nothing = factory.organic({ klOpts: { fixed: [] }, pinTo: { firstFixed: true } }, true);
  assert.deepStrictEqual(nothing.fixConfig.pinOptions, {}, 'no pin at all');

  // `firstFixed` WINS over the fallback when both are available -- the order of the branches, and the
  // one place the two could disagree.
  const both = factory.organic(
    { klOpts: { fixed: ['a'] }, pinTo: { firstFixed: true, fallback: 99 } }, true);
  assert.strictEqual(both.fixConfig.pinOptions.pinTo, factory.state.vertexMap.getUniqueInverse('a'));
  assert.notStrictEqual(both.fixConfig.pinOptions.pinTo, 99);

  // No `pinTo` request at all leaves the options empty.
  const unpinned = factory.organic({ klOpts: { fixed: ['a'] } }, true);
  assert.deepStrictEqual(unpinned.fixConfig.pinOptions, {});
}
{
  // STALE IDS ARE FILTERED against the snapshot, so an id left over from a previous graph is dropped
  // rather than resolving to a bogus vertex index. Note the ORDER survives the filter, which is what
  // makes `firstFixed` well-defined after filtering.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const runner = factory.organic(
    { klOpts: { fixed: ['gone', 'b', 'also-gone', 'a'] }, pinTo: { firstFixed: true } }, true);
  assert.deepStrictEqual(runner.fixConfig.nodeIds, ['b', 'a'], 'filtered, order preserved');
  assert.strictEqual(runner.fixConfig.pinOptions.pinTo, factory.state.vertexMap.getUniqueInverse('b'),
    'firstFixed is the first SURVIVING id');
  // A fixed list that is not an array at all is treated as empty rather than crashing -- it arrives
  // from user options.
  for (const notAnArray of ['a', 42, {}, true]) {
    const tolerant = factory.organic({ klOpts: { fixed: notAnArray } }, true);
    assert.deepStrictEqual(tolerant.fixConfig.nodeIds, [], `fixed: ${JSON.stringify(notAnArray)}`);
  }
  // And `absolute` is coerced to a real boolean, not passed through as whatever the caller supplied.
  assert.strictEqual(factory.organic({ klOpts: { absoluteFixed: 'yes' } }, true).fixConfig.absolute,
    true);
  assert.strictEqual(factory.organic({ klOpts: {} }, true).fixConfig.absolute, false);
}

// --- organic: option translation ------------------------------------------------------------------
{
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);

  // The translated options are written back onto the request, which is how the caller can inspect them.
  const request = { klOpts: { tightness: 5 } };
  factory.organic(request, true);
  assert.strictEqual(request.libgOpts.adaptive, false);
  assert.strictEqual(request.libgOpts.liveUpdate, false);
  assert.deepStrictEqual(request.libgOpts.packingOptions.padding, PACKING_PADDING);
  // TIGHTNESS IS REMAPPED from the user's 0..10 dial onto the engine's -1..1 attenuation. Mid-dial is
  // zero attenuation, and the ends are the extremes -- a linear map that is easy to get inverted.
  assert.strictEqual(request.libgOpts.scale.attenuation, 0, 'tightness 5 is neutral');
  const attenuationAt = tightness => {
    const req = { klOpts: { tightness } };
    factory.organic(req, true);
    return req.libgOpts.scale.attenuation;
  };
  assert.strictEqual(attenuationAt(0), -1);
  assert.strictEqual(attenuationAt(10), 1);
  assert.ok(Math.abs(attenuationAt(7.5) - 0.5) < 1e-12);
  // CLAMPED at both ends, so an out-of-range dial does not produce an out-of-range attenuation.
  assert.strictEqual(attenuationAt(-5), -1);
  assert.strictEqual(attenuationAt(99), 1);
  // An absent tightness is clamped too rather than becoming NaN -- which would poison the whole run.
  assert.ok(Number.isFinite(attenuationAt(undefined)));
}
{
  // ADAPTIVE MODE. `packing` defaults to `'adaptive'` ONLY when the mode is adaptive, and otherwise is
  // left ABSENT rather than set to a value, so the engine applies its own default. The key's presence is
  // asserted, not just its value, because a key present with `undefined` behaves differently under the
  // `Object.assign` merge below it.
  const nodes = [{ id: 'a', x: 0, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);

  const plain = { klOpts: {} };
  factory.organic(plain, true);
  assert.strictEqual(plain.libgOpts.adaptive, false);
  assert.strictEqual(plain.libgOpts.packing, undefined);

  const adaptive = { klOpts: { mode: 'adaptive' } };
  factory.organic(adaptive, true);
  assert.strictEqual(adaptive.libgOpts.adaptive, true);
  assert.strictEqual(adaptive.libgOpts.packing, 'adaptive');

  // An EXPLICIT packing wins over both, via `??` -- so `null` would be overridden but a real value is
  // kept. Checked on the adaptive path, where the default is non-undefined and could have shadowed it.
  const explicit = { klOpts: { mode: 'adaptive', packing: 'circular' } };
  factory.organic(explicit, true);
  assert.strictEqual(explicit.libgOpts.packing, 'circular');

  // The operator is `??`, NOT `||`, so a FALSY-BUT-PRESENT packing choice is respected rather than
  // being replaced by the default. `'circular'` above cannot tell the two apart -- it is truthy, so
  // both operators keep it. These two can: under `||` they would both come out as `'adaptive'`.
  for (const falsy of [false, '', 0]) {
    const explicitFalsy = { klOpts: { mode: 'adaptive', packing: falsy } };
    factory.organic(explicitFalsy, true);
    assert.strictEqual(explicitFalsy.libgOpts.packing, falsy, `packing: ${JSON.stringify(falsy)} kept`);
  }
  // `null`, on the other hand, IS overridden -- that is the one value `??` treats as absent, and it is
  // the difference between "the caller said no packing" and "the caller said nothing".
  const explicitNull = { klOpts: { mode: 'adaptive', packing: null } };
  factory.organic(explicitNull, true);
  assert.strictEqual(explicitNull.libgOpts.packing, 'adaptive');
}
{
  // THE ASPECT RATIO reaches organic's packing options too, not only pack's -- organic packs its
  // disconnected components, so it needs the same shape hint. Asserted here because the pack case below
  // is the only other place it appears, and one of the two dropping it would look like a difference
  // between the layouts rather than a defect.
  const nodes = [{ id: 'a', x: 0, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const request = { klOpts: { ratio: 1.5 } };
  factory.organic(request, true);
  assert.strictEqual(request.libgOpts.packingOptions.aspectRatio, 1.5);
  assert.deepStrictEqual(Object.keys(request.libgOpts.packingOptions).sort(),
    ['aspectRatio', 'padding']);
  // An absent ratio leaves the key present holding undefined, as with `seed` -- same object-literal
  // reason, pinned for the same reason.
  const noRatio = { klOpts: {} };
  factory.organic(noRatio, true);
  assert.strictEqual('aspectRatio' in noRatio.libgOpts.packingOptions, true);
  assert.strictEqual(noRatio.libgOpts.packingOptions.aspectRatio, undefined);
}
{
  // THE SEED. `consistent` swaps a fixed seed in; without it the seed is left ABSENT so the engine
  // seeds randomly. Absent, not null -- the `initializationOptions` object is emitted either way.
  const nodes = [{ id: 'a', x: 0, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);

  const consistent = { klOpts: { consistent: true } };
  factory.organic(consistent, true);
  assert.strictEqual(consistent.libgOpts.initializationOptions.seed, 7);
  assert.strictEqual(consistent.libgOpts.initializationOptions.consistentSeeds, true);

  const random = { klOpts: {} };
  factory.organic(random, true);
  assert.strictEqual(random.libgOpts.initializationOptions.seed, undefined);
  // THE KEY IS PRESENT WITH AN UNDEFINED VALUE, not absent. The module's comment says "absent rather
  // than null", which is true of the *value* -- `undefined` and not `null` -- but the property itself is
  // still there, because it is written by an object literal rather than added conditionally.
  //
  // That distinction is not academic: `Object.assign` copies own enumerable keys regardless of value, so
  // a present-but-undefined `seed` would OVERWRITE a seed coming the other way in a merge. It happens
  // not to matter here, because this object is nested inside the merged bag rather than merged itself.
  // Pinned as observed so the difference between the comment and the code is on the record.
  assert.deepStrictEqual(Object.keys(random.libgOpts.initializationOptions).sort(),
    ['consistentSeeds', 'seed']);
  assert.strictEqual(random.libgOpts.initializationOptions.consistentSeeds, undefined);
  assert.strictEqual(random.libgOpts.initializationOptions.seed === null, false,
    'undefined, never null -- null would be a value the engine had to interpret');
}
{
  // CALLER-SUPPLIED ENGINE OPTIONS WIN. `Object.assign(defaults, request.libgOpts || {})` -- the
  // caller's bag is the SECOND argument. Reversing it would make every override a silent no-op, and
  // nothing else about the call would look different. Asserted against two defaults that differ from
  // the overrides, so the direction is unambiguous.
  const nodes = [{ id: 'a', x: 0, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const request = {
    klOpts: { tightness: 5 },
    libgOpts: { liveUpdate: true, adaptive: true, somethingNew: 'kept' },
  };
  factory.organic(request, true);
  assert.strictEqual(request.libgOpts.liveUpdate, true, 'overrides the default false');
  assert.strictEqual(request.libgOpts.adaptive, true, 'overrides the derived false');
  assert.strictEqual(request.libgOpts.somethingNew, 'kept', 'and unknown keys pass through');
  // Defaults the caller did not mention survive.
  assert.deepStrictEqual(request.libgOpts.packingOptions.padding, PACKING_PADDING);
  assert.strictEqual(request.libgOpts.scale.attenuation, 0);
}

// --- pack -----------------------------------------------------------------------------------------
{
  // Packing takes an EXPLICIT group assignment, because packing is about arranging groups -- unlike
  // organic, which lets the analysis pass derive them.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 100 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const groups = ComponentGroups.build(new Int32Array(nodes.length));
  const request = { klOpts: { ratio: 2, packing: 'circular' } };
  const runner = factory.pack(request, groups, true);

  assert.strictEqual(request.libgOpts.packing, 'circular');
  assert.strictEqual(request.libgOpts.packingOptions.aspectRatio, 2);
  assert.deepStrictEqual(request.libgOpts.packingOptions.padding, PACKING_PADDING);
  // Pack does NOT set liveUpdate, scale or initialisation options -- it is a placement pass, not an
  // iterative one, so those would be meaningless. Asserted as absences.
  assert.strictEqual('liveUpdate' in request.libgOpts, false);
  assert.strictEqual('scale' in request.libgOpts, false);
  assert.strictEqual('initializationOptions' in request.libgOpts, false);
  assert.strictEqual(typeof runner, 'function');
  // Pack DOES honour fixed nodes and pinning, unlike overlap removal and lens.
  const pinned = factory.pack(
    { klOpts: { fixed: ['a'] }, pinTo: { firstFixed: true } }, groups, true);
  assert.deepStrictEqual(pinned.fixConfig.nodeIds, ['a']);
  assert.strictEqual(pinned.fixConfig.pinOptions.pinTo,
    factory.state.vertexMap.getUniqueInverse('a'));
  // And its adaptive packing default matches organic's.
  const adaptive = { klOpts: { mode: 'adaptive' } };
  factory.pack(adaptive, groups, true);
  assert.strictEqual(adaptive.libgOpts.packing, 'adaptive');

  // PACK MERGES THE CALLER'S ENGINE OPTIONS THE SAME WAY ORGANIC DOES -- caller second, so the caller
  // wins. Asserted separately from organic's because they are two independent `Object.assign` calls and
  // only one of them being reversed is exactly the sort of thing a copy-paste produces.
  const overridden = {
    klOpts: { ratio: 2 },
    libgOpts: { packing: 'from-the-caller', packingOptions: { padding: 'mine' }, extra: 'kept' },
  };
  factory.pack(overridden, groups, true);
  assert.strictEqual(overridden.libgOpts.packing, 'from-the-caller');
  assert.deepStrictEqual(overridden.libgOpts.packingOptions, { padding: 'mine' },
    'the whole nested object is replaced, not merged into');
  assert.strictEqual(overridden.libgOpts.extra, 'kept');
}
{
  // THE GROUP ASSIGNMENT PACK IS GIVEN IS THE ONE THAT REACHES THE ENGINE. The runner exposes `state`
  // and `fixConfig` but not the property bag, so the only way to see the bag from outside is through an
  // `AdaptiveProxy`: `addAdaptiveProps` stores the bag it is handed on `props`, and the proxy is what
  // gets driven. That makes an adaptive slot a legitimate observation seam for everything the factory
  // puts in the bag -- and it is the only one there is.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 100 }];
  const slots = { [LayoutName.pack]: null };
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), slots);
  const groups = ComponentGroups.build(new Int32Array(nodes.length));
  factory.pack({ klOpts: {} }, groups, true);

  const proxy = slots[LayoutName.pack];
  assert.ok(proxy instanceof AdaptiveProxy);
  // THE PROXY IS WHAT WAS DRIVEN, not the bare layout. `props` is set only from inside the proxy's own
  // `run`/`initialize`, so its presence is the proof that the layout variable was swapped for the proxy
  // before the driver was built.
  assert.ok(proxy.props, 'the proxy, not the raw layout, received the property bag');
  assert.strictEqual(proxy.props[LayoutProperty.group], groups,
    'and the caller\'s groups are in it, by reference');
}

// --- reduceOverlaps -------------------------------------------------------------------------------
{
  // OVERLAP REMOVAL PINS NOTHING, EVER. Hardcoded empty, because a pinned node might be the very thing
  // that has to move for the overlap to clear. Asserted as `fixConfig` so a change that threaded the
  // caller's fixed list through has to argue with a test.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 1, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const runner = factory.reduceOverlaps(
    { klOpts: { tightness: 5, fixed: ['a'], absoluteFixed: true }, pinTo: { firstFixed: true } },
    undefined, true);
  assert.deepStrictEqual(runner.fixConfig, { absolute: false, nodeIds: [] },
    'the caller\'s fixed list is ignored outright');
}
{
  // PADDING IS INVERTED FROM TIGHTNESS: a tighter setting means LESS separation, so the proportion is
  // `(10 - tightness) / 100`. Getting the direction wrong would make the tightness dial work backwards,
  // which is a plausible transcription error and perfectly plausible-looking output.
  const nodes = [{ id: 'a', x: 0, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const paddingAt = tightness => {
    const request = { klOpts: { tightness } };
    factory.reduceOverlaps(request, undefined, true);
    return request.libgOpts.padding;
  };
  assert.strictEqual(paddingAt(0).proportion, 0.1, 'loosest: the most padding');
  assert.strictEqual(paddingAt(8).proportion, 0.02);
  assert.strictEqual(paddingAt(10).proportion, 0, 'tightest: none at all, which is reachable');
  assert.ok(paddingAt(2).proportion > paddingAt(8).proportion, 'monotonically decreasing');
  // Clamped, like organic's attenuation, so an out-of-range dial cannot produce negative padding.
  assert.strictEqual(paddingAt(99).proportion, 0);
  assert.strictEqual(paddingAt(-5).proportion, 0.1);
  // THE MAXIMUM IS INFINITY, so a large graph can spread as far as it needs. A finite cap here would
  // silently fail to clear overlaps on a dense graph.
  assert.strictEqual(paddingAt(5).max, Infinity);
  assert.strictEqual(paddingAt(5).min, 0.5, 'and a small absolute floor, so tightest is not zero gap');
  // A fixed, small iteration count: overlap removal converges quickly, so there is nothing to tune.
  const request = { klOpts: { tightness: 5 } };
  factory.reduceOverlaps(request, undefined, true);
  assert.deepStrictEqual(request.libgOpts.iterations, { min: 3, max: 3 });
}
{
  // Its options are ASSIGNED OUTRIGHT, not merged -- overlap removal has no caller-tunable engine
  // options, so a caller's `libgOpts` is DISCARDED. The opposite of organic and pack, and asserted
  // because the asymmetry is easy to read as an oversight and "fix".
  const nodes = [{ id: 'a', x: 0, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const request = {
    klOpts: { tightness: 5 },
    // A FOREIGN KEY as well as a colliding one. The colliding one alone cannot see a merge that puts the
    // caller FIRST -- the hardcoded value would overwrite it either way and the result would look
    // identical. A key the module never writes is the only thing that shows whether a merge happened.
    libgOpts: { iterations: { min: 99, max: 99 }, somethingElse: 'must not survive' },
  };
  factory.reduceOverlaps(request, undefined, true);
  assert.deepStrictEqual(request.libgOpts.iterations, { min: 3, max: 3 },
    'the caller\'s iterations are thrown away');
  assert.strictEqual('somethingElse' in request.libgOpts, false, 'and so is everything else');
  assert.deepStrictEqual(Object.keys(request.libgOpts).sort(), ['iterations', 'padding']);
}

// --- lens -----------------------------------------------------------------------------------------
{
  // Lens forces EVERY vertex into a single group, since a lens arranges the whole graph as one figure
  // rather than packing components separately. Verified through the property bag: two disconnected
  // nodes end up in the same group.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 100 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const request = { klOpts: { tightness: 8, consistent: true } };
  const runner = factory.lens(request, true);

  // Like overlap removal, it pins nothing.
  assert.deepStrictEqual(runner.fixConfig, { absolute: false, nodeIds: [] });
  assert.strictEqual(request.libgOpts.liveUpdate, false);
  assert.strictEqual(request.libgOpts.scale.base, LENS_BASE);
  assert.ok(Math.abs(request.libgOpts.scale.attenuation - 0.6) < 1e-12,
    'tightness 8 maps the same way as organic');

  // THE TWO SPELLINGS. Lens passes `initializationOpts`; organic passes `initializationOptions`. The
  // engine reads them per layout, so unifying them -- exactly what a reader would do -- breaks one of
  // the two. Both halves asserted here so the divergence is deliberate and visible.
  assert.strictEqual('initializationOpts' in request.libgOpts, true);
  assert.strictEqual('initializationOptions' in request.libgOpts, false);
  assert.strictEqual(request.libgOpts.initializationOpts.seed, 7);
  const organicRequest = { klOpts: { consistent: true } };
  factory.organic(organicRequest, true);
  assert.strictEqual('initializationOptions' in organicRequest.libgOpts, true);
  assert.strictEqual('initializationOpts' in organicRequest.libgOpts, false);

  // Lens does NOT pass `consistentSeeds`, only the seed -- another asymmetry with organic.
  assert.strictEqual('consistentSeeds' in request.libgOpts.initializationOpts, false);
  // And the seed is absent when inconsistent output is fine.
  const random = { klOpts: {} };
  factory.lens(random, true);
  assert.strictEqual(random.libgOpts.initializationOpts.seed, undefined);
  assert.deepStrictEqual(Object.keys(random.libgOpts.initializationOpts), ['seed'],
    'present with an undefined value, as on the organic path');
}
{
  // LENS FORCES EVERY VERTEX INTO ONE GROUP, read out of the property bag the engine actually received.
  // The comment above infers this from the runner's behaviour; this reads the bag, through the same
  // `AdaptiveProxy.props` seam the pack case uses. Two DISCONNECTED nodes, so the analysis pass would
  // otherwise have put them in two groups -- which is what makes the forcing visible at all.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 100 }];
  const slots = { [LayoutName.lens]: null };
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), slots);
  factory.lens({ klOpts: {} }, true);

  const bag = slots[LayoutName.lens].props;
  assert.ok(bag, 'the proxy was driven');
  const groupProperty = bag[LayoutProperty.group];
  assert.strictEqual(groupProperty.get(0), groupProperty.get(1), 'one group for the whole graph');
  assert.strictEqual(groupProperty.get(0), 0, 'and specifically group 0');
  // The contrast: left to the analysis pass, the same graph is two groups. Without this row the
  // assertion above would also hold for a build that passed no groups at all on a CONNECTED graph.
  const derived = buildLayoutProperties(
    buildAnalysisGraph(nodes, []), sizerOf(), null,
  );
  assert.notStrictEqual(derived[LayoutProperty.group].get(0), derived[LayoutProperty.group].get(1));
}
{
  // LENS IS THE ONE LAYOUT THAT SUPPLIES AN INITIAL BATCH SIZE, AND IT IS 2.
  //
  // `initialBatchSize` is the number of iterations the timed driver attempts before it has any timing
  // data to size a batch from; `SetTimeoutRunner` defaults it to 1. Lens passes 2 because its iterations
  // are cheap. Three separate things are invisible without this case: lens passing the constant at all,
  // `makeRunner` forwarding it to the driver, and its value.
  //
  // None of it is reachable through `runLayoutSync`, which takes `(layout, properties)` and has no third
  // parameter -- and every other case in this file is synchronous. It is also invisible for a real layout
  // under a 100ms budget, because `work` loops until the budget is spent: the first batch is
  // `initialBatchSize` iterations but the second is sized from the measurement and swallows the rest, so
  // the TOTAL is the same whatever the initial size was.
  //
  // So the observation seam is a stand-in layout whose single iteration costs MORE than the whole batch
  // budget. Then the do-while exits after one batch and the run count IS the initial batch size. It is
  // installed through the adaptive slot, which is a legitimate seam: `makeRunner` hands the driver
  // whatever the slot holds. 2, 1 (the default) and 3 all give different counts here.
  const makeBatchSpy = costMs => ({
    runs: 0,
    resets: 0,
    reset(labels, layout) { this.resets++; this.inner = layout; },
    // Never finishes, so nothing else can stop the batch; the run is cancelled below.
    progress() { return 0.5; },
    initialize() {},
    run() {
      this.runs++;
      const until = Date.now() + costMs;
      while (Date.now() < until) { /* burn more than the 100ms batch budget */ }
    },
  });

  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 100 }];
  const spy = makeBatchSpy(120);
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), { [LayoutName.lens]: spy });
  const runner = factory.lens({ klOpts: {} }, false);      // the TIMED driver: the only one that reads it
  let completed = false;
  runner(() => { completed = true; });
  runner.cancel();

  assert.strictEqual(spy.resets, 1, 'the slot\'s occupant was reset onto the new run, not replaced');
  assert.strictEqual(completed, false, 'a layout that never finishes has not completed');
  assert.strictEqual(spy.runs, 2,
    `the first batch was LENS_INITIAL_BATCH iterations, not ${spy.runs}`);
}
{
  // Every other layout leaves the initial batch size unset, so the driver's own default of 1 applies.
  // Asserted against the same seam, so the contrast with lens is a measured difference and not an
  // assumption about which layouts pass the argument.
  const makeBatchSpy = costMs => ({
    runs: 0,
    progress() { return 0.5; },
    initialize() {},
    reset() {},
    run() {
      this.runs++;
      const until = Date.now() + costMs;
      while (Date.now() < until) { /* as above */ }
    },
  });
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }];
  const spy = makeBatchSpy(120);
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), { [LayoutName.organic]: spy });
  const runner = factory.organic({ klOpts: {} }, false);
  runner(() => {});
  runner.cancel();
  assert.strictEqual(spy.runs, 1, 'organic passes no initial batch size, so the default 1 applies');
}
{
  // `adaptiveState` IS NORMALISED to null, so a caller can test it directly. Only reachable by OMITTING
  // the argument: `null || null` is `null` either way, so a fixture that passes null explicitly -- which
  // every other case here does -- cannot see the `|| null`.
  const factory = createLayoutFactory(snapshotOf([{ id: 'a', x: 0, y: 0 }]), sizerOf());
  assert.strictEqual(factory.adaptiveState, null, 'not undefined');
  assert.strictEqual('adaptiveState' in factory, true);
}

// --- adaptive state -------------------------------------------------------------------------------
{
  // A slot holding `null` means "adaptive, not yet started", so a proxy is created. A slot holding a
  // proxy means "already running", so it is RESET onto the new graph and layout instead of being
  // replaced -- which is what lets an organic layout carry momentum across edits rather than restarting
  // cold. The distinction is only observable as the proxy's identity surviving.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }];
  const slots = { [LayoutName.organic]: null };

  const first = createLayoutFactory(snapshotOf(nodes), sizerOf(), slots);
  first.organic({ klOpts: { mode: 'adaptive' } }, true);
  const proxy = slots[LayoutName.organic];
  assert.ok(proxy instanceof AdaptiveProxy, 'a proxy was installed in the empty slot');
  assert.strictEqual(first.adaptiveState, slots, 'and the factory exposes the same object');

  // A SECOND factory over a fresh snapshot reuses the same proxy.
  const second = createLayoutFactory(snapshotOf(nodes), sizerOf(), slots);
  second.organic({ klOpts: { mode: 'adaptive' } }, true);
  assert.strictEqual(slots[LayoutName.organic], proxy, 'the same proxy, reset rather than replaced');
}
{
  // A LAYOUT WITH NO SLOT is not adaptive and passes straight through -- the test is `!== undefined`, so
  // a slot must be explicitly present to opt in. Note this is independent of the `mode: 'adaptive'`
  // option, which only affects the engine options.
  const nodes = [{ id: 'a', x: 0, y: 0 }];
  const slots = { [LayoutName.organic]: null };
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), slots);
  factory.lens({ klOpts: {} }, true);
  assert.strictEqual(LayoutName.lens in slots, false, 'no slot was created for lens');
  // And with no adaptive state at all, nothing is tracked.
  const plain = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  plain.organic({ klOpts: { mode: 'adaptive' } }, true);
  assert.strictEqual(plain.adaptiveState, null);
}

// --- running for real: the pinning actually holds --------------------------------------------------
{
  // The strongest available check that pinning works end to end: run the real engine and see whether
  // the pinned node stayed put while the others moved. A zero-speed property that the engine ignored
  // would pass every assertion above and fail here.
  const a = { id: 'a', x: 0, y: 0 };
  const b = { id: 'b', x: 10, y: 0 };
  const c = { id: 'c', x: 0, y: 10 };
  const factory = createLayoutFactory(
    snapshotOf([a, b, c], [{ id: 'e1', id1: 'a', id2: 'b' }, { id: 'e2', id1: 'b', id2: 'c' }]),
    sizerOf(), null);
  const runner = factory.organic(
    { klOpts: { fixed: ['a'], tightness: 5, consistent: true } }, true);

  assert.strictEqual(runToCompletion(runner), undefined, 'no error');
  assert.strictEqual(a.x, 0, 'the pinned node did not move');
  assert.strictEqual(a.y, 0);
  assert.ok(b.x !== 10 || b.y !== 0, 'and the free ones did');
  assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y), 'to finite positions');
  assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y));
  // POSITIONS ARE WRITTEN BACK THROUGH THE INPUT OBJECTS. `position2d` maps each item to itself, so the
  // caller's own node objects are what the layout moved -- this is the assertion that proves the
  // no-copy design is load-bearing rather than merely an optimisation.
  assert.strictEqual(factory.state.nodeList.includes(a), true);
}
{
  // A CONSISTENT seed is reproducible: two runs of the same graph from the same starting positions land
  // in the same place. That is the entire user-visible meaning of the `consistent` option, and it is
  // only checkable by running twice.
  const runOnce = () => {
    const nodes = [
      { id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }, { id: 'c', x: 0, y: 10 },
      { id: 'd', x: 10, y: 10 },
    ];
    const factory = createLayoutFactory(
      snapshotOf(nodes, [{ id: 'e1', id1: 'a', id2: 'b' }, { id: 'e2', id1: 'c', id2: 'd' }]),
      sizerOf(), null);
    runToCompletion(factory.organic({ klOpts: { consistent: true, tightness: 5 } }, true));
    return nodes.map(node => [node.x, node.y]);
  };
  assert.deepStrictEqual(runOnce(), runOnce(), 'the same layout twice');
}
{
  // An EMPTY graph runs and completes rather than throwing -- which matters because a chart is empty
  // before anything is loaded, and the layout is offered regardless.
  const factory = createLayoutFactory({ vertices: {}, edges: [] }, sizerOf(), null);
  const runner = factory.organic({ klOpts: {} }, true);
  assert.doesNotThrow(() => runToCompletion(runner));
  // A single node, likewise -- and it stays finite rather than becoming NaN for want of any force.
  const only = { id: 'a', x: 3, y: 4 };
  const single = createLayoutFactory(snapshotOf([only]), sizerOf(), null);
  runToCompletion(single.organic({ klOpts: {} }, true));
  assert.ok(Number.isFinite(only.x) && Number.isFinite(only.y));
}
{
  // `cancel` exists and is safe to call on a run that already finished, which is what the chart does
  // when a new layout supersedes an old one.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 1, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const runner = factory.organic({ klOpts: {} }, true);
  runToCompletion(runner);
  assert.doesNotThrow(() => runner.cancel());
  // And on one that never started.
  const unstarted = factory.organic({ klOpts: {} }, true);
  assert.doesNotThrow(() => unstarted.cancel());
}

// --- the two drivers, and the error channel --------------------------------------------------------
{
  // WHICH DRIVER `synchronous` SELECTS, observed through the progress callback rather than through
  // timing. The two report at different granularities and that is the cheap, deterministic difference:
  //
  //   `runLayoutSync`   reports after EVERY iteration -- `if (onProgress) onProgress(layout.progress())`
  //                     sits inside the `while` loop
  //   `runLayoutAsync`  reports once per BATCH, at the foot of `SetTimeoutRunner.work`, and a graph this
  //                     small fits in one batch
  //
  // Every other case in this file passes `synchronous: true`, so without this the choice of driver is
  // never exercised and swapping the two arms of the ternary changes nothing any assertion can see.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }, { id: 'c', x: 0, y: 10 }];
  const progressCounts = {};
  for (const synchronous of [true, false]) {
    const factory = createLayoutFactory(snapshotOf(nodes.map(node => ({ ...node }))), sizerOf(), null);
    const runner = factory.organic({ klOpts: { consistent: true } }, synchronous);
    const progress = [];
    let completed = false;
    runner(() => { completed = true; }, value => progress.push(value));
    // Both finish INLINE: the timed driver runs its first batch synchronously inside `start` and only
    // yields once a batch has spent its budget, so "async" does not mean "later" for a small graph.
    assert.strictEqual(completed, true, `completed inline, synchronous=${synchronous}`);
    progressCounts[synchronous] = progress.length;
    assert.ok(progress.length > 0, 'progress was reported at all');
    assert.strictEqual(progress[progress.length - 1], 1, 'and the last report is completion');
  }
  assert.strictEqual(progressCounts[false], 1, 'the timed driver reports once per batch');
  assert.ok(progressCounts[true] > 1,
    `the blocking driver reports once per iteration (${progressCounts[true]})`);
}
{
  // THE PROGRESS CALLBACK IS OPTIONAL and is threaded through to the driver; omitting it is not an
  // error, which is what lets a caller that does not want a progress bar pass one argument.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  assert.doesNotThrow(() => runToCompletion(factory.organic({ klOpts: {} }, true)));
}
{
  // ERRORS ARE DELIVERED TO THE COMPLETION CALLBACK, not thrown. `scale: null` is a caller-supplied
  // engine option that survives the merge and makes the layout dereference null on its first iteration,
  // so this exercises the real error channel rather than a stub.
  //
  // The point of the assertion is that the error ARRIVES: a runner that called `onComplete()` with no
  // argument would report a clean finish for a run that did nothing, and the chart would clear its
  // progress indicator and show the unlaid-out graph as though that were the answer.
  const nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 0 }];
  const factory = createLayoutFactory(snapshotOf(nodes), sizerOf(), null);
  const runner = factory.organic({ klOpts: {}, libgOpts: { scale: null } }, true);
  let reported = 'not called';
  assert.doesNotThrow(() => runner(error => { reported = error; }), 'the error does not escape');
  assert.ok(reported instanceof Error, `an Error reached the callback, not ${reported}`);
  assert.match(String(reported), /attenuation/, 'and it is the underlying failure, not a substitute');
  // A successful run reports `undefined`, so the two are distinguishable by the caller.
  assert.strictEqual(runToCompletion(factory.organic({ klOpts: {} }, true)), undefined);
}

console.log('MODULE: all assertions passed');
