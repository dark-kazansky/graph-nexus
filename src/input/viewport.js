/**
 * The viewport: pan, zoom, and the transforms between world and view coordinates.
 *
 * Artifact provenance (16943-17188): `bA` -> `createViewport`. Inner functions:
 *
 *   `g` -> `scaleFactor`          `m` -> `settings`            `b` -> `fromOldSettings`
 *   `x` -> `width`                `v` -> `height`              `E` -> `w`
 *   `k` -> `sw`                   `G` -> `setMaxZoom`          `X` -> `setMinZoom`
 *   `W` -> `setMaxItemZoom`       `J` -> `setZoom`             `_` -> `getUnzoom`
 *   `tt` -> `worldExtentsToView`  `et` -> `fitWorldExtents`    `nt` -> `fitExtents`
 *   `ot` -> `fitToExtentsOf`      `rt` -> `fitToModel`         `st` -> `fitModelHeight`
 *   `at` -> `zoomToPosition`      `lt` -> `reset`              `ut` -> `zoom`
 *   `dt` -> `offsetXtoWebglPanX`  `ft` -> `offsetYtoWebglPanY` `ht` -> `offsetX`
 *   `gt` -> `offsetY`             `pt` -> `pan`                `yt` -> `applyView`
 *   `bt` -> `animateView`         `xt` -> `runAutoScroll`      `It` -> `cancelScroll`
 *   `Et` -> `maybeScroll`         `kt` -> `worldCoordinates`
 *
 * ### `bA` was written off, and that verdict is now reversed
 * `PROGRESS.md` recorded this function as unrecoverable on the grounds that its destroyed return
 * values had "no dead binding to pair them with: the lost callee is exactly what would have consumed
 * the computed locals". That was wrong, and `audit:deadfns` says so in one line — **`yt` (17105) and
 * `bt` (17118) are both dead**. They are the only two functions in `bA` that write the offsets and
 * the zoom and fire `view-change`, i.e. the only two that *commit* a view change, and neither has a
 * surviving caller. They are precisely the missing pairing.
 *
 * ### The largest masked-binding cluster in the artifact
 * `bA` returns a 45-member object and **17 of those members are lost declarations**, every one
 * resolving outward to something unrelated rather than raising a `ReferenceError`:
 *
 * | Member | Bound to | Which is |
 * |---|---|---|
 * | `viewToWorldX: M` | module `M = 9` | `glyphBaseRadius` |
 * | `viewToWorldY: I` | module `I = 2` | `glyphBorderWidth` |
 * | `worldToViewX: A`, `x: A` | module `A = 4` | `defaultBorderWidth` |
 * | `worldToViewY: w`, `y: w` | module `w = 27` | `baseRadius` |
 * | `viewToWorldDistance: C` | module `C = 2` | `bubbleBorderWidth` |
 * | `worldToViewDistance: S` | module `S = 8` | `bubbleBorderRadius` |
 * | `getMaxZoom: z` | module `z = 1 - SQRT1_2` | `borderRadiusFactor` |
 * | `getMinZoom: V` | module `V = 4` | `wmargin` |
 * | `getMaxItemZoom: N` | module `N = 2` | `defaultLabelBorderWidth` |
 * | `zoomIn: U` | module `U = 0.08` | `textPaddingFactor` |
 * | `zoomOut: j` | module `j = 3` | `lineGap` |
 * | `panBy: mt` | module `mt` | the **compass-direction array** |
 * | `scale: p`, `fromSettingsDirect: y`, `getZoomScale: ct`, `fitToSelection: it`, `wheelToPosition: $` | assorted | — |
 *
 * `audit:missing`'s factory rule reported only two of the seventeen. Its `declaring === moduleScope`
 * test is right, but the eight-line style-constant block at 213 declares so many one-letter names
 * that most of these collide there, and the rule's own output is capped at what it recognises as a
 * factory. Worth fixing in the audit; recorded in `GAPS.md` meanwhile.
 *
 * This cluster is *why* `bA` looked hopeless. Its API surface is almost entirely gone. But an API
 * surface is the most recoverable thing there is, because consumers constrain it — and by now most
 * of `bA`'s consumers are ported.
 *
 * ### How each was recovered
 * - **The four transforms** are recovered from *surviving code inside `bA` itself*.
 *   `worldExtentsToView` writes `((x - centreX) * zoom + offsetX) * scaleFactor` in full, and
 *   `zoomToPosition` and `fitExtents` both write the exact inverse, `(vx / scaleFactor - offsetX) /
 *   zoom + centreX`. Nothing was guessed; the expressions are transcribed from three sites.
 * - **The three limit getters** pair with `setMaxZoom`, `setMinZoom` and `setMaxItemZoom`, which are
 *   the only writers of `maxZoom`, `minZoom` and `maxItemZoom`, and no other accessor reads them.
 * - **`zoomIn` / `zoomOut`** pair with `ZOOM_STEP = 1.4`, which is declared in `bA` and read
 *   **nowhere**. An orphan 1.4 in a viewport with two missing zoom-step methods is not a coincidence.
 * - **`scale`** is recovered from its ported consumers. `overlayManager.js` composes it as
 *   `viewToWorldX(view.scale(-margin))`, and `viewToWorldX` already divides by `scaleFactor`, so
 *   `scale` must multiply by it. `anchorTransforms.js` applies it to `width()`/`height()`, which
 *   confirms it maps CSS pixels to the backing store.
 * - **`getZoomScale`** is constrained by its only consumer, `detailForScale`, whose bands run
 *   0.01–0.2 — so it is an apparent-size scale, i.e. `zoom * scaleFactor`. Indistinguishable from
 *   `zoom` alone whenever `scaleFactor` is 1, which is the only case any surviving call site
 *   exercises; flagged at the function.
 * - **`panBy`** is pinned by `exportView.js`, which calls it as `panBy(dx, dy, false, true)` — four
 *   arguments that map exactly onto `applyView`'s deltas, animate flag and suppress-events flag.
 *   That independently corroborates the reading of `applyView`'s parameter list below.
 * - **`fromSettingsDirect`** is pinned by `exportView.js` calling it with `settings()` and a flag,
 *   plus its surviving sibling `fromOldSettings`.
 * - **The four destroyed commits** are recovered as `commitView`; see that function.
 *
 * - **`fitToSelection`** is recovered from the chart controller, which dispatches all three fit
 *   variants by name through one call — `p[name](model, animate, time, ids, callback, keepZoom)` — and
 *   supplies the selection itself. So it is `fitToModel` under a second name, not a variant that knows
 *   about selection.
 *
 * ### What is *not* recovered
 * One thing, and it is a named seam rather than a quiet guess:
 *
 * - **`wheelToPosition`'s formula** — its *identity* is recovered (`inputWiring.js` calls it as
 *   `wheelToPosition(-deltaY, x, y, isNormalised)` and uses the returned animation, so it delegates
 *   to `animateView` through `zoomToPosition`) and so is its constant, `WHEEL_DIVISOR = 200/3`, the
 *   last orphan left in `bA`. But how a delta becomes a zoom factor — multiply, or a power — is not
 *   determined by anything that survives, and the two differ by a lot at one notch. Injected, with a
 *   documented default.
 */
