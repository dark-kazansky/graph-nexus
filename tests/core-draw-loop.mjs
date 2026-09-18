/**
 * Persisted suite for `src/drawLoop.js` (3 importers).
 *
 * `drawLayers` draws nothing itself. Everything it does is bookkeeping *around* the renderers — which
 * canvas is current, which coordinate space a layer is in, which layers this render excludes — and that
 * bookkeeping is stateful, order-dependent and invisible in the output of any single primitive. So this
 * suite drives it through the `setPrimitiveRenderer` seam the port deliberately left in place and asserts
 * on the **sequence** of calls, not on pixels.
 *
 * The four behaviours a plausible refactor would break, each pinned on its own:
 *
 *  - **The background is committed on the way out, not on the way in.** `commitBackgroundIfPending` fires
 *    when a background layer is followed by a foreground one, and once more at the end of the run for a
 *    source that finished while still on a background layer. It is also *conditional*: a background layer
 *    that drew nothing must not commit, or an empty background overwrites a good one. Dropping the trailing
 *    commit is the easy mistake, and it only shows up for sources whose last layer is background.
 *  - **`layer.bg` sets the pending flag, `flags.bg` switches the canvas.** Two different signals with the
 *    same name. `flags.bg` comes from the source and means "the background-ness changed at this layer"; a
 *    layer change with no such flag leaves the canvas alone even if `layer.bg` differs.
 *  - **Coordinate-space filtering is skipped entirely on the shadow pass.** The shadow pass draws every
 *    layer in one go, so `viewSpacePass` is ignored when `isShadow` is set. A filter applied uniformly
 *    would silently halve the shadow (hit-test) image, and nothing on screen would look wrong.
 *  - **`skipLayer` is evaluated once per layer, and gates the primitive.** Export excludes
 *    `hideFromExport` layers; an overview render excludes layers that are not marked `overview`. Both are
 *    per-render, so the same source draws different things depending on the flags.
 *
 * Two facts about frame-wide values are asserted because they are the reason those reads sit outside the
 * per-primitive callback: the **zoom** and the **frame timestamp** are read once per call. Taking the
 * timestamp per primitive would shear a flow animation across the graph, which is a visual defect no
 * per-primitive assertion could see.
 *
 * Run: node core-draw-loop.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { drawLayers, setPrimitiveRenderer } from '../src/render/drawLoop.js';
import { createUnboundedViewport } from '../src/render/primitiveRenderers.js';

/**
 * A primitive source.
 *
 * `forEach(onPrimitive, onLayerChange)` is the shape `drawLayers` drives: the source announces each layer
 * and then hands over its primitives. `flags` is passed through verbatim, which is what lets a case
 * distinguish "this layer is background" from "background-ness changed here".
 *
 * @param {Array<{layer: object, flags?: object, primitives: Array}>} groups
 */
const sourceOf = groups => ({
  forEach(onPrimitive, onLayerChange) {
    for (const { layer, flags, primitives } of groups) {
      onLayerChange(layer, flags);
      for (const primitive of primitives) onPrimitive(primitive);
    }
  },
});

/** A canvas API double that records the order of every call made to it. */
const canvasOf = ({ overview } = {}) => {
  const calls = [];
  const api = {
    calls,
    drawPrimitive: 'the-draw-primitive-fn',
    commitBackground: () => calls.push('commitBackground'),
    drawToBackground: () => calls.push('drawToBackground'),
    drawToForeground: () => calls.push('drawToForeground'),
  };
  if (overview) api.overview = () => calls.push('overview');
  return api;
};

/** A viewport double. `settings().zoom` is the only thing the loop reads from it. */
const viewportOf = (zoom = 1) => ({ isLive: true, settings: () => ({ zoom }) });

/**
 * Installs a recording renderer, runs one draw, restores the real one.
 *
 * Restoring in a `finally` matters: `activeRenderer` is module-level state, so a case that threw while
 * the stub was installed would leave every later case — and every other suite in the same process —
 * driving the stub.
 *
 * @returns {{rendered: Array<object>}} one entry per primitive that reached the renderer
 */
