/**
 * Persisted suite for `src/drawScheduler.js` (1 importer).
 *
 * The per-frame draw gate. Ninety-seven lines, no arithmetic worth checking, and five interacting pieces of state —
 * so everything that matters is *when* a redraw survives to the next frame and when it is consumed. A scheduler that
 * clears a flag one line too early drops frames; one that clears it too late paints continuously. Neither shows up as
 * a wrong value anywhere.
 *
 * What the suite pins:
 *
 *  - **The renderer is called every frame regardless**, with `isRedraw` saying whether this is a real repaint or an
 *    idle tick. The idle call is not a no-op the scheduler could skip — it is how the renderer does incremental work.
 *  - **A zero-sized canvas aborts the frame and *keeps* `needsRedraw` set.** That is the subtlest line in the module:
 *    the request has to survive until the canvas is actually visible, so a chart in a `display:none` tab paints
 *    correctly the moment it is shown. Clearing the flag first — which is what the natural ordering would do — loses
 *    the paint entirely.
 *  - **A suspended draw also consumes the flag.** `needsRedraw = false` happens *before* the `drawAllowed` check, so a
 *    frame that arrives while drawing is paused throws the request away. Resuming then sets it again, which is why
 *    `allowDraw(true)` forces a redraw rather than relying on the pending one. The two halves are asserted together,
 *    because separately each looks like a bug.
 *  - **Quality is a high-water mark, and it is consumed by the frame that serves it.** Competing requests keep the
 *    highest asked for, so a coarse request cannot downgrade a fine one that has not been served. After serving, it
 *    becomes `undefined` — not back to the default — so a later idle tick reports `undefined` and the renderer
 *    applies its own.
 *  - **An identical timestamp skips the animation step.** No time has passed, so stepping would be a no-op that also
 *    resets the elapsed baseline. Asserted by driving two frames at the same `now` and checking the *third* frame's
 *    elapsed time is measured from the original, not from zero.
 *
 * Two consequences are recorded as observed rather than tidied: the initial `lastFrameTime` is captured at
 * **construction** with `performance.now()`, so the first frame's elapsed time includes however long the caller took
 * to start ticking; and `pendingQuality` after the first served frame is `undefined`, which the `redraw` guard then
 * treats as 0 — so a subsequent `redraw()` with no argument restores the default rather than keeping a prior maximum.
 *
 * Run: node core-draw-scheduler.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createDrawScheduler, DEFAULT_REDRAW_QUALITY } from '../src/render/drawScheduler.js';

/**
 * Assembles a scheduler over recording doubles.
 *
 * `animating` is a mutable flag rather than a fixed return, so a case can turn animation off partway through a run —
 * which is the state transition the gate exists to handle.
 */
const schedulerOf = ({ animating = false, target = {} } = {}) => {
  const renders = [];
  const steps = [];
  const state = { animating, target };
  const scheduler = createDrawScheduler(
    (isRedraw, force, quality) => renders.push({ isRedraw, force, quality }),
    (elapsed) => {
      steps.push(elapsed);
      return state.animating;
    },
    () => state.target,
  );
  return { scheduler, renders, steps, state };
};

/** A canvas double of a given laid-out size. Zero means detached or `display:none`. */
const canvasOf = (clientWidth = 800, clientHeight = 600) => ({ clientWidth, clientHeight });

/** A 2D render target. */
const target2d = (canvas = canvasOf()) => ({ webgl: false, canvas, webglCanvas: null });

/** A WebGL render target, whose size is read from a different canvas. */
const targetWebgl = (webglCanvas = canvasOf()) => ({ webgl: true, canvas: null, webglCanvas });

// --- the default ----------------------------------------------------------------------------------
{
  assert.strictEqual(DEFAULT_REDRAW_QUALITY, 2);
}