import { createAnimation } from '../core/animationQueue.js';
import { callSync, toIdSet } from '../chart/coreUtils.js';

/** Multiplier per `zoomIn`/`zoomOut` step. Orphan constant `L`; see the module comment. */
const ZOOM_STEP = 1.4;

/** Wheel delta that corresponds to one zoom step's worth of input. Orphan constant `q`. */
const WHEEL_DIVISOR = 66.66666666666667;

/** Default zoom limits. `minZoom` starts at its own floor. */
const DEFAULT_MAX_ZOOM = 4;
const DEFAULT_MIN_ZOOM = 0.05;

/** Hard bounds on what `setMinZoom` will accept, unless it is told not to clamp. */
const MIN_ZOOM_FLOOR = 0.001;
const MIN_ZOOM_CEILING = 1;

/** Default duration of an animated view change, in milliseconds. */
const DEFAULT_ANIMATION_MS = 200;

/** Distance one `pan(direction)` step moves, in view pixels. */
const PAN_STEP = 100;

/**
 * Extra padding added to `sw`, in pixels.
 *
 * `sw` is `w` plus this. The pair reads as "stroke width" and "stroke width including its selection
 * allowance", and 7 is not derived from anything else in `bA`.
 */
const STROKE_PADDING = 7;

/** Width of the edge band that triggers auto-scroll during a drag, in CSS pixels. */
const AUTO_SCROLL_BAND = 50;

/** Fraction of the viewport left as margin when a fit is asked to leave one. */
const FIT_MARGIN_DIVISOR = 8;

/** Sentinel meaning "not applicable", passed through by `w` and `sw` untouched. */
const NOT_APPLICABLE = -1;

/** Linear easing, for an animated view change with no easing supplied. */
const LINEAR = fraction => fraction;

/**
 * Builds a viewport.
 *
 * @param {number} [initialWidth]
 * @param {number} [initialHeight]
 * @param {object} [events] modern event bus; receives `view-change`
 * @param {object} [legacyEvents] legacy event bus; receives `viewchange`
 * @param {number} [initialScaleFactor] CSS-pixel to backing-store ratio
 * @param {object} [mapApi] when map mode is on, the map answers for the zoom
 * @param {object} [injected]
 * @param {Function} [injected.wheelZoomFactor] `(delta, isNormalised) => multiplier`; the one part of
 *   this module the artifact does not determine, see `wheelToPosition`
 * @param {Function} [injected.fitToSelection] override, should the selection variant ever turn out to
 *   differ from `fitToModel`
 */
