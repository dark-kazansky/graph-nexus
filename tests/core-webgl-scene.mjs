/**
 * Persisted suite for `src/webglSceneState.js` (1 importer) and `src/webglCamera.js` (1 importer).
 *
 * Artifact provenance: `CS`/`SS` at 28320-28357 (`createWebglScene`, `buildDrawList`) and `eE` at
 * 24183-24208 (`createWebglCamera`).
 *
 * ### Why this file exists
 * The mutation queue nominates `tests/regression.mjs` as the owner of both modules, because it is the
 * alphabetically-first file that imports them. It is the wrong home. `regression.mjs` holds only
 * assertions that each once killed a mutant elsewhere in the tree, and its header says so; piling a
 * module's full characterisation into it would destroy the property that makes it useful — that every
 * line in it is known load-bearing. The five WebGL checks already in `regression.mjs` are kept there
 * untouched; this file is the characterising home, and it is what the two modules are measured against.
 *
 * What it pins, beyond what `regression.mjs` already covers:
 *
 *  - **Every field the layer descriptor copies off the walked layer, with a distinct fingerprint per
 *    field.** The rebuild branch builds an eleven-field literal out of a seven-field layer, and a
 *    fixture whose `overview`, `useView` and `alwaysUpdate` were all `false` could not tell one from
 *    another. Each source field below carries a value no other field has.
 *  - **`drawFramebuffer` on a background layer when the walker is NOT in background mode**: the guard
 *    `if (walkState.bg)` is skipped, so `pendingFramebuffer` is still `null` and the descriptor is
 *    given `null` rather than `'bg'` or `''`. That is a third distinguishable value for the slot and
 *    it is the case a `walkState.bg`-only fixture cannot reach.
 *  - **The documented `null` overwrite** after the handoff has been consumed, from both ends: the
 *    layer that receives `'bg'`, and the layers after it that receive `null` over their `''`.
 *  - **The walker's argument list**, `(onPrimitive, onLayer, !isRebuild, false)` — the third argument
 *    is the negation of the rebuild flag, so a fixture that only ever rebuilds sees `false` and cannot
 *    distinguish `!isRebuild` from a constant.
 *  - **`onPrimitive` writes at `numOfPrimitives++`**, an index, not a `push`: on the incremental path
 *    the descriptor's stale tail survives behind the counter, so the two differ observably.
 *  - **The camera's whole 16-element matrix** after each mutator, as literals rather than as anything
 *    recomputed from the code under test. `zoom` touches twelve slots and only four of them can ever
 *    be non-zero; asserting the full array is what distinguishes "column 2 does not scale" from
 *    "column 2 happens to be zero".
 *
 * Run: node core-webgl-scene.mjs
 */
import assert from 'node:assert';
import { createWebglScene, buildDrawList } from '../src/webgl/webglSceneState.js';
import { createWebglCamera } from '../src/webgl/webglCamera.js';

/**
 * A walked layer. Every field carries a value unique to it, so that a descriptor built with two of
 * them transposed cannot pass. `shadowType` is a number because the renderer switches on it.
 */
const layer = (path, extra = {}) => ({
  path,
  bg: false,
  isOverviewImage: 'IOI',
  shadowType: 7,
  overview: 'OVERVIEW',
  useView: 'USEVIEW',
  alwaysUpdate: 'ALWAYSUPDATE',
  id: 'LAYER-OWN-ID-NOT-PATH',
  ...extra,
});

/**
 * A layer-stack double that replays a script of layer and primitive announcements and records the
 * argument list it was called with.
 */
function fakeStack(script, walkState = { bg: false }) {
  return {
    seen: [],
    forEach(onPrimitive, onLayer, mayReuse, alwaysFalse) {
      this.seen.push([mayReuse, alwaysFalse, typeof onPrimitive, typeof onLayer]);
      for (const [kind, value] of script) {
        if ('layer' === kind) onLayer(value, walkState);
        else onPrimitive(value);
      }
    },
  };
}

const OPTS = { backgroundAlpha: 0.25 };
const REBUILD_ALL = 2;

