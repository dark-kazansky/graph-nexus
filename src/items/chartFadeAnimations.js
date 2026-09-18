/**
 * Animated show, hide and halo pulses.
 *
 * This is a subsystem of the chart controller (`lv`, artifact lines 14930-15559) rather than a
 * standalone function in the original. It is extracted here because it is the one part of that
 * closure with a self-contained job and a small dependency surface: it owns the **ghost alpha**,
 * and everything else it needs can be passed in. The rest of the controller reads the alpha but
 * never writes it, so lifting it out does not split shared mutable state — see the note on
 * `getGhostAlpha` below.
 *
 * "Ghosting" is how items leave and enter the chart. Rather than removing a node outright, the
 * model marks it ghosted and keeps drawing it at a reducing alpha; when the fade completes the
 * item is hidden for real. Showing runs the same machinery with the ramp reversed. Both paths
 * end by *resurrecting* the ghosts, because ghosting is a rendering state that has to be cleared
 * whichever direction the fade ran.
 *
 * Artifact provenance, for anyone diffing against `test.js`:
 *
 *   `Lt` -> `fadeGhostedItems`     `Tt` -> `animatedHide`      `Rt` -> `animatedShow`
 *   `st` -> `pulseHalo`            `rt` -> `runHaloPulses`     `kt` -> `ghostAlpha`
 *
 * Three statements in this region were damaged by corruption signature 9 (`45 * mt.indexOf(X)`)
 * and are restored as `pushAnimation(X)`; see `RECONSTRUCTION` notes at each site. Two easing
 * functions were lost entirely and are reconstructed from how their results are consumed, which
 * is the least certain code in this file and is flagged as such.
 */

import { toArray, callSync } from '../chart/coreUtils.js';
import { createAnimation } from '../core/animationQueue.js';
import { toHsla, hslaToRgbaString } from '../core/color.js';

/**
 * The alpha a ghosted item sits at when no fade is running.
 *
 * Not zero and not one: a ghost is a *partially* faded item, and this is the resting value the
 * artifact restores after every fade (`kt = 0.5`). It matters that the reset happens at all —
 * without it a completed hide would leave the alpha at 0 and the next show would start from an
 * invisible state it never asked for.
 */
const RESTING_GHOST_ALPHA = 0.5;

/**
 * When links have to be bent out of the way, the fade is shortened to two thirds of its
 * requested duration so the bend and the fade together still finish on time.
 *
 * The artifact writes this as the literal `0.6666666666666666`, which is what you get from
 * `2/3` in double precision. Written as a fraction here; the value is bit-identical.
 */
const BEND_DURATION_SHARE = 2 / 3;

/** An item can carry at most five concurrent halos, in slots `_ha0` .. `_ha4`. */
const MAX_HALO_SLOTS = 5;

/** Base radius the inner halo is measured back from, for nodes without explicit dimensions. */
const HALO_INNER_RADIUS_BASE = 28;

/** Fallback outer radius for a node whose own width and height are unusable. */
const HALO_DEFAULT_OUTER_RADIUS = 80;

/** Nearly-transparent, but not fully: the halo's outer edge keeps a trace of the hue. */
const HALO_EDGE_ALPHA = 0.001;

