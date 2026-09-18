/**
 * The animation runner: a set of animations advanced once per frame, some concurrent and some serialised.
 *
 * The distinction is the whole design. An animation pushed as **unqueued** runs immediately and alongside every other
 * unqueued one — panning while a node fades in, say. An animation pushed as **queued** waits until no queued
 * animation is running, so those run strictly one after another. That is how a sequence of view movements stays a
 * sequence instead of collapsing into simultaneous motion.
 *
 * Refactored from the minified bundle:
 *   Px -> createAnimation   Fx -> createAnimationRunner   Gx -> createTween
 */

import { callSync } from '../chart/coreUtils.js';

/**
 * Wraps a step function as an animation.
 *
 * The step receives the elapsed time and a **first-frame flag**, which is how an animation can capture its starting
 * state on the frame it actually begins rather than when it was created — those can be far apart for a queued
 * animation.
 *
 * `rebuild` is passed through to the runner's frame callback, telling the renderer how much work this animation
 * needs. It is a property rather than a return value because the runner reads it even on the frame an animation
 * finishes.
 *
 * @param {(elapsed: number, isFirstFrame: boolean) => boolean} step returns whether to continue
 * @param {number} rebuild how much the renderer must redo
 */
export function createAnimation(step, rebuild) {
  let isFirstFrame = true;

  return {
    rebuild,
    animate(elapsed) {
      const carryOn = step(elapsed, isFirstFrame);
      isFirstFrame = false;
      return carryOn;
    },
  };
}

/**
 * Creates the runner that advances animations each frame.
 *
 * @param {(rebuild?: number) => void} onFrame called once per running animation per frame, and once on cancel
 */
export function createAnimationRunner(onFrame) {
  /** Animations advanced this frame. */
  let running = [];

  /** Animations waiting for the queue to clear. */
  let waiting = [];

  return {
    /**
     * Adds an animation.
     *
     * The `queue` flag is recorded **on the animation itself**, because the runner has to know when it comes back
     * round whether a surviving animation is holding the queue.
     */
    push(animation, queue) {
      if (!animation) return;
      animation.queue = queue;
      if (queue) waiting.push(animation);
      else running.push(animation);
    },

    /** Drops everything, including anything waiting, and notifies once. */
    cancel() {
      running = [];
      waiting = [];
      onFrame();
    },

    /**
     * Advances every running animation by `elapsed`, then promotes a waiting one if the queue is clear.
     *
     * The running list is **swapped out before iterating**, so an animation that pushes another during its own step
     * does not have it advanced in the same frame — and does not mutate the array being walked.
     *
     * `onFrame` is called for each animation that ran, finished or not, since a final frame still needs rendering.
     *
     * @param {number} elapsed
     * @param {{animated: () => boolean}} [extra] another animator to include in the "still animating" answer
     * @returns {boolean} whether anything is still animating
     */
    animate(elapsed, extra) {
      let didAnimate = false;

      /** Whether a queued animation survived this frame, and so still holds the queue. */
      let queueHeld = false;

      if (running.length > 0) {
        const thisFrame = running;
        running = [];

        for (let at = 0; at < thisFrame.length; at++) {
          const animation = thisFrame[at];
          const rebuild = animation.rebuild;

          if (animation.animate(elapsed)) {
            queueHeld = queueHeld || animation.queue;
            running.push(animation);
          }

          // Read before the call: a finished animation still needs its last frame drawn.
          onFrame(rebuild);
        }

        didAnimate = true;
      }

      // Only one queued animation runs at a time, so promote the next once the queue is free.
      if (!queueHeld && waiting.length > 0) {
        running.push(waiting.shift());
        didAnimate = true;
      }

      if (extra) didAnimate = didAnimate || extra.animated();

      return didAnimate;
    },
  };
}

/**
 * Creates a tween over a single accessor.
 *
 * The returned function takes a target, a duration and a completion callback. Calling it while a tween to the *same*
 * target is already running is a no-op, so repeated requests — a wheel held down, a button held — do not restart the
 * motion or stack up.
 *
 * **The starting value is read when the tween begins, not when it is created**, so a tween interrupting another
 * starts from wherever the first had got to rather than snapping back.
 *
 * A duration of zero or less jumps straight to the target rather than dividing by zero.
 *
 * @param {{push: Function}} runner
 * @param {(value?: number) => number} accessor called with no argument to read, with one to write
 */
export function createTween(runner, accessor) {
  let from;
  let to;
  let elapsed;
  let animation = null;

  return (target, duration, onDone) => {
    const current = accessor();

    // Already there, or already heading there.
    if (current === target || (animation && to === target)) return;

    from = current;
    to = target;
    elapsed = 0;

    // An existing animation picks up the new target from the closure, so only create one when there is none.
    //
    // CONSEQUENCE WORTH KNOWING (pinned in `core-animation-queue.mjs`): retargeting reuses the RUNNING
    // animation, and that animation closed over the FIRST call's `duration` and `onDone`. So a retarget
    // silently discards both of its own -- the motion finishes on the original schedule and fires the
    // original callback, and the second `onDone` never runs at all.
    //
    // Transcribed rather than fixed. For the intended callers -- a held wheel or button retargeting with
    // the same duration every time -- it makes no difference, and that is presumably why it survived.
    // Reassigning `duration` and `onDone` here would be a behaviour change on no evidence, and would also
    // need a decision about whether `elapsed` should reset (it already does).
    if (animation) return;

    animation = createAnimation((step) => {
      elapsed = Math.min(duration, elapsed + step);

      accessor(duration <= 0 ? to : from + (to - from) * (elapsed / duration));

      const carryOn = elapsed < duration;
      if (!carryOn) {
        animation = null;
        callSync(onDone);
      }
      return carryOn;
    });

    runner.push(animation, false);
  };
}