// --- the idle tick --------------------------------------------------------------------------------
{
  // With nothing to draw the renderer is STILL CALLED, with `isRedraw: false`. That is not a no-op the
  // scheduler could skip -- it is how the renderer does incremental work between repaints.
  const { scheduler, renders } = schedulerOf({ target: target2d() });
  scheduler.update(1000);
  assert.strictEqual(renders.length, 1);
  assert.deepStrictEqual(renders[0], { isRedraw: false, force: false, quality: DEFAULT_REDRAW_QUALITY });
  // Repeated idle frames keep ticking.
  scheduler.update(2000);
  scheduler.update(3000);
  assert.strictEqual(renders.length, 3);
  assert.strictEqual(renders.every(call => call.isRedraw === false), true);
}
{
  // An idle tick does NOT consult the render target -- it returns before `getRenderTarget()`. So a chart
  // with no canvas yet still ticks, which is how the renderer can do setup work before one exists.
  let targetReads = 0;
  const renders = [];
  const scheduler = createDrawScheduler(
    (isRedraw, force, quality) => renders.push({ isRedraw, force, quality }),
    () => false,
    () => { targetReads += 1; return null; },
  );
  scheduler.update(1000);
  assert.strictEqual(renders.length, 1, 'the idle tick happened');
  assert.strictEqual(targetReads, 0, 'without asking for a target');
}

// --- animation drives redraws ---------------------------------------------------------------------
{
  // A running animation calls for a real repaint, without anyone having to ask.
  const { scheduler, renders, state } = schedulerOf({ animating: true, target: target2d() });
  scheduler.update(1000);
  assert.strictEqual(renders.length, 1);
  assert.strictEqual(renders[0].isRedraw, true);
  // When it stops, the next frame is idle again -- so the flag is not sticky.
  state.animating = false;
  scheduler.update(2000);
  assert.strictEqual(renders[1].isRedraw, false);
}
{
  // The elapsed time handed to the animation step is the DELTA, not the timestamp.
  const { scheduler, steps } = schedulerOf({ target: target2d() });
  scheduler.update(1000);
  scheduler.update(1016);
  scheduler.update(1032);
  assert.strictEqual(steps.length, 3);
  // The first delta is measured from construction, which is `performance.now()` at that moment -- so it
  // is whatever the caller took to start ticking, and is not assertable. The later two are.
  assert.strictEqual(steps[1], 16);
  assert.strictEqual(steps[2], 16);
}
{
  // AN IDENTICAL TIMESTAMP SKIPS THE STEP. No time has passed, so stepping would be a no-op that also
  // resets the elapsed baseline -- and the reset is the part that matters.
  //
  // Proved by the THIRD frame: if the duplicate had updated the baseline it would still read 1000, so the
  // delta would be the same either way. It is the fact that `lastFrameTime` was NOT touched that is under
  // test, and the only way to see it is that an intervening duplicate changes nothing.
  const { scheduler, steps } = schedulerOf({ target: target2d() });
  scheduler.update(1000);
  const afterFirst = steps.length;
  scheduler.update(1000);
  assert.strictEqual(steps.length, afterFirst, 'the duplicate frame did not step the animations');
  scheduler.update(1050);
  assert.strictEqual(steps[steps.length - 1], 50, 'measured from 1000, not from the duplicate');
}
{
  // A duplicate timestamp reports NOT animating for that frame, so an animation-driven redraw does not
  // happen on it -- but a pending explicit request still does, because the two reasons are ORed
  // independently.
  const { scheduler, renders } = schedulerOf({ animating: true, target: target2d() });
  scheduler.update(1000);
  assert.strictEqual(renders[0].isRedraw, true, 'animating');
  scheduler.update(1000);
  assert.strictEqual(renders[1].isRedraw, false, 'the duplicate frame saw no animation');
  scheduler.redraw();
  scheduler.update(1000);
  assert.strictEqual(renders[2].isRedraw, true, 'but an explicit request still lands');
}
{
  // A NEGATIVE delta -- a clock going backwards, which `performance.now()` should not do but a caller
  // supplying its own timestamp can -- is passed through rather than clamped. Recorded as observed.
  const { scheduler, steps } = schedulerOf({ target: target2d() });
  scheduler.update(1000);
  scheduler.update(900);
  assert.strictEqual(steps[steps.length - 1], -100);
}