const run = args => {
  const rendered = [];
  setPrimitiveRenderer((
    primitive, viewport, isShadow, shadowConfig, backgroundOpacity, glyphOpacity,
    drawPrimitive, options, zoomScale, frameTime, skipAdaptive,
  ) => {
    rendered.push({
      primitive, viewport, isShadow, shadowConfig, backgroundOpacity, glyphOpacity,
      drawPrimitive, options, zoomScale, frameTime, skipAdaptive,
    });
  });
  try {
    drawLayers(...args);
  } finally {
    setPrimitiveRenderer();
  }
  return { rendered };
};

/** The standard argument list, with named overrides, so each case states only what it varies. */
const draw = ({
  source, viewport, options = { opt: true }, isShadow = false, overviewOnly = false,
  backgroundOpacity = 1, glyphOpacity = 1, isExport = false, viewSpacePass, canvasApi,
  exportScale = 1, skipAdaptive = false,
}) => run([
  source, viewport, options, isShadow, overviewOnly, backgroundOpacity, glyphOpacity,
  isExport, viewSpacePass, canvasApi, exportScale, skipAdaptive,
]);

// --- the seam itself ------------------------------------------------------------------------------
{
  // The seam has to be restorable, or every suite sharing this process inherits a stub renderer. The
  // default parameter is what makes `setPrimitiveRenderer()` mean "put the real one back" rather than
  // "install undefined", which would throw on the next primitive.
  assert.strictEqual(setPrimitiveRenderer.length, 0, 'the parameter is defaulted, not required');

  // Installed, then restored: the stub must stop receiving primitives. Verified by counting, because a
  // `setPrimitiveRenderer()` that installed `undefined` instead of the real renderer would throw here
  // rather than quietly leaking, and a no-op restore would keep the count climbing.
  let stubCalls = 0;
  setPrimitiveRenderer(() => { stubCalls += 1; });
  drawLayers(sourceOf([{ layer: {}, primitives: ['p'] }]), undefined, {}, false, false, 1, 1,
    false, undefined, canvasOf(), 1, false);
  assert.strictEqual(stubCalls, 1);

  setPrimitiveRenderer();
  // The real renderer is now in force. It rejects a primitive with no type, which is itself the proof
  // that the restore took effect -- the stub would have swallowed it.
  assert.throws(() => drawLayers(
    sourceOf([{ layer: {}, primitives: ['p'] }]), undefined, {}, false, false, 1, 1,
    false, undefined, canvasOf(), 1, false));
  assert.strictEqual(stubCalls, 1, 'and the stub saw nothing after the restore');

  // A source with no primitives never reaches the renderer at all, so it completes under either.
  assert.doesNotThrow(() => drawLayers(
    sourceOf([{ layer: {}, primitives: [] }]), undefined, {}, false, false, 1, 1,
    false, undefined, canvasOf(), 1, false));
}