// --- createWebglScene -----------------------------------------------------------------------------
{
  const canvas = { tag: 'canvas' };
  const splitter = () => [];
  const scene = createWebglScene(canvas, splitter);
  assert.deepStrictEqual(Object.keys(scene).sort(), [
    'allLayers', 'alpha', 'canvas', 'fontIconAtlas', 'framebuffers', 'imageAtlases',
    'layersToDraw', 'stringSplitter', 'textAtlas',
  ], 'the field set is the interface between the scene builder, the atlases and the renderer');
  assert.strictEqual(scene.canvas, canvas, 'the canvas is carried by reference');
  assert.strictEqual(scene.stringSplitter, splitter,
    'the grapheme splitter is carried so the text atlas can reach it without a second parameter');
  // Both alphas start FULLY OPAQUE. A zero default would make the first frame invisible, and 1 vs 0
  // is not a distinction a truthiness assertion could make.
  assert.deepStrictEqual(scene.alpha, { background: 1, ghost: 1 });
  assert.deepStrictEqual(scene.layersToDraw, []);
  assert.deepStrictEqual(scene.imageAtlases, [], 'a list, because there may be several');
  assert.strictEqual(scene.textAtlas, null, 'but a single slot, explicitly null rather than absent');
  assert.strictEqual(scene.fontIconAtlas, null);
  assert.deepStrictEqual(scene.framebuffers, {}, 'a bag keyed by name, not a list');
  assert.ok(scene.allLayers instanceof Map, 'keyed lookup by layer path drives the incremental path');
  assert.strictEqual(scene.allLayers.size, 0);

  // Two scenes share nothing: the renderer builds one per canvas.
  const other = createWebglScene(canvas, splitter);
  other.layersToDraw.push('x');
  other.allLayers.set('k', 'v');
  other.alpha.background = 0;
  assert.deepStrictEqual(scene.layersToDraw, []);
  assert.strictEqual(scene.allLayers.size, 0);
  assert.strictEqual(scene.alpha.background, 1);
}

// --- buildDrawList: the rebuild branch copies every layer field ------------------------------------
{
  const scene = createWebglScene({}, null);
  const list = buildDrawList(
    fakeStack([['layer', layer('path/a')]]), scene, REBUILD_ALL, OPTS);
  assert.strictEqual(list.length, 1);
  // The whole descriptor, as a literal. Every value traceable to the layer is distinct from every
  // other, so a transposition inside the object literal cannot survive this.
  assert.deepStrictEqual(list[0], {
    id: 'path/a',
    isOverviewImage: 'IOI',
    shadowType: 7,
    overview: 'OVERVIEW',
    useView: 'USEVIEW',
    alwaysUpdate: 'ALWAYSUPDATE',
    bg: false,
    fbAlpha: 0.25,
    primitives: [],
    numOfPrimitives: 0,
    drawFramebuffer: '',
    useFramebuffer: '',
  }, 'id comes from layer.path, NOT layer.id, and fbAlpha from options.backgroundAlpha');
  // The eleven-field literal is built in a fixed key order, and the renderer iterates some of these
  // descriptors; the order is transcription, so it is pinned.
  assert.deepStrictEqual(Object.keys(list[0]), [
    'id', 'isOverviewImage', 'shadowType', 'overview', 'useView', 'alwaysUpdate', 'bg',
    'fbAlpha', 'primitives', 'numOfPrimitives', 'drawFramebuffer', 'useFramebuffer',
  ]);
  // A rebuild does NOT populate allLayers -- that is the walker's job, which is why the incremental
  // path can fail on a path the rebuild has already seen.
  assert.strictEqual(scene.allLayers.size, 0, 'allLayers is never written here');
}