/**
 * LOST DECLARATIONS, RECONSTRUCTED. The two fade easings.
 *
 * The artifact calls `Lt(items, Ct, …)` to fade out and `Lt(items, St, …)` to fade in, but
 * neither `Ct` nor `St` is declared anywhere in `lv`. `Ct` has no declaration at any scope, and
 * `St` resolves to the module-level `St` — `deepEqual` — which takes two arguments and returns a
 * boolean, so it cannot be what is meant by `ghostAlpha = St(progress)`. This is the masked-
 * binding corruption of GAPS section 3: the real local was lost, and an unrelated outer binding
 * of the same name silently took its place.
 *
 * Reconstructed from consumption, which pins the endpoints exactly:
 *
 *   - `fadeGhostedItems` assigns `ghostAlpha = easing(progress)` with `progress` running 0 -> 1.
 *   - `animatedHide` presets the alpha to 1 and hides the items when the fade ends, so its
 *     easing must run 1 -> 0.
 *   - `animatedShow` presets it to 0 and leaves the items visible, so its easing must run 0 -> 1.
 *
 * So the endpoints are certain and only the curve between them is a guess. Linear is the
 * minimal assumption, and it is supported by the surrounding code: every `animateProperties`
 * call in this same subsystem passes `easing: 'linear'` explicitly, including the link-bend
 * animations that run *concurrently with these fades*. A non-linear ghost fade would visibly
 * disagree with the linear bend beside it.
 *
 * If the original used an ease-in-out here, the difference is a slightly different feel to
 * show/hide transitions and nothing else — no behaviour or timing depends on the curve shape.
 */
const FADE_OUT = progress => 1 - progress;
const FADE_IN = progress => progress;

/**
 * Builds the animated show/hide/halo subsystem.
 *
 * @param {object} collaborators
 * @param {object} collaborators.model                       the chart model (`y`)
 * @param {object} collaborators.api                         the public chart API (`Be`), used
 *   for `setProperties` and `animateProperties`
 * @param {Function} collaborators.pushAnimation             enqueues an animation (`yt`)
 * @param {Function} collaborators.runPostModelChangeProcesses  (`v`) reconciles derived model
 *   state after items change
 * @returns {object} the subsystem's operations
 */