// --- every primitive reaches the renderer, with the frame-wide arguments ---------------------------
{
  const canvasApi = canvasOf();
  const layer = { name: 'items', shadowType: 'node' };
  const { rendered } = draw({
    source: sourceOf([{ layer, primitives: ['a', 'b', 'c'] }]),
    viewport: viewportOf(2.5),
    canvasApi,
    backgroundOpacity: 0.4,
    glyphOpacity: 0.6,
    skipAdaptive: true,
  });
  assert.deepStrictEqual(rendered.map(call => call.primitive), ['a', 'b', 'c'],
    'in source order, one call each');
  // The LAYER is handed through as the shadow configuration -- it is what carries `shadowType`, and a
  // renderer that received something else would draw the wrong shadow silhouette.
  rendered.forEach(call => assert.strictEqual(call.shadowConfig, layer));
  // The opacities and the adaptive flag are passed straight through, not defaulted or recomputed.
  assert.strictEqual(rendered[0].backgroundOpacity, 0.4);
  assert.strictEqual(rendered[0].glyphOpacity, 0.6);
  assert.strictEqual(rendered[0].skipAdaptive, true);
  assert.strictEqual(rendered[0].drawPrimitive, canvasApi.drawPrimitive,
    'the canvas API\'s own draw function, read once');
  // THE ZOOM IS READ ONCE, from the viewport's settings, and is constant for the frame.
  rendered.forEach(call => assert.strictEqual(call.zoomScale, 2.5));
  // ONE TIMESTAMP FOR THE WHOLE FRAME. Taking it per primitive would shear a flow animation across
  // the graph -- a visual defect that no per-primitive assertion could detect.
  const times = new Set(rendered.map(call => call.frameTime));
  assert.strictEqual(times.size, 1, 'a single frame timestamp, not one per primitive');
  assert.strictEqual(typeof rendered[0].frameTime, 'number');
}
{
  // ...and it is a REAL clock reading, bracketed by the call. `times.size === 1` above is true of any
  // constant, including 0, so on its own it cannot tell a shared timestamp from no timestamp at all.
  // The bracket is what makes the value the frame's own time rather than a placeholder.
  const before = performance.now();
  const { rendered } = draw({
    source: sourceOf([{ layer: {}, primitives: ['p'] }]),
    viewport: viewportOf(),
    canvasApi: canvasOf(),
  });
  const after = performance.now();
  assert.ok(rendered[0].frameTime >= before && rendered[0].frameTime <= after,
    `the frame time is read during the call (${before} <= ${rendered[0].frameTime} <= ${after})`);
}
{
  // With NO viewport -- an offscreen draw -- the zoom falls back to 1 rather than throwing on
  // `undefined.settings()`.
  const { rendered } = draw({
    source: sourceOf([{ layer: {}, primitives: ['p'] }]),
    viewport: undefined,
    canvasApi: canvasOf(),
  });
  assert.strictEqual(rendered[0].zoomScale, 1);
}
{
  // `layerHasContent` is reset on every layer change. The loop never reads it back, so this is a field
  // written for the caller's benefit -- pinned because clearing it is easy to drop and nothing in this
  // module would notice.
  const first = { layerHasContent: true };
  const second = { layerHasContent: 'stale' };
  draw({
    source: sourceOf([
      { layer: first, primitives: [] },
      { layer: second, primitives: ['p'] },
    ]),
    canvasApi: canvasOf(),
  });
  assert.strictEqual(first.layerHasContent, false);
  assert.strictEqual(second.layerHasContent, false);
}

