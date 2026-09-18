/**
 * Persisted suite for `src/layerStack.js` (9 importers).
 *
 * "Layer order *is* z-order" — so the render order is the entire specification of this module, and it is
 * enumerable. The first test walks the built stack and asserts all **68 layers in sequence**. That is a
 * golden test on purpose: any change to the creation order, any missing segment, any extra layer shows up
 * as one diff instead of as a chart that draws almost right.
 *
 * It also pins the **four-corruption reconstruction** described in the module header. The artifact had
 * four statements reading `0 === «group».indexOf(o)` with the result discarded — meaningless, and three of
 * them called `.indexOf` on a group object, so `removeAllItems` threw and the stack could never be built
 * at all. The reconstruction reads them as `createComboSegment(...)` calls. What that claim *means*
 * concretely is: `MAIN`, `TRANSIENT.MAIN` and `REVEALED.MAIN` each have a `BG`/`FG` pair holding the seven
 * content layers, and so does every combo layer created later. Without them the content layers have
 * nowhere to live. Every one of those paths is asserted below.
 *
 * The real `createPrimitiveLayers` is used, not a stub — it runs fine outside a browser, and a stub would
 * only prove that the calls were made, not that the tree came out right.
 *
 * Run: node core-layer-stack.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  LAYER, SELECTION_BORDER_FOR, SEGMENT_CONTENT_LAYERS, LAYER_FLAGS, ALL_LAYER_FLAGS,
  createLayerStack,
} from '../src/render/layerStack.js';

/** Every layer in render order, as dotted paths. */
function renderOrder(stack) {
  const order = [];
  stack.forEach(() => {}, (layer) => { order.push(String(layer.path)); return false; }, false, true);
  return order;
}

/**
 * Every layer's resolved data, keyed by dotted path.
 *
 * Taken from the render walk rather than from `getLayerAt`, deliberately: this is the exact object the
 * renderer is handed at each layer boundary, so a flag asserted here is a flag the renderer sees.
 * (`getLayerAt` returns a group *handle*, whose `getValue()` is an `{id, data}` node — reading a flag
 * straight off either gives `undefined` rather than failing, which is a trap worth noting.)
 */
function layerDataByPath(stack) {
  const byPath = new Map();
  stack.forEach(() => {}, (layer) => { byPath.set(String(layer.path), layer); return false; },
    false, true);
  return byPath;
}

function flagsAt(stack, path) {
  const layer = layerDataByPath(stack).get(path.join('.'));
  assert.ok(layer, `no layer at ${path.join('/')}`);
  const resolved = {};
  Object.keys(ALL_LAYER_FLAGS).forEach(name => { resolved[name] = layer[name]; });
  return resolved;
}

// --- the name table -------------------------------------------------------------------------------
{
  // Key and value are identical for every entry, which is what makes a typo fail loudly instead of
  // silently creating a layer nobody draws.
  Object.entries(LAYER).forEach(([key, value]) => {
    assert.strictEqual(key, value, `LAYER.${key}`);
  });
  assert.ok(Object.isFrozen(LAYER));
  assert.strictEqual(Object.keys(LAYER).length, 29);
}
{
  // Selection borders live in their own layer BENEATH the thing they surround, so a selected node's
  // border cannot overdraw a neighbouring node. Three layers have borders; the mapping is not identity.
  assert.deepStrictEqual({ ...SELECTION_BORDER_FOR }, {
    COMBO_CONTAINER: LAYER.NODES_SEL_BORDER,
    NODES: LAYER.NODES_SEL_BORDER,
    SHAPES: LAYER.SHAPES_SEL_BORDER,
  });
  assert.strictEqual(SELECTION_BORDER_FOR[LAYER.COMBO_CONTAINER], SELECTION_BORDER_FOR[LAYER.NODES],
    'a combo container borders with the nodes, not with the shapes');
  assert.strictEqual(SELECTION_BORDER_FOR[LAYER.LINKS], undefined, 'links have no border layer');
  assert.ok(Object.isFrozen(SELECTION_BORDER_FOR));
}
{
  // The content of a segment, in z-order. Each border layer sits immediately BEFORE what it borders,
  // which is the ordering the comment above claims and the only reason the split exists.
  assert.deepStrictEqual([...SEGMENT_CONTENT_LAYERS], [
    LAYER.SHAPES_SEL_BORDER, LAYER.SHAPES, LAYER.HALOS,
    LAYER.NODES_SEL_BORDER, LAYER.LINKS, LAYER.NODES, LAYER.BUBBLES,
  ]);
  const at = name => SEGMENT_CONTENT_LAYERS.indexOf(name);
  assert.ok(at(LAYER.SHAPES_SEL_BORDER) < at(LAYER.SHAPES), 'shape borders draw under shapes');
  assert.ok(at(LAYER.NODES_SEL_BORDER) < at(LAYER.NODES), 'and node borders under nodes');
  assert.ok(at(LAYER.LINKS) < at(LAYER.NODES), 'links under nodes, so an arrowhead is not covered');
  assert.ok(at(LAYER.NODES) < at(LAYER.BUBBLES), 'and bubbles over everything in the segment');
  assert.ok(Object.isFrozen(SEGMENT_CONTENT_LAYERS));
}

