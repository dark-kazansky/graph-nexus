/**
 * Persisted suite for `src/viewport.js` (1,044 lines, 45 API members).
 *
 * This module is the largest masked-binding cluster in the artifact: **17 of the 45 returned members were
 * lost declarations**, every one resolving outward to an unrelated module-level constant rather than raising
 * a `ReferenceError` — `viewToWorldX` was bound to `9`, `panBy` to the compass-direction array, and so on.
 * The API surface was almost entirely gone and was recovered from consumers and from surviving code inside
 * the function itself.
 *
 * So the priority here is different from most suites. It is not "does the arithmetic still work" but **"is
 * each recovered member still the thing the evidence said it was"** — because nothing in the artifact will
 * complain if one drifts back to something plausible. Every assertion below therefore states *what pinned
 * the reading*, not just the expected value.
 *
 * The other reason this suite matters: the module carries **three transcribed defects in one family**, all
 * arising from `fitExtents` being handed world coordinates where it expects view coordinates. They are
 * real, measured, and deliberately not fixed, because three call sites share `fitExtents` and only one is
 * consistent with its contract. A future reader who "fixes" any of them without reading `GAPS.md` will
 * change behaviour that other call sites depend on — so all three are pinned with their measured values.
 *
 * NOT COVERED HERE: auto-scroll (`runAutoScroll`, `maybeScroll`, `cancelScroll`) and the settings
 * round-trip (`fromOldSettings`, `fromSettingsDirect`). Those are stateful over time and deserve their own
 * pass; this suite covers the transforms, the zoom limits, the fit family, panning, and the seams.
 *
 * Run: node tests/core-viewport.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createViewport } from '../src/input/viewport.js';

/** An event-bus double recording `(name, event)` pairs. */
const makeEvents = () => {
  const fired = [];
  return { fired, fire: (name, event) => fired.push({ name, event }) };
};

/** A legacy-bus double recording triggered names. */
const makeLegacy = () => {
  const triggered = [];
  return { triggered, trigger: name => triggered.push(name) };
};

/**
 * A viewport plus its buses. `createViewport` calls `reset()` before returning, so a fresh one sits at
 * zoom 1 with the world centre and the offsets both at the canvas centre.
 */
const build = ({
  width = 800, height = 600, scaleFactor = 1, mapApi, injected = {},
} = {}) => {
  const events = makeEvents();
  const legacy = makeLegacy();
  const view = createViewport(width, height, events, legacy, scaleFactor, mapApi, injected);
  return { view, events, legacy };
};

/** A viewport with the zoom limits opened up, so a fit is not clamped by them. */
const buildUnclamped = options => {
  const built = build(options);
  built.view.setMaxZoom(1000);
  built.view.setMinZoom(0.001, true);
  return built;
};

/** A model double returning fixed world extents, as `interactionController.getItemExtents` does. */
const modelWithExtents = extents => ({
  calls: [],
  getItemExtents(ids) {
    this.calls.push(ids);
    return extents ? { ...extents } : extents;
  },
});

const close = (actual, expected, tolerance = 1e-9) => Math.abs(actual - expected) < tolerance;

/**
 * Runs an animation handle to completion.
 *
 * `wheelToPosition` always animates -- it passes `animate: true` to `zoomToPosition` -- so it returns a
 * handle and changes nothing until stepped. Every wheel assertion has to drive it.
 */
const runToEnd = (animation, step = 1000) => {
  assert.ok(animation && typeof animation.animate === 'function', 'an animation handle was returned');
  let guard = 0;
  while (animation.animate(step) && guard < 100) guard += 1;
  return animation;
};

// --- the state a fresh viewport starts in ----------------------------------------------------------
{
  // `createViewport` calls `reset()` before returning, which puts the world centre AND both offsets at
  // the canvas centre and the zoom at 1. That is what makes the transforms the identity initially, and
  // several later assertions depend on knowing it.
  const { view } = build();
  assert.deepStrictEqual(view.settings(), {
    width: 800, height: 600, zoom: 1, offsetX: 400, offsetY: 300,
  });
  // At that state world and view coordinates coincide, which is worth stating because it is exactly why
  // the centre defect below hides on an unpanned view.
  assert.strictEqual(view.worldToViewX(123), 123);
  assert.strictEqual(view.worldToViewY(456), 456);
  assert.strictEqual(view.viewToWorldX(123), 123);
}

// --- the four transforms: recovered from surviving code inside the function ------------------------
{
  // `worldToViewX` is transcribed from `worldExtentsToView`, which applies exactly this to all four edges
  // of a box. The formula is `((x - centreX) * zoom + offsetX) * scaleFactor`.
  //
  // Pinned at a state where centre, zoom, offset and scaleFactor are all distinct and none is 1 or 0, so
  // no term can be dropped without changing the answer.
  const { view } = buildUnclamped({ scaleFactor: 2 });
  view.setZoom(3, false);
  view.offsetX(50);
  view.offsetY(70);
  // centreX/centreY are 400/300 from the implicit reset.
  assert.ok(close(view.worldToViewX(500), ((500 - 400) * 3 + 50) * 2), 'x: (100*3 + 50)*2 = 700');
  assert.strictEqual(view.worldToViewX(500), 700);
  assert.ok(close(view.worldToViewY(400), ((400 - 300) * 3 + 70) * 2), 'y: (100*3 + 70)*2 = 740');
  assert.strictEqual(view.worldToViewY(400), 740);
}
{
  // `viewToWorldX` is transcribed verbatim from three surviving sites -- `zoomToPosition`, `fitExtents`
  // and the recentring branch of `fromOldSettings`. It must be the exact inverse of the above.
  const { view } = buildUnclamped({ scaleFactor: 2 });
  view.setZoom(3, false);
  view.offsetX(50);
  view.offsetY(70);
  assert.strictEqual(view.viewToWorldX(700), 500);
  assert.strictEqual(view.viewToWorldY(740), 400);
}
{
  // ROUND TRIP, swept over a range of states. This is the property that would survive any rewriting of
  // the two expressions, and it is what makes the pair trustworthy rather than merely transcribed.
  [
    { zoom: 1, scaleFactor: 1, offsetX: 400, offsetY: 300 },
    { zoom: 0.25, scaleFactor: 1, offsetX: 0, offsetY: 0 },
    { zoom: 3.5, scaleFactor: 2, offsetX: -120, offsetY: 45 },
    { zoom: 0.05, scaleFactor: 3, offsetX: 999, offsetY: -999 },
  ].forEach(state => {
    const { view } = buildUnclamped({ scaleFactor: state.scaleFactor });
    view.setZoom(state.zoom, false);
    view.offsetX(state.offsetX);
    view.offsetY(state.offsetY);
    [-1000, -13.5, 0, 1, 250, 4321].forEach(world => {
      assert.ok(close(view.viewToWorldX(view.worldToViewX(world)), world, 1e-6),
        `x round trip at ${JSON.stringify(state)} for ${world}`);
      assert.ok(close(view.viewToWorldY(view.worldToViewY(world)), world, 1e-6),
        `y round trip at ${JSON.stringify(state)} for ${world}`);
    });
  });
}
{
  // THE X AND Y TRANSFORMS ARE INDEPENDENT, using their own centre and offset. A fixture where the two
  // axes differ in every term is the only thing that catches a copy-paste between them.
  const { view } = buildUnclamped();
  view.setZoom(2, false);
  view.offsetX(10);
  view.offsetY(-10);
  assert.notStrictEqual(view.worldToViewX(100), view.worldToViewY(100), 'the axes differ');
  assert.strictEqual(view.worldToViewX(100), (100 - 400) * 2 + 10);
  assert.strictEqual(view.worldToViewY(100), (100 - 300) * 2 - 10);
}
{
  // The distance transforms carry no offset and no centre -- a distance is translation-invariant -- and
  // they are exact inverses.
  const { view } = buildUnclamped({ scaleFactor: 2 });
  view.setZoom(3, false);
  view.offsetX(999);
  assert.strictEqual(view.worldToViewDistance(10), 10 * 3 * 2, 'zoom and scaleFactor only');
  assert.strictEqual(view.viewToWorldDistance(60), 10);
  [1, 7.5, 1000].forEach(distance => {
    assert.ok(close(view.viewToWorldDistance(view.worldToViewDistance(distance)), distance, 1e-9));
  });
  // A distance ignores the offset entirely, which a point transform does not.
  const before = view.worldToViewDistance(10);
  view.offsetX(-500);
  assert.strictEqual(view.worldToViewDistance(10), before, 'unchanged by panning');
}
{
  // `worldExtentsToView` transforms all four edges consistently with the point transforms, and is
  // null-in-null-out so a caller can pass an absent box without checking.
  const { view } = buildUnclamped({ scaleFactor: 2 });
  view.setZoom(3, false);
  view.offsetX(50);
  view.offsetY(70);
  const box = { x1: 100, y1: 200, x2: 500, y2: 400 };
  assert.deepStrictEqual(view.worldExtentsToView(box), {
    x1: view.worldToViewX(100), y1: view.worldToViewY(200),
    x2: view.worldToViewX(500), y2: view.worldToViewY(400),
  }, 'each edge matches the point transform');
  assert.strictEqual(view.worldExtentsToView(null), null);
  assert.strictEqual(view.worldExtentsToView(undefined), null);
  // The input is not mutated -- callers reuse their boxes.
  assert.deepStrictEqual(box, { x1: 100, y1: 200, x2: 500, y2: 400 });
}