// --- coordinate space: which viewport each layer is drawn through ----------------------------------
{
  // A layer marked `useView` gets the LIVE viewport and pans and zooms with nothing; everything else is
  // drawn through the unbounded world-space viewport, so the transform is set once per pass.
  const viewport = viewportOf();
  const { rendered } = draw({
    source: sourceOf([
      { layer: { useView: true }, primitives: ['pinned'] },
      { layer: {}, primitives: ['world'] },
    ]),
    viewport,
    canvasApi: canvasOf(),
  });
  assert.strictEqual(rendered[0].viewport, viewport, 'the view-pinned layer uses the live transform');
  assert.notStrictEqual(rendered[1].viewport, viewport);
  assert.strictEqual(rendered[1].viewport.settings, undefined,
    'and the world-space one is not the live viewport');
}
{
  // `useView` WITHOUT a live viewport falls back to world space rather than passing undefined through.
  // That is the offscreen-render case, and it is why the condition is `useView && viewport`.
  const { rendered } = draw({
    source: sourceOf([{ layer: { useView: true }, primitives: ['p'] }]),
    viewport: undefined,
    canvasApi: canvasOf(),
  });
  assert.ok(rendered[0].viewport, 'a viewport is always supplied');
  assert.strictEqual(typeof rendered[0].viewport, 'object');
}
{
  // The world viewport is built from `exportScale`, which is what makes an export render at a
  // different resolution. Compared against a freshly built one of the same scale rather than against a
  // hard-coded transform, since the transform's internals belong to `primitiveRenderers.js`.
  const { rendered } = draw({
    source: sourceOf([{ layer: {}, primitives: ['p'] }]),
    canvasApi: canvasOf(),
    exportScale: 3,
  });
  const expected = createUnboundedViewport(3);
  assert.deepStrictEqual(
    Object.keys(rendered[0].viewport).sort(),
    Object.keys(expected).sort(),
    'the same shape as an unbounded viewport at that scale',
  );
  // The KEYS alone are the same for every scale, so they cannot see `exportScale` being ignored. The
  // scale is only observable through what the transform functions return, so each is checked against
  // the independently built one -- and against a scale-1 viewport, to show the two differ at all.
  const atOne = createUnboundedViewport(1);
  for (const key of Object.keys(expected)) {
    assert.strictEqual(rendered[0].viewport[key](7), expected[key](7), `${key} is at scale 3`);
  }
  assert.strictEqual(rendered[0].viewport.worldToViewDistance(7), 21);
  assert.notStrictEqual(expected.worldToViewDistance(7), atOne.worldToViewDistance(7));
  // One world viewport is built per CALL, not per layer -- two layers share the object.
  const twoLayers = draw({
    source: sourceOf([{ layer: {}, primitives: ['a'] }, { layer: {}, primitives: ['b'] }]),
    canvasApi: canvasOf(),
  });
  assert.strictEqual(twoLayers.rendered[0].viewport, twoLayers.rendered[1].viewport);
}
{
  // `exportScale` DEFAULTS TO 1 when omitted, which is the shape every screen-draw caller uses --
  // `canvasRenderer.js` stops at `canvasApi` and passes neither trailing argument. Every other case
  // here supplies it explicitly, so the default is only reachable through a short argument list.
  const { rendered } = run([
    sourceOf([{ layer: {}, primitives: ['p'] }]), undefined, {}, false, false, 1, 1,
    false, undefined, canvasOf(),
  ]);
  assert.strictEqual(rendered[0].viewport.worldToViewDistance(7), 7, 'scale 1');
  assert.strictEqual(rendered[0].skipAdaptive, undefined, 'and skipAdaptive is not defaulted');
}

// --- coordinate-space filtering, and why the shadow pass is exempt --------------------------------
{
  const groups = [
    { layer: { useView: true }, primitives: ['pinned'] },
    { layer: {}, primitives: ['world'] },
  ];
  const viewport = viewportOf();

  // `viewSpacePass: true` draws ONLY the view-pinned layers.
  assert.deepStrictEqual(
    draw({ source: sourceOf(groups), viewport, canvasApi: canvasOf(), viewSpacePass: true })
      .rendered.map(call => call.primitive),
    ['pinned'],
  );
  // `false` draws only the world-space ones. The two passes together are the whole set and overlap
  // nowhere, which is the property that makes splitting them safe.
  assert.deepStrictEqual(
    draw({ source: sourceOf(groups), viewport, canvasApi: canvasOf(), viewSpacePass: false })
      .rendered.map(call => call.primitive),
    ['world'],
  );
  // UNDEFINED draws both -- the filter is opt-in, and `viewSpacePass: false` must filter rather than
  // disable filtering, which is the row a truthiness test gets wrong.
  assert.deepStrictEqual(
    draw({ source: sourceOf(groups), viewport, canvasApi: canvasOf(), viewSpacePass: undefined })
      .rendered.map(call => call.primitive),
    ['pinned', 'world'],
  );
  // The opt-in is keyed on the argument being a BOOLEAN, not on it merely being present. `null` is
  // therefore "draw both", the same as `undefined` -- whereas a `!== undefined` test would read it as
  // a falsy filter and draw only the world-space layer. The three rows above cannot tell those two
  // conditions apart, because `true`, `false` and `undefined` are exactly where they agree.
  assert.deepStrictEqual(
    draw({ source: sourceOf(groups), viewport, canvasApi: canvasOf(), viewSpacePass: null })
      .rendered.map(call => call.primitive),
    ['pinned', 'world'],
    'a non-boolean is not a filter',
  );
}
{
  // THE SHADOW EXEMPTION. The shadow pass draws every layer in one go, so `viewSpacePass` is ignored
  // when `isShadow` is set. Applying the filter uniformly would halve the hit-test image while leaving
  // the visible render untouched -- a defect that shows up as clicks landing on nothing.
  const groups = [
    { layer: { useView: true }, primitives: ['pinned'] },
    { layer: {}, primitives: ['world'] },
  ];
  for (const viewSpacePass of [true, false]) {
    const { rendered } = draw({
      source: sourceOf(groups), viewport: viewportOf(), canvasApi: canvasOf(),
      isShadow: true, viewSpacePass,
    });
    assert.deepStrictEqual(rendered.map(call => call.primitive), ['pinned', 'world'],
      `the shadow pass ignores viewSpacePass: ${viewSpacePass}`);
    rendered.forEach(call => assert.strictEqual(call.isShadow, true));
  }
}