// --- THE RENDER ORDER, in full --------------------------------------------------------------------
{
  const segment = (prefix) => [
    `${prefix}.BG`,
    ...SEGMENT_CONTENT_LAYERS.map(name => `${prefix}.BG.${name}`),
    `${prefix}.FG`,
    ...SEGMENT_CONTENT_LAYERS.map(name => `${prefix}.FG.${name}`),
  ];
  const expected = [
    // Behind everything: time bands and their underlays.
    'BANDS',
    'UNDERLAYS',
    // The real content.
    'MAIN', ...segment('MAIN'),
    'COMBOS',
    // Transient content over it, with its own MAIN/COMBOS pair so it layers without disturbing the real
    // content beneath.
    'TRANSIENT',
    'TRANSIENT.MAIN', ...segment('TRANSIENT.MAIN'),
    'TRANSIENT.COMBOS',
    // Then revealed content, the same shape again.
    'REVEALED',
    'REVEALED.MAIN', ...segment('REVEALED.MAIN'),
    'REVEALED.COMBOS',
    // Then the chrome, in front of all content.
    'DRAGGERS',
    'HANDLES',
    'BANDLABELS',
    'OVERLAYS',
    'OVERLAYS_REQUIRED',
    'OVERVIEW_IMAGE',
    'OVERVIEW',
    'OVERLAYSSHADOW',
    'OVERVIEWSHADOW',
    'WAIT',
  ];
  const actual = renderOrder(createLayerStack());
  assert.deepStrictEqual(actual, expected);
  assert.strictEqual(actual.length, 68, 'sixty-eight layers, and the count is part of the claim');
}
{
  // THE RECONSTRUCTION, stated as the three segments it produces. Without the repaired
  // `createComboSegment` calls these paths do not exist and the seven content layers have nowhere to
  // live -- which is the fault the four discarded `indexOf` expressions were hiding.
  const stack = createLayerStack();
  for (const prefix of [[LAYER.MAIN], [LAYER.TRANSIENT, LAYER.MAIN], [LAYER.REVEALED, LAYER.MAIN]]) {
    for (const half of [LAYER.BG, LAYER.FG]) {
      assert.ok(stack.hasPath([...prefix, half]), `${prefix.join('/')}/${half} exists`);
      for (const content of SEGMENT_CONTENT_LAYERS) {
        assert.ok(stack.hasPath([...prefix, half, content]),
          `${prefix.join('/')}/${half}/${content} exists`);
      }
    }
  }
  // And the stack builds at all, which the artifact's version could not: three of those four statements
  // called `.indexOf` on a group object and threw.
  assert.doesNotThrow(() => createLayerStack());
}
{
  // Rebuilding is idempotent -- `removeAllItems` starts from empty, so the order after a rebuild is the
  // order after the first build. `setShadowColourMap` relies on this, since it rebuilds the stack.
  const stack = createLayerStack();
  const first = renderOrder(stack);
  stack.removeAllItems();
  assert.deepStrictEqual(renderOrder(stack), first, 'a rebuild reproduces the stack exactly');
  stack.removeAllItems();
  stack.removeAllItems();
  assert.deepStrictEqual(renderOrder(stack), first, 'and repeating it does not accumulate layers');
}