// --- w / sw and the "no stroke" sentinel ----------------------------------------------------------
{
  // `-1` MEANS "NOT APPLICABLE" AND IS PASSED THROUGH UNTOUCHED. Link and border widths use it to mean
  // "no stroke", and scaling it would turn it into a small negative width rather than leaving it
  // recognisable -- which is the whole reason `w` is not just `worldToViewDistance`.
  const { view } = buildUnclamped({ scaleFactor: 2 });
  view.setZoom(3, false);
  assert.strictEqual(view.w(-1), -1, 'the sentinel survives');
  assert.strictEqual(view.sw(-1), -1, 'including through the padding');
  // A real width is scaled by zoom and scaleFactor, exactly as a distance is.
  assert.strictEqual(view.w(10), 10 * 3 * 2);
  assert.strictEqual(view.w(10), view.worldToViewDistance(10), 'the same as a distance, for non-sentinels');
  // `sw` adds the selection allowance of 7 AFTER scaling, not before -- so the padding is in view pixels
  // and does not grow with zoom.
  assert.strictEqual(view.sw(10), 10 * 3 * 2 + 7);
  const { view: unzoomed } = build();
  assert.strictEqual(unzoomed.sw(10) - unzoomed.w(10), 7, 'the same 7 at zoom 1');
  assert.strictEqual(view.sw(10) - view.w(10), 7, 'and at zoom 3 -- a constant, not scaled');
}
{
  // Only exactly -1 is the sentinel. A nearby negative is a real (if odd) width and gets scaled, so the
  // check is an equality rather than a sign test.
  const { view } = build();
  assert.strictEqual(view.w(-2), -2 * 1 * 1);
  assert.strictEqual(view.w(-1.5), -1.5);
  assert.strictEqual(view.sw(-2), -2 + 7, 'a real negative width still gets the padding');
  assert.strictEqual(view.w(0), 0, 'and zero is a real width');
  assert.strictEqual(view.sw(0), 7);
}

// --- scaleToBackingStore, recovered from consumers ------------------------------------------------
{
  // RECOVERED from `overlayManager.js`, which composes it as `viewToWorldX(view.scale(-margin))`. Since
  // `viewToWorldX` divides by `scaleFactor`, `scale` must MULTIPLY by it for the composition to be a
  // world distance. `anchorTransforms.js` applies it to `width()`/`height()`, confirming it maps CSS
  // pixels to the backing store.
  const { view } = build({ scaleFactor: 3 });
  assert.strictEqual(view.scale(10), 30);
  assert.strictEqual(view.scale(-10), -30, 'sign preserved');
  assert.strictEqual(view.scale(0), 0);
  // The composition that pinned it: putting a CSS value through `scale` and then `viewToWorldX` must
  // cancel the scaleFactor entirely, leaving a pure world coordinate.
  const { view: composed } = buildUnclamped({ scaleFactor: 3 });
  composed.setZoom(1, false);
  composed.offsetX(0);
  assert.ok(close(composed.viewToWorldX(composed.scale(100)), 100 + 400 - 0, 1e-9),
    'scaleFactor cancels through the composition');
  // At scaleFactor 1 it is the identity, which is why every surviving call site could not distinguish it.
  const { view: unity } = build({ scaleFactor: 1 });
  assert.strictEqual(unity.scale(77), 77);
}