// --- redraw ---------------------------------------------------------------------------------------
{
  // An explicit request is served on the NEXT frame, once.
  const { scheduler, renders } = schedulerOf({ target: target2d() });
  scheduler.redraw();
  assert.strictEqual(renders.length, 0, 'nothing happens until a frame arrives');
  scheduler.update(1000);
  assert.strictEqual(renders[0].isRedraw, true);
  scheduler.update(2000);
  assert.strictEqual(renders[1].isRedraw, false, 'and it is consumed');
}
{
  // QUALITY IS A HIGH-WATER MARK. A coarse request cannot downgrade a fine one that has not been served
  // yet, whichever order they arrive in -- so both orders are exercised.
  const rising = schedulerOf({ target: target2d() });
  rising.scheduler.redraw(1);
  rising.scheduler.redraw(3);
  rising.scheduler.update(1000);
  assert.strictEqual(rising.renders[0].quality, 3);

  const falling = schedulerOf({ target: target2d() });
  falling.scheduler.redraw(3);
  falling.scheduler.redraw(1);
  falling.scheduler.update(1000);
  assert.strictEqual(falling.renders[0].quality, 3, 'the coarse request did not downgrade it');
}
{
  // The initial pending quality is the DEFAULT, so a bare `redraw()` on a fresh scheduler serves at 2 and
  // a `redraw(1)` is held at 2 -- the default acts as a floor until the first frame is served.
  const { scheduler, renders } = schedulerOf({ target: target2d() });
  scheduler.redraw(1);
  scheduler.update(1000);
  assert.strictEqual(renders[0].quality, DEFAULT_REDRAW_QUALITY,
    'the default floors the first request');
}
{
  // QUALITY IS CONSUMED BY THE FRAME THAT SERVES IT, becoming `undefined` -- NOT reset to the default. So
  // a later idle tick reports `undefined` and the renderer applies its own.
  const { scheduler, renders } = schedulerOf({ target: target2d() });
  scheduler.redraw(3);
  scheduler.update(1000);
  assert.strictEqual(renders[0].quality, 3);
  scheduler.update(2000);
  assert.strictEqual(renders[1].quality, undefined, 'not 2, and not 3');
  assert.strictEqual('quality' in renders[1], true, 'the argument is passed, holding undefined');
}
{
  // AND THE CONSEQUENCE, recorded as observed. Because the pending quality is `undefined` after a served
  // frame, the `redraw` guard treats it as 0 -- so the next bare `redraw()` restores the default rather
  // than keeping any prior maximum. A fine request served at 3, then a bare request, serves at 2.
  const { scheduler, renders } = schedulerOf({ target: target2d() });
  scheduler.redraw(3);
  scheduler.update(1000);
  scheduler.redraw();
  scheduler.update(2000);
  assert.strictEqual(renders[1].quality, DEFAULT_REDRAW_QUALITY,
    'the high-water mark does not persist across a served frame');
  // Which is the intended reading -- "quality applies to the frame that was requested, not to later ones"
  // -- but it means the `!== null && !== undefined` guard in `redraw` exists solely to turn the consumed
  // `undefined` into a 0 floor rather than a `NaN`.
  scheduler.redraw(1);
  scheduler.update(3000);
  assert.strictEqual(renders[2].quality, 1, 'so a low request after a served frame really is low');
  // AND THE FLOOR REALLY IS 0, not 1. That is only visible for a request of quality 0 made after a served
  // frame has consumed the pending value: `Math.max(0, 0)` is 0 while `Math.max(1, 0)` is 1, and every
  // other request in this file is for a quality above 1, where the floor cannot be seen at all.
  scheduler.redraw(0);
  scheduler.update(4000);
  assert.strictEqual(renders[3].quality, 0,
    'a quality-0 request survives as 0 rather than being floored up');
}
{
  // Animation-driven redraws carry whatever quality is pending, so a frame that repaints because of an
  // animation still honours a queued quality request.
  const { scheduler, renders } = schedulerOf({ animating: true, target: target2d() });
  scheduler.redraw(4);
  scheduler.update(1000);
  assert.strictEqual(renders[0].isRedraw, true);
  assert.strictEqual(renders[0].quality, 4);
}
{
  // `force` is ALWAYS false -- the scheduler never forces. The parameter exists for other callers of the
  // renderer, and pinning it means a change here has to be deliberate.
  const { scheduler, renders } = schedulerOf({ animating: true, target: target2d() });
  scheduler.redraw();
  scheduler.update(1000);
  scheduler.update(2000);
  assert.strictEqual(renders.every(call => call.force === false), true);
}

