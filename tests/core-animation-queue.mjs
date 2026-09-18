/**
 * Persisted suite for `src/animationQueue.js` (5 importers).
 *
 * The module's whole design is one distinction: **unqueued animations run concurrently, queued ones run
 * strictly one after another**. That is what keeps a sequence of view movements a sequence instead of
 * collapsing into simultaneous motion. Almost every assertion here exists to protect some part of it, and
 * the serialisation is checked by watching *which frames* each animation runs on rather than by checking a
 * final state — a broken queue reaches the same end position, just all at once.
 *
 * Four behaviours are subtle enough to be worth stating up front, because each is a plausible "cleanup"
 * away from breaking:
 *
 *  - **The running list is swapped out before iterating.** An animation that pushes another during its own
 *    step does not have it advanced in the same frame, and the array being walked is never mutated.
 *  - **`rebuild` is read before the step runs**, so a step that changes its own `rebuild` does not affect
 *    the frame it is on.
 *  - **`onFrame` fires for every animation that ran, finished or not**, because a final frame still needs
 *    drawing.
 *  - **A promoted queued animation is not advanced on the frame it is promoted.** It starts on the next
 *    one, which is what makes its first-frame flag land where the animation actually begins.
 *
 * And one outright trap, pinned rather than fixed: **retargeting a tween discards the new `duration` and
 * `onDone`**, because the running animation closed over the first call's. See the tween section.
 *
 * Run: node core-animation-queue.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createAnimation, createAnimationRunner, createTween } from '../src/core/animationQueue.js';

/**
 * An animation that records each step and stops after `frames` of them.
 *
 * Deliberately does NOT share a log array between instances by closure capture — each is handed the same
 * explicit array, so the recorded order is a genuine interleaving across animations.
 */
const trackedAnimation = (name, frames, rebuild, log) => {
  let count = 0;
  return createAnimation((elapsed, isFirstFrame) => {
    log.push(`${name}@${elapsed}${isFirstFrame ? '!' : ''}`);
    count += 1;
    return count < frames;
  }, rebuild);
};

/** A runner plus the `rebuild` values passed to `onFrame`, per frame. */
const runnerWithLog = () => {
  const rebuilds = [];
  const runner = createAnimationRunner(rebuild => rebuilds.push(rebuild));
  return { runner, rebuilds, drain: () => rebuilds.splice(0, rebuilds.length) };
};

/** A settable numeric accessor, in the read-with-no-args / write-with-one shape `createTween` expects. */
const accessorOver = initial => {
  let value = initial;
  const accessor = next => (next === undefined ? value : (value = next));
  accessor.value = () => value;
  return accessor;
};

// --- createAnimation ------------------------------------------------------------------------------
{
  // `rebuild` is a PROPERTY, not a return value, because the runner reads it even on the frame an
  // animation finishes -- when there is no return value left to consult.
  const animation = createAnimation(() => true, 7);
  assert.strictEqual(animation.rebuild, 7);
  assert.strictEqual(typeof animation.animate, 'function');
}
{
  // THE FIRST-FRAME FLAG is true exactly once, on the first `animate`, and false thereafter. It exists so
  // an animation can capture its starting state on the frame it actually begins -- which for a queued
  // animation can be far from when it was created.
  const flags = [];
  const animation = createAnimation((elapsed, isFirstFrame) => {
    flags.push(isFirstFrame);
    return flags.length < 3;
  }, 1);
  animation.animate(10);
  animation.animate(10);
  animation.animate(10);
  assert.deepStrictEqual(flags, [true, false, false], 'true once, then false');
}
{
  // The elapsed time is passed straight through, and the step's return value is passed straight back.
  const seen = [];
  const animation = createAnimation(elapsed => { seen.push(elapsed); return elapsed < 20; }, 1);
  assert.strictEqual(animation.animate(5), true);
  assert.strictEqual(animation.animate(25), false);
  assert.deepStrictEqual(seen, [5, 25]);
  // The flag advances even when the step says stop, so a re-run after "finishing" is not a first frame.
  const flags = [];
  const once = createAnimation((elapsed, isFirstFrame) => { flags.push(isFirstFrame); return false; }, 1);
  once.animate(1);
  once.animate(1);
  assert.deepStrictEqual(flags, [true, false]);
}