// --- the zoom limits ------------------------------------------------------------------------------
{
  // The three getters were recovered by pairing with the three setters -- they are the only readers of
  // their respective variables, and the setters the only writers.
  const { view } = build();
  assert.strictEqual(view.getMaxZoom(), 4, 'DEFAULT_MAX_ZOOM');
  assert.strictEqual(view.getMinZoom(), 0.05, 'DEFAULT_MIN_ZOOM');
  assert.strictEqual(view.getMaxItemZoom(), Infinity, 'uncapped by default');

  view.setMaxZoom(10);
  assert.strictEqual(view.getMaxZoom(), 10, 'the setter writes what the getter reads');
  view.setMaxItemZoom(3);
  assert.strictEqual(view.getMaxItemZoom(), 3);
  // `setMaxItemZoom` treats falsy as "uncapped" rather than as zero.
  view.setMaxItemZoom(0);
  assert.strictEqual(view.getMaxItemZoom(), Infinity);
  view.setMaxItemZoom(undefined);
  assert.strictEqual(view.getMaxItemZoom(), Infinity);
}
{
  // `setMinZoom` CLAMPS INTO [0.001, 1] by default, so a caller cannot set a floor above 1 and strand
  // the view.
  const { view } = build();
  view.setMinZoom(0.5);
  assert.strictEqual(view.getMinZoom(), 0.5);
  view.setMinZoom(5);
  assert.strictEqual(view.getMinZoom(), 1, 'clamped to the ceiling');
  view.setMinZoom(0.0000001);
  assert.strictEqual(view.getMinZoom(), 0.001, 'clamped to the floor');
  // Falsy falls back to the default rather than to zero.
  view.setMinZoom(0);
  assert.strictEqual(view.getMinZoom(), 0.05);
  view.setMinZoom(undefined);
  assert.strictEqual(view.getMinZoom(), 0.05);
}
{
  // `allowOutsideLimits` bypasses the clamp entirely -- and note the `&& next` in that branch, so a
  // falsy value still falls through to the clamped path.
  const { view } = build();
  view.setMinZoom(5, true);
  assert.strictEqual(view.getMinZoom(), 5, 'above the ceiling, deliberately');
  view.setMinZoom(0.0000001, true);
  assert.strictEqual(view.getMinZoom(), 0.0000001, 'below the floor');
  view.setMinZoom(0, true);
  assert.strictEqual(view.getMinZoom(), 0.05, 'falsy still takes the clamped default');
}
{
  // THE RECONSTRUCTED SIDE EFFECT. The artifact follows the assignment with a destroyed
  // `45 * mt.indexOf(zoomLevel)` -- signature 9, a lost callee with its argument intact. Raising the
  // floor above the current zoom has to zoom back out to it, or the view sits below its own limit.
  //
  // What is reconstructed is the call; what remains a judgement is its flags. Pinned so the behaviour is
  // explicit either way.
  const { view } = build();
  assert.strictEqual(view.settings().zoom, 1);
  view.setMinZoom(2, true);
  assert.strictEqual(view.settings().zoom, 2, 'the view was raised to the new floor');
  // And it does NOT fire when the current zoom already satisfies the floor.
  const { view: satisfied, events } = build();
  satisfied.setMaxZoom(10);
  satisfied.setZoom(5, false);
  const firedBefore = events.fired.length;
  satisfied.setMinZoom(2, true);
  assert.strictEqual(satisfied.settings().zoom, 5, 'left alone');
  assert.strictEqual(events.fired.length, firedBefore, 'and no view change fired');
}
{
  // `setZoom` CLAMPS to the limits, so a caller cannot exceed them by asking directly.
  const { view } = build();
  view.setMaxZoom(4);
  view.setMinZoom(0.05);
  view.setZoom(100, false);
  assert.strictEqual(view.settings().zoom, 4, 'clamped to max');
  view.setZoom(0.0001, false);
  assert.strictEqual(view.settings().zoom, 0.05, 'clamped to min');
}

// --- getUnzoom and getZoomScale -------------------------------------------------------------------
{
  // `getUnzoom` is 1 below the item cap and `maxItemZoom / zoom` above it -- so an item's apparent size
  // stays fixed once the cap is passed while the layout keeps zooming.
  const { view } = buildUnclamped();
  view.setMaxItemZoom(2);
  [0.5, 1, 2].forEach(zoom => {
    view.setZoom(zoom, false);
    assert.strictEqual(view.getUnzoom(), 1, `no shrink at zoom ${zoom}`);
  });
  view.setZoom(4, false);
  assert.strictEqual(view.getUnzoom(), 0.5, 'above the cap: 2/4');
  view.setZoom(8, false);
  assert.strictEqual(view.getUnzoom(), 0.25);
  // The product `zoom * unzoom` is pinned at the cap once passed, which is the property renderers rely on.
  [4, 8, 16].forEach(zoom => {
    view.setZoom(zoom, false);
    assert.ok(close(view.settings().zoom * view.getUnzoom(), 2), `apparent size fixed at zoom ${zoom}`);
  });
  // The boundary is strict: exactly at the cap there is no shrink.
  view.setZoom(2, false);
  assert.strictEqual(view.getUnzoom(), 1, 'exactly at the cap');
}
{
  // An uncapped viewport never shrinks, whatever the zoom.
  const { view } = buildUnclamped();
  [0.1, 1, 100].forEach(zoom => {
    view.setZoom(zoom, false);
    assert.strictEqual(view.getUnzoom(), 1);
  });
}
{
  // `getZoomScale` is `zoom * scaleFactor`, RECOVERED from `detailForScale` -- its only consumer, whose
  // bands run 0.01 to 0.2, so it is an apparent-size scale rather than a ratio.
  //
  // RECORDED AMBIGUITY: this is indistinguishable from `zoom` alone whenever `scaleFactor` is 1, and
  // every surviving construction passes 1. The reading chosen agrees with `worldToViewDistance(1)` by
  // construction, and that agreement is what is asserted -- it is the evidence, not the value.
  const { view } = buildUnclamped({ scaleFactor: 2 });
  view.setZoom(3, false);
  assert.strictEqual(view.getZoomScale(), 6);
  assert.strictEqual(view.getZoomScale(), view.worldToViewDistance(1),
    'agrees with worldToViewDistance(1), which is what pins the reading');
  // At scaleFactor 1 the ambiguity is visible: the two candidate readings coincide.
  const { view: unity } = buildUnclamped({ scaleFactor: 1 });
  unity.setZoom(3, false);
  assert.strictEqual(unity.getZoomScale(), 3, 'the same as zoom alone, which is why it was ambiguous');
  assert.strictEqual(unity.getZoomScale(), unity.settings().zoom);
}

// --- zoomIn / zoomOut and the orphan ZOOM_STEP ----------------------------------------------------
{
  // Recovered by pairing with `ZOOM_STEP = 1.4`, declared in the artifact and read nowhere -- an orphan
  // 1.4 in a viewport missing two zoom-step methods.
  const { view } = buildUnclamped();
  assert.strictEqual(view.settings().zoom, 1);
  view.zoomIn(false);
  assert.strictEqual(view.settings().zoom, 1.4, 'one step in');
  view.zoomIn(false);
  assert.ok(close(view.settings().zoom, 1.96), 'multiplicative, not additive');
  view.zoomOut(false);
  assert.ok(close(view.settings().zoom, 1.4), 'and out is the inverse');
  view.zoomOut(false);
  assert.ok(close(view.settings().zoom, 1));
  // They are exact inverses, which an additive step would not be.
  const { view: pair } = buildUnclamped();
  pair.setZoom(2.5, false);
  pair.zoomIn(false);
  pair.zoomOut(false);
  assert.ok(close(pair.settings().zoom, 2.5), 'in then out returns to where it started');
}
{
  // Both respect the limits, since they go through `setZoom`.
  // The ceiling has to sit BELOW one step for the clamp to bite: at max 1.5 a step from 1 reaches 1.4
  // and is not clamped at all, which is what an earlier version of this fixture asserted wrongly.
  const { view } = build();
  view.setMaxZoom(1.2);
  view.zoomIn(false);
  assert.strictEqual(view.settings().zoom, 1.2, 'clamped, rather than reaching 1.4');
  view.zoomIn(false);
  assert.strictEqual(view.settings().zoom, 1.2, 'and it stays there');

  // Coming back down, the floor has to sit far enough below that a step lands above it -- values probed
  // rather than derived, since each step compounds off the clamped value rather than the nominal one.
  view.setMinZoom(0.5);
  view.zoomOut(false);
  assert.ok(close(view.settings().zoom, 1.2 / 1.4), 'one step down from the clamped 1.2');
  view.zoomOut(false);
  assert.ok(close(view.settings().zoom, 1.2 / 1.4 / 1.4), 'two steps, compounding off the clamp');
  view.zoomOut(false);
  assert.strictEqual(view.settings().zoom, 0.5, 'the third step hits the floor');
  view.zoomOut(false);
  assert.strictEqual(view.settings().zoom, 0.5, 'and stays there');
}
{
  // ZOOMING IS ABOUT THE CANVAS CENTRE, so the world point at the centre stays there. That is what
  // distinguishes `setZoom` from `zoomToPosition`, and the anchor `setZoom` passes is in BACKING-STORE
  // pixels (`scale * width / 2`), not CSS pixels.
  const { view } = buildUnclamped({ scaleFactor: 2 });
  const centreWorldBefore = view.viewToWorldX(view.scale(400));
  view.setZoom(3, false);
  const centreWorldAfter = view.viewToWorldX(view.scale(400));
  assert.ok(close(centreWorldBefore, centreWorldAfter, 1e-9),
    'the world point under the canvas centre is unchanged by zooming');
}
{
  // `zoomToPosition` keeps the world point under its ANCHOR fixed instead, which is what makes wheel
  // zoom feel like it zooms into the cursor.
  const { view } = buildUnclamped();
  const anchorX = 100;
  const anchorY = 500;
  const worldBefore = [view.viewToWorldX(anchorX), view.viewToWorldY(anchorY)];
  view.zoomToPosition(2.5, anchorX, anchorY, false);
  assert.strictEqual(view.settings().zoom, 2.5);
  assert.ok(close(view.viewToWorldX(anchorX), worldBefore[0], 1e-9), 'the anchored world x is fixed');
  assert.ok(close(view.viewToWorldY(anchorY), worldBefore[1], 1e-9), 'and y');
  // The canvas centre, by contrast, now shows a different world point.
  assert.ok(!close(view.viewToWorldX(400), 400, 1e-6), 'the centre moved');
}
{
  // `zoomToPosition` CLAMPS ON ITS OWN, which only shows when it is called directly -- `setZoom`
  // pre-clamps before delegating, so every route through `setZoom`, `zoomIn` and `zoomOut` leaves the
  // inner clamp with nothing to do.
  //
  // It is public API, so a caller can reach it directly, and that is the fixture.
  const { view } = build();
  view.setMaxZoom(2);
  view.setMinZoom(0.5);
  view.zoomToPosition(100, 400, 300, false);
  assert.strictEqual(view.settings().zoom, 2, 'clamped to maxZoom on a direct call');
  view.zoomToPosition(0.001, 400, 300, false);
  assert.strictEqual(view.settings().zoom, 0.5, 'and to minZoom');
}