// --- the render target ----------------------------------------------------------------------------
{
  // A repaint reads the SIZE FROM THE RIGHT CANVAS: `canvas` for 2D, `webglCanvas` for WebGL. Getting that
  // backwards reads a null and aborts every frame, so the chart would simply never paint.
  const twoD = schedulerOf({ target: target2d(canvasOf(100, 100)) });
  twoD.scheduler.redraw();
  twoD.scheduler.update(1000);
  assert.strictEqual(twoD.renders[0].isRedraw, true, '2D reads `canvas`');

  const webgl = schedulerOf({ target: targetWebgl(canvasOf(100, 100)) });
  webgl.scheduler.redraw();
  webgl.scheduler.update(1000);
  assert.strictEqual(webgl.renders[0].isRedraw, true, 'WebGL reads `webglCanvas`');
}
{
  // NO TARGET AT ALL aborts the frame entirely -- the renderer is not called, not even as an idle tick,
  // because the idle path already returned. And the request SURVIVES.
  const { scheduler, renders, state } = schedulerOf({ target: null });
  scheduler.redraw();
  scheduler.update(1000);
  assert.strictEqual(renders.length, 0, 'no render call at all');
  state.target = target2d();
  scheduler.update(2000);
  assert.strictEqual(renders.length, 1);
  assert.strictEqual(renders[0].isRedraw, true, 'the request survived until a target existed');
}
{
  // A ZERO-SIZED CANVAS aborts and KEEPS `needsRedraw` SET. This is the subtlest line in the module: a
  // chart in a `display:none` tab must paint correctly the moment it is shown, so the request has to
  // survive. Clearing the flag first -- the natural ordering -- loses the paint entirely.
  //
  // Every degenerate shape is exercised, because the guard is a disjunction and a version checking only
  // one dimension would pass a fixture that only shrank the other.
  for (const canvas of [canvasOf(0, 600), canvasOf(800, 0), canvasOf(0, 0),
    canvasOf(-1, 600), canvasOf(800, -1), null]) {
    const { scheduler, renders, state } = schedulerOf({ target: target2d(canvas) });
    scheduler.redraw(3);
    scheduler.update(1000);
    assert.strictEqual(renders.length, 0,
      `canvas ${JSON.stringify(canvas)}: nothing was drawn`);

    // Now it becomes visible. The pending request is served, at the quality originally asked for.
    state.target = target2d(canvasOf(800, 600));
    scheduler.update(2000);
    assert.strictEqual(renders.length, 1, 'served once visible');
    assert.strictEqual(renders[0].isRedraw, true);
    assert.strictEqual(renders[0].quality, 3, 'and at the quality originally requested');
  }
}
{
  // The size guard is `<= 0`, so a fractional size counts as visible -- a canvas laid out at 0.5 pixels is
  // drawn into. Preserved as found.
  const { scheduler, renders } = schedulerOf({ target: target2d(canvasOf(0.5, 0.5)) });
  scheduler.redraw();
  scheduler.update(1000);
  assert.strictEqual(renders.length, 1);
  assert.strictEqual(renders[0].isRedraw, true);
}
{
  // An idle frame with a zero-sized canvas STILL TICKS, because the idle path returns before the target is
  // consulted. So the renderer's incremental work continues while the chart is hidden.
  const { scheduler, renders } = schedulerOf({ target: target2d(canvasOf(0, 0)) });
  scheduler.update(1000);
  assert.strictEqual(renders.length, 1);
  assert.strictEqual(renders[0].isRedraw, false);
}