export function createViewport(
  initialWidth, initialHeight, events, legacyEvents, initialScaleFactor, mapApi, injected = {},
) {
  /** World coordinates of the view's origin of rotation — the point the zoom is applied about. */
  let centreX = 0;
  let centreY = 0;
  let zoomLevel = 0;
  let offsetXValue = 0;
  let offsetYValue = 0;
  let viewWidth = initialWidth || 0;
  let viewHeight = initialHeight || 0;
  let scale = initialScaleFactor || 1;

  let maxZoom = DEFAULT_MAX_ZOOM;
  let minZoom = DEFAULT_MIN_ZOOM;
  let maxItemZoom = Infinity;

  /** Auto-scroll state: whether it is running, its two direction signs, and the last pointer. */
  let scrolling;
  let scrollX;
  let scrollY;
  let scrollPointer;

  /* ------------------------------------------------------ size and scaling */

  /** Reads, or sets and reads, the CSS-pixel to backing-store ratio. */
  function scaleFactor(next) {
    if (next) scale = next;
    return scale;
  }

  function width(next) {
    if (next) viewWidth = next;
    return viewWidth;
  }

  function height(next) {
    if (next) viewHeight = next;
    return viewHeight;
  }

  /**
   * A world distance in view pixels, passing `-1` through untouched.
   *
   * The sentinel is why this is not just `worldToViewDistance`: link and border widths use `-1` to
   * mean "no stroke", and scaling that would turn it into a small negative width rather than leaving
   * it recognisable.
   */
  function w(distance) {
    return NOT_APPLICABLE === distance ? NOT_APPLICABLE : distance * zoomLevel * scale;
  }

  /** As `w`, plus the selection allowance. Same sentinel behaviour, for the same reason. */
  function sw(distance) {
    return NOT_APPLICABLE === distance ? NOT_APPLICABLE : w(distance) + STROKE_PADDING;
  }

  /**
   * A CSS-pixel value in backing-store pixels.
   *
   * RECOVERED from consumers; see the module comment. Every view coordinate this module returns is
   * already in backing-store pixels — `worldExtentsToView` multiplies by `scaleFactor` last — so a
   * caller holding a CSS-pixel value must put it through here before mixing the two.
   */
  function scaleToBackingStore(value) {
    return value * scale;
  }

  /* ------------------------------------------------------------ transforms */

  /**
   * World x to view x.
   *
   * RECOVERED. Transcribed from `worldExtentsToView`, which applies exactly this to all four edges of
   * a box, and inverted by `viewToWorldX` below.
   */
  function worldToViewX(x) {
    return ((x - centreX) * zoomLevel + offsetXValue) * scale;
  }

  function worldToViewY(y) {
    return ((y - centreY) * zoomLevel + offsetYValue) * scale;
  }

  /**
   * View x to world x.
   *
   * RECOVERED, and this one is transcribed rather than derived: the expression appears verbatim in
   * three surviving places — `zoomToPosition`, `fitExtents`, and the recentring branch of
   * `fromOldSettings`.
   */
  function viewToWorldX(x) {
    return (x / scale - offsetXValue) / zoomLevel + centreX;
  }

  function viewToWorldY(y) {
    return (y / scale - offsetYValue) / zoomLevel + centreY;
  }

  /** A world distance in view pixels. As `w`, without the `-1` sentinel. */
  function worldToViewDistance(distance) {
    return distance * zoomLevel * scale;
  }

  /** A view distance in world units. The inverse of `worldToViewDistance`. */
  function viewToWorldDistance(distance) {
    return distance / (zoomLevel * scale);
  }

  /** A whole world box in view coordinates. Null in, null out. */
  function worldExtentsToView(box) {
    if (!box) return null;
    return {
      x1: ((box.x1 - centreX) * zoomLevel + offsetXValue) * scale,
      y1: ((box.y1 - centreY) * zoomLevel + offsetYValue) * scale,
      x2: ((box.x2 - centreX) * zoomLevel + offsetXValue) * scale,
      y2: ((box.y2 - centreY) * zoomLevel + offsetYValue) * scale,
    };
  }

  /** A raw client point in world coordinates. */
  function worldCoordinates(x, y) {
    return {
      x: viewToWorldX(scaleToBackingStore(x)),
      y: viewToWorldY(scaleToBackingStore(y)),
    };
  }

  /* --------------------------------------------------------- zoom limits */

  function setMaxZoom(next) {
    maxZoom = next;
  }

  /**
   * Sets the minimum zoom, clamped into `[MIN_ZOOM_FLOOR, MIN_ZOOM_CEILING]` unless told not to.
   *
   * PARTIALLY DESTROYED. The artifact follows the assignment with
   * `zoomLevel < minZoom && 45 * mt.indexOf(zoomLevel)` — signature 9, a lost callee with its
   * argument intact. What it did is not in doubt: raising the floor above the current zoom has to
   * zoom back out to it, or the view is left below its own limit. The lost call is therefore a
   * `setZoom(minZoom)`-shaped one, and that is what is written here.
   *
   * The uncertainty is confined to its arguments — whether it animated, and whether it suppressed
   * events. The immediate, event-firing form is chosen because every other limit setter here is
   * immediate.
   */
  function setMinZoom(next, allowOutsideLimits = false) {
    minZoom = (allowOutsideLimits && next)
      || Math.min(MIN_ZOOM_CEILING, Math.max(MIN_ZOOM_FLOOR, next || DEFAULT_MIN_ZOOM));
    if (zoomLevel < minZoom) return setZoom(minZoom, false);
    return null;
  }

  function setMaxItemZoom(next) {
    maxItemZoom = next || Infinity;
  }

  /** RECOVERED from its paired setter; see the module comment. */
  const getMaxZoom = () => maxZoom;

  /** RECOVERED from its paired setter. */
  const getMinZoom = () => minZoom;

  /** RECOVERED from its paired setter. */
  const getMaxItemZoom = () => maxItemZoom;

  /**
   * How much to shrink items by so they stop growing past `maxItemZoom`.
   *
   * 1 below the cap, and `maxItemZoom / zoom` above it — so an item's apparent size stays fixed once
   * the cap is passed while the layout keeps zooming. This is the `unzoom` every renderer multiplies
   * by.
   */
  function getUnzoom() {
    return zoomLevel > maxItemZoom ? maxItemZoom / zoomLevel : 1;
  }

  /**
   * The zoom scale used to pick rendering detail.
   *
   * RECOVERED from `detailForScale`, its only consumer, whose bands run 0.01 to 0.2 — an
   * apparent-size scale rather than a ratio. AMBIGUITY, recorded: this is indistinguishable from
   * `zoomLevel` alone whenever `scaleFactor` is 1, and every surviving construction of a viewport
   * passes 1. `zoomLevel * scale` is chosen because it is what `worldToViewDistance(1)` returns, so
   * the two agree by construction.
   */
  function getZoomScale() {
    return zoomLevel * scale;
  }

  /** The zoom to report: the map's while map mode is up, this viewport's otherwise. */
  function zoom() {
    return mapApi && mapApi.internalUse.isMapLoaded()
      ? mapApi.internalUse.getZoom()
      : zoomLevel;
  }

  /* --------------------------------------------------- offsets and settings */

  function offsetX(next) {
    if (undefined !== next) offsetXValue = next;
    return offsetXValue;
  }

  function offsetY(next) {
    if (undefined !== next) offsetYValue = next;
    return offsetYValue;
  }

  /**
   * The offset in the WebGL renderer's pan units.
   *
   * The renderer wants a pan in clip space, where the viewport spans -1..1, so a view offset in
   * pixels becomes `-(1 - offset / halfWidth)`. The second term re-expresses the world centre in the
   * same units and is **exactly zero after `reset`**, since reset puts the centre at the canvas
   * centre — which is what makes the first term the whole answer in the ordinary case.
   */
  function offsetXtoWebglPanX() {
    const halfWidth = viewWidth / 2;
    return -(1 - offsetX() / halfWidth) + ((halfWidth - centreX) / halfWidth) * zoomLevel;
  }

  /**
   * The vertical equivalent, with the y axis flipped for clip space.
   *
   * PARTIALLY DESTROYED (the `(t != t)` signature). The artifact reads
   * `1 - (t != t) / t - (t - a) / t * l`, where `t` is the half-height and `t != t` is an
   * always-false self-comparison contributing a constant `0`. By symmetry with the horizontal case
   * the term should be `offsetY()`, and that is what is written here — the two functions are
   * otherwise identical up to the sign flip, and a zero there would make the vertical offset have no
   * effect at all, which cannot be right for a function whose only job is to convert it.
   */
  function offsetYtoWebglPanY() {
    const halfHeight = viewHeight / 2;
    return 1 - offsetY() / halfHeight - ((halfHeight - centreY) / halfHeight) * zoomLevel;
  }

  /** Everything needed to restore this view later. */
  function settings() {
    return {
      width: viewWidth,
      height: viewHeight,
      zoom: zoomLevel,
      offsetX: offsetXValue,
      offsetY: offsetYValue,
    };
  }

  /* ---------------------------------------------------- committing a change */

  /**
   * Applies a view change immediately.
   *
   * The offsets move by *deltas* rather than being set, which is what lets a caller that knows only
   * how far to pan avoid computing an absolute position.
   *
   * PARTIALLY DESTROYED, and the destroyed branch is the reason this function exists in two forms.
   * The artifact's second statement is `if (s) return mt.includes(t)` — signature 9 again, one
   * argument surviving. `s` is the animate flag and `animateView` is the only animated committer and
   * is itself dead, so the branch delegated there. That is written out below.
   *
   * ### The parameter list
   * Six of the nine are determined by the surviving body: the zoom, the two deltas, the animate flag,
   * the callback, and the suppress-events flag. `exportView.js` calling
   * `panBy(dx, dy, false, true)` independently confirms the positions of the deltas, animate and
   * suppress. The remaining three — `time`, `animatedCallback` and `easing` — are read only by the
   * destroyed branch, so their *positions* are inferred from what `animateView` needs and are the one
   * judgement in this function. `time` first fits the surviving `mt.includes(t)`, whose single
   * preserved argument is the first parameter.
   *
   * Note the two callbacks. `callback` fires on the immediate path and `animatedCallback` is handed to
   * the animation; a caller using one path never sees the other. Collapsing them into one would be
   * tidier and would change which of them an animated commit invokes.
   */
  function applyView(
    time, targetZoom, deltaX, deltaY, animate, animatedCallback, callback, suppressEvents, easing,
  ) {
    const dx = deltaX || 0;
    const dy = deltaY || 0;
    if (animate) {
      return animateView(
        zoomLevel, targetZoom, dx, dy, time, animatedCallback, easing,
      );
    }
    offsetXValue += dx;
    offsetYValue += dy;
    zoomLevel = targetZoom;
    if (legacyEvents && !suppressEvents) {
      legacyEvents.trigger('viewchange');
      if (events) events.fire('view-change');
    }
    callSync(callback);
    return null;
  }

  /**
   * Animates a view change, returning the animation handle.
   *
   * Zoom and both offsets are interpolated together through one easing, so a combined pan-and-zoom
   * traces a single motion rather than two overlapping ones.
   *
   * Two asymmetries in the event firing, both transcribed as found and both deliberate-looking:
   * `view-change` fires on **every frame**, because the renderer has to redraw, while `viewchange` —
   * the legacy event — fires **once at the end**, because a listener doing layout work would be
   * swamped otherwise. The completion callback fires with the legacy event, not on the last frame.
   *
   * Zoom is clamped to the limits every frame rather than once at the start, so a limit changed
   * mid-animation takes effect immediately.
   */
  function animateView(
    fromZoom, toZoom, deltaX, deltaY, time, callback, easing = LINEAR,
  ) {
    const duration = time || DEFAULT_ANIMATION_MS;
    let remaining = duration;
    const startOffsetX = offsetXValue;
    const startOffsetY = offsetYValue;
    return createAnimation((elapsed) => {
      remaining -= elapsed;
      const progress = easing(Math.max(0, Math.min(1, (duration - remaining) / duration)));
      offsetXValue = startOffsetX + progress * deltaX;
      offsetYValue = startOffsetY + progress * deltaY;
      zoomLevel = Math.min(
        maxZoom, Math.max(fromZoom + progress * (toZoom - fromZoom), minZoom),
      );
      const stillRunning = remaining > 0;
      if (events) events.fire('view-change');
      if (!stillRunning) {
        if (legacyEvents) legacyEvents.trigger('viewchange');
        callSync(callback);
      }
      return stillRunning;
    }, 0);
  }

  /**
   * Moves the view so a given world point sits at a given view point, at a given zoom.
   *
   * RECONSTRUCTION of the four destroyed commits, and the strongest recovery in this module because
   * **the formula survives elsewhere in the same function**. `fromOldSettings`' recentring branch
   * writes
   *
   *     offsetX = width / 2 - ((oldWidth / 2 / scale - offsetX) / zoom + centreX - centreX) * zoom
   *
   * which is `halfWidth - (worldPoint - centreX) * zoom` with the world point obtained through
   * `viewToWorldX`. Generalising the anchor from the canvas centre to an arbitrary view point gives
   * exactly this function, and inverting `worldToViewX` confirms it: requiring
   * `worldToViewX(worldPoint) === anchorX` gives `offsetX = anchorX / scale - (worldPoint - centreX) *
   * zoom`, which is the same expression when the anchor is the centre.
   *
   * The four sites that lost their commit — `fitExtents`, `zoomToPosition`, `pan` and `reset` — each
   * compute exactly the inputs this takes, and each returns its result. `pan` supplies pure deltas and
   * the current zoom; the other three supply a target zoom and a world point.
   *
   * ### What remains a judgement
   * Whether the artifact had one shared dispatcher or four call sites each invoking `applyView` and
   * `animateView` directly. One is written here because the four sites' surviving code is otherwise
   * identical in shape, and because a shared dispatcher is what makes `applyView`'s nine-parameter
   * list — which no surviving caller fills completely — worth having.
   */
  function commitView(
    targetZoom, worldX, worldY, animate, time, callback, suppressEvents, easing,
  ) {
    const targetOffsetX = viewWidth / 2 - (worldX - centreX) * targetZoom;
    const targetOffsetY = viewHeight / 2 - (worldY - centreY) * targetZoom;
    return applyView(
      time, targetZoom,
      targetOffsetX - offsetXValue, targetOffsetY - offsetYValue,
      animate, callback, callback, suppressEvents, easing,
    );
  }

  /**
   * Zooms to `targetZoom` keeping the world point currently under (`anchorX`, `anchorY`) there.
   *
   * The anchor is in **backing-store** pixels, not CSS pixels — `setZoom` passes
   * `scaleFactor * width / 2`, not `width / 2`. A caller working in client coordinates has to put them
   * through `scale` first.
   *
   * The world point is read *before* the zoom changes and re-anchored after, which is what makes
   * wheel-zoom feel like it is zooming into the cursor rather than the centre.
   */
  function zoomToPosition(
    targetZoom, anchorX, anchorY, animate, time, callback, suppressEvents = false,
  ) {
    const clamped = Math.min(maxZoom, Math.max(targetZoom, minZoom));
    const worldX = (anchorX / scale - offsetXValue) / zoomLevel + centreX;
    const worldY = (anchorY / scale - offsetYValue) / zoomLevel + centreY;
    const targetOffsetX = anchorX / scale - (worldX - centreX) * clamped;
    const targetOffsetY = anchorY / scale - (worldY - centreY) * clamped;
    return applyView(
      time, clamped,
      targetOffsetX - offsetXValue, targetOffsetY - offsetYValue,
      animate, callback, callback, suppressEvents, undefined,
    );
  }

  /** Zooms about the centre of the canvas. */
  function setZoom(targetZoom, animate, time, callback, suppressEvents = false) {
    return zoomToPosition(
      Math.min(maxZoom, Math.max(targetZoom, minZoom)),
      (scale * viewWidth) / 2, (scale * viewHeight) / 2,
      animate, time, callback, suppressEvents,
    );
  }

  /** One zoom step in. Paired with the orphan `ZOOM_STEP`; see the module comment. */
  function zoomIn(animate, time, callback) {
    return setZoom(zoomLevel * ZOOM_STEP, animate, time, callback);
  }

  /** One zoom step out. */
  function zoomOut(animate, time, callback) {
    return setZoom(zoomLevel / ZOOM_STEP, animate, time, callback);
  }

  /* --------------------------------------------------------------- fitting */

  /**
   * Fits a box into the viewport.
   *
   * The zoom is chosen from whichever axis is the binding constraint: if the box is proportionally
   * taller than the viewport, height governs, otherwise width does. `leaveMargin` shrinks the
   * available extent by an eighth first.
   *
   * ### An inconsistency in what the first argument means, transcribed
   * When `worldBox` is supplied the centre is taken from it and `box` is only used for its aspect
   * ratio and span. When it is not, `box`'s centre is put through the *view*-to-world transform —
   * so `box` is read as a view-space box in one case and a world-space box in the other. `fitToExtentsOf`
   * always passes both, which is presumably why: it is the only caller that needs the distinction to
   * be right. `fromOldSettings` passes a world box with no `worldBox`, and so takes the inconsistent
   * path. Left as found; both readings are internally consistent and only the pair is odd.
   *
   * The four zoom adjustments apply in order and the last wins: clamp to the limits, cap at 1 so a
   * small model is never magnified, then — if `keepZoom` — discard the computed zoom entirely and keep
   * the current one, which reduces the whole call to a recentre.
   */
  function fitExtents(
    box, worldBox, animate, clampToLimits, capAtOne, leaveMargin,
    time, suppressEvents, callback, keepZoom, easing,
  ) {
    let targetZoom;
    if ((box.y2 - box.y1) / (box.x2 - box.x1) > viewHeight / viewWidth) {
      targetZoom = (zoomLevel * (viewHeight - (leaveMargin ? viewHeight / FIT_MARGIN_DIVISOR : 0)))
        / (box.y2 - box.y1);
    } else {
      targetZoom = (zoomLevel * (viewWidth - (leaveMargin ? viewWidth / FIT_MARGIN_DIVISOR : 0)))
        / (box.x2 - box.x1);
    }
    targetZoom *= scale;
    if (clampToLimits) targetZoom = Math.min(maxZoom, Math.max(targetZoom, minZoom));
    if (capAtOne && targetZoom > 1) targetZoom = 1;
    if (keepZoom) targetZoom = zoomLevel;

    const boxCentreX = (box.x1 + box.x2) / 2;
    const boxCentreY = (box.y1 + box.y2) / 2;
    const worldX = worldBox
      ? (worldBox.x1 + worldBox.x2) / 2
      : (boxCentreX / scale - offsetXValue) / zoomLevel + centreX;
    const worldY = worldBox
      ? (worldBox.y1 + worldBox.y2) / 2
      : (boxCentreY / scale - offsetYValue) / zoomLevel + centreY;

    return commitView(
      targetZoom, worldX, worldY, animate, time, callback, suppressEvents, easing,
    );
  }

  /**
   * Fits a world-space box, or reports there was nothing to fit.
   *
   * A missing box invokes the callback and returns null rather than throwing, so a caller can ask to
   * fit an empty region without checking first.
   *
   * RECONSTRUCTION (signature 7). The artifact passes `box * (180 / Math.PI)` — a box multiplied by
   * the radian-to-degree conversion, which is `NaN`. The lost call took a box and produced a box, and
   * `fitExtents` does not mutate its argument here, so a defensive copy is the reading: it is what the
   * sibling `fitToExtentsOf` demonstrably needs, since that one *does* mutate. Copying here is
   * harmless either way, which is the reason to prefer it over passing the box straight through.
   *
   * ### DEFECT IN THE ORIGINAL, transcribed as-written — a world box in a view-space slot
   * This passes `worldBox` as `null`, which makes `fitExtents` read the box's centre *and* span in
   * **view** space. But the box arriving here is in world coordinates. Two independent call sites
   * establish both halves of that:
   *
   * - `overlayManager.js` calls `fitExtents(box, null, ...)` with a box built from
   *   `overviewView.worldToViewX(...)` — a view-space box, with `worldBox` null. That is the
   *   consistent use, and it is what fixes `fitExtents`' contract.
   * - the chart controller's public `fitExtents` (artifact 15515) reaches this function as
   *   `fitWorldExtents(userBox, animate, true, false, true, time, callback)`, and a public API's
   *   extents are world coordinates.
   *
   * The consequence is measurable: `viewToWorldX` is the identity only while the view sits at its
   * reset state, so `fitWorldExtents` centres correctly on an unpanned, unzoomed view and is off by
   * the current pan otherwise. Verified — fitting `{200,200,400,400}` from a reset view puts its
   * centre exactly at the canvas centre, and from a panned view puts it 270px out.
   *
   * `fitToExtentsOf` sidesteps the centre half of this by passing both boxes; the span half it shares.
   *
   * SETTLED, and it is a **third defect in the same family** — this used to be flagged open, pending the
   * chart controller. `model.getItemExtents` is `interactionController.js`'s, and it returns **world**
   * extents: it ends in `boundsOfNodes(candidates, …)`, which unions `nodeBoxAt(node, …)` boxes, and
   * `nodeBoxAt` translates a widget box by `node.x`/`node.y` — model coordinates, with no view transform
   * anywhere on the path.
   *
   * Only the *centre* reads `worldBox`; the zoom is computed from the first argument alone, as
   * `zoomLevel * viewHeight / boxSpan`, which needs a **view**-space span for the `zoomLevel` factor to
   * cancel. So `fitToExtentsOf` fixes the centre and leaves the span wrong by exactly the current zoom:
   * right at the reset zoom of 1, and out by a factor of `zoomLevel` otherwise — the same shape of error,
   * from the same cause, as the centre defect above. Transcribed, not fixed: three call sites share
   * `fitExtents`, and only one of them is consistent with its contract.
   *
   * Measured, on an 800x600 view fitting a 400x300 world box: the correct zoom is
   * `(800 - 800/8) / 400 = 1.75` whatever the view is doing. From zoom 1 the computed value is 1.75, from
   * zoom 0.5 it is 0.875 and from zoom 2 it is 3.5. `capAtOne` then clamps the first and third to 1, which
   * is why this hides so well: the visible symptom is only that fitting the same model from a zoomed-out
   * view lands short.
   */
  function fitWorldExtents(
    box, animate, clampToLimits, capAtOne, leaveMargin, time, callback, easing,
  ) {
    if (!box) {
      callSync(callback);
      return null;
    }
    return fitExtents(
      { ...box }, null, animate, clampToLimits, capAtOne, leaveMargin,
      time, false, callback, undefined, easing,
    );
  }

  /**
   * Fits the extents of some or all of a model's items.
   *
   * `collapseToCentre` narrows the box to a vertical line through its centre before fitting, so only
   * the *height* governs — which is what `fitModelHeight` is for. With no ids it collapses to the
   * viewport's own centre instead, since there is no item box to take a centre from.
   *
   * RECONSTRUCTION (signature 7), as in `fitWorldExtents`, and here the copy is **load-bearing**: the
   * box is mutated by the collapse and the original is handed to `fitExtents` as the world box. Aliasing
   * them would make the collapsed box supply the centre as well as the span, and a "fit height" would
   * silently become a "fit to a zero-width box".
   */
  function fitToExtentsOf(
    ids, model, animate, time, callback, keepZoom, collapseToCentre,
  ) {
    const extents = model.getItemExtents(ids ? Array.from(ids) : undefined);
    if (extents) {
      const box = { ...extents };
      if (collapseToCentre) {
        // DEAD CONDITIONAL, established by test (`core-viewport.mjs`). `midX` cannot affect the outcome:
        // the collapse sets `x1 === x2`, so the only things `fitExtents` reads from those fields are its
        // aspect test — which takes the height branch either way, since the width is 0 — and
        // `boxCentreX`, which is read ONLY when `worldBox` is falsy. This call always passes `extents` as
        // `worldBox`, so `boxCentreX` is never used.
        //
        // Verified: a 4000-wide viewport and an 800-wide one give byte-identical results, as do the `ids`
        // and no-`ids` branches. Kept because it is what the artifact has, and because the `width() / 2`
        // fallback would become live if a caller ever passed no world box.
        const midX = ids ? box.x1 + (box.x2 - box.x1) / 2 : width() / 2;
        box.x1 = midX;
        box.x2 = midX;
      }
      return fitExtents(
        box, extents, animate, true, true, true, time, false, callback, keepZoom,
      );
    }
    callSync(callback);
    return null;
  }

  /** Fits the whole model, or the given ids. */
  function fitToModel(model, animate, time, ids, callback, keepZoom) {
    return ids
      ? fitToExtentsOf(toIdSet(ids), model, animate, time, callback, keepZoom)
      : fitToExtentsOf(null, model, animate, time, callback, keepZoom);
  }

  /** Fits the model's height only, leaving the horizontal zoom to follow from it. */
  function fitModelHeight(model, animate, time, ids, callback, keepZoom) {
    return ids
      ? fitToExtentsOf(toIdSet(ids), model, animate, time, callback, keepZoom, true)
      : fitToExtentsOf(null, model, animate, time, callback, false, true);
  }

  /* ---------------------------------------------------- panning and scroll */

  /**
   * Pans one step in a compass direction.
   *
   * The sign convention is worth noting: `'up'` moves the *content* down, because panning up means
   * looking further up, so the offsets move opposite to the named direction.
   *
   * RECONSTRUCTION: the artifact's commit here is one of the four destroyed `45 * indexOf` sites, and
   * it is the simplest of them — pure offset deltas at the current zoom, with no world point involved.
   */
  function pan(direction, animate, time, callback) {
    let dx = 0;
    let dy = 0;
    switch (direction) {
      case 'up': dy = 1; break;
      case 'down': dy = -1; break;
      case 'left': dx = 1; break;
      case 'right': dx = -1; break;
      default: break;
    }
    dx *= PAN_STEP;
    dy *= PAN_STEP;
    return applyView(time, zoomLevel, dx, dy, animate, callback, callback, false, undefined);
  }

  /**
   * Pans by a delta.
   *
   * RECOVERED from `exportView.js`, which calls `panBy(dx, dy, false, true)` — and that four-argument
   * shape is what pins `applyView`'s own parameter positions for the deltas, the animate flag and the
   * suppress-events flag.
   */
  function panBy(deltaX, deltaY, animate, suppressEvents, time, callback) {
    return applyView(
      time, zoomLevel, deltaX, deltaY, animate, callback, callback, suppressEvents, undefined,
    );
  }

  /** Stops the auto-scroll from advancing, without ending its animation. */
  function cancelScroll() {
    scrollX = 0;
    scrollY = 0;
  }

  /**
   * The auto-scroll animation, which runs while a drag sits near an edge.
   *
   * Two paths, because in map mode the *map* owns panning: the map is asked to pan by a fixed step per
   * frame, and this viewport's own offsets are left alone. The step is **negative** there (`-3` against
   * `0.1`), because the map pans its content in the opposite sense to the chart's offsets.
   *
   * The chart path multiplies by elapsed time and the map path does not, so the two scroll at
   * different rates and only the chart's is frame-rate independent. Transcribed as found.
   *
   * The animation stops itself the moment both direction signs are zero, which is how a drag moving
   * back inside the edge band ends the scroll without anything having to cancel it.
   */
  function runAutoScroll(onScroll) {
    const inMapMode = !!(mapApi && mapApi.internalUse.isMapLoaded());
    const step = inMapMode ? -3 : 0.1;
    return createAnimation((elapsed) => {
      const stopped = 0 === scrollX && 0 === scrollY;
      if (inMapMode) {
        mapApi.internalUse.panBy([scrollX * step, scrollY * step], { animate: false });
      } else {
        offsetXValue += elapsed * step * scrollX;
        offsetYValue += elapsed * step * scrollY;
      }
      scrolling = !stopped;
      if (onScroll) onScroll(scrollPointer);
      if (!stopped) {
        if (legacyEvents) legacyEvents.trigger('viewchange');
        if (events) events.fire('view-change');
      }
      return !stopped;
    }, 1);
  }

  /**
   * Starts an auto-scroll if a drag has reached the edge band, and returns its animation.
   *
   * The band is `AUTO_SCROLL_BAND` CSS pixels, scaled — so it is a constant width on screen rather
   * than in world units. Both axes are decided independently, so a corner scrolls diagonally.
   *
   * `options.direction` can veto either axis, which is how a horizontally-constrained drag near a
   * corner scrolls sideways only.
   *
   * Returns null when nothing needs to start, either because the pointer is not near an edge or
   * because a scroll is already running. That is why `scrolling` is checked *and* set here rather
   * than inside the animation: the animation would not run until the next frame, and two starts can
   * land in one.
   */
  function maybeScroll(point, options, onScroll) {
    const { x, y } = point;
    const band = scale * AUTO_SCROLL_BAND;
    scrollX = 0;
    scrollY = 0;
    scrollPointer = point;
    if (x < band) scrollX = 1;
    if (x > scale * viewWidth - band) scrollX = -1;
    if (y < band) scrollY = 1;
    if (y > scale * viewHeight - band) scrollY = -1;
    if (options.direction) {
      if (!options.direction.horizontalMovement) scrollX = 0;
      if (!options.direction.verticalMovement) scrollY = 0;
    }
    if ((0 !== scrollX || 0 !== scrollY) && !scrolling) {
      scrolling = true;
      return runAutoScroll(onScroll);
    }
    return null;
  }

  /* ---------------------------------------------------- restore and reset */

  /**
   * Restores a view from saved settings, either applying it or reporting the world box it covers.
   *
   * ### Two behaviours in one function
   * With `asExtents` set it does **not** touch this viewport at all: it builds a scratch viewport with
   * the saved settings, asks that one what world box it covers, and fits this viewport to it. Without
   * it, the settings are applied directly.
   *
   * ### DEFECT IN THE ORIGINAL, transcribed as-written
   * The scratch viewport's offsets are assigned as **properties** — `scratch.offsetX = saved.offsetX`
   * — but `offsetX` is an accessor function, so this replaces the method with a number and the
   * scratch viewport's offsets stay at 0. Its reported world box is therefore the box a view with the
   * saved *zoom* and *no offset* would cover, i.e. centred wrongly by exactly the saved offset.
   *
   * The intended call is `scratch.offsetX(saved.offsetX)`, and the rest of the same statement gets it
   * right — `scratch.setZoom(saved.zoom, false)` is a proper call. Not corrected, for the reason the
   * other seven recorded defects are not: the assignment is syntactically valid and semantically
   * wrong, which is exactly the shape a silent behavioural change would take if it were "tidied".
   *
   * ### A cancellation that looks like corruption and is not
   * The recentring branch reads `... / zoom + centreX - centreX) * zoom`, and the `+ centreX -
   * centreX` cancels. It is not a folding artefact: the left half is `viewToWorldX`, which adds
   * `centreX`, and the right half is the world-to-offset step, which subtracts it. Both use the same
   * `centreX`, so it cancels — but writing it as the composition is what makes the two halves legible,
   * and that is how it is written here.
   */
  function fromOldSettings(saved, asExtents, recentre) {
    if (asExtents) {
      const scratch = createViewport(saved.width, saved.height, events, legacyEvents);
      scratch.setZoom(saved.zoom, false);
      // DEFECT, as documented above: these overwrite the accessors instead of calling them.
      scratch.offsetX = saved.offsetX;
      scratch.offsetY = saved.offsetY;
      return fitExtents({
        x1: scratch.viewToWorldX(0),
        y1: scratch.viewToWorldY(0),
        x2: scratch.viewToWorldX(scratch.width()),
        y2: scratch.viewToWorldY(scratch.height()),
      }, null, false, false, false, false, 0);
    }

    setZoom(saved.zoom, false, undefined, undefined, true);
    offsetXValue = saved.offsetX;
    offsetYValue = saved.offsetY;
    if (recentre) {
      // `viewToWorld` of the saved view's centre, then back out to an offset about ours.
      const savedWorldX = (saved.width / 2 / scale - offsetXValue) / zoomLevel + centreX;
      const savedWorldY = (saved.height / 2 / scale - offsetYValue) / zoomLevel + centreY;
      offsetXValue = viewWidth / 2 - (savedWorldX - centreX) * zoomLevel;
      offsetYValue = viewHeight / 2 - (savedWorldY - centreY) * zoomLevel;
    }
    if (events) events.fire('view-change');
    if (legacyEvents) legacyEvents.trigger('viewchange');
    return null;
  }

  /**
   * Applies saved settings including the size, without any recentring.
   *
   * RECOVERED from `exportView.js`, which calls `fromSettingsDirect(currentView.settings(), false)`
   * and then sets width, height and zoom itself — so this takes the settings and an animate flag, and
   * differs from `fromOldSettings` in that it also restores the dimensions. Its name says "direct",
   * and the only thing `fromOldSettings` does indirectly is the extents round trip.
   */
  function fromSettingsDirect(saved, animate) {
    width(saved.width);
    height(saved.height);
    offsetXValue = saved.offsetX;
    offsetYValue = saved.offsetY;
    return setZoom(saved.zoom, animate, undefined, undefined, true);
  }

  /**
   * Resets the view to zoom 1, centred on the canvas.
   *
   * RECONSTRUCTION (folded literals, signature 1). The artifact assigns
   * `centreX = 421; centreY = 298;` and, on the immediate path, `offsetX = 421; offsetY = 298;` —
   * four literals where computed values belonged. They are `width / 2` and `height / 2` for a
   * canvas of 842 x 596, which is the size the viewport happened to have when the bundle was built.
   *
   * The reading is confirmed by two independent pieces of surviving code. `offsetXtoWebglPanX` reads
   * `(halfWidth - centreX) / halfWidth`, which is zero exactly when `centreX === width / 2` — and a
   * freshly reset view must have no WebGL pan. And the immediate path sets the offsets to the *same*
   * two literals as the centre, which for a reset means "put the world centre at the canvas centre",
   * i.e. `offsetX = width / 2`.
   *
   * The animated path is one of the four destroyed commits and is reconstructed through `commitView`.
   */
  function reset(animate, time, callback) {
    centreX = viewWidth / 2;
    centreY = viewHeight / 2;
    if (animate) {
      return commitView(1, centreX, centreY, true, time, callback, false, undefined);
    }
    offsetXValue = viewWidth / 2;
    offsetYValue = viewHeight / 2;
    zoomLevel = 1;
    return null;
  }

  /**
   * Zooms towards a point from a wheel delta.
   *
   * NOT RECOVERED — the one member of this API whose body the artifact does not determine. What *is*
   * established: `inputWiring.js` calls it as `wheelToPosition(-deltaY, x, y, isNormalised)` and uses
   * the animation it returns, so it delegates through `zoomToPosition`; and `WHEEL_DIVISOR`, the last
   * orphan constant in `bA`, is its scale factor. What is not established is whether a delta becomes a
   * zoom factor by multiplication or by exponentiation — the two differ by more than a factor of two
   * at one wheel notch, so choosing silently would be inventing the feel of wheel-zoom.
   *
   * `injected.wheelZoomFactor` overrides it. The default is exponential, on the grounds that zoom is
   * multiplicative everywhere else in this module (`zoomIn` multiplies by a step, `getUnzoom` returns
   * a ratio) and that a linear delta would let one fast scroll drive the zoom negative.
   */
  const wheelZoomFactor = injected.wheelZoomFactor
    || ((delta, isNormalised) => ZOOM_STEP ** ((isNormalised ? delta : delta / WHEEL_DIVISOR)));

  function wheelToPosition(delta, x, y, isNormalised, callback) {
    return zoomToPosition(
      zoomLevel * wheelZoomFactor(delta, isNormalised),
      scaleToBackingStore(x), scaleToBackingStore(y),
      true, undefined, callback,
    );
  }

  /**
   * Fits the given ids — in practice the selection.
   *
   * RECOVERED from the chart controller, which pins both the signature and the behaviour:
   *
   * - artifact 15501 dispatches all three fit variants **by name through one function**,
   *   `p[name](model, animate, time, ids, callback, keepZoom)`, so `fitToSelection` takes exactly
   *   `fitToModel`'s parameter list;
   * - artifact 15498 is the chart-level wrapper, `fitToModel(model, animate, selection.get(), ...)` —
   *   so the *caller* supplies the selection and this function never reaches for it.
   *
   * That answers the question that made this look unrecoverable: it is not a variant that knows about
   * selection, it is `fitToModel` under a second name, existing because the dispatcher above selects
   * by name. Delegating is therefore the recovered behaviour rather than a fallback.
   *
   * The one residual: nothing proves the two are flag-for-flag identical, only that they share a
   * signature and a dispatcher. `injected.fitToSelection` overrides it if a difference ever turns up.
   */
  const fitToSelection = injected.fitToSelection
    || ((model, animate, time, ids, callback, keepZoom) => fitToModel(
      model, animate, time, ids, callback, keepZoom,
    ));

  reset();

  const viewport = {
    cancelScroll,
    fitExtents,
    fitModelHeight,
    fitToModel,
    fitToSelection,
    fitWorldExtents,
    fromOldSettings,
    fromSettingsDirect,
    getMaxItemZoom,
    setMaxZoom,
    getMaxZoom,
    getMinZoom,
    getUnzoom,
    getZoomScale,
    height,
    maybeScroll,
    offsetX,
    offsetXtoWebglPanX,
    offsetY,
    offsetYtoWebglPanY,
    pan,
    panBy,
    reset,
    scale: scaleToBackingStore,
    scaleFactor,
    setMaxItemZoom,
    setMinZoom,
    settings,
    setZoom,
    sw,
    viewToWorldDistance,
    viewToWorldX,
    viewToWorldY,
    w,
    wheelToPosition,
    width,
    worldExtentsToView,
    worldToViewDistance,
    worldToViewX,
    worldToViewY,
    x: worldToViewX,
    y: worldToViewY,
    worldCoordinates,
    zoom,
    zoomIn,
    zoomOut,
    zoomToPosition,
  };
  return viewport;
}