// --- skipLayer: export and overview exclusions ----------------------------------------------------
{
  const groups = [
    { layer: { name: 'ui', hideFromExport: true }, primitives: ['ui'] },
    { layer: { name: 'items' }, primitives: ['items'] },
  ];
  // On screen, everything draws.
  assert.deepStrictEqual(
    draw({ source: sourceOf(groups), canvasApi: canvasOf() }).rendered.map(c => c.primitive),
    ['ui', 'items'],
  );
  // On export, `hideFromExport` layers are dropped -- and dropped whole, primitives and all.
  assert.deepStrictEqual(
    draw({ source: sourceOf(groups), canvasApi: canvasOf(), isExport: true })
      .rendered.map(c => c.primitive),
    ['items'],
  );
}
{
  // An overview render is an ALLOW-list, not a deny-list: a layer draws only if it is marked
  // `overview`. That is the opposite polarity to `hideFromExport`, and getting it backwards would fill
  // the overview with the layers meant to be excluded from it.
  const groups = [
    { layer: { overview: true }, primitives: ['in'] },
    { layer: {}, primitives: ['out'] },
  ];
  assert.deepStrictEqual(
    draw({ source: sourceOf(groups), canvasApi: canvasOf(), overviewOnly: true })
      .rendered.map(c => c.primitive),
    ['in'],
  );
  assert.deepStrictEqual(
    draw({ source: sourceOf(groups), canvasApi: canvasOf(), overviewOnly: false })
      .rendered.map(c => c.primitive),
    ['in', 'out'],
  );
}
{
  // The two exclusions are independent, so a layer hidden from export AND absent from the overview is
  // dropped by either flag alone.
  const source = () => sourceOf([{ layer: { hideFromExport: true }, primitives: ['p'] }]);
  assert.strictEqual(draw({ source: source(), canvasApi: canvasOf(), isExport: true }).rendered.length, 0);
  assert.strictEqual(draw({ source: source(), canvasApi: canvasOf(), overviewOnly: true }).rendered.length, 0);
  assert.strictEqual(draw({ source: source(), canvasApi: canvasOf() }).rendered.length, 1);
}
{
  // `skipLayer` is recomputed at every layer change, so a skipped layer does not poison the next one.
  // A single flag that was only ever set, never cleared, would pass a one-layer fixture.
  const { rendered } = draw({
    source: sourceOf([
      { layer: { hideFromExport: true }, primitives: ['skipped'] },
      { layer: {}, primitives: ['drawn'] },
      { layer: { hideFromExport: true }, primitives: ['skipped again'] },
      { layer: {}, primitives: ['drawn again'] },
    ]),
    canvasApi: canvasOf(),
    isExport: true,
  });
  assert.deepStrictEqual(rendered.map(c => c.primitive), ['drawn', 'drawn again']);
}