// --- the flags ------------------------------------------------------------------------------------
{
  // `ALL_LAYER_FLAGS` defines which flags exist at all, and their defaults. A layer not named in
  // `LAYER_FLAGS` gets exactly these.
  assert.deepStrictEqual({ ...ALL_LAYER_FLAGS }, {
    shadowType: 0,
    bg: false,
    isOverviewImage: false,
    useView: true,
    alwaysUpdate: false,
    isContentLayer: false,
    overview: false,
    newDrawCall: false,
    perItemAlpha: false,
    hideFromExport: false,
  });
  assert.ok(Object.isFrozen(ALL_LAYER_FLAGS));
  // Every flag named in an override must exist in the full set, or it would be silently ignored.
  const known = new Set(Object.keys(ALL_LAYER_FLAGS));
  Object.entries(LAYER_FLAGS).forEach(([layer, overrides]) => {
    Object.keys(overrides).forEach(flag => {
      assert.ok(known.has(flag), `${layer}.${flag} is a real flag`);
    });
  });
  // And every layer named in the overrides is a real layer.
  Object.keys(LAYER_FLAGS).forEach(name => {
    assert.ok(LAYER[name], `LAYER_FLAGS.${name} names a real layer`);
  });
}
{
  const stack = createLayerStack();
  // CHROME: pinned to the view rather than the world, redrawn every frame, left out of exports. The
  // combination is the recurring signature described in the module header, so it is asserted as a whole
  // for every layer that carries it.
  for (const name of [LAYER.OVERLAYS, LAYER.OVERLAYS_REQUIRED, LAYER.HANDLES, LAYER.WAIT,
    LAYER.OVERVIEW, LAYER.OVERLAYSSHADOW, LAYER.OVERVIEWSHADOW, LAYER.OVERVIEW_IMAGE,
    LAYER.UNDERLAYS, LAYER.BANDLABELS, LAYER.BANDS]) {
    const flags = flagsAt(stack, [name]);
    assert.strictEqual(flags.useView, false, `${name} is pinned to the view`);
    assert.strictEqual(flags.alwaysUpdate, true, `${name} redraws every frame`);
    assert.strictEqual(flags.isContentLayer, true, `${name} is a content layer`);
    assert.strictEqual(flags.hideFromExport, true, `${name} is left out of exports`);
  }
}
{
  const stack = createLayerStack();
  // The shadow flags: `1` means shadow-pass only, `-1` means casts no shadow, `0` is the default.
  assert.strictEqual(flagsAt(stack, [LAYER.OVERLAYSSHADOW]).shadowType, 1, 'shadow pass only');
  assert.strictEqual(flagsAt(stack, [LAYER.OVERVIEWSHADOW]).shadowType, 1);
  assert.strictEqual(flagsAt(stack, [LAYER.OVERLAYS]).shadowType, -1, 'casts no shadow');
  assert.strictEqual(flagsAt(stack, [LAYER.OVERVIEW]).shadowType, -1);
  assert.strictEqual(flagsAt(stack, [LAYER.OVERVIEW_IMAGE]).shadowType, -1);
  assert.strictEqual(flagsAt(stack, [LAYER.MAIN]).shadowType, 0, 'and the default for content');
  assert.strictEqual(flagsAt(stack, [LAYER.OVERVIEW_IMAGE]).isOverviewImage, true,
    'the only layer flagged as the overview image');
  assert.strictEqual(flagsAt(stack, [LAYER.OVERVIEW]).isOverviewImage, false);
}
{
  const stack = createLayerStack();
  // BG and FG differ in exactly two flags, and that difference is what a segment is FOR: the background
  // half is not drawn into the overview, the foreground half is.
  const background = flagsAt(stack, [LAYER.MAIN, LAYER.BG]);
  const foreground = flagsAt(stack, [LAYER.MAIN, LAYER.FG]);
  assert.strictEqual(background.bg, true);
  assert.strictEqual(background.overview, false);
  assert.strictEqual(foreground.bg, false);
  assert.strictEqual(foreground.overview, true);
  const differing = Object.keys(ALL_LAYER_FLAGS)
    .filter(flag => background[flag] !== foreground[flag]);
  assert.deepStrictEqual(differing.sort(), ['bg', 'overview']);
}
{
  const stack = createLayerStack();
  // LINKS is the only layer that forces its own draw call, because link geometry cannot be batched with
  // the nodes around it. Asserted as a uniqueness claim, not just for LINKS.
  const byPath = layerDataByPath(stack);
  const forcing = [...byPath.entries()].filter(([, layer]) => layer.newDrawCall).map(([path]) => path);
  assert.ok(forcing.length > 0);
  assert.ok(forcing.every(path => String(path).endsWith(LAYER.LINKS)),
    `only LINKS layers force a draw call (${forcing.join(', ')})`);
  assert.strictEqual(forcing.length, 6, 'one per segment half, across the three segments');
}
{
  const stack = createLayerStack();
  // COMBOS carries `perItemAlpha` because combos fade individually and so cannot be batched into the
  // background. It is the only layer that does.
  assert.strictEqual(flagsAt(stack, [LAYER.COMBOS]).perItemAlpha, true);
  assert.strictEqual(flagsAt(stack, [LAYER.MAIN]).perItemAlpha, false);
  assert.strictEqual(flagsAt(stack, [LAYER.COMBOS]).overview, true);
}
{
  // Flag overrides are merged OVER the defaults, per layer, so a caller can change one layer without
  // restating the rest.
  const stack = createLayerStack({ [LAYER.WAIT]: { useView: true, alwaysUpdate: false } });
  const flags = flagsAt(stack, [LAYER.WAIT]);
  assert.strictEqual(flags.useView, true, 'the override took effect');
  assert.strictEqual(flags.alwaysUpdate, false);
  // An override REPLACES that layer's entry rather than merging into it, so unnamed flags fall back to
  // the global defaults -- `hideFromExport` was true in LAYER_FLAGS.WAIT and is now the default false.
  assert.strictEqual(flags.hideFromExport, false,
    'a per-layer override is a replacement, not a merge');
  // Other layers are untouched.
  assert.strictEqual(flagsAt(stack, [LAYER.OVERLAYS]).useView, false);
  // And the module-level table is not mutated.
  assert.strictEqual(LAYER_FLAGS.WAIT.useView, false);
  assert.strictEqual(LAYER_FLAGS.WAIT.hideFromExport, true);
}

