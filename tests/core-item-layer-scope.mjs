/**
 * Persisted suite for `src/itemLayerScope.js` (1 importer).
 *
 * Ninety lines, one function, and it is almost entirely precedence. `withItemLayer` decides where an item's
 * primitives should be placed, points the layer builder there for the duration of one callback, and restores what
 * was current — so a caller never has to remember to put the path back.
 *
 * Nothing here computes a number, and nothing here can be checked by looking at the output of a single case. What
 * makes it correct is the *interaction* of six flags, and a wrong interaction produces a perfectly valid path
 * pointing at the wrong layer. So the suite drives every flag combination that the branches distinguish and asserts
 * the exact path each produces.
 *
 * The four things a plausible refactor would break:
 *
 *  - **"The parent already made the move."** Both the revealed and transient branches skip dropping the first path
 *    element when the parent has already been redirected. Getting that wrong drops one element too many and moves the
 *    item out of the container above the one intended. The two skips have *different* conditions — revealed checks
 *    `isParentRevealed`, transient checks `isInCombo && isParentTransient` — and each is asserted separately, because
 *    a fixture exercising one would pass an implementation that unified them.
 *  - **The `COMBOS` test looks at the element *before* the one just removed.** The open-combo branch drops the
 *    combo's own layer *first*, then tests the new tail. Reordering those two lines is the single most plausible edit
 *    to this function and it would silently stop the swap happening.
 *  - **The branches are cumulative, not exclusive.** They are sequential `if`s over a shared `path`, so a revealed
 *    *and* open combo goes through both. There is no `else`, which reads like a bug and is not — the case below pins
 *    the composed result.
 *  - **Restoration happens only when a redirection happened.** With no `layerName` the function is a bare call to
 *    `generate`, and it must not restore — because it never saved anything meaningful and writing the path back would
 *    clobber a redirection an outer call put there.
 *
 * One consequence of the flag reading is pinned as observed: a **revealed item whose parent is revealed but whose
 * parent is also transient** ends up with `TRANSIENT` prepended to the *unmodified* path, because the second `if`
 * initialises `path` from a full copy when the first left it unset. That is the artifact's structure and the only
 * reading of it, but it means the same item reached by two flag routes lands in two different places.
 *
 * Run: node core-item-layer-scope.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { withItemLayer } from '../src/render/itemLayerScope.js';
import { LAYER } from '../src/render/layerStack.js';

/**
 * A layer-builder double.
 *
 * Records every path it was pointed at and every layer selected, so the assertions can be about the *sequence* —
 * redirect, generate, restore — rather than just the final state. `hasPath` answers from a set the fixture seeds, so
 * the "create a path that does not exist" branch is reachable.
 */
const layersOf = ({ path = ['MAIN', 'NODES'], layer = 'NODES', existingPaths = [] } = {}) => {
  let currentPath = path;
  let currentLayer = layer;
  const log = [];
  const known = new Set(existingPaths.map(candidate => candidate.join('/')));
  known.add(path.join('/'));
  return {
    log,
    getLayerPath: () => currentPath,
    getLayer: () => currentLayer,
    setLayerPath(next) {
      currentPath = next;
      log.push(['setLayerPath', [...next]]);
    },
    setLayer(next) {
      currentLayer = next;
      log.push(['setLayer', next]);
    },
    hasPath: candidate => known.has(candidate.join('/')),
    createItemLayersAt(candidate) {
      known.add(candidate.join('/'));
      log.push(['createItemLayersAt', [...candidate]]);
    },
    currentPath: () => currentPath,
    currentLayer: () => currentLayer,
  };
};

/**
 * Runs `withItemLayer` and reports the path that was in force inside the callback.
 *
 * The path *during* generation is what matters — the whole point of the function is that it is restored afterwards,
 * so reading the final state would tell you nothing about where the item went.
 */
const pathDuring = (layers, layerName, flags) => {
  let seenPath;
  let seenLayer;
  withItemLayer(layers, layerName, flags, () => {
    seenPath = [...layers.getLayerPath()];
    seenLayer = layers.getLayer();
  });
  return { path: seenPath, layer: seenLayer };
};