// --- panning --------------------------------------------------------------------------------------
{
  // THE SIGN CONVENTION: `'up'` moves the offsets POSITIVELY, because panning up means looking further
  // up, so the content moves down. Easy to invert while "tidying", and invisible unless asserted by
  // direction rather than by magnitude.
  const step = 100;
  const cases = [
    ['up', 0, +step], ['down', 0, -step], ['left', +step, 0], ['right', -step, 0],
  ];
  cases.forEach(([direction, expectedDx, expectedDy]) => {
    const { view } = build();
    const beforeX = view.offsetX();
    const beforeY = view.offsetY();
    view.pan(direction, false);
    assert.strictEqual(view.offsetX() - beforeX, expectedDx, `${direction} dx`);
    assert.strictEqual(view.offsetY() - beforeY, expectedDy, `${direction} dy`);
  });
  // An unrecognised direction is a no-op rather than an error.
  const { view } = build();
  const before = view.settings();
  view.pan('sideways', false);
  assert.deepStrictEqual(view.settings(), before);
  view.pan(undefined, false);
  assert.deepStrictEqual(view.settings(), before);
}
{
  // PANNING DOES NOT CHANGE THE ZOOM, and moves by exactly the delta given -- `panBy` was recovered from
  // `exportView.js` calling it as `panBy(dx, dy, false, true)`, which is also what pins `applyView`'s
  // parameter positions for the deltas, the animate flag and the suppress flag.
  const { view } = buildUnclamped();
  view.setZoom(2.5, false);
  const before = view.settings();
  view.panBy(37, -64, false, true);
  assert.strictEqual(view.offsetX(), before.offsetX + 37);
  assert.strictEqual(view.offsetY(), before.offsetY - 64);
  assert.strictEqual(view.settings().zoom, 2.5, 'zoom untouched');
}
{
  // THE FOURTH ARGUMENT SUPPRESSES EVENTS, which is the half of the `exportView.js` call shape that
  // would otherwise be unpinned -- exporting a view must not tell the renderer to redraw.
  const { view, events, legacy } = build();
  view.panBy(10, 10, false, true);
  assert.deepStrictEqual(events.fired, [], 'no modern event');
  assert.deepStrictEqual(legacy.triggered, [], 'no legacy event');

  view.panBy(10, 10, false, false);
  assert.deepStrictEqual(events.fired.map(entry => entry.name), ['view-change']);
  assert.deepStrictEqual(legacy.triggered, ['viewchange']);
}
{
  // Panning is additive across calls rather than absolute.
  const { view } = build();
  const before = view.offsetX();
  view.panBy(10, 0, false, true);
  view.panBy(15, 0, false, true);
  assert.strictEqual(view.offsetX(), before + 25);
  // Missing deltas default to 0 rather than producing NaN.
  view.panBy(undefined, undefined, false, true);
  assert.strictEqual(view.offsetX(), before + 25, 'no NaN leaked in');
  assert.ok(Number.isFinite(view.offsetY()));
}
{
  // `offsetX`/`offsetY` are getter-setters: called with a value they write, called without they read.
  // `undefined` reads rather than clearing, which is what lets `offsetX()` be a getter at all.
  const { view } = build();
  assert.strictEqual(view.offsetX(250), 250, 'the setter returns the new value');
  assert.strictEqual(view.offsetX(), 250);
  assert.strictEqual(view.offsetX(undefined), 250, 'undefined reads');
  assert.strictEqual(view.offsetX(0), 0, 'but 0 writes -- it is not treated as absent');
}

// --- the WebGL pan conversions --------------------------------------------------------------------
{
  // The renderer wants a pan in clip space, where the viewport spans -1..1. The second term
  // re-expresses the world centre in the same units and is EXACTLY ZERO after a reset, since reset puts
  // the centre at the canvas centre -- which is what makes the first term the whole answer ordinarily.
  const { view } = build();
  // After the implicit reset: offsetX 400, halfWidth 400, centreX 400, zoom 1.
  assert.strictEqual(view.offsetXtoWebglPanX(), -(1 - 400 / 400) + ((400 - 400) / 400) * 1);
  assert.strictEqual(view.offsetXtoWebglPanX(), 0, 'centred: no pan');
  // Panning right by half a viewport moves it by 1 in clip space.
  view.offsetX(400 + 400);
  assert.strictEqual(view.offsetXtoWebglPanX(), 1);
  view.offsetX(0);
  assert.strictEqual(view.offsetXtoWebglPanX(), -1);
}
{
  // The vertical equivalent, with the y axis FLIPPED for clip space -- so the same offset gives the
  // opposite sign. This is the function whose offset term was destroyed (`t != t` folding to 0) and
  // recovered by symmetry; a zero there would make the vertical offset have no effect at all.
  const { view } = build();
  assert.strictEqual(view.offsetYtoWebglPanY(), 0, 'centred');
  view.offsetY(300 + 300);
  assert.strictEqual(view.offsetYtoWebglPanY(), -1, 'flipped relative to x');
  view.offsetY(0);
  assert.strictEqual(view.offsetYtoWebglPanY(), 1);
  // The offset genuinely participates -- the reconstruction's whole point.
  const { view: moving } = build();
  const atCentre = moving.offsetYtoWebglPanY();
  moving.offsetY(123);
  assert.notStrictEqual(moving.offsetYtoWebglPanY(), atCentre);
}