export function createFadeAnimations({
  model,
  api,
  pushAnimation,
  runPostModelChangeProcesses,
}) {
  /**
   * The alpha every ghosted item is currently drawn at.
   *
   * Deliberately a single shared value rather than per-item: the artifact fades all items in one
   * operation together, so one number driven by one animation is sufficient. The renderer reads
   * it through `getGhostAlpha` on each frame.
   */
  let ghostAlpha = RESTING_GHOST_ALPHA;

  /**
   * The current ghost alpha, for the renderer.
   *
   * This accessor is the reason the subsystem can be extracted from the controller closure at
   * all. In the artifact `kt` is a closure variable that the draw calls read directly; here the
   * controller holds this function and passes the value on. Read-only by design — every write
   * happens inside a fade in this file.
   */
  const getGhostAlpha = () => ghostAlpha;

  /**
   * Drives the ghost alpha from one end of an easing to the other, then resurrects the items.
   *
   * Returns the animation rather than scheduling it, because the callers need to sequence it
   * against a link-bend animation first. The `2` passed to `createAnimation` is the buffer
   * rebuild level: a ghost fade changes alpha only, but alpha lives in the vertex buffers, so
   * they have to be rebuilt each frame.
   *
   * @param {string[]} itemIds items being faded
   * @param {(progress: number) => number} easing maps progress 0..1 to an alpha
   * @param {number} duration milliseconds
   * @param {Function} onDone called once the fade has finished
   * @returns {object} an animation, ready to be pushed
   */
  function fadeGhostedItems(itemIds, easing, duration, onDone) {
    let remaining = duration;

    return createAnimation(elapsed => {
      remaining -= elapsed;

      // Clamped because the last frame usually overshoots: `remaining` goes negative and the
      // raw ratio would push the alpha past the end of the easing.
      const progress = Math.max(0, Math.min(1, (duration - remaining) / duration));
      ghostAlpha = easing(progress);

      const stillRunning = remaining > 0;
      if (!stillRunning) {
        // Resurrect on *both* paths. Ghosting is a rendering state, not a visibility state, so
        // it has to be cleared whichever direction the fade ran — the caller has already
        // applied the real visibility change by this point.
        model.resurrect(itemIds);
        ghostAlpha = RESTING_GHOST_ALPHA;
        callSync(onDone);
      }
      return stillRunning;
    }, 2);
  }

  /**
   * Fades items out, then hides them.
   *
   * Items that belong to an aggregate are held back and hidden without a fade. They are drawn as
   * part of their parent aggregate rather than in their own right, so fading them individually
   * would animate an alpha nothing is reading.
   *
   * @param {string[]} itemIds
   * @param {{time: number}} options
   * @param {Function} onDone
   */
  function animatedHide(itemIds, options, onDone) {
    let aggregateChildren = [];

    const finish = () => {
      model.hide(aggregateChildren);
      runPostModelChangeProcesses();
      onDone();
    };

    let duration = options.time;

    if (itemIds.length === 0) {
      callSync(finish);
      return;
    }

    const belongsToAggregate = id => {
      const info = model.getAggregateInfo(id);
      return Boolean(info && info.parentAggregate);
    };
    aggregateChildren = itemIds.filter(belongsToAggregate);
    const toFade = itemIds.filter(id => !belongsToAggregate(id));

    ghostAlpha = 1;
    model.ghost(toFade);

    // Links attached to the departing items have to bend away as they go, or they would be left
    // pointing at nothing mid-fade.
    const linksToBend = model.showHideGetLinksToBend(toFade, false);

    let afterFade;
    if (linksToBend.length > 0) {
      duration *= BEND_DURATION_SHARE;
      afterFade = () => {
        api.animateProperties(
          linksToBend,
          { time: duration / 2, queue: false, easing: 'linear' },
          finish,
          true, undefined, false, false,
        );
      };
    } else {
      afterFade = finish;
    }

    const fade = fadeGhostedItems(toFade, FADE_OUT, duration, () => {
      model.hide(toFade);
      callSync(afterFade);
    });

    // RECONSTRUCTION (corruption signature 9). The artifact reads `45 * mt.indexOf(s)`, which
    // throws: `mt` is a local function, so `mt.indexOf` is `undefined`. The lost callee is
    // `pushAnimation` — `fade` is otherwise never referenced, so without a call taking it the
    // binding is dead and the fade would never run at all.
    pushAnimation(fade);
  }

  /**
   * Fades items in from invisible.
   *
   * Mirrors `animatedHide`, with three differences: the ramp is reversed, the links bend *in*
   * before the fade rather than after it, and there is no aggregate special case — the model has
   * already resolved what is being shown by the time this runs.
   *
   * @param {string[]} itemIds
   * @param {{time: number}} options
   * @param {Function} onDone
   */
  function animatedShow(itemIds, options, onDone) {
    const finish = () => {
      runPostModelChangeProcesses();
      onDone();
    };

    let duration = options.time;

    const startFade = () => {
      const fade = fadeGhostedItems(itemIds, FADE_IN, duration, finish);

      // RECONSTRUCTION (corruption signature 9), as in `animatedHide`: the artifact reads
      // `45 * mt.indexOf(e)` and the lost callee is `pushAnimation`.
      pushAnimation(fade);
    };

    if (itemIds.length === 0) {
      callSync(finish);
      return;
    }

    ghostAlpha = 0;
    model.ghost(itemIds);

    const linksToBend = model.showHideGetLinksToBend(itemIds, true);
    if (linksToBend.length > 0) {
      duration *= BEND_DURATION_SHARE;
      // Note the ordering: bending finishes *before* the fade starts, the reverse of hiding.
      // Links have to be in place before the items they connect become visible.
      api.animateProperties(
        linksToBend,
        { time: duration / 2, queue: false, easing: 'linear' },
        startFade,
        true, undefined, false, false,
      );
    } else {
      startFade();
    }
  }

  /**
   * Runs the halo pulse the requested number of times, then clears it.
   *
   * Recursive rather than looping because each repetition is an animation that has to complete
   * before the next begins, and `animateProperties` reports completion by callback.
   *
   * @param {object[]} startProperties halo at its inner radius, zero width
   * @param {object[]} endProperties halo expanded and faded
   * @param {object[]} clearProperties halo slots set back to undefined
   * @param {number} time duration of one pulse
   * @param {number} repeatsRemaining
   * @param {Function} onDone
   */
  function runHaloPulses(startProperties, endProperties, clearProperties, time, repeatsRemaining, onDone) {
    // Snap back to the start of the pulse without animating, so each repetition begins from the
    // inner radius rather than continuing from wherever the previous one ended.
    api.setProperties(startProperties, false, true, false);

    api.animateProperties(endProperties, { time, queue: false, easing: 'linear' }, () => {
      if (repeatsRemaining > 1) {
        runHaloPulses(startProperties, endProperties, clearProperties, time, repeatsRemaining - 1, onDone);
      } else {
        api.setProperties(clearProperties, false, true, false);
        callSync(onDone);
      }
    }, true);
  }

  /**
   * Pulses a halo outward from each of the given items.
   *
   * Three property sets are built up front — start, end, and clear — and then handed to
   * `runHaloPulses`, which animates between them. Building them all in one pass keeps the
   * per-item geometry decisions in one place.
   *
   * Two filters apply. A hidden item's halo is redirected to its nearest visible ancestor, since
   * a halo on something invisible would not be drawn; and each resulting item is pulsed once
   * even if several of the requested ids resolve to the same ancestor.
   *
   * @param {string|string[]} itemIds
   * @param {object} options halo appearance: `c` colour, `w` width, `r` radius, `lw` link width,
   *   `time` duration, `repeat` count
   * @param {Function} onDone
   */
  function pulseHalo(itemIds, options, onDone) {
    const addProperty = (target, id, slot, value) => {
      target.push({ id, [slot]: value });
    };

    const requested = toArray(itemIds);
    const startProperties = [];
    const endProperties = [];
    const clearProperties = [];
    const alreadyPulsing = new Set();

    for (const requestedId of requested) {
      const item = model.firstVisibleItemInAncestry(requestedId);
      if (!item || alreadyPulsing.has(item.id)) continue;

      const targetId = item.id;
      alreadyPulsing.add(targetId);

      // Find a free halo slot. Walking upward from -1 so that `slotIndex` lands on the first
      // unoccupied `_haN`, and stopping at MAX_HALO_SLOTS means an item already carrying five
      // halos is skipped rather than overwriting a live one.
      let slot;
      let slotIndex = -1;
      do {
        slotIndex += 1;
        slot = `_ha${slotIndex}`;
      } while (slotIndex < MAX_HALO_SLOTS && item[slot]);
      if (slotIndex >= MAX_HALO_SLOTS) continue;

      // The halo fades as it expands: same hue, alpha driven almost to nothing.
      const [hue, saturation, lightness] = toHsla(options.c);
      const fadedColour = hslaToRgbaString([hue, saturation, lightness, HALO_EDGE_ALPHA]);

      let innerRadius;
      let outerRadius;
      let strokeWidth;

      if (item.type === 'link') {
        // A link halo has no radius — it traces the link — so only the width is set, and the
        // radii stay undefined.
        strokeWidth = options.lw;
      } else {
        let fallbackRadius = HALO_DEFAULT_OUTER_RADIUS;
        if (item.w && item.h) {
          fallbackRadius = Math.max(item._width ?? 0, item._height ?? 0);
        }
        // Clamped at zero so a halo wider than the base radius still starts at the item's edge
        // rather than at a negative radius.
        innerRadius = Math.max(HALO_INNER_RADIUS_BASE - options.w / 2, 0);
        outerRadius = options.r ?? fallbackRadius;
        strokeWidth = options.w;
      }

      addProperty(startProperties, targetId, slot, { r: innerRadius, w: 0, c: options.c });
      addProperty(endProperties, targetId, slot, { r: outerRadius, w: strokeWidth, c: fadedColour });
      addProperty(clearProperties, targetId, slot, undefined);
    }

    if (startProperties.length > 0) {
      runHaloPulses(startProperties, endProperties, clearProperties, options.time, options.repeat, onDone);
    } else {
      callSync(onDone);
    }
  }

  return {
    getGhostAlpha,
    fadeGhostedItems,
    animatedHide,
    animatedShow,
    pulseHalo,
  };
}