// --- createItemLayersAt ---------------------------------------------------------------------------
{
  const stack = createLayerStack();
  const before = renderOrder(stack).length;
  stack.createItemLayersAt(['COMBO_c1']);
  // A new combo layer gets its own container plus a full segment -- the fourth of the four repaired
  // statements. Without it an opened combo would have no content layers.
  assert.ok(stack.hasPath(['COMBO_c1']));
  assert.ok(stack.hasPath(['COMBO_c1', LAYER.COMBO_CONTAINER]));
  for (const half of [LAYER.BG, LAYER.FG]) {
    for (const content of SEGMENT_CONTENT_LAYERS) {
      assert.ok(stack.hasPath(['COMBO_c1', half, content]), `COMBO_c1/${half}/${content}`);
    }
  }
  // 1 combo + 1 container + 2 halves + 14 content layers.
  assert.strictEqual(renderOrder(stack).length, before + 18);
}
{
  const stack = createLayerStack();
  // A nested combo path creates a layer per step, each with its own container and segment.
  stack.createItemLayersAt(['COMBO_outer', 'COMBO_inner']);
  assert.ok(stack.hasPath(['COMBO_outer']));
  assert.ok(stack.hasPath(['COMBO_outer', 'COMBO_inner']));
  assert.ok(stack.hasPath(['COMBO_outer', 'COMBO_inner', LAYER.BG, LAYER.NODES]));
  assert.ok(stack.hasPath(['COMBO_outer', LAYER.FG, LAYER.NODES]),
    'the outer combo keeps its own segment too');
}
{
  const stack = createLayerStack();
  // Calling it twice REUSES what is there rather than duplicating it -- an open combo is re-laid-out
  // repeatedly, and a fresh segment each time would multiply the stack.
  stack.createItemLayersAt(['COMBO_c1']);
  const afterFirst = renderOrder(stack);
  stack.createItemLayersAt(['COMBO_c1']);
  assert.deepStrictEqual(renderOrder(stack), afterFirst, 'no duplication');
  // A longer path reuses the prefix and extends it.
  stack.createItemLayersAt(['COMBO_c1', 'COMBO_c2']);
  const extended = renderOrder(stack);
  assert.strictEqual(extended.length, afterFirst.length + 18);
  assert.strictEqual(extended.filter(path => 'COMBO_c1' === String(path)).length, 1,
    'and the prefix layer is still there exactly once');
  // Repeating the NESTED path is also idempotent, which needs the walked path to ACCUMULATE: the lookup
  // for the second step is `COMBO_c1/COMBO_c2/FG`, not `COMBO_c2/FG`. A reset accumulator would probe the
  // wrong place, miss, and build a second copy.
  stack.createItemLayersAt(['COMBO_c1', 'COMBO_c2']);
  assert.deepStrictEqual(renderOrder(stack), extended, 'no duplication on the nested path either');
}
{
  const stack = createLayerStack();
  // THE FIFTH SITE, restored to test against the `COMBO_` prefix: a combo layer is looked up under `FG`,
  // because an open combo's contents draw in front of its container. A path segment WITHOUT the prefix
  // is looked up directly. The two readings are separable, because a non-combo name that already exists
  // as a top-level layer must be reused rather than recreated.
  const before = renderOrder(stack).length;
  stack.createItemLayersAt([LAYER.MAIN]);
  assert.strictEqual(renderOrder(stack).length, before,
    'an existing non-combo layer is reused, not rebuilt');
}
{
  const stack = createLayerStack();
  // THE PREFIX IS `COMBO_`, WITH THE UNDERSCORE, and that matters: `COMBOS` is itself a real chart layer
  // whose name starts with `COMBO`. Dropping the underscore would make `COMBOS` look like a combo, send
  // the lookup under a non-existent `COMBOS/FG`, and rebuild a layer that already exists.
  const before = renderOrder(stack).length;
  stack.createItemLayersAt([LAYER.COMBOS]);
  assert.strictEqual(renderOrder(stack).length, before,
    'COMBOS is not a combo layer, so the existing one is reused');
  assert.strictEqual(renderOrder(stack).filter(path => 'COMBOS' === String(path)).length, 1);
}
{
  const stack = createLayerStack();
  // The prefix test is ANCHORED at position 0. A layer whose name merely CONTAINS `COMBO_` is not a
  // combo, so it is looked up directly -- and therefore reused when it already exists.
  stack.createLayer('NOT_COMBO_1', null);
  const before = renderOrder(stack).length;
  stack.createItemLayersAt(['NOT_COMBO_1']);
  assert.strictEqual(renderOrder(stack).length, before,
    'looked up directly, found, and reused');
}
{
  const stack = createLayerStack();
  // And a genuine combo layer is looked up under `FG`, so one that exists WITHOUT its segment is
  // completed rather than left half-built. This is the only case that separates the FG lookup from a
  // bare one -- both agree once a full segment is there.
  stack.createLayer('COMBO_bare', null);
  assert.ok(stack.hasPath(['COMBO_bare']), 'the layer exists');
  assert.strictEqual(stack.hasPath(['COMBO_bare', LAYER.FG]), false, 'but has no segment');
  stack.createItemLayersAt(['COMBO_bare']);
  assert.ok(stack.hasPath(['COMBO_bare', LAYER.FG, LAYER.NODES]),
    'the segment is filled in, because the lookup asks for FG rather than the layer itself');
  // Which half it probes is NOT observable, though: `createComboSegment` always makes both, so BG
  // answers the same question. Recorded as an equivalent mutant. `FG` is the meaningful choice because
  // an open combo's contents draw in front of its container.
}
{
  const stack = createLayerStack();
  // An empty path does nothing rather than throwing.
  assert.doesNotThrow(() => stack.createItemLayersAt([]));
}