// --- THE THREE TRANSCRIBED DEFECTS ----------------------------------------------------------------
{
  // DEFECT 1 of 3 -- the CENTRE. `fitWorldExtents` passes `worldBox` as null, which makes `fitExtents`
  // read the box's centre in VIEW space. But the box arriving is in WORLD coordinates.
  //
  // `viewToWorldX` is the identity only while the view sits at its reset state, so this centres
  // correctly on an unpanned view and is off by exactly the current pan otherwise.
  //
  // Measured and pinned: fitting {200,200,400,400} from a reset view puts its centre at the canvas
  // centre; from a view panned by 270 it lands 270px out.
  const { view: reset } = build();
  reset.fitWorldExtents({ x1: 200, y1: 200, x2: 400, y2: 400 }, false, false, true, false);
  assert.ok(close(reset.worldToViewX(300), 400, 1e-6), 'from reset: box centre at the canvas centre');
  assert.ok(close(reset.worldToViewY(300), 300, 1e-6));

  const { view: panned } = build();
  panned.panBy(270, 0, false, true);
  panned.fitWorldExtents({ x1: 200, y1: 200, x2: 400, y2: 400 }, false, false, true, false);
  assert.ok(close(panned.worldToViewX(300), 670, 1e-6),
    `from a 270px pan the centre lands 270 out (${panned.worldToViewX(300)})`);
  assert.ok(close(panned.worldToViewY(300), 300, 1e-6), 'and y is unaffected, since the pan was in x');
}
{
  // DEFECT 2 of 3 -- the SPAN, and the one that hides best.
  //
  // The zoom is computed from the first argument alone as `zoomLevel * viewHeight / boxSpan`, which
  // needs a VIEW-space span for the `zoomLevel` factor to cancel. Given a world span it is wrong by
  // exactly the current zoom.
  //
  // On an 800x600 view fitting a 400x300 world box with a margin, the CORRECT zoom is
  // (800 - 800/8) / 400 = 1.75 whatever the view is doing. Measured: 1.75 from zoom 1, 0.875 from
  // zoom 0.5, 3.5 from zoom 2 -- each off by a factor of the starting zoom.
  const box = { x1: 0, y1: 0, x2: 400, y2: 300 };
  const expected = { 1: 1.75, 0.5: 0.875, 2: 3.5 };
  [1, 0.5, 2].forEach(startingZoom => {
    const { view } = buildUnclamped();
    view.setZoom(startingZoom, false);
    // clampToLimits false, capAtOne false, leaveMargin true -- so nothing masks the raw computation.
    view.fitWorldExtents({ ...box }, false, false, false, true);
    assert.ok(close(view.settings().zoom, expected[startingZoom], 1e-9),
      `from zoom ${startingZoom} the fit computes ${view.settings().zoom}, expected ${expected[startingZoom]}`);
  });
  // Stated as the defect rather than as three numbers: the computed zoom scales with the starting zoom,
  // when a fit should be independent of it.
  const ratio = expected[2] / expected[1];
  assert.strictEqual(ratio, 2, 'doubling the starting zoom doubles the fitted zoom');
  assert.strictEqual(expected[0.5] / expected[1], 0.5);
}
{
  // WHY THE SPAN DEFECT HIDES: `capAtOne` clamps anything above 1, and two of the three cases exceed it.
  // So through `fitToModel` -- which passes capAtOne -- the visible symptom is only that fitting the same
  // model from a zoomed-out view lands SHORT, while zoomed-in views look correct.
  //
  // This is why the defect survived: the failure is silent and asymmetric.
  const model = modelWithExtents({ x1: 0, y1: 0, x2: 400, y2: 300 });
  const observed = {};
  [1, 0.5, 2].forEach(startingZoom => {
    const { view } = buildUnclamped();
    view.setZoom(startingZoom, false);
    view.fitToModel(model, false);
    observed[startingZoom] = view.settings().zoom;
  });
  assert.strictEqual(observed[1], 1, 'from zoom 1: capped to 1, which looks right');
  assert.strictEqual(observed[2], 1, 'from zoom 2: also capped to 1, so also looks right');
  assert.ok(close(observed[0.5], 0.875), 'but from zoom 0.5 it lands short at 0.875');
  assert.ok(observed[0.5] < 1, 'the only visible symptom');
}
{
  // DEFECT 3 of 3 -- `fitToExtentsOf` FIXES THE CENTRE AND SHARES THE SPAN. It passes BOTH boxes, so the
  // centre comes from the world box and is right; the span still comes from the first argument and is
  // still wrong by the current zoom.
  //
  // `model.getItemExtents` returns WORLD extents -- it ends in `boundsOfNodes`, which unions
  // `nodeBoxAt` boxes, and `nodeBoxAt` translates a widget box by `node.x`/`node.y` with no view
  // transform anywhere on the path. That is what settled this as a third instance rather than an open
  // question.
  const model = modelWithExtents({ x1: 200, y1: 200, x2: 600, y2: 500 });
  const { view } = buildUnclamped();
  view.setZoom(0.5, false);
  view.fitToModel(model, false);
  // The centre IS correct, unlike defect 1 -- the world box supplied it.
  assert.ok(close(view.worldToViewX(400), 400, 1e-6), 'centre correct: the world box was passed');
  assert.ok(close(view.worldToViewY(350), 300, 1e-6));
  // The span is still scaled by the starting zoom, so the zoom is half what it should be.
  assert.ok(close(view.settings().zoom, 0.875), `span still wrong (${view.settings().zoom})`);
}
{
  // `commitView` PLACES THE OFFSET USING THE TARGET ZOOM, not the current one -- otherwise the view is
  // positioned for a zoom it is about to leave, and the fitted box lands off-centre.
  //
  // The fixture needs a box whose centre is NOT the viewport's, because the two readings differ by
  // `(worldX - centreX) * (targetZoom - currentZoom)` and that vanishes when `worldX === centreX`. The
  // defect-3 fixture above happens to centre its box at 400 on an 800-wide view, which is exactly the
  // degenerate case -- so a mutant using the current zoom survived it.
  const model = modelWithExtents({ x1: 0, y1: 0, x2: 200, y2: 150 });
  const { view } = buildUnclamped();
  view.setZoom(0.5, false);
  view.fitToModel(model, false);
  // Box centre is (100, 75); the viewport centre is (400, 300). They must still land on the canvas centre.
  assert.ok(close(view.worldToViewX(100), 400, 1e-6),
    `an off-centre box still centres (${view.worldToViewX(100)})`);
  assert.ok(close(view.worldToViewY(75), 300, 1e-6));
  // And the zoom really did change, so target and current genuinely differ.
  assert.ok(!close(view.settings().zoom, 0.5, 1e-9), 'the zoom moved, so the two readings differ');
}
{
  // `fitToExtentsOf`'s DEFENSIVE COPY IS LOAD-BEARING, unlike `fitWorldExtents`' where it is merely
  // harmless. The box is mutated by the collapse and the ORIGINAL is handed to `fitExtents` as the
  // world box -- aliasing them would make the collapsed box supply the centre as well as the span, and
  // "fit height" would become "fit to a zero-width box".
  //
  // Verified two ways: the model's extents object is not mutated, and a height-only fit still centres
  // horizontally on the box's real centre.
  const extents = { x1: 200, y1: 100, x2: 600, y2: 400 };
  const model = modelWithExtents(extents);
  const { view } = buildUnclamped();
  view.fitModelHeight(model, false, undefined, ['a']);
  assert.deepStrictEqual(extents, { x1: 200, y1: 100, x2: 600, y2: 400 },
    'the caller\'s extents were not mutated');
  // The centre is the real box centre (400, 250), not a collapsed one.
  assert.ok(close(view.worldToViewX(400), 400, 1e-6), 'centred on the real horizontal centre');
  assert.ok(Number.isFinite(view.settings().zoom) && view.settings().zoom > 0,
    'and the zoom is finite, not a division by a zero-width span');
}
{
  // `collapseToCentre` NARROWS THE BOX TO A VERTICAL LINE so only the height governs -- which is what
  // `fitModelHeight` is for. It only changes the answer when the box is WIDER than tall, because that is
  // the only case where the uncollapsed box would have taken the width branch.
  //
  // The box also has to be LARGE enough that both fits land below 1, or `capAtOne` -- which
  // `fitToExtentsOf` always passes -- clamps them to the same value and the comparison proves nothing.
  // A 600x100 box does exactly that; 1400x800 does not.
  //
  // Uncollapsed, 1400x800 on 800x600 is width-limited: (800 - 100) / 1400 = 0.5. Collapsed, the width
  // becomes 0 so the height governs: (600 - 75) / 800 = 0.65625.
  const wide = { x1: 0, y1: 0, x2: 1400, y2: 800 };
  const { view: whole } = buildUnclamped();
  whole.fitToModel(modelWithExtents(wide), false, undefined, ['a']);
  const { view: heightOnly } = buildUnclamped();
  heightOnly.fitModelHeight(modelWithExtents(wide), false, undefined, ['a']);
  assert.ok(close(whole.settings().zoom, 0.5), 'the whole box is width-limited');
  assert.ok(close(heightOnly.settings().zoom, 0.65625), 'collapsed, the height governs');
  assert.ok(heightOnly.settings().zoom > whole.settings().zoom,
    'so a height-only fit of a wide box zooms in further');
}
{
  // THE `midX` CONDITIONAL IS DEAD, and that is established here rather than asserted from reading.
  //
  // The collapse sets `x1 === x2`, so the only things `fitExtents` takes from those fields are its aspect
  // test -- which takes the height branch either way, the width being 0 -- and `boxCentreX`, which is read
  // ONLY when `worldBox` is falsy. `fitToExtentsOf` always passes `extents` as the world box, so
  // `boxCentreX` is never reached.
  //
  // Two consequences, both checked: the `ids` and no-`ids` branches agree, and the viewport's own width --
  // which the no-ids branch uses -- makes no difference either. An earlier version of this block asserted
  // the two branches DIFFER, which is what surfaced the dead code.
  const extents = { x1: 0, y1: 100, x2: 200, y2: 400 };
  const { view: withIds } = buildUnclamped();
  withIds.fitModelHeight(modelWithExtents(extents), false, undefined, ['a']);
  const { view: withoutIds } = buildUnclamped();
  withoutIds.fitModelHeight(modelWithExtents(extents), false);
  assert.deepStrictEqual(withoutIds.settings(), withIds.settings(),
    'the two collapse centres are indistinguishable');

  // And a viewport four times as wide reaches the same view, so `width() / 2` is not participating.
  const buildWide = () => {
    const events = makeEvents();
    const wideView = createViewport(4000, 600, events, makeLegacy(), 1, undefined, {});
    wideView.setMaxZoom(1000);
    wideView.setMinZoom(0.001, true);
    return wideView;
  };
  const wideWith = buildWide();
  wideWith.fitModelHeight(modelWithExtents(extents), false, undefined, ['a']);
  const wideWithout = buildWide();
  wideWithout.fitModelHeight(modelWithExtents(extents), false);
  assert.deepStrictEqual(wideWithout.settings(), wideWith.settings(),
    'a 4000-wide viewport agrees too, so the fallback is unreachable');
  assert.strictEqual(wideWith.settings().zoom, withIds.settings().zoom,
    'and the zoom does not depend on the viewport width at all here');
}
{
  // The no-ids branch still produces a usable view, which is what matters given the above.
  const model = modelWithExtents({ x1: 0, y1: 100, x2: 200, y2: 400 });
  const { view } = buildUnclamped();
  view.fitModelHeight(model, false);
  assert.ok(Number.isFinite(view.settings().zoom) && view.settings().zoom > 0);
  assert.ok(Number.isFinite(view.settings().offsetX));
}
{
  // A MISSING BOX invokes the callback and returns null rather than throwing, so a caller can ask to fit
  // an empty region without checking first.
  const completions = [];
  const { view } = build();
  assert.strictEqual(view.fitWorldExtents(null, false, false, false, false, undefined,
    () => completions.push('fitWorldExtents')), null);
  assert.deepStrictEqual(completions, ['fitWorldExtents']);

  const emptyModel = modelWithExtents(null);
  assert.strictEqual(view.fitToModel(emptyModel, false, undefined, undefined,
    () => completions.push('fitToModel')), null);
  assert.deepStrictEqual(completions, ['fitWorldExtents', 'fitToModel']);
  // And the view was not touched.
  assert.deepStrictEqual(view.settings(), { width: 800, height: 600, zoom: 1, offsetX: 400, offsetY: 300 });
}
{
  // `fitWorldExtents` COPIES its box, so a caller reusing one is safe. Harmless rather than load-bearing
  // here -- `fitExtents` does not mutate -- but it is the reading the reconstruction chose and it is
  // cheap to pin.
  const box = { x1: 0, y1: 0, x2: 400, y2: 300 };
  const { view } = buildUnclamped();
  view.fitWorldExtents(box, false, false, false, true);
  assert.deepStrictEqual(box, { x1: 0, y1: 0, x2: 400, y2: 300 }, 'not mutated');
}
{
  // THE ASPECT-RATIO BRANCH picks whichever dimension is the binding constraint. A tall box on a wide
  // view is limited by height; a wide box by width. Both branches need their own fixture.
  const { view: tall } = buildUnclamped();
  tall.fitWorldExtents({ x1: 0, y1: 0, x2: 100, y2: 600 }, false, false, false, false);
  assert.ok(close(tall.settings().zoom, 600 / 600), 'a tall box is height-limited');

  const { view: wide } = buildUnclamped();
  wide.fitWorldExtents({ x1: 0, y1: 0, x2: 800, y2: 100 }, false, false, false, false);
  assert.ok(close(wide.settings().zoom, 800 / 800), 'a wide box is width-limited');
  // A box matching the view's aspect ratio exactly takes the width branch (the test is a strict `>`).
  const { view: exact } = buildUnclamped();
  exact.fitWorldExtents({ x1: 0, y1: 0, x2: 400, y2: 300 }, false, false, false, false);
  assert.ok(close(exact.settings().zoom, 2), 'both branches agree at the exact aspect ratio');
}
{
  // `leaveMargin` reserves an eighth of the viewport, so the fitted zoom is 7/8 of the unmargined one.
  const box = { x1: 0, y1: 0, x2: 400, y2: 300 };
  const { view: without } = buildUnclamped();
  without.fitWorldExtents({ ...box }, false, false, false, false);
  const { view: with_ } = buildUnclamped();
  with_.fitWorldExtents({ ...box }, false, false, false, true);
  assert.ok(close(with_.settings().zoom / without.settings().zoom, 7 / 8),
    'the margin costs exactly an eighth');
}
{
  // THE FITTED ZOOM IS MULTIPLIED BY `scaleFactor`, and every other fit fixture here uses a factor of 1
  // where `*= scale` is a no-op -- so a mutant deleting that line survived them all.
  //
  // The viewport measures in CSS pixels but reports view coordinates in backing-store pixels, so the fit
  // has to carry the ratio or a retina display would fit to half the canvas.
  const box = { x1: 0, y1: 0, x2: 400, y2: 300 };
  [1, 2, 0.5].forEach(scaleFactor => {
    const { view } = buildUnclamped({ scaleFactor });
    view.fitWorldExtents({ ...box }, false, false, false, true);
    assert.ok(close(view.settings().zoom, 1.75 * scaleFactor),
      `scaleFactor ${scaleFactor} scales the fitted zoom to ${1.75 * scaleFactor}`);
  });
}
{
  // `clampToLimits` and `keepZoom` are independent of each other and of the margin.
  const box = { x1: 0, y1: 0, x2: 400, y2: 300 };
  const { view: clamped } = build();
  clamped.setMaxZoom(1.2);
  clamped.fitWorldExtents({ ...box }, false, true, false, false);
  assert.strictEqual(clamped.settings().zoom, 1.2, 'clamped to maxZoom');
  // `keepZoom` overrides the computation entirely, which is what makes "fit but do not rezoom" possible.
  const { view: kept } = buildUnclamped();
  kept.setZoom(0.75, false);
  const model = modelWithExtents(box);
  kept.fitToModel(model, false, undefined, undefined, undefined, true);
  assert.strictEqual(kept.settings().zoom, 0.75, 'zoom untouched, only the centre moved');
}
{
  // `fitToModel` FORWARDS ITS IDS, converting them to a set -- so the model is asked about a subset
  // rather than everything. And with no ids it passes `undefined`, meaning "all".
  const model = modelWithExtents({ x1: 0, y1: 0, x2: 100, y2: 100 });
  const { view } = buildUnclamped();
  view.fitToModel(model, false, undefined, ['a', 'b']);
  assert.strictEqual(model.calls.length, 1);
  assert.deepStrictEqual([...model.calls[0]].sort(), ['a', 'b'], 'the ids reached the model');

  view.fitToModel(model, false);
  assert.strictEqual(model.calls[1], undefined, 'no ids means "all"');
}
{
  // `fitToSelection` IS `fitToModel` UNDER A SECOND NAME -- recovered from the chart controller, which
  // dispatches all three fit variants by name through one call and supplies the selection itself. It is
  // not a variant that knows about selection.
  const box = { x1: 0, y1: 0, x2: 400, y2: 300 };
  const { view: viaModel } = buildUnclamped();
  viaModel.fitToModel(modelWithExtents(box), false, undefined, ['a']);
  const { view: viaSelection } = buildUnclamped();
  viaSelection.fitToSelection(modelWithExtents(box), false, undefined, ['a']);
  assert.deepStrictEqual(viaSelection.settings(), viaModel.settings(), 'identical behaviour');
}
{
  // `injected.fitToSelection` overrides it, which is the seam left in case the two ever turn out to
  // differ. Nothing proves they are flag-for-flag identical -- only that they share a signature and a
  // dispatcher.
  const seen = [];
  const { view } = build({ injected: { fitToSelection: (...args) => { seen.push(args); return 'OVERRIDDEN'; } } });
  assert.strictEqual(view.fitToSelection('model', true, 5, ['x'], 'cb', false), 'OVERRIDDEN');
  assert.deepStrictEqual(seen, [['model', true, 5, ['x'], 'cb', false]], 'all six arguments forwarded');
}

