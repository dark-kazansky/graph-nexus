/**
 * The "please wait" overlay: a dimmed backdrop and a ring of eight pulsing dots.
 *
 * Extracted from the chart controller (`lv`, artifact lines 14944-15360) on the same test used for
 * `chartFadeAnimations.js` — it writes only its own two variables, `Gt` (whether the chart is
 * waiting) and `zt` (which dot is currently brightest). Everything else it needs is read-only.
 *
 * Artifact provenance:
 *
 *   `R`  -> `setWaiting`        `Gt` -> `isWaiting`
 *   `Vt` -> `createSpinnerAnimation`   `zt` -> `brightestDot`
 *   `Wt` -> `generateOverlay`
 *
 * ---------------------------------------------------------------------------------------------
 * TWO DEAD FUNCTIONS AND TWO DAMAGED STATEMENTS, PAIRED
 *
 * `Vt` and `Wt` are both declared in `lv` and **never called anywhere in it**. A spinner that is
 * never animated and never drawn is not a feature anyone wrote, so both call sites were lost — and
 * `lv` contains exactly two damaged statements that could have held them. The pairing is forced by
 * what each function produces:
 *
 *   line 14947, in `R`   `t && 45 * mt.indexOf(undefined === t)`
 *     Corruption signature 9 in its value form, which GAPS establishes means the lost callee was
 *     `pushAnimation`. `Vt()` produces an animation, and it is the only dead animation-producing
 *     binding in scope. So this was `if (waiting) pushAnimation(createSpinnerAnimation())`.
 *
 *     Corroborated from the other side: the spinner's own tick function returns `isWaiting`, which
 *     is how it stops. A tick written to stop when waiting ends can only have been started when
 *     waiting began — i.e. here, guarded by `t &&`, which is exactly the fragment that survived.
 *
 *   line 15381, in `jt` (generate)  `!("number" != typeof t || !ht(t)) || (null === t || …)`
 *     Corruption signature 8, a discarded type-guard fragment, sitting at the end of the
 *     extras-generation block after the dragger and overlay generators. `Wt()` generates layer
 *     primitives onto `LAYER.WAIT`, which is generation rather than immediate drawing, so this is
 *     where it belongs. **Less certain than the `Vt` case** — see the caveat in GAPS section 5.
 *
 * The reconstruction of the `Vt` call is recorded as sound; `generateOverlay` is exported so the
 * controller can call it, but the exact statement it replaced in `jt` is flagged rather than
 * asserted.
 * ---------------------------------------------------------------------------------------------
 */

import { createAnimation } from '../core/animationQueue.js';
import { NAMED_COLORS } from '../core/color.js';
import { LAYER } from '../render/layerStack.js';

/** One full revolution of the spinner, in milliseconds. */
const SPIN_PERIOD_MS = 1200;

/** Dots in the ring. Eight, so each sits at a multiple of 45 degrees. */
const DOT_COUNT = 8;

/** Distance from the ring's centre to each dot, in unscaled units. */
const RING_RADIUS = 30;

/** Radius of an individual dot, in unscaled units. */
const DOT_RADIUS = 10;

/** The backdrop: white at half opacity, so the chart stays legible but clearly inactive. */
const BACKDROP_COLOUR = 'rgba(255, 255, 255, 0.5)';

/** The dots' grey. Only the alpha varies between them. */
const DOT_RGB = '145, 146, 149';

/**
 * The dimmest a dot gets, and how much brighter the brightest is.
 *
 * Alpha runs from `DOT_MIN_ALPHA` to `DOT_MIN_ALPHA + DOT_ALPHA_RANGE` — 0.2 to 1.0. The floor is
 * deliberately above zero: every dot stays visible, so the ring reads as a rotating highlight
 * rather than dots appearing and vanishing.
 */
const DOT_MIN_ALPHA = 0.2;
const DOT_ALPHA_RANGE = 0.8;

/**
 * Which dot is brightest before the animation has run a frame.
 *
 * The artifact initialises this to `3` rather than `0`. Preserved as-is: it only decides the ring's
 * starting orientation, and the first animation frame overwrites it.
 */
const INITIAL_BRIGHTEST_DOT = 3;

/**
 * Builds the wait-overlay subsystem.
 *
 * @param {object} collaborators
 * @param {object} collaborators.viewport      (`p`) supplies `scale`, `width` and `height`
 * @param {object} collaborators.layers        (`E`) the layer renderer
 * @param {Function} collaborators.pushAnimation  (`yt`) enqueues an animation
 * @returns {object} the subsystem's operations
 */