// --- buildDrawList: the rebuild flag is compared to 2 exactly, not truthily ------------------------
{
  // rebuildLevel 3 is NOT a rebuild: only the literal 2 is. A `>= 2` or a truthiness test would take
  // the rebuild branch here and build a descriptor instead of throwing on the missing allLayers entry.
  const scene = createWebglScene({}, null);
  assert.throws(() => buildDrawList(fakeStack([['layer', layer('a')]]), scene, 3, OPTS), TypeError,
    'level 3 takes the incremental path and finds nothing in allLayers');

  // ...and level 0 likewise.
  const zeroScene = createWebglScene({}, null);
  assert.throws(() => buildDrawList(fakeStack([['layer', layer('a')]]), zeroScene, 0, OPTS), TypeError);

  // The same level 3, with allLayers populated so the incremental path can complete. This is what
  // distinguishes `2 === level` from `level >= 2` in the OUTER flag: the two comparisons live in
  // different places -- the outer flag and the visitor's re-test -- and a `>=` outer flag would clear
  // the scene list and build into a fresh array while the visitor still reused descriptors, silently
  // dropping every layer that was not announced this frame.
  const kept = createWebglScene({}, null);
  const d3 = { id: 'a', primitives: [], numOfPrimitives: 0 };
  kept.allLayers.set('a', d3);
  kept.layersToDraw = [d3];
  const threeStack = fakeStack([['layer', layer('a')], ['prim', 'p']]);
  const threeList = buildDrawList(threeStack, kept, 3, OPTS);
  assert.deepStrictEqual(threeList, [d3], 'level 3 reuses the previous list');
  assert.deepStrictEqual(kept.layersToDraw, [d3], 'and leaves the scene list intact');
  assert.strictEqual(threeStack.seen[0][0], true, 'and still tells the walker it may reuse');

  // The walker's `mayReuse` argument is the NEGATION of the rebuild flag, and the fourth argument is
  // a hard false. Both branches are checked so neither can be read as a constant.
  const rebuilt = fakeStack([]);
  buildDrawList(rebuilt, createWebglScene({}, null), REBUILD_ALL, OPTS);
  assert.deepStrictEqual(rebuilt.seen[0], [false, false, 'function', 'function'],
    'a rebuild tells the walker it may NOT skip unchanged layers');
  const incremental = fakeStack([]);
  buildDrawList(incremental, createWebglScene({}, null), 1, OPTS);
  assert.deepStrictEqual(incremental.seen[0], [true, false, 'function', 'function'],
    'and the incremental path tells it that it may');
}

// --- buildDrawList: aliasing ----------------------------------------------------------------------
{
  const scene = createWebglScene({}, null);
  const stale = scene.layersToDraw;
  stale.push({ id: 'old' }, { id: 'older' });
  const list = buildDrawList(fakeStack([['layer', layer('a')]]), scene, REBUILD_ALL, OPTS);
  assert.strictEqual(stale.length, 0, 'the scene array is truncated IN PLACE, not replaced');
  assert.strictEqual(scene.layersToDraw, stale, 'same array object, so other holders see the clear');
  assert.notStrictEqual(list, scene.layersToDraw, 'the result is a different array to store');
  assert.strictEqual(scene.layersToDraw.length, 0, 'and the scene is left empty by a rebuild');
}
{
  // The incremental path returns a SHALLOW COPY: reordering the result is safe, mutating a descriptor
  // in it is not.
  const scene = createWebglScene({}, null);
  const d = { id: 'a', primitives: ['s0', 's1', 's2'], numOfPrimitives: 3 };
  scene.allLayers.set('a', d);
  scene.layersToDraw = [d];
  const list = buildDrawList(fakeStack([['layer', layer('a')], ['prim', 'n0']]), scene, 1, OPTS);
  assert.notStrictEqual(list, scene.layersToDraw, 'a copy of the list');
  assert.strictEqual(list[0], d, 'but the descriptors inside it are shared');
  assert.strictEqual(d.numOfPrimitives, 1, 'the counter is reset and then advanced');
  // Written at an INDEX, so the stale tail survives behind the counter. A `push` would give
  // ['s0','s1','s2','n0'] and length 4.
  assert.deepStrictEqual(d.primitives, ['n0', 's1', 's2'],
    'onPrimitive assigns at numOfPrimitives++, it does not push');
  assert.strictEqual(d.primitives.length, 3);
  // The incremental branch resets ONLY the counter -- no other descriptor field is touched.
  assert.strictEqual(d.id, 'a', 'the id is not rewritten from the layer');
}
{
  // The incremental lookup is by layer.path, not by position in layersToDraw: the scene list order and
  // the walk order are allowed to differ.
  const scene = createWebglScene({}, null);
  const a = { id: 'a', primitives: [], numOfPrimitives: 0 };
  const b = { id: 'b', primitives: [], numOfPrimitives: 0 };
  scene.allLayers.set('a', a);
  scene.allLayers.set('b', b);
  scene.layersToDraw = [a, b];
  buildDrawList(fakeStack([['layer', layer('b')], ['prim', 'p']]), scene, 1, OPTS);
  assert.deepStrictEqual(b.primitives, ['p'], 'the primitive went to the layer that was announced');
  assert.deepStrictEqual(a.primitives, [], 'and not to the first entry of the list');
}