// --- wheelToPosition: the one genuinely unrecovered body ------------------------------------------
{
  // NOT RECOVERED. Its identity is established -- `inputWiring.js` calls it as
  // `wheelToPosition(-deltaY, x, y, isNormalised)` and uses the returned animation -- and so is its
  // constant, `WHEEL_DIVISOR = 200/3`. What is NOT established is whether a delta becomes a zoom factor
  // by multiplication or exponentiation; the two differ by more than a factor of two at one notch.
  //
  // The seam is what is pinned here, not the formula: the injected factor must be consulted, receive the
  // delta and the normalised flag, and drive the zoom.
  const seen = [];
  const { view } = buildUnclamped({
    injected: { wheelZoomFactor: (delta, isNormalised) => { seen.push({ delta, isNormalised }); return 2; } },
  });
  const animation = view.wheelToPosition(5, 100, 200, true);
  assert.deepStrictEqual(seen, [{ delta: 5, isNormalised: true }], 'the delta and flag are forwarded');
  // It ANIMATES, so nothing has moved yet -- `inputWiring.js` uses the returned handle, which is what
  // established that it delegates through `zoomToPosition` rather than committing directly.
  assert.strictEqual(view.settings().zoom, 1, 'no change until the animation runs');
  runToEnd(animation);
  assert.strictEqual(view.settings().zoom, 2, 'and then the factor multiplies the current zoom');
}
{
  // THE ANCHOR GOES THROUGH `scale` FIRST, because `zoomToPosition` expects backing-store pixels while a
  // wheel event carries CSS ones. At scaleFactor 2 the same client point must anchor at twice the
  // coordinate.
  const factor = () => 2;
  const { view } = buildUnclamped({ scaleFactor: 2, injected: { wheelZoomFactor: factor } });
  const clientX = 100;
  const worldBefore = view.viewToWorldX(view.scale(clientX));
  runToEnd(view.wheelToPosition(1, clientX, 100, true));
  assert.ok(close(view.viewToWorldX(view.scale(clientX)), worldBefore, 1e-6),
    'the world point under the CSS anchor is preserved');
}
{
  // THE DEFAULT IS EXPONENTIAL, chosen because zoom is multiplicative everywhere else in this module and
  // a linear delta would let one fast scroll drive the zoom negative. Pinned as the documented default
  // rather than as a derived truth -- it is a decision, and the test says so.
  const { view } = buildUnclamped();
  const before = view.settings().zoom;
  runToEnd(view.wheelToPosition(1, 400, 300, true));
  assert.ok(close(view.settings().zoom, before * 1.4 ** 1), 'normalised: ZOOM_STEP ** delta');

  const { view: raw } = buildUnclamped();
  runToEnd(raw.wheelToPosition(200 / 3, 400, 300, false));
  assert.ok(close(raw.settings().zoom, 1.4 ** 1),
    'unnormalised: the delta is divided by WHEEL_DIVISOR first, so 200/3 is one notch');

  // THE PROPERTY THAT MOTIVATED THE CHOICE: no delta, however large, can drive the zoom non-positive.
  // A linear factor would; an exponential one cannot, since a positive base to any real power is positive.
  [-1000, -100, -10, 0, 10, 1000].forEach(delta => {
    const { view: extreme } = buildUnclamped();
    runToEnd(extreme.wheelToPosition(delta, 400, 300, true));
    assert.ok(extreme.settings().zoom > 0, `delta ${delta} keeps the zoom positive`);
    assert.ok(Number.isFinite(extreme.settings().zoom), `delta ${delta} stays finite`);
  });
  // A zero delta is a no-op, since anything to the power 0 is 1.
  const { view: still } = buildUnclamped();
  still.setZoom(2, false);
  runToEnd(still.wheelToPosition(0, 400, 300, true));
  assert.ok(close(still.settings().zoom, 2), 'zero delta does not move the zoom');
}