// --- no layer name: a bare pass-through -----------------------------------------------------------
{
  // The common case for an ordinary node. Nothing is redirected, nothing is restored, and `generate` runs.
  const layers = layersOf({ path: ['MAIN', 'NODES'], layer: 'NODES' });
  let ran = 0;
  withItemLayer(layers, undefined, {}, () => { ran += 1; });
  assert.strictEqual(ran, 1);
  assert.deepStrictEqual(layers.log, [], 'the builder was not touched at all');
  // NOT RESTORED EITHER, which matters: a restore here would write the path back over any redirection an
  // outer call had put in place, and it would do so for every ordinary node in the chart.
  assert.deepStrictEqual(layers.currentPath(), ['MAIN', 'NODES']);
  assert.strictEqual(layers.currentLayer(), 'NODES');
  // Every falsy layer name behaves the same way -- the test is truthiness, so an empty string is "no
  // layer" rather than a layer called "".
  for (const falsy of [undefined, null, false, 0, '']) {
    const fresh = layersOf();
    withItemLayer(fresh, falsy, { isRevealed: true, isOpenCombo: true }, () => {});
    assert.deepStrictEqual(fresh.log, [], `layerName ${JSON.stringify(falsy)} skips everything`);
  }
}

// --- a layer name with no flags -------------------------------------------------------------------
{
  // The layer is selected but the PATH IS UNTOUCHED -- no branch computed one, so `path` stays undefined
  // and the `if (path)` guard skips both the create and the set. That distinction is why the guard exists:
  // setting an unchanged path would be harmless, but creating one would not.
  const layers = layersOf({ path: ['MAIN', 'NODES'], layer: 'NODES' });
  const { path, layer } = pathDuring(layers, 'HALOS', {});
  assert.deepStrictEqual(path, ['MAIN', 'NODES'], 'the original path');
  assert.strictEqual(layer, 'HALOS', 'but the requested layer');
  assert.deepStrictEqual(layers.log, [
    ['setLayer', 'HALOS'],
    ['setLayerPath', ['MAIN', 'NODES']],
    ['setLayer', 'NODES'],
  ], 'select, then restore both');
}
{
  // RESTORATION IS UNCONDITIONAL once a layer name was given -- including when the callback throws.
  // Actually it is not: there is no `try/finally`, so a throwing callback leaves the redirection in
  // place. Pinned as observed, because it is a real hazard -- one throwing generator would leave every
  // later item in the chart pointed at the wrong layer.
  const layers = layersOf({ path: ['MAIN', 'NODES'], layer: 'NODES' });
  assert.throws(() => withItemLayer(layers, 'HALOS', {}, () => {
    throw new Error('generator failed');
  }), /generator failed/);
  assert.strictEqual(layers.currentLayer(), 'HALOS', 'NOT restored after a throw');
  // The fix would be a `try/finally`; recorded rather than applied, since it is the artifact's structure.
}

// --- revealed -------------------------------------------------------------------------------------
{
  // A revealed item DROPS THE FIRST PATH ELEMENT, moving out of whatever container the generator was in.
  const layers = layersOf({
    path: [LAYER.COMBO_CONTAINER, LAYER.MAIN, LAYER.NODES],
    existingPaths: [[LAYER.MAIN, LAYER.NODES]],
  });
  const { path } = pathDuring(layers, 'NODES', { isRevealed: true });
  assert.deepStrictEqual(path, [LAYER.MAIN, LAYER.NODES]);
}
{
  // A REVEALED CHILD OF A REVEALED PARENT is already in the right place, so nothing moves. This is the
  // first of the two "the parent already made the move" skips, and dropping the element again would take
  // the item out of the container above the one intended.
  const original = [LAYER.MAIN, LAYER.NODES];
  const layers = layersOf({ path: original });
  const { path } = pathDuring(layers, 'NODES', { isRevealed: true, isParentRevealed: true });
  assert.deepStrictEqual(path, original, 'unmoved');
  // And no path was set at all -- `path` stayed undefined, so the guard skipped it.
  assert.deepStrictEqual(layers.log.filter(([kind]) => kind === 'setLayerPath').length, 1,
    'only the restoring set');
}
{
  // A REVEALED ITEM UNDER A TRANSIENT PARENT additionally goes under `TRANSIENT`, prepended to the moved
  // path.
  const layers = layersOf({
    path: [LAYER.COMBO_CONTAINER, LAYER.MAIN, LAYER.NODES],
  });
  const { path } = pathDuring(layers, 'NODES', { isRevealed: true, isParentTransient: true });
  assert.deepStrictEqual(path, [LAYER.TRANSIENT, LAYER.MAIN, LAYER.NODES],
    'first element dropped, then TRANSIENT prepended');
  // The path did not exist, so it was created before being selected -- a newly revealed item needs no
  // separate setup.
  assert.deepStrictEqual(layers.log[0], ['createItemLayersAt', [LAYER.TRANSIENT, LAYER.MAIN, LAYER.NODES]]);
}
{
  // THE COMPOSED CASE, pinned as observed. When the parent is revealed AND transient, the first `if` left
  // `path` unset, so the second initialises it from a FULL copy of the original -- meaning `TRANSIENT` is
  // prepended without the first element having been dropped.
  //
  // That is the only reading of the artifact's structure, and it has a real consequence: the same item
  // reached by two flag routes lands at two different depths. Recorded rather than smoothed over.
  const layers = layersOf({ path: [LAYER.COMBO_CONTAINER, LAYER.MAIN, LAYER.NODES] });
  const { path } = pathDuring(layers, 'NODES', {
    isRevealed: true, isParentRevealed: true, isParentTransient: true,
  });
  assert.deepStrictEqual(path, [LAYER.TRANSIENT, LAYER.COMBO_CONTAINER, LAYER.MAIN, LAYER.NODES],
    'four elements: nothing dropped, TRANSIENT added');
  assert.strictEqual(path.length, 4);
  // Whereas without `isParentRevealed` it is three, with the container gone.
  const dropped = layersOf({ path: [LAYER.COMBO_CONTAINER, LAYER.MAIN, LAYER.NODES] });
  assert.strictEqual(
    pathDuring(dropped, 'NODES', { isRevealed: true, isParentTransient: true }).path.length, 3);
}
{
  // The copy is a COPY: `slice` in both branches, so the builder's own path array is never mutated. A
  // version that used `shift`/`unshift` in place would corrupt the path it was about to restore.
  const original = [LAYER.COMBO_CONTAINER, LAYER.MAIN, LAYER.NODES];
  const layers = layersOf({ path: original });
  pathDuring(layers, 'NODES', { isRevealed: true, isParentTransient: true });
  assert.deepStrictEqual(original, [LAYER.COMBO_CONTAINER, LAYER.MAIN, LAYER.NODES], 'untouched');
  assert.deepStrictEqual(layers.currentPath(), original, 'and restored to the same array');
  assert.strictEqual(layers.currentPath(), original, 'by reference');
}