// --- the runner: unqueued animations are concurrent -----------------------------------------------
{
  // Two unqueued animations both advance on every frame, in push order.
  const log = [];
  const { runner, drain } = runnerWithLog();
  runner.push(trackedAnimation('a', 2, 1, log), false);
  runner.push(trackedAnimation('b', 2, 2, log), false);

  assert.strictEqual(runner.animate(16), true);
  assert.deepStrictEqual(log.splice(0), ['a@16!', 'b@16!'], 'both ran, both on their first frame');
  assert.deepStrictEqual(drain(), [1, 2], 'onFrame once per animation, with its own rebuild');

  assert.strictEqual(runner.animate(16), true);
  assert.deepStrictEqual(log.splice(0), ['a@16', 'b@16'], 'both again, no longer first');
  assert.deepStrictEqual(drain(), [1, 2], 'and onFrame fires on the finishing frame too');

  assert.strictEqual(runner.animate(16), false, 'nothing left');
  assert.deepStrictEqual(log.splice(0), []);
  assert.deepStrictEqual(drain(), [], 'no onFrame when nothing ran');
}
{
  // A FRAME WHERE EVERYTHING FINISHES STILL REPORTS `true`. `didAnimate` is set from the list being
  // non-empty at entry, not from anything surviving -- because that frame did do work and needs drawing.
  const { runner } = runnerWithLog();
  runner.push(trackedAnimation('once', 1, 1, []), false);
  assert.strictEqual(runner.animate(1), true, 'the frame it finishes on');
  assert.strictEqual(runner.animate(1), false, 'and false only afterwards');
}
{
  // An animation that finishes is dropped while its siblings continue.
  const log = [];
  const { runner } = runnerWithLog();
  runner.push(trackedAnimation('short', 1, 1, log), false);
  runner.push(trackedAnimation('long', 3, 1, log), false);
  runner.animate(1);
  assert.deepStrictEqual(log.splice(0), ['short@1!', 'long@1!']);
  runner.animate(1);
  assert.deepStrictEqual(log.splice(0), ['long@1'], 'only the survivor');
}