// --- reset, settings, and the event asymmetry -----------------------------------------------------
{
  // `reset` puts the world centre and both offsets at the canvas centre and the zoom at 1. The
  // immediate path writes them directly; that is the state every other assertion here starts from.
  const { view } = buildUnclamped();
  view.setZoom(3, false);
  view.panBy(123, -456, false, true);
  view.reset(false);
  assert.deepStrictEqual(view.settings(), {
    width: 800, height: 600, zoom: 1, offsetX: 400, offsetY: 300,
  });
  // And the transforms are the identity again, which is the observable consequence.
  assert.strictEqual(view.worldToViewX(250), 250);
}
{
  // `settings` reports exactly the five fields needed to restore a view, and is a snapshot rather than a
  // live view -- a caller holding one across a change must not see it move.
  const { view } = buildUnclamped();
  const snapshot = view.settings();
  view.setZoom(2, false);
  assert.strictEqual(snapshot.zoom, 1, 'the snapshot did not follow the change');
  assert.deepStrictEqual(Object.keys(view.settings()).sort(),
    ['height', 'offsetX', 'offsetY', 'width', 'zoom']);
}
{
  // `width`/`height` are getter-setters, and changing them does NOT re-centre -- so a resize leaves the
  // world centre where it was until something re-fits. Pinned because the opposite would be a plausible
  // "improvement".
  const { view } = build();
  assert.strictEqual(view.width(), 800);
  assert.strictEqual(view.height(), 600);
  assert.strictEqual(view.width(1000), 1000, 'the setter returns the new value');
  assert.strictEqual(view.settings().offsetX, 400, 'the offset did not follow the resize');
  assert.strictEqual(view.settings().width, 1000, 'but settings reports the new size');
}
{
  // BOTH BUSES FIRE ON AN IMMEDIATE VIEW CHANGE, with the legacy name and the modern name -- and the
  // legacy bus gates the modern one, since the modern fire is nested inside the legacy check.
  const { view, events, legacy } = build();
  view.panBy(1, 1, false, false);
  assert.deepStrictEqual(legacy.triggered, ['viewchange']);
  assert.deepStrictEqual(events.fired.map(entry => entry.name), ['view-change']);
}
{
  // With NO legacy bus, the modern event does not fire either -- the nesting is transcribed as found and
  // is easy to read as a bug. Pinned so it is a known shape rather than a surprise.
  const events = makeEvents();
  const view = createViewport(800, 600, events, undefined, 1, undefined, {});
  view.panBy(1, 1, false, false);
  assert.deepStrictEqual(events.fired, [],
    'the modern event is gated behind the legacy bus existing');
}
{
  // `scaleFactor` is a getter-setter too, and changing it changes every view coordinate -- which is what
  // makes it the CSS-to-backing-store ratio rather than a zoom.
  const { view } = build({ scaleFactor: 1 });
  assert.strictEqual(view.scaleFactor(), 1);
  // At the reset state centreX and offsetX are both 400 and zoom is 1, so
  // worldToViewX(500) = ((500 - 400) * 1 + 400) * scaleFactor.
  assert.strictEqual(view.worldToViewX(500), 500);
  view.scaleFactor(2);
  assert.strictEqual(view.scaleFactor(), 2);
  assert.strictEqual(view.worldToViewX(500), 1000, 'every view coordinate doubled');
  assert.strictEqual(view.scale(10), 20, 'and `scale` follows it');
}