// --- transient ------------------------------------------------------------------------------------
{
  // A transient item drops the first element too.
  const layers = layersOf({ path: [LAYER.COMBO_CONTAINER, LAYER.MAIN, LAYER.NODES] });
  const { path } = pathDuring(layers, 'NODES', { isTransient: true });
  assert.deepStrictEqual(path, [LAYER.MAIN, LAYER.NODES]);
}
{
  // THE SECOND SKIP, and its condition is NOT the same as the revealed one: an item inside a combo whose
  // parent is already transient stays put. BOTH flags are required, which is what distinguishes this from
  // the revealed branch's single-flag test.
  const original = [LAYER.MAIN, LAYER.NODES];

  const bothFlags = layersOf({ path: original });
  assert.deepStrictEqual(
    pathDuring(bothFlags, 'NODES', {
      isTransient: true, isInCombo: true, isParentTransient: true,
    }).path,
    original, 'in a combo AND parent transient: unmoved');

  // Either flag alone does NOT skip -- these are the two cases that separate the conditions.
  const inComboOnly = layersOf({ path: [LAYER.COMBO_CONTAINER, ...original] });
  assert.deepStrictEqual(
    pathDuring(inComboOnly, 'NODES', { isTransient: true, isInCombo: true }).path,
    original, 'in a combo but parent not transient: moved');

  const parentTransientOnly = layersOf({ path: [LAYER.COMBO_CONTAINER, ...original] });
  assert.deepStrictEqual(
    pathDuring(parentTransientOnly, 'NODES', {
      isTransient: true, isParentTransient: true,
    }).path,
    original, 'parent transient but not in a combo: moved');
}
{
  // The transient branch OVERWRITES whatever the revealed branch computed, because it assigns rather than
  // composing. So an item that is both revealed and transient ends up with the transient result. Pinned
  // because it is the one place the sequential `if`s are not additive.
  const layers = layersOf({ path: [LAYER.COMBO_CONTAINER, LAYER.MAIN, LAYER.NODES] });
  const { path } = pathDuring(layers, 'NODES', {
    isRevealed: true, isParentTransient: true, isTransient: true,
  });
  assert.deepStrictEqual(path, [LAYER.MAIN, LAYER.NODES],
    'the transient assignment discards the TRANSIENT prefix the revealed branch added');
}