// --- buildDrawList: primitive routing -------------------------------------------------------------
{
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([
    ['prim', 'orphan'],
    ['layer', layer('a')], ['prim', 'a0'], ['prim', 'a1'],
    ['layer', layer('b')], ['prim', 'b0'],
  ]), scene, REBUILD_ALL, OPTS);
  // The orphan is silently discarded into the seed placeholder, which is never pushed. Documented as a
  // latent trap; pinned so a later walker change cannot lose it quietly.
  assert.deepStrictEqual(list.map(l => l.id), ['a', 'b']);
  assert.deepStrictEqual(list[0].primitives, ['a0', 'a1'], 'in walk order');
  assert.strictEqual(list[0].numOfPrimitives, 2);
  assert.deepStrictEqual(list[1].primitives, ['b0'], 'and each layer gets its own array');
  assert.strictEqual(list[1].numOfPrimitives, 1);
  assert.notStrictEqual(list[0].primitives, list[1].primitives, 'a fresh array per descriptor');
}

// --- buildDrawList: the framebuffer handoff -------------------------------------------------------
{
  // walkState.bg true. The handoff lands on the LAST BACKGROUND layer -- "composite from this" -- not
  // on the foreground layer that consumes it.
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([
    ['layer', layer('bg1', { bg: true })],
    ['layer', layer('bg2', { bg: true })],
    ['layer', layer('fg1')],
    ['layer', layer('fg2')],
    ['layer', layer('fg3')],
  ], { bg: true }), scene, REBUILD_ALL, OPTS);
  assert.deepStrictEqual(list.map(l => l.drawFramebuffer), ['bg', 'bg', '', '', ''],
    'background layers draw INTO bg; foreground layers draw to the canvas');
  // SLOPPINESS, PRESERVED. The handoff block is guarded by `walkState.bg && currentLayer && !layer.bg`
  // and `currentLayer` is always truthy, so it runs for EVERY foreground layer. After the pending slot
  // is consumed it is null, so each later foreground layer writes null over its predecessor's ''.
  // Asserted from both ends: bg2 receives the string, fg1 and fg2 receive null, fg3 keeps ''.
  assert.deepStrictEqual(list.map(l => l.useFramebuffer), ['', 'bg', null, null, ''],
    'null, not empty string, on all but the last of a foreground run');
  assert.strictEqual(list[1].useFramebuffer, 'bg', 'the last background layer composites');
  assert.strictEqual(list[0].useFramebuffer, '', 'and the first is left as constructed');
}
{
  // An all-background walk: the trailing pending slot lands on the last descriptor after the walk.
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([
    ['layer', layer('bg1', { bg: true })],
    ['layer', layer('bg2', { bg: true })],
  ], { bg: true }), scene, REBUILD_ALL, OPTS);
  assert.deepStrictEqual(list.map(l => l.useFramebuffer), ['', 'bg'],
    'the tail block writes the LAST layer only');
  assert.deepStrictEqual(list.map(l => l.drawFramebuffer), ['bg', 'bg']);
}
{
  // walkState.bg FALSE with a bg layer. `if (walkState.bg) pendingFramebuffer = 'bg'` is skipped, so
  // drawFramebuffer is assigned the still-null pending slot -- a third distinguishable value, and the
  // case a background-mode-only fixture cannot reach.
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([
    ['layer', layer('bg1', { bg: true })],
    ['layer', layer('fg1')],
  ], { bg: false }), scene, REBUILD_ALL, OPTS);
  assert.strictEqual(list[0].drawFramebuffer, null,
    'null, not the empty string it was constructed with, and not the framebuffer name');
  assert.strictEqual(list[0].bg, true, 'it is still flagged a background layer');
  assert.deepStrictEqual(list.map(l => l.useFramebuffer), ['', ''],
    'and with walkState.bg false the handoff block never runs, so nothing is overwritten');
  assert.strictEqual(list[1].drawFramebuffer, '', 'the foreground layer is untouched');
}
{
  // No layers at all, in background mode: the pending slot is never set, so the tail block does not
  // fire and the seed placeholder is not leaked into the result.
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([], { bg: true }), scene, REBUILD_ALL, OPTS);
  assert.deepStrictEqual(list, [], 'the seed descriptor is never pushed');
}
{
  // A foreground layer BEFORE any background layer, in background mode: the handoff block fires
  // against the seed placeholder, which is discarded, so the visible list is unaffected -- and the
  // background layer that follows still gets its own pending name.
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([
    ['layer', layer('fg1')],
    ['layer', layer('bg1', { bg: true })],
  ], { bg: true }), scene, REBUILD_ALL, OPTS);
  assert.deepStrictEqual(list.map(l => l.drawFramebuffer), ['', 'bg']);
  assert.deepStrictEqual(list.map(l => l.useFramebuffer), ['', 'bg'],
    'the tail block catches the pending name left by the trailing background layer');
}
{
  // fbAlpha is read from options on EVERY descriptor, background or not, and is not defaulted.
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([
    ['layer', layer('bg1', { bg: true })], ['layer', layer('fg1')],
  ], { bg: true }), scene, REBUILD_ALL, { backgroundAlpha: 0 });
  assert.deepStrictEqual(list.map(l => l.fbAlpha), [0, 0],
    'zero is a legal background alpha and must not be replaced by a default');
}