// --- the map-mode delegation ----------------------------------------------------------------------
{
  // `zoom()` reports THE MAP'S zoom while map mode is up, and this viewport's otherwise -- so a chart on
  // a map surface reports the map's scale to everything downstream.
  const mapApi = {
    loaded: false,
    zoomValue: 12,
    internalUse: {
      isMapLoaded() { return mapApi.loaded; },
      getZoom() { return mapApi.zoomValue; },
    },
  };
  const { view } = buildUnclamped({ mapApi });
  view.setZoom(3, false);
  assert.strictEqual(view.zoom(), 3, 'the map is not loaded, so this viewport answers');
  mapApi.loaded = true;
  assert.strictEqual(view.zoom(), 12, 'now the map answers');
  // But the internal zoom level is unchanged, so the transforms still use this viewport's own.
  assert.strictEqual(view.settings().zoom, 3, 'settings still reports the real zoom');
  assert.strictEqual(view.getZoomScale(), 3, 'and so does the detail scale');
}
{
  // With no map at all, `zoom()` is simply this viewport's -- the guard is on the mapApi existing as
  // well as on it being loaded.
  const { view } = buildUnclamped();
  view.setZoom(2.5, false);
  assert.strictEqual(view.zoom(), 2.5);
}

/* ------------------------------------------------------------------------------------------------
 * UNSEPARATED MUTANTS — 99 written, 2 skipped as inapplicable, 95 killed, 2 recorded here.
 *
 * 1. `getUnzoom`: `zoomLevel >= maxItemZoom` instead of `>`.
 *    EQUIVALENT. The two branches meet at the boundary: at `zoomLevel === maxItemZoom` the `>` reading
 *    returns the literal 1, and the `>=` reading returns `maxItemZoom / zoomLevel`, which is also 1. No
 *    input separates them, and the boundary is the only place they could.
 *
 * 2. `fitWorldExtents`: dropping the `{ ...box }` defensive copy.
 *    EQUIVALENT, and the source comment already says why it is there — `fitExtents` does not mutate its
 *    box argument, so copying is harmless rather than load-bearing. It was chosen for the reconstruction
 *    precisely *because* it is harmless either way, which makes it unfalsifiable by construction.
 *
 *    Worth contrasting with `fitToExtentsOf`, where the same copy IS load-bearing — that one mutates the
 *    box via the collapse and hands the original to `fitExtents` as the world box, so aliasing them would
 *    turn "fit height" into "fit to a zero-width box". That mutant is killed.
 *
 * Three mutants survived a first run and were closed rather than recorded, and all three failed for the
 * same reason — a fixture that happened to sit on a degenerate value:
 *
 *  - **`fitExtents`' `targetZoom *= scale`**: every fit fixture used `scaleFactor: 1`, where the
 *    multiply is a no-op. Closed with factors of 2 and 0.5.
 *  - **`commitView` using the current zoom instead of the target**: the two differ by
 *    `(worldX - centreX) * (targetZoom - currentZoom)`, and the defect-3 fixture centred its box at 400
 *    on an 800-wide view — exactly where `worldX === centreX` and the difference vanishes. Closed with an
 *    off-centre box.
 *  - **`zoomToPosition`'s own clamp**: unreachable through `setZoom`, `zoomIn` or `zoomOut`, which all
 *    pre-clamp. Closed by calling the public method directly.
 *
 * The pattern is worth stating: **a fixture built from round numbers tends to sit on the exact values
 * where terms cancel.** Viewport centres, scale factors of 1, and box centres at the canvas centre are
 * all natural choices and all annihilate something.
 * ------------------------------------------------------------------------------------------------ */

console.log('MODULE: all assertions passed');
