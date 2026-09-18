/**
 * The per-frame draw gate.
 *
 * Sits between the animation clock and the renderer and decides, each frame,
 * whether a real redraw is warranted. Three things can call for one: an animation
 * that is still running, an explicit `redraw()` request, or drawing being
 * re-enabled after a pause.
 *
 * Refactored from the minified bundle: `vd` -> createDrawScheduler.
 */

/** Default redraw quality. Higher requests survive lower ones until drawn. */
export const DEFAULT_REDRAW_QUALITY = 2;

/**
 * @param {(isRedraw: boolean, force: boolean, quality: number|undefined) => void} render
 *   the renderer. Called every frame regardless, with `isRedraw` saying whether
 *   this is a real repaint or an idle tick.
 * @param {(elapsedMs: number) => boolean} advanceAnimations steps animations and
 *   returns whether any are still running
 * @param {() => {canvas, webgl, webglCanvas}|null} getRenderTarget the current
 *   canvas, or null before one exists
 */
export function createDrawScheduler(render, advanceAnimations, getRenderTarget) {
  let pendingQuality = DEFAULT_REDRAW_QUALITY;
  let lastFrameTime = performance.now();
  let needsRedraw = false;
  let drawAllowed = true;

  return {
    /**
     * Advances one frame.
     *
     * @param {number} [now] frame timestamp, so a caller driving this from
     *   `requestAnimationFrame` can pass the callback's own clock
     */
    update(now = performance.now()) {
      let animating;
      // An identical timestamp means no time has passed, so stepping the
      // animations would be a no-op that also resets the elapsed baseline.
      if (now === lastFrameTime) {
        animating = false;
      } else {
        animating = advanceAnimations(now - lastFrameTime);
        lastFrameTime = now;
      }

      needsRedraw = needsRedraw || animating;

      if (!needsRedraw) {
        // Idle tick. The renderer is still called so it can do incremental work.
        render(false, false, pendingQuality);
        return;
      }

      const target = getRenderTarget();
      if (!target) return;

      const canvas = target.webgl ? target.webglCanvas : target.canvas;

      // A zero-sized canvas is detached or display:none. Drawing into it would be
      // wasted, and `needsRedraw` is deliberately left set so the request survives
      // until the canvas is actually visible.
      if (!canvas || canvas.clientWidth <= 0 || canvas.clientHeight <= 0) return;

      needsRedraw = false;
      if (!drawAllowed) return;

      render(true, false, pendingQuality);
      // Quality applies to the frame that was requested, not to later ones.
      pendingQuality = undefined;
    },

    /**
     * Requests a repaint on the next frame.
     *
     * Competing requests keep the highest quality asked for, so a coarse request
     * cannot downgrade a fine one that has not been served yet.
     */
    redraw(quality = DEFAULT_REDRAW_QUALITY) {
      needsRedraw = true;
      pendingQuality = Math.max(pendingQuality !== null && pendingQuality !== undefined ? pendingQuality : 0, quality);
    },

    /**
     * Suspends or resumes drawing.
     *
     * Resuming forces a redraw, since whatever changed while suspended was never
     * painted.
     */
    allowDraw(allowed) {
      if (allowed && !drawAllowed) needsRedraw = true;
      drawAllowed = allowed;
    },
  };
}