// --- startGeneratingFor ---------------------------------------------------------------------------
{
  const stack = createLayerStack();
  const item = { id: 'n1', gh: 1, bg: 1 };
  const shapeList = stack.startGeneratingFor(item, false, true);
  assert.strictEqual(shapeList.hiddenByGenerator, false, 'a fresh selection starts visible');
  assert.strictEqual(shapeList.gh, true, 'flags are coerced to booleans, not copied raw');
  assert.strictEqual(shapeList.bg, true);
  assert.strictEqual(shapeList.isHitTested, true);
}
{
  const stack = createLayerStack();
  // `bg` is gated on the CALLER's flag as well as the item's, so an item can be forced out of the
  // background even when it would otherwise qualify. Both halves are load-bearing.
  assert.strictEqual(stack.startGeneratingFor({ id: 'a', bg: 1 }, false, false).bg, false,
    'the caller refused the background');
  assert.strictEqual(stack.startGeneratingFor({ id: 'b', bg: 0 }, false, true).bg, false,
    'and the item does not want it');
  assert.strictEqual(stack.startGeneratingFor({ id: 'c', bg: 1 }, false, true).bg, true,
    'both agree');
}
{
  const stack = createLayerStack();
  // Hit testing is opt-OUT, via a private flag on the item, so an ordinary item is hit tested.
  assert.strictEqual(stack.startGeneratingFor({ id: 'a' }, false, true).isHitTested, true);
  assert.strictEqual(
    stack.startGeneratingFor({ id: 'b', _disableHitTesting: true }, false, true).isHitTested, false,
  );
}