// --- the runner: queued animations serialise ------------------------------------------------------
{
  // THE CENTRAL PROPERTY. Two queued animations and one unqueued. The unqueued one runs every frame; the
  // queued ones run strictly one after another, and the first queued one does not even start until the
  // frame after it was pushed.
  //
  // Watching WHICH FRAMES each runs on is the point -- a runner that lost the queueing would reach the
  // same end state, just with q1 and q2 overlapping.
  const log = [];
  const { runner, drain } = runnerWithLog();
  runner.push(trackedAnimation('q1', 2, 10, log), true);
  runner.push(trackedAnimation('q2', 2, 20, log), true);
  runner.push(trackedAnimation('u', 5, 30, log), false);

  const frames = [];
  for (let frame = 0; frame < 6; frame++) {
    const still = runner.animate(1);
    frames.push({ still, ran: log.splice(0), rebuilds: drain() });
  }

  // Frame 1: only the unqueued animation runs. q1 is promoted at the END of this frame, so it has not run.
  assert.deepStrictEqual(frames[0].ran, ['u@1!'], 'a queued animation does not run on the frame it is added');
  assert.deepStrictEqual(frames[0].rebuilds, [30]);
  // Frames 2 and 3: q1 runs alongside the unqueued one. q2 is still waiting.
  assert.deepStrictEqual(frames[1].ran, ['u@1', 'q1@1!'], 'q1 starts, and its first frame is here');
  assert.deepStrictEqual(frames[2].ran, ['u@1', 'q1@1'], 'q1 finishes');
  // Frames 4 and 5: q2 has taken over. It never overlapped q1.
  assert.deepStrictEqual(frames[3].ran, ['u@1', 'q2@1!'], 'q2 starts only after q1 is done');
  assert.deepStrictEqual(frames[4].ran, ['u@1', 'q2@1'], 'and finishes');
  assert.deepStrictEqual(frames[4].rebuilds, [30, 20]);
  // Frame 6: everything is done.
  assert.deepStrictEqual(frames[5].ran, []);
  assert.deepStrictEqual(frames.map(frame => frame.still), [true, true, true, true, true, false]);
  // Stated as the invariant: q1 and q2 share no frame.
  const q1Frames = frames.map((frame, at) => (frame.ran.some(e => e.startsWith('q1')) ? at : -1));
  const q2Frames = frames.map((frame, at) => (frame.ran.some(e => e.startsWith('q2')) ? at : -1));
  assert.deepStrictEqual(q1Frames.filter(at => at >= 0), [1, 2]);
  assert.deepStrictEqual(q2Frames.filter(at => at >= 0), [3, 4]);
}
{
  // ONE PROMOTION PER FRAME, so three queued animations take at least three frames to even start. The
  // promotion is a single `shift`, not a drain of the waiting list.
  const log = [];
  const { runner } = runnerWithLog();
  ['q1', 'q2', 'q3'].forEach(name => runner.push(trackedAnimation(name, 1, 1, log), true));
  const started = [];
  for (let frame = 0; frame < 5; frame++) {
    runner.animate(1);
    started.push(log.splice(0));
  }
  assert.deepStrictEqual(started, [[], ['q1@1!'], ['q2@1!'], ['q3@1!'], []],
    'one starts per frame, in FIFO order');
}
{
  // A promotion alone makes the frame count as animating, even though nothing was advanced -- otherwise
  // the caller would stop the frame loop and the queue would stall forever.
  const { runner } = runnerWithLog();
  runner.push(trackedAnimation('q', 1, 1, []), true);
  assert.strictEqual(runner.animate(1), true, 'the promotion frame counts as animating');
}
{
  // A LONG-LIVED QUEUED ANIMATION HOLDS THE QUEUE for as long as it survives. `queueHeld` is computed from
  // the animations that survived this frame, and the flag is stored on the animation itself so the runner
  // can tell on later frames.
  const log = [];
  const { runner } = runnerWithLog();
  runner.push(trackedAnimation('slow', 4, 1, log), true);
  runner.push(trackedAnimation('next', 1, 1, log), true);
  const ran = [];
  for (let frame = 0; frame < 7; frame++) {
    runner.animate(1);
    ran.push(log.splice(0).join(','));
  }
  assert.deepStrictEqual(ran, ['', 'slow@1!', 'slow@1', 'slow@1', 'slow@1', 'next@1!', ''],
    'next waits out all four of slow frames');
}
{
  // `queueHeld` ACCUMULATES ACROSS THE WHOLE FRAME (`queueHeld || animation.queue`), rather than being set
  // from whichever animation happens to be walked last.
  //
  // That needs a frame where a surviving QUEUED animation is followed by a surviving UNQUEUED one, which
  // takes some arranging: a promoted animation is appended to `running`, so it is normally last. Pushing an
  // unqueued animation AFTER the promotion puts it behind the queued one.
  //
  // Assigning instead of accumulating would then clear the flag, promote q2 while q1 is still running, and
  // the two queued animations would overlap -- the exact failure the queue exists to prevent.
  const log = [];
  const { runner } = runnerWithLog();
  runner.push(trackedAnimation('q1', 6, 1, log), true);
  runner.push(trackedAnimation('q2', 2, 1, log), true);

  runner.animate(1);                                    // promotes q1
  runner.animate(1);                                    // q1 runs
  assert.deepStrictEqual(log.splice(0), ['q1@1!'], 'q1 has started and survives');

  runner.push(trackedAnimation('u', 6, 1, log), false); // lands AFTER q1 in the running list
  runner.animate(1);
  assert.deepStrictEqual(log.splice(0), ['q1@1', 'u@1!'], 'the queued one is walked first, then the unqueued');

  // The decisive frame: q2 must still be waiting.
  runner.animate(1);
  assert.deepStrictEqual(log.splice(0), ['q1@1', 'u@1'],
    'q2 is still held back -- the unqueued animation did not clear the queue flag');
}
{
  // An UNQUEUED animation does NOT hold the queue, however long it runs -- that is the entire difference
  // between the two flags.
  const log = [];
  const { runner } = runnerWithLog();
  runner.push(trackedAnimation('u', 5, 1, log), false);
  runner.push(trackedAnimation('q', 1, 1, log), true);
  runner.animate(1);
  assert.deepStrictEqual(log.splice(0), ['u@1!'], 'frame 1: the unqueued one');
  runner.animate(1);
  assert.deepStrictEqual(log.splice(0), ['u@1', 'q@1!'],
    'frame 2: the queued one starts anyway, since a long unqueued animation does not block it');
}