// ==================================================================================================
// webglCamera
// ==================================================================================================

/** Element (row, col) of a column-major 4x4. */
const at = (m, row, col) => m[col * 4 + row];

// --- construction ---------------------------------------------------------------------------------
{
  const camera = createWebglCamera();
  assert.deepStrictEqual(Object.keys(camera).sort(), ['get', 'getZoomLevel', 'pan', 'zoom'],
    'the artifact returns exactly these four; `get` and `getZoomLevel` are reconstructed declarations');
  assert.ok(camera.get() instanceof Float32Array, 'uniformMatrix4fv requires a float list');
  assert.strictEqual(camera.get().length, 16);
  assert.deepStrictEqual([...camera.get()], [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ], 'the identity, written as a literal rather than computed');
  assert.strictEqual(camera.getZoomLevel(), 1, 'a scalar 1, not the matrix and not 0');
  assert.strictEqual(typeof camera.getZoomLevel(), 'number', 'uniform1f takes a single float');
}

// --- zoom -----------------------------------------------------------------------------------------
{
  const camera = createWebglCamera();
  camera.zoom(3);
  // The full matrix as a literal. Columns 0 and 1 scale; column 2 -- the z basis -- does NOT, which is
  // only visible as a claim if the whole array is checked rather than the two entries that changed.
  assert.deepStrictEqual([...camera.get()], [
    3, 0, 0, 0,
    0, 3, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ], 'x and y bases scale, z does not, translation is untouched');
  assert.strictEqual(camera.getZoomLevel(), 3);
  assert.strictEqual(at(camera.get(), 2, 2), 1, 'transform[10] is the real z diagonal and stays 1');
}
{
  // INCONSISTENCY IN THE ORIGINAL, PRESERVED. The matrix effect is cumulative, the recorded level is
  // absolute, so after two identical zooms the two outputs disagree about what the zoom is. Both
  // halves are asserted, because "make it absolute" and "make the level cumulative" are both plausible
  // repairs with opposite consequences and nothing in the artifact says which was meant.
  const camera = createWebglCamera();
  camera.zoom(2);
  camera.zoom(2);
  assert.strictEqual(at(camera.get(), 0, 0), 4, 'matrix scale multiplies');
  assert.strictEqual(at(camera.get(), 1, 1), 4);
  assert.strictEqual(camera.getZoomLevel(), 2, 'the level is overwritten, not multiplied');
  camera.zoom(0.5);
  assert.strictEqual(at(camera.get(), 0, 0), 2, 'and a fractional zoom shrinks the accumulated scale');
  assert.strictEqual(camera.getZoomLevel(), 0.5);
}
{
  // zoom(1) on a fresh camera is a matrix no-op that exists only to record the level -- which is
  // exactly how `kS` calls it, so this is the only reachable use in the bundle.
  const camera = createWebglCamera();
  camera.zoom(1);
  assert.deepStrictEqual([...camera.get()],
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.strictEqual(camera.getZoomLevel(), 1);
}
{
  // zoom(0) collapses the x and y bases and leaves z and the w diagonal alone. A `zoomLevel = scale`
  // written as a truthiness-guarded assignment would report 1 here.
  const camera = createWebglCamera();
  camera.zoom(0);
  assert.deepStrictEqual([...camera.get()], [
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
  assert.strictEqual(camera.getZoomLevel(), 0, 'zero is a level, not a missing argument');
}
{
  // The zoom does NOT rescale an existing translation: it multiplies the basis columns only, so a pan
  // already applied stays where it is.
  const camera = createWebglCamera();
  camera.pan(10, 20);
  camera.zoom(2);
  assert.deepStrictEqual([...camera.get()], [
    2, 0, 0, 0,
    0, 2, 0, 0,
    0, 0, 1, 0,
    10, 20, 0, 1,
  ], 'the translation column is not part of the basis scale');
}

// --- pan ------------------------------------------------------------------------------------------
{
  const camera = createWebglCamera();
  camera.pan(6, 8);
  assert.deepStrictEqual([...camera.get()], [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    6, 8, 0, 1,
  ], 'column-major: the translation is indices 12-15, not 3 and 7');
  assert.strictEqual(camera.getZoomLevel(), 1, 'panning does not touch the recorded level');
}
{
  // The offset is pushed through the current basis, so a drag in world units feels the same at any
  // zoom. dx and dy are different and so are the two scales, so a transposed dx/dy cannot pass.
  const camera = createWebglCamera();
  camera.zoom(2);
  camera.pan(10, 20);
  assert.strictEqual(at(camera.get(), 0, 3), 20, 'translation.x = 2 * 10');
  assert.strictEqual(at(camera.get(), 1, 3), 40, 'translation.y = 2 * 20');
  assert.strictEqual(at(camera.get(), 2, 3), 0, 'the z row reads only zero basis entries');
  assert.strictEqual(at(camera.get(), 3, 3), 1, 'and the w row is left at 1');
}
{
  // pan ACCUMULATES. Three unequal pans, so a dropped `+=` and a repeated addend are both visible.
  const camera = createWebglCamera();
  camera.pan(1, 2);
  camera.pan(10, 30);
  camera.pan(100, 400);
  assert.deepStrictEqual([at(camera.get(), 0, 3), at(camera.get(), 1, 3)], [111, 432],
    'a plain assignment would read 100, 400');
}
{
  // Interleaved: the basis in force at the time of each pan is the one that applies, so the two pans
  // contribute different amounts and the total is not any single scale times the total offset.
  const camera = createWebglCamera();
  camera.pan(1, 1);
  camera.zoom(4);
  camera.pan(1, 1);
  assert.deepStrictEqual([at(camera.get(), 0, 3), at(camera.get(), 1, 3)], [5, 5],
    '1 at scale 1 plus 1 at scale 4');
  assert.strictEqual(camera.getZoomLevel(), 4);
}
{
  // A negative pan subtracts, and the two axes are independent.
  const camera = createWebglCamera();
  camera.pan(-7, 3);
  assert.deepStrictEqual([at(camera.get(), 0, 3), at(camera.get(), 1, 3)], [-7, 3]);
}

// --- identity and isolation -----------------------------------------------------------------------
{
  const camera = createWebglCamera();
  const first = camera.get();
  camera.pan(3, 4);
  camera.zoom(2);
  assert.strictEqual(camera.get(), first,
    'the LIVE array is handed out; copying 16 floats per shader per frame is a real cost');
  // ...which means a caller can corrupt the camera, and does.
  first[12] = 999;
  assert.strictEqual(at(camera.get(), 0, 3), 999, 'preserved: the shaders only read it');
}
{
  const a = createWebglCamera();
  const b = createWebglCamera();
  a.zoom(5);
  a.pan(10, 20);
  assert.deepStrictEqual([...b.get()],
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 'no shared transform');
  assert.strictEqual(b.getZoomLevel(), 1, 'and no shared zoom level');
  assert.notStrictEqual(a.get(), b.get());
  // There is no reset and no setter: a fresh transform means a fresh camera, which is what `kS` does
  // at 28041 and 28281.
  assert.strictEqual(a.reset, undefined);
  assert.strictEqual(a.set, undefined);
}

// --- the full affine arithmetic, reached through the live array ------------------------------------
// The module's own docstring calls the off-diagonal and w-row multiplications "PROVABLY DEAD, for
// every reachable state", on the grounds that they start at zero and neither mutator can make them
// non-zero. That is true of `zoom` and `pan` -- and false of the module's public surface, because
// `get` hands out the LIVE array, so any caller can seed a shear, a rotation or a perspective term and
// the next `zoom` or `pan` will run the arithmetic on it. Nine mutations to those slots survive every
// assertion above; all nine die here.
//
// This is not a claim that the renderer does seed such a basis -- it does not. It is the only way to
// check that the transcription of twelve multiplications and four dot products is *right*, rather than
// merely zero. The expected matrices below are worked out by hand from the column-major layout, not
// recomputed with the code under test.
{
  const camera = createWebglCamera();
  // A basis with no zero and no repeated entry, so that reading the wrong slot cannot coincide with
  // reading the right one. Columns 0-2 are the bases; column 3 is the translation.
  camera.get().set([
    2, 3, 5, 7,
    11, 13, 17, 19,
    23, 29, 31, 37,
    0, 0, 0, 1,
  ]);
  camera.zoom(10);
  assert.deepStrictEqual([...camera.get()], [
    20, 30, 50, 70,
    110, 130, 170, 190,
    23, 29, 31, 37,
    0, 0, 0, 1,
  ], 'all four rows of columns 0 and 1 scale; all four rows of column 2 do not');
  assert.strictEqual(camera.getZoomLevel(), 10);

  // Now pan through that basis. dx and dy differ, and every basis entry involved differs, so each of
  // the four dot products has a unique correct answer.
  camera.pan(1, 2);
  assert.deepStrictEqual([...camera.get()], [
    20, 30, 50, 70,
    110, 130, 170, 190,
    23, 29, 31, 37,
    240, 290, 390, 451,
  ], 'translation += M * (dx, dy), row by row: 20+220, 30+260, 50+340, 1+70+380');
  // Spelled out per row, because a deepStrictEqual failure on sixteen floats does not say which row.
  assert.strictEqual(at(camera.get(), 0, 3), 240, 'row 0 reads transform[0] and transform[4]');
  assert.strictEqual(at(camera.get(), 1, 3), 290, 'row 1 reads transform[1] and transform[5]');
  assert.strictEqual(at(camera.get(), 2, 3), 390, 'row 2 reads transform[2] and transform[6]');
  assert.strictEqual(at(camera.get(), 3, 3), 451,
    'row 3 reads transform[3] and transform[7], and ACCUMULATES onto the 1 already there');
}

console.log('MODULE: all assertions passed');