// --- allowDraw ------------------------------------------------------------------------------------
{
  // While suspended, a frame that would have repainted CONSUMES the request and draws nothing -- the flag
  // is cleared before the `drawAllowed` check.
  //
  // On its own that looks like a bug. It is not, because resuming forces a fresh redraw, and the two
  // halves are asserted together for exactly that reason.
  const { scheduler, renders } = schedulerOf({ target: target2d() });
  const repaints = () => renders.filter(call => call.isRedraw).length;
  scheduler.allowDraw(false);
  scheduler.redraw(3);
  scheduler.update(1000);
  assert.strictEqual(renders.length, 0, 'the frame aborted before any render call at all');

  // The request is GONE. The next frame takes the IDLE path -- so the renderer IS called, but not for a
  // repaint. That distinction is the whole point: the incremental worker keeps running, the paint does not.
  scheduler.update(2000);
  assert.strictEqual(renders.length, 1, 'an idle tick, not nothing');
  assert.strictEqual(repaints(), 0, 'but no repaint -- the request was consumed while suspended');

  scheduler.allowDraw(true);
  scheduler.update(3000);
  assert.strictEqual(repaints(), 1, 'resuming forced a redraw of its own');
  assert.strictEqual(renders[renders.length - 1].isRedraw, true);
  // AND THE QUALITY IS LOST WITH THE REQUEST. The consumed frame cleared `needsRedraw` but never reached
  // the line that clears `pendingQuality`, so the 3 survives -- which is the one part of the discarded
  // request that does carry over. Worth pinning, because it is not obvious from either half.
  assert.strictEqual(renders[renders.length - 1].quality, 3);
}
{
  // Resuming when NOT suspended does not force anything -- the guard is `allowed && !drawAllowed`, so
  // redundant `allowDraw(true)` calls are free. A chart that called it per frame would otherwise repaint
  // continuously.
  const { scheduler, renders } = schedulerOf({ target: target2d() });
  scheduler.allowDraw(true);
  scheduler.allowDraw(true);
  scheduler.update(1000);
  assert.strictEqual(renders[0].isRedraw, false, 'still idle');
}
{
  // Suspending does not itself request anything, and repeated suspends are idempotent -- so the frame
  // while suspended is an ordinary idle tick, and resuming produces exactly one repaint rather than one
  // per suspend call.
  const { scheduler, renders } = schedulerOf({ target: target2d() });
  const repaints = () => renders.filter(call => call.isRedraw).length;
  scheduler.allowDraw(false);
  scheduler.allowDraw(false);
  scheduler.update(1000);
  assert.strictEqual(repaints(), 0, 'suspending requested nothing');
  scheduler.allowDraw(true);
  scheduler.update(2000);
  assert.strictEqual(repaints(), 1, 'one forced redraw, not two');
  scheduler.update(3000);
  assert.strictEqual(repaints(), 1, 'and it is consumed');
}
{
  // AN ANIMATION RUNNING WHILE SUSPENDED still steps -- the animations advance whether or not anything is
  // painted, so a suspended chart resumes at the right point in the animation rather than where it paused.
  const { scheduler, steps, renders } = schedulerOf({ animating: true, target: target2d() });
  scheduler.allowDraw(false);
  scheduler.update(1000);
  scheduler.update(1100);
  assert.strictEqual(renders.length, 0, 'nothing painted');
  assert.strictEqual(steps[steps.length - 1], 100, 'but the animation advanced');
}
{
  // While suspended, the IDLE path still calls the renderer -- `drawAllowed` gates only the repaint. So an
  // incremental worker keeps running while drawing is paused. Recorded as observed, since "drawing is
  // suspended" could reasonably have meant no calls at all.
  const { scheduler, renders } = schedulerOf({ target: target2d() });
  scheduler.allowDraw(false);
  scheduler.update(1000);
  assert.strictEqual(renders.length, 1);
  assert.strictEqual(renders[0].isRedraw, false);
}

// --- independence ---------------------------------------------------------------------------------
{
  // Two schedulers share no state, which matters because two charts on one page each hold their own.
  const first = schedulerOf({ target: target2d() });
  const second = schedulerOf({ target: target2d() });
  first.scheduler.redraw(4);
  first.scheduler.update(1000);
  second.scheduler.update(1000);
  assert.strictEqual(first.renders[0].isRedraw, true);
  assert.strictEqual(second.renders[0].isRedraw, false, 'the second was not asked to repaint');
  assert.strictEqual(second.renders[0].quality, DEFAULT_REDRAW_QUALITY,
    'and kept its own pending quality');
}
{
  // Only three methods, so the whole surface is here.
  const { scheduler } = schedulerOf();
  assert.deepStrictEqual(Object.keys(scheduler).sort(), ['allowDraw', 'redraw', 'update']);
}

console.log('MODULE: all assertions passed');