// --- the runner: swap-before-iterate --------------------------------------------------------------
{
  // AN ANIMATION PUSHING ANOTHER DURING ITS STEP does not have it advanced in the same frame. The running
  // list is swapped out before the walk, so the new arrival lands in the fresh list and waits.
  const order = [];
  const { runner } = runnerWithLog();
  const inner = createAnimation(() => { order.push('inner'); return false; }, 1);
  const outer = createAnimation(() => {
    order.push('outer');
    runner.push(inner, false);
    return false;
  }, 1);
  runner.push(outer, false);

  runner.animate(1);
  assert.deepStrictEqual(order, ['outer'], 'the pushed animation waits for the next frame');
  runner.animate(1);
  assert.deepStrictEqual(order, ['outer', 'inner'], 'and then runs');
}
{
  // A self-repushing animation does not loop forever within a frame -- the same mechanism protects it.
  let steps = 0;
  const { runner } = runnerWithLog();
  const selfPushing = createAnimation(() => {
    steps += 1;
    if (steps < 5) runner.push(selfPushing, false);
    return false;
  }, 1);
  runner.push(selfPushing, false);
  runner.animate(1);
  assert.strictEqual(steps, 1, 'exactly one step per frame');
  runner.animate(1);
  assert.strictEqual(steps, 2);
}

// --- the runner: rebuild and onFrame --------------------------------------------------------------
{
  // `rebuild` IS READ BEFORE THE STEP RUNS, so a step that rewrites its own `rebuild` does not affect the
  // frame it is on. The comment in the source says the read is early so a finished animation still gets
  // its last frame drawn; this pins the other half of that ordering.
  const { runner, drain } = runnerWithLog();
  const animation = createAnimation(() => { animation.rebuild = 999; return false; }, 5);
  runner.push(animation, false);
  runner.animate(1);
  assert.deepStrictEqual(drain(), [5], 'the value from before the step, not 999');
  assert.strictEqual(animation.rebuild, 999, 'though the write did happen');
}
{
  // Each animation's own `rebuild` is reported, not a shared or aggregated one.
  const { runner, drain } = runnerWithLog();
  runner.push(trackedAnimation('a', 1, 11, []), false);
  runner.push(trackedAnimation('b', 1, 22, []), false);
  runner.animate(1);
  assert.deepStrictEqual(drain(), [11, 22]);
}
{
  // A `rebuild` of 0 is still reported, rather than being skipped as falsy.
  const { runner, drain } = runnerWithLog();
  runner.push(trackedAnimation('zero', 1, 0, []), false);
  runner.animate(1);
  assert.deepStrictEqual(drain(), [0]);
}