// --- the overview capture hook ---------------------------------------------------------------------
{
  // The overview image is captured BEFORE the layers that should not appear in it, so the hook fires on
  // the layer change rather than after the run.
  const canvasApi = canvasOf({ overview: true });
  draw({
    source: sourceOf([
      { layer: {}, primitives: ['a'] },
      { layer: { isOverviewImage: true }, primitives: ['b'] },
      { layer: {}, primitives: ['c'] },
    ]),
    canvasApi,
  });
  assert.deepStrictEqual(canvasApi.calls, ['overview'], 'exactly once, at the marked layer');
}
{
  // Not on an export -- an export has no overview to capture.
  const canvasApi = canvasOf({ overview: true });
  draw({
    source: sourceOf([{ layer: { isOverviewImage: true }, primitives: ['b'] }]),
    canvasApi,
    isExport: true,
  });
  assert.deepStrictEqual(canvasApi.calls, []);
}
{
  // And the hook is OPTIONAL: a canvas API without one is not an error, which is what lets the
  // offscreen and export canvases share this loop.
  const canvasApi = canvasOf();
  assert.strictEqual('overview' in canvasApi, false);
  assert.doesNotThrow(() => draw({
    source: sourceOf([{ layer: { isOverviewImage: true }, primitives: ['b'] }]),
    canvasApi,
  }));
  assert.deepStrictEqual(canvasApi.calls, []);
}

// --- the background canvas: switching, and committing ---------------------------------------------
{
  // `flags.bg` is the signal that background-ness CHANGED at this layer; `layer.bg` says which side it
  // changed to. Two different things with the same name, and conflating them is the mistake this case
  // exists to catch.
  const canvasApi = canvasOf();
  draw({
    source: sourceOf([
      { layer: { bg: true }, flags: { bg: true }, primitives: ['back'] },
      { layer: {}, flags: { bg: true }, primitives: ['front'] },
    ]),
    canvasApi,
  });
  assert.deepStrictEqual(canvasApi.calls, [
    'drawToBackground',
    'commitBackground',                 // the background drew something, so leaving it commits
    'drawToForeground',
  ]);
}
{
  // WITHOUT `flags.bg` the canvas is not switched at all, even though `layer.bg` differs between the
  // two layers. The source owns that decision; the loop only reacts to being told.
  const canvasApi = canvasOf();
  draw({
    source: sourceOf([
      { layer: { bg: true }, primitives: ['back'] },
      { layer: {}, primitives: ['front'] },
    ]),
    canvasApi,
  });
  assert.deepStrictEqual(canvasApi.calls, ['commitBackground'],
    'no canvas switch, but the trailing commit still fires');
}
{
  // THE COMMIT IS CONDITIONAL on something having been drawn. A background layer with no primitives
  // must not commit, or an empty offscreen canvas is blitted over a perfectly good background.
  const canvasApi = canvasOf();
  draw({
    source: sourceOf([
      { layer: { bg: true }, flags: { bg: true }, primitives: [] },
      { layer: {}, flags: { bg: true }, primitives: ['front'] },
    ]),
    canvasApi,
  });
  assert.deepStrictEqual(canvasApi.calls, ['drawToBackground', 'drawToForeground'],
    'nothing accumulated, so nothing is committed');
}
{
  // A SKIPPED background layer counts as having drawn nothing, because the pending flag is set inside
  // the per-primitive callback after the skip check -- not on the layer change.
  const canvasApi = canvasOf();
  draw({
    source: sourceOf([
      { layer: { bg: true, hideFromExport: true }, flags: { bg: true }, primitives: ['back'] },
      { layer: {}, flags: { bg: true }, primitives: ['front'] },
    ]),
    canvasApi,
    isExport: true,
  });
  assert.deepStrictEqual(canvasApi.calls, ['drawToBackground', 'drawToForeground']);
}
{
  // A primitive FILTERED OUT by coordinate space still marks the background pending, because the flag
  // is set before the pass filter. Recorded as observed behaviour: it means a background layer whose
  // content all belongs to the other pass commits an unchanged canvas. Harmless -- a commit is
  // idempotent -- but it is the kind of detail a reordering would change invisibly.
  const canvasApi = canvasOf();
  draw({
    source: sourceOf([{ layer: { bg: true, useView: true }, primitives: ['back'] }]),
    viewport: viewportOf(),
    canvasApi,
    viewSpacePass: false,
  });
  assert.deepStrictEqual(canvasApi.calls, ['commitBackground'],
    'pending is set before the pass filter, so the commit still happens');
}
{
  // THE TRAILING COMMIT. A run that ends while still on a background layer commits at the end -- there
  // is no later foreground layer to trigger it. Dropping this line is the plausible mistake, and it
  // only misbehaves for sources whose last layer is background.
  const canvasApi = canvasOf();
  draw({
    source: sourceOf([
      { layer: {}, flags: { bg: true }, primitives: ['front'] },
      { layer: { bg: true }, flags: { bg: true }, primitives: ['back'] },
    ]),
    canvasApi,
  });
  assert.deepStrictEqual(canvasApi.calls, ['drawToForeground', 'drawToBackground', 'commitBackground']);
}
{
  // And it fires AT MOST ONCE for one pending run: the flag is cleared before the call, so the
  // mid-run commit and the trailing one cannot both fire for the same accumulation.
  const canvasApi = canvasOf();
  draw({
    source: sourceOf([
      { layer: { bg: true }, flags: { bg: true }, primitives: ['back'] },
      { layer: {}, flags: { bg: true }, primitives: ['front'] },
    ]),
    canvasApi,
  });
  assert.strictEqual(canvasApi.calls.filter(call => call === 'commitBackground').length, 1);
}
{
  // Two separate accumulations commit twice, which is the flag being re-armed rather than latched off.
  const canvasApi = canvasOf();
  draw({
    source: sourceOf([
      { layer: { bg: true }, flags: { bg: true }, primitives: ['b1'] },
      { layer: {}, flags: { bg: true }, primitives: ['f1'] },
      { layer: { bg: true }, flags: { bg: true }, primitives: ['b2'] },
      { layer: {}, flags: { bg: true }, primitives: ['f2'] },
    ]),
    canvasApi,
  });
  assert.deepStrictEqual(canvasApi.calls, [
    'drawToBackground', 'commitBackground', 'drawToForeground',
    'drawToBackground', 'commitBackground', 'drawToForeground',
  ]);
}
{
  // An entirely empty source draws nothing and commits nothing -- the trailing commit is guarded, not
  // unconditional.
  const canvasApi = canvasOf();
  const { rendered } = draw({ source: sourceOf([]), canvasApi });
  assert.strictEqual(rendered.length, 0);
  assert.deepStrictEqual(canvasApi.calls, []);
}