// --- setNodeAnchorPosition ------------------------------------------------------------------------
{
  const stack = createLayerStack();
  stack.startGeneratingFor({ id: 'n1' }, false, true);
  const node = { id: 'n1', x: 1, y: 2 };
  stack.setNodeAnchorPosition(node, 300, 400);
  // The screen position is cached ON THE NODE, because hit testing and dragging read it far more often
  // than the anchor buffer would like to be indexed.
  assert.strictEqual(node._sx, 300);
  assert.strictEqual(node._sy, 400);
  assert.strictEqual(node.x, 1, 'and the world position is left alone');
  assert.strictEqual(node.y, 2);
  // The anchor buffer agrees with the cache. Note the slot argument: `getAnchorPosition(id)` with no
  // slot returns an empty object rather than the position, which is easy to trip over.
  const anchor = stack.getAnchorPosition('n1', 0);
  assert.deepStrictEqual(anchor, { x: 300, y: 400 }, 'the anchor was written to slot 0');
  assert.deepStrictEqual(stack.getAnchorPosition('n1'), { x: undefined, y: undefined },
    'and a missing slot yields an empty position rather than throwing');
}

// --- setShadowColourMap ---------------------------------------------------------------------------
{
  const stack = createLayerStack();
  stack.createItemLayersAt(['COMBO_c1']);
  assert.ok(stack.hasPath(['COMBO_c1']));
  // Shadow colours are baked into primitives at allocation, so changing the map REBUILDS the stack --
  // which discards every combo layer created since. That is a consequence worth pinning: a caller
  // changing shadow colours has to re-create its combo layers afterwards.
  stack.setShadowColourMap({});
  assert.strictEqual(stack.hasPath(['COMBO_c1']), false, 'the stack was rebuilt from empty');
  assert.deepStrictEqual(renderOrder(stack), renderOrder(createLayerStack()),
    'and is back to the standard 68 layers');
}

// --- destroy --------------------------------------------------------------------------------------
{
  const stack = createLayerStack();
  assert.doesNotThrow(() => stack.destroy());
  // The reference is set to NULL, so a later call fails on the null rather than reaching into a
  // half-destroyed structure. The message is asserted because "it throws" is true either way.
  assert.throws(() => stack.removeAllItems(),
    /Cannot read properties of null \(reading 'setup'\)/);
  assert.throws(() => stack.destroy(),
    /Cannot read properties of null \(reading 'destroy'\)/, 'and destroying twice is refused');
}
{
  // `hasPath` is the path PREDICATE, not the lookup: it answers exactly `true`/`false`. Callers branch
  // on it, and a truthy handle or an `undefined` would both pass a loose check while breaking any caller
  // that compares against `false`.
  const stack = createLayerStack();
  assert.strictEqual(stack.hasPath([LAYER.MAIN]), true);
  assert.strictEqual(stack.hasPath(['NO_SUCH_LAYER']), false, 'false, not undefined');
  assert.strictEqual(stack.hasPath([LAYER.MAIN, 'NO_SUCH_CHILD']), false);
}

console.log('MODULE: all assertions passed');