// --- the runner: push and cancel ------------------------------------------------------------------
{
  // `push` records the queue flag ON THE ANIMATION, which is how the runner knows on later frames whether
  // a survivor is holding the queue.
  const { runner } = runnerWithLog();
  const queued = createAnimation(() => true, 1);
  const unqueued = createAnimation(() => true, 1);
  runner.push(queued, true);
  runner.push(unqueued, false);
  assert.strictEqual(queued.queue, true);
  assert.strictEqual(unqueued.queue, false);
}
{
  // A falsy animation is ignored rather than throwing, and does not make the frame count as animating.
  const { runner } = runnerWithLog();
  runner.push(null, false);
  runner.push(undefined, true);
  runner.push(0, false);
  assert.strictEqual(runner.animate(1), false, 'nothing was actually added');
}
{
  // CANCEL DROPS EVERYTHING, including the waiting list, and notifies exactly once WITH NO ARGUMENT --
  // there is no particular animation whose `rebuild` applies, so the renderer is told to work it out.
  const { runner, rebuilds } = runnerWithLog();
  runner.push(trackedAnimation('u', 9, 7, []), false);
  runner.push(trackedAnimation('q1', 9, 8, []), true);
  runner.push(trackedAnimation('q2', 9, 9, []), true);

  runner.cancel();
  assert.strictEqual(rebuilds.length, 1, 'notified once, not once per animation');
  assert.strictEqual(rebuilds[0], undefined, 'and with no rebuild value');
  assert.strictEqual(runner.animate(1), false, 'running and waiting are both empty');
}
{
  // Cancelling an empty runner still notifies -- the call is unconditional.
  const { runner, rebuilds } = runnerWithLog();
  runner.cancel();
  assert.deepStrictEqual(rebuilds, [undefined]);
}

// --- the runner: the `extra` animator -------------------------------------------------------------
{
  // `extra` is OR'd into the answer, so an unrelated animator can keep the frame loop alive.
  const { runner } = runnerWithLog();
  assert.strictEqual(runner.animate(1), false, 'nothing at all');
  assert.strictEqual(runner.animate(1, { animated: () => false }), false, 'extra says no');
  assert.strictEqual(runner.animate(1, { animated: () => true }), true, 'extra says yes');
}
{
  // It cannot turn a true into a false, since it is an OR and not an AND.
  const { runner } = runnerWithLog();
  runner.push(trackedAnimation('a', 3, 1, []), false);
  assert.strictEqual(runner.animate(1, { animated: () => false }), true,
    'a running animation wins over a quiet extra');
}
{
  // `extra.animated` IS SHORT-CIRCUITED AWAY when animations already ran, because the expression is
  // `didAnimate = didAnimate || extra.animated()`. So it is consulted only when the answer is still false.
  //
  // Counted rather than inferred, since the return value is the same either way. This matters for any
  // `extra` whose `animated()` has a side effect or is expensive: it is called on quiet frames and skipped
  // on busy ones, which is the opposite of what "called once per frame" would suggest.
  let consulted = 0;
  const extra = { animated: () => { consulted += 1; return false; } };

  const busy = runnerWithLog();
  busy.runner.push(trackedAnimation('a', 3, 1, []), false);
  busy.runner.animate(1, extra);
  assert.strictEqual(consulted, 0, 'not asked when an animation already ran');

  const quiet = runnerWithLog();
  quiet.runner.animate(1, extra);
  assert.strictEqual(consulted, 1, 'asked when nothing else did anything');
}