// --- open combo -----------------------------------------------------------------------------------
{
  // An open combo drops the LAST element -- its own layer -- then appends a BG or FG half, because its
  // contents are drawn as a segment rather than as a single item.
  const layers = layersOf({ path: [LAYER.MAIN, LAYER.NODES, 'combo-1'] });
  const foreground = pathDuring(layers, 'NODES', { isOpenCombo: true });
  assert.deepStrictEqual(foreground.path, [LAYER.MAIN, LAYER.NODES, LAYER.FG]);

  const background = layersOf({ path: [LAYER.MAIN, LAYER.NODES, 'combo-1'] });
  assert.deepStrictEqual(
    pathDuring(background, 'NODES', { isOpenCombo: true, isInBackground: true }).path,
    [LAYER.MAIN, LAYER.NODES, LAYER.BG]);
}
{
  // THE `COMBOS` SWAP, and the ordering it depends on. The combo's own layer is dropped FIRST, so the
  // test looks at its CONTAINER -- an open combo's contents live in MAIN, not in the collapsed-combo
  // layer.
  //
  // Reordering the drop and the test is the single most plausible edit to this function, and it would
  // silently stop the swap: the tail would still be the combo's own layer, which is never `COMBOS`.
  const layers = layersOf({ path: [LAYER.MAIN, LAYER.COMBOS, 'combo-1'] });
  const { path } = pathDuring(layers, 'NODES', { isOpenCombo: true });
  assert.deepStrictEqual(path, [LAYER.MAIN, LAYER.MAIN, LAYER.FG],
    'COMBOS became MAIN, then FG was appended');
  assert.strictEqual(path.includes(LAYER.COMBOS), false, 'no COMBOS left in the path');
}
{
  // The swap applies ONLY when the container is `COMBOS`. Any other tail is left alone, so the swap is a
  // targeted rule and not a general rewrite.
  for (const container of [LAYER.MAIN, LAYER.NODES, LAYER.COMBO_CONTAINER, LAYER.TRANSIENT]) {
    const layers = layersOf({ path: [LAYER.MAIN, container, 'combo-1'] });
    const { path } = pathDuring(layers, 'NODES', { isOpenCombo: true });
    assert.deepStrictEqual(path, [LAYER.MAIN, container, LAYER.FG],
      `container ${container} is not swapped`);
  }
}
{
  // The open-combo branch COMPOSES with the others rather than replacing them -- there is no `else`,
  // which reads like a bug and is not. A revealed open combo goes through both, so the first element is
  // dropped AND the last is replaced by a half.
  const layers = layersOf({ path: [LAYER.COMBO_CONTAINER, LAYER.COMBOS, 'combo-1'] });
  const { path } = pathDuring(layers, 'NODES', { isRevealed: true, isOpenCombo: true });
  // Dropped: COMBO_CONTAINER. Remaining [COMBOS, 'combo-1'] -> drop the tail -> [COMBOS] -> swap to
  // [MAIN] -> append FG.
  assert.deepStrictEqual(path, [LAYER.MAIN, LAYER.FG]);
}
{
  // A transient open combo likewise composes.
  const layers = layersOf({ path: [LAYER.COMBO_CONTAINER, LAYER.MAIN, 'combo-1'] });
  const { path } = pathDuring(layers, 'NODES', { isTransient: true, isOpenCombo: true });
  assert.deepStrictEqual(path, [LAYER.MAIN, LAYER.FG]);
}
{
  // A single-element path is reduced to just the half, rather than throwing on the slice. Worth pinning
  // because `slice(0, -1)` of a one-element array is empty and the `COMBOS` test then reads
  // `path[-1]`, which is `undefined` and safely not `COMBOS`.
  const layers = layersOf({ path: ['combo-1'] });
  const { path } = pathDuring(layers, 'NODES', { isOpenCombo: true });
  assert.deepStrictEqual(path, [LAYER.FG]);
  // And an EMPTY path does not throw either.
  const empty = layersOf({ path: [] });
  assert.doesNotThrow(() => pathDuring(empty, 'NODES', { isOpenCombo: true }));
  assert.deepStrictEqual(pathDuring(layersOf({ path: [] }), 'NODES', { isOpenCombo: true }).path,
    [LAYER.FG]);
}