export function createWaitSpinner({ viewport, layers, pushAnimation }) {
  /** Whether the chart is currently showing the wait overlay. */
  let isWaiting = false;

  /**
   * Which dot in the ring is currently brightest.
   *
   * Note this can be `DOT_COUNT` as well as `0..DOT_COUNT-1`, because of how the animation rounds.
   * Harmless: every read goes through `% DOT_COUNT`.
   */
  let brightestDot = INITIAL_BRIGHTEST_DOT;

  /**
   * Advances the highlight around the ring, and stops when waiting ends.
   *
   * The tick returns `isWaiting`, which is the whole of its lifetime management: the animation
   * runner drops any animation whose tick returns falsy, so turning waiting off is sufficient to
   * retire the spinner. Nothing has to cancel it.
   *
   * The highlight travels **backwards** — the `1 -` in the phase calculation reverses it — so the
   * ring appears to rotate one way rather than the dots lighting in index order.
   *
   * @returns {object} an animation, ready to be pushed
   */
  function createSpinnerAnimation() {
    let elapsed = 0;

    return createAnimation(frameMs => {
      elapsed += frameMs;
      const phase = (elapsed % SPIN_PERIOD_MS) / SPIN_PERIOD_MS;
      brightestDot = Math.floor(DOT_COUNT * (1 - phase));
      return isWaiting;
    });
  }

  /**
   * Turns the wait overlay on or off.
   *
   * Called with `undefined` it reports the current state without changing it, which is how the
   * controller queries whether the chart is busy.
   *
   * @param {boolean|undefined} waiting
   * @returns {boolean} the state after the call
   */
  function setWaiting(waiting) {
    // The `waiting !== isWaiting` guard is what keeps the spinner single: without it, two
    // consecutive `setWaiting(true)` calls would push two animations advancing the same variable.
    if (waiting !== undefined && waiting !== isWaiting) {
      isWaiting = waiting;

      // RECONSTRUCTION. The artifact reads `t && 45 * mt.indexOf(undefined === t)` — corruption
      // signature 9, whose value form means the lost callee was `pushAnimation`. See the header:
      // `createSpinnerAnimation` is dead in the artifact, and its tick is written to stop when
      // `isWaiting` goes false, so it can only have been started here.
      //
      // Nothing starts on the way *out* of waiting, hence the guard: the running spinner retires
      // itself on its next tick.
      if (waiting) pushAnimation(createSpinnerAnimation());
    }
    return isWaiting;
  }

  /**
   * Emits the backdrop and the ring of dots onto the wait layer.
   *
   * A no-op unless the chart is waiting and a viewport exists, so the controller can call it
   * unconditionally from its generate pass.
   *
   * Note the mixed use of scaled and unscaled values in the backdrop rectangle: its extent is
   * given in unscaled viewport units while the ring's geometry is scaled. Preserved from the
   * artifact — see GAPS section 5, as it looks like an inconsistency but the two arguments are
   * consumed differently by the renderer.
   */
  function generateOverlay() {
    if (!isWaiting || !viewport) return;

    layers.setLayer(LAYER.WAIT);

    const centreX = viewport.scale(viewport.width() / 2);
    const centreY = viewport.scale(viewport.height() / 2);
    const ringRadius = viewport.scale(RING_RADIUS);

    layers.rect(
      0, 0, viewport.width(), viewport.height(),
      undefined, 0, BACKDROP_COLOUR, true, null, -1, undefined,
    );

    for (let dot = 0; dot < DOT_COUNT; dot += 1) {
      const angle = dot * (Math.PI / (DOT_COUNT / 2));
      const x = centreX + ringRadius * Math.cos(angle);
      const y = centreY + ringRadius * Math.sin(angle);

      // Offsetting by `brightestDot` is what makes the highlight move: the dot at that offset gets
      // the top of the alpha range, and brightness falls off around the ring from there.
      const alpha = DOT_MIN_ALPHA
        + ((dot + brightestDot) % DOT_COUNT) / DOT_COUNT * DOT_ALPHA_RANGE;

      layers.circle(
        x, y, viewport.scale(DOT_RADIUS),
        NAMED_COLORS.white, -1, `rgba(${DOT_RGB}, ${alpha})`,
        true, null, -1, undefined, false,
      );
    }
  }

  return {
    setWaiting,
    isWaiting: () => isWaiting,
    createSpinnerAnimation,
    generateOverlay,
  };
}