// --- createTween ----------------------------------------------------------------------------------
{
  // A plain tween: the accessor is driven from its current value to the target over the duration, and the
  // completion callback fires once at the end.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  const tweenTo = createTween(runner, accessor);
  const completions = [];

  tweenTo(100, 10, () => completions.push('done'));
  assert.strictEqual(accessor.value(), 0, 'nothing moves until a frame runs');

  runner.animate(5);
  assert.strictEqual(accessor.value(), 50, 'halfway after half the duration');
  assert.deepStrictEqual(completions, [], 'not done yet');

  runner.animate(5);
  assert.strictEqual(accessor.value(), 100, 'exactly the target at the end');
  assert.deepStrictEqual(completions, ['done'], 'and the callback fired once');

  assert.strictEqual(runner.animate(5), false, 'the animation is gone');
  assert.strictEqual(accessor.value(), 100, 'and does not overshoot');
}
{
  // ELAPSED IS CLAMPED to the duration, so a long frame lands exactly on the target rather than past it.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  createTween(runner, accessor)(100, 10, () => {});
  runner.animate(1000);
  assert.strictEqual(accessor.value(), 100, 'no overshoot from an oversized frame');
}
{
  // ALREADY THERE IS A NO-OP: no animation is created, so the frame loop is not woken up.
  const accessor = accessorOver(50);
  const { runner } = runnerWithLog();
  const completions = [];
  createTween(runner, accessor)(50, 10, () => completions.push('done'));
  assert.strictEqual(runner.animate(1), false, 'nothing was pushed');
  assert.deepStrictEqual(completions, [], 'and the callback does NOT fire -- it is not a completion');
}
{
  // ALREADY HEADING THERE IS ALSO A NO-OP, which is the point: a held wheel or button re-requests the same
  // target every frame and must not restart the motion or stack up animations.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  const tweenTo = createTween(runner, accessor);
  tweenTo(100, 10, () => {});
  runner.animate(5);
  assert.strictEqual(accessor.value(), 50);

  // Re-request the same target repeatedly. If this restarted the tween, `elapsed` would reset and the
  // value would crawl; if it stacked, two animations would double the step.
  tweenTo(100, 10, () => {});
  tweenTo(100, 10, () => {});
  tweenTo(100, 10, () => {});
  runner.animate(5);
  assert.strictEqual(accessor.value(), 100, 'the original motion completed on its original schedule');
  assert.strictEqual(runner.animate(1), false, 'and exactly one animation existed');
}
{
  // THE `animation &&` GUARD ON THE HEADING-THERE CHECK matters once a tween has completed. `to` keeps its
  // last value after the animation is nulled, so testing `to === target` alone would refuse to start a NEW
  // tween back to a target that was reached before.
  //
  // Sequence: tween to 100 and let it finish, so `to` is 100 and `animation` is null. Move the value
  // elsewhere externally. Then ask for 100 again -- which must work, because nothing is running.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  const tweenTo = createTween(runner, accessor);
  tweenTo(100, 10, () => {});
  runner.animate(10);
  assert.strictEqual(accessor.value(), 100, 'the first tween finished, leaving `to` at 100');

  accessor(0);                                 // something else moves the value
  tweenTo(100, 10, () => {});                  // ask for the same target again
  runner.animate(5);
  assert.strictEqual(accessor.value(), 50, 'a fresh tween started, despite `to` already being 100');
  runner.animate(5);
  assert.strictEqual(accessor.value(), 100);
}
{
  // RETARGETING MID-FLIGHT starts from wherever the motion had got to, rather than snapping back. This is
  // why the starting value is read when the tween begins and not when it was created.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  const tweenTo = createTween(runner, accessor);
  tweenTo(100, 10, () => {});
  runner.animate(5);
  assert.strictEqual(accessor.value(), 50, 'halfway to the first target');

  tweenTo(150, 10, () => {});
  runner.animate(5);
  // From 50 toward 150 over 10ms; 5ms in, that is 50 + 100 * 0.5 = 100. Not a snap back to 0.
  assert.strictEqual(accessor.value(), 100, 'continued from 50, not restarted from 0');
  runner.animate(5);
  assert.strictEqual(accessor.value(), 150);
}
{
  // THE TRAP: RETARGETING DISCARDS THE NEW `duration` AND `onDone`.
  //
  // The running animation closed over the FIRST call's `duration` and `onDone`, and a retarget deliberately
  // returns early rather than replacing it. So the second call's 1000ms duration and its callback are
  // silently ignored -- the motion finishes on the original 10ms schedule and fires the ORIGINAL callback.
  //
  // Transcribed, not fixed, and flagged in the source. For the intended callers -- a held control
  // retargeting with the same duration each time -- it makes no difference, which is presumably why it
  // survived. Changing it would also require deciding whether `elapsed` should reset, which it already does.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  const tweenTo = createTween(runner, accessor);
  const completions = [];

  tweenTo(100, 10, () => completions.push('first'));
  runner.animate(5);
  tweenTo(200, 1000, () => completions.push('second'));

  // On the original 10ms schedule this needs 10 more ms, not 1000.
  runner.animate(5);
  runner.animate(5);
  assert.strictEqual(accessor.value(), 200, 'finished on the ORIGINAL duration, ignoring 1000ms');
  assert.deepStrictEqual(completions, ['first'],
    'and fired the ORIGINAL callback -- the second never runs at all');
  assert.strictEqual(runner.animate(1), false);
}
{
  // A DURATION OF ZERO jumps straight to the target in one frame rather than dividing by zero.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  const completions = [];
  createTween(runner, accessor)(50, 0, () => completions.push('done'));
  assert.strictEqual(accessor.value(), 0, 'still nothing before a frame');
  runner.animate(16);
  assert.strictEqual(accessor.value(), 50, 'straight to the target');
  assert.deepStrictEqual(completions, ['done']);
  assert.strictEqual(runner.animate(1), false, 'and it is finished');
  // Every value is a real number -- no NaN leaked from a zero divisor.
  assert.ok(Number.isFinite(accessor.value()));
}
{
  // A NEGATIVE DURATION takes the same branch, since the test is `duration <= 0`.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  createTween(runner, accessor)(50, -5, () => {});
  runner.animate(16);
  assert.strictEqual(accessor.value(), 50);
  assert.strictEqual(runner.animate(1), false);
}
{
  // A tween can be reused after completing -- `animation` is nulled on the finishing frame, so the next
  // request creates a fresh one.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  const tweenTo = createTween(runner, accessor);
  const completions = [];
  tweenTo(100, 10, () => completions.push('first'));
  runner.animate(10);
  assert.strictEqual(accessor.value(), 100);

  tweenTo(0, 10, () => completions.push('second'));
  runner.animate(5);
  assert.strictEqual(accessor.value(), 50, 'a new tween, running backwards');
  runner.animate(5);
  assert.strictEqual(accessor.value(), 0);
  assert.deepStrictEqual(completions, ['first', 'second'], 'both callbacks, in order');
}
{
  // Tweens are pushed UNQUEUED, so two tweens over different accessors run concurrently.
  const first = accessorOver(0);
  const second = accessorOver(0);
  const { runner } = runnerWithLog();
  createTween(runner, first)(100, 10, () => {});
  createTween(runner, second)(200, 10, () => {});
  runner.animate(5);
  assert.strictEqual(first.value(), 50, 'both advanced on the same frame');
  assert.strictEqual(second.value(), 100);
}
{
  // A MISSING CALLBACK IS FINE. `callSync` checks callability, so omitting `onDone` -- or passing a
  // non-function -- does not throw on the finishing frame.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  const tweenTo = createTween(runner, accessor);
  tweenTo(10, 5);
  runner.animate(5);
  assert.strictEqual(accessor.value(), 10);
  const other = accessorOver(0);
  createTween(runner, other)(10, 5, 'not a function');
  runner.animate(5);
  assert.strictEqual(other.value(), 10);
}
{
  // The tween reads its start value through the accessor at BEGIN time, so an external change between
  // request and first frame is respected rather than overwritten from a stale snapshot.
  const accessor = accessorOver(0);
  const { runner } = runnerWithLog();
  createTween(runner, accessor)(100, 10, () => {});
  // Something else moves the value before the first frame runs.
  accessor(20);
  runner.animate(5);
  // `from` was captured at request time (0), so the midpoint is 50 rather than 60. Pinned as the actual
  // behaviour: "read when the tween begins" means when the REQUEST is made, not on the first frame.
  assert.strictEqual(accessor.value(), 50, 'from was captured at request time, not on the first frame');
}

console.log('MODULE: all assertions passed');