// --- path creation --------------------------------------------------------------------------------
{
  // A path that does not exist yet is CREATED, so a newly opened combo needs no separate setup -- and it
  // is created before being selected, which is the only order that works.
  const layers = layersOf({ path: [LAYER.MAIN, LAYER.COMBOS, 'combo-1'] });
  pathDuring(layers, 'NODES', { isOpenCombo: true });
  const createIndex = layers.log.findIndex(([kind]) => kind === 'createItemLayersAt');
  const setIndex = layers.log.findIndex(([kind]) => kind === 'setLayerPath');
  assert.ok(createIndex !== -1, 'the path was created');
  assert.ok(createIndex < setIndex, 'before it was selected');
}
{
  // An EXISTING path is not re-created, which matters because creation is not free and this runs once per
  // item per frame.
  const target = [LAYER.MAIN, LAYER.MAIN, LAYER.FG];
  const layers = layersOf({
    path: [LAYER.MAIN, LAYER.COMBOS, 'combo-1'],
    existingPaths: [target],
  });
  pathDuring(layers, 'NODES', { isOpenCombo: true });
  assert.strictEqual(layers.log.some(([kind]) => kind === 'createItemLayersAt'), false);
  assert.deepStrictEqual(layers.log[0], ['setLayerPath', target]);
}

// --- the full sequence ----------------------------------------------------------------------------
{
  // The whole protocol, in order, on the most involved case: create, point, select, generate, restore
  // both. Asserted as one sequence because the individual steps are each checked above and what is left
  // to protect is their arrangement.
  const layers = layersOf({ path: [LAYER.COMBO_CONTAINER, LAYER.COMBOS, 'combo-1'], layer: 'NODES' });
  const observed = [];
  withItemLayer(layers, 'HALOS', { isRevealed: true, isOpenCombo: true }, () => {
    observed.push(['generate', [...layers.getLayerPath()], layers.getLayer()]);
  });
  assert.deepStrictEqual(layers.log, [
    ['createItemLayersAt', [LAYER.MAIN, LAYER.FG]],
    ['setLayerPath', [LAYER.MAIN, LAYER.FG]],
    ['setLayer', 'HALOS'],
    ['setLayerPath', [LAYER.COMBO_CONTAINER, LAYER.COMBOS, 'combo-1']],
    ['setLayer', 'NODES'],
  ]);
  assert.deepStrictEqual(observed, [['generate', [LAYER.MAIN, LAYER.FG], 'HALOS']],
    'the callback ran with the redirection in force');
  // And afterwards everything is exactly as it was.
  assert.deepStrictEqual(layers.currentPath(), [LAYER.COMBO_CONTAINER, LAYER.COMBOS, 'combo-1']);
  assert.strictEqual(layers.currentLayer(), 'NODES');
}
{
  // NESTED calls restore correctly, which is what makes the save-and-restore discipline worth having: an
  // open combo generating a revealed child is exactly this shape.
  const layers = layersOf({ path: [LAYER.MAIN, LAYER.COMBOS, 'combo-1'], layer: 'NODES' });
  const seen = [];
  withItemLayer(layers, 'NODES', { isOpenCombo: true }, () => {
    seen.push(['outer', [...layers.getLayerPath()]]);
    withItemLayer(layers, 'HALOS', { isRevealed: true }, () => {
      seen.push(['inner', [...layers.getLayerPath()], layers.getLayer()]);
    });
    seen.push(['outer again', [...layers.getLayerPath()], layers.getLayer()]);
  });
  assert.deepStrictEqual(seen, [
    ['outer', [LAYER.MAIN, LAYER.MAIN, LAYER.FG]],
    ['inner', [LAYER.MAIN, LAYER.FG], 'HALOS'],
    ['outer again', [LAYER.MAIN, LAYER.MAIN, LAYER.FG], 'NODES'],
  ], 'the inner call restored the outer redirection, not the original');
  assert.deepStrictEqual(layers.currentPath(), [LAYER.MAIN, LAYER.COMBOS, 'combo-1'],
    'and the outer call restored the original');
}
{
  // `generate` is called exactly once on every path through the function, whatever the flags -- an item
  // whose primitives were generated twice, or not at all, is the failure this guards.
  const flagSets = [
    {},
    { isRevealed: true },
    { isRevealed: true, isParentRevealed: true },
    { isRevealed: true, isParentTransient: true },
    { isTransient: true },
    { isTransient: true, isInCombo: true, isParentTransient: true },
    { isOpenCombo: true },
    { isOpenCombo: true, isInBackground: true },
    { isRevealed: true, isTransient: true, isOpenCombo: true },
  ];
  for (const flags of flagSets) {
    for (const layerName of [undefined, 'NODES']) {
      const layers = layersOf({ path: [LAYER.MAIN, LAYER.COMBOS, 'combo-1'] });
      let calls = 0;
      withItemLayer(layers, layerName, flags, () => { calls += 1; });
      assert.strictEqual(calls, 1,
        `generate ran once for ${JSON.stringify(flags)} / ${layerName}`);
    }
  }
}

console.log('MODULE: all assertions passed');