// --- the source contract --------------------------------------------------------------------------
{
  // `forEach` is called ONCE, with both callbacks and two trailing `false`s. Those two arguments belong
  // to the source's own signature; the loop passes them positionally and a source that read them
  // differently would mis-drive the whole render, so the call shape is asserted directly.
  const seen = [];
  const source = {
    forEach(...args) { seen.push(args); },
  };
  draw({ source, canvasApi: canvasOf() });
  assert.strictEqual(seen.length, 1, 'one pass over the source');
  assert.strictEqual(seen[0].length, 4);
  assert.strictEqual(typeof seen[0][0], 'function', 'the per-primitive callback');
  assert.strictEqual(typeof seen[0][1], 'function', 'the per-layer callback');
  assert.strictEqual(seen[0][2], false);
  assert.strictEqual(seen[0][3], false);
}
{
  // A PRIMITIVE BEFORE ANY LAYER CHANGE THROWS. Recorded as observed behaviour, not endorsed: it is
  // reachable, because `createPrimitiveLayers.forEach` (primitiveLayers.js:366) calls `onLayer` only
  // when `anyChanged && node.data.isContentLayer`, so a content layer whose flags all match the
  // defaults hands over its primitives with no announcement. `drawOne` then reads `layer.bg` on
  // `undefined`.
  //
  // Pinned because it is what makes `skipLayer` start at `false` load-bearing: starting it at `true`
  // would turn this crash into a silent drop of the first layer, which is strictly worse and would
  // never be noticed.
  assert.throws(
    () => draw({ source: { forEach(onPrimitive) { onPrimitive('orphan'); } }, canvasApi: canvasOf() }),
    TypeError,
    'the un-announced primitive is not silently skipped',
  );
}

console.log('MODULE: all assertions passed');
