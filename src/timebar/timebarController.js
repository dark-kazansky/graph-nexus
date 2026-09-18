/**
 * The time bar controller / facade.
 *
 * One closure owning everything the time bar component is made of: the model's ranges, the
 * primitive layer stack it paints into, the shadow-canvas hit tester, the animation runner that
 * drives playback and every range tween, the drag state machine, and the public API object that
 * the chart API (`VI`, artifact 23338, unported) and the input bindings in
 * `src/timebarPointer.js` both talk to.
 *
 * It does **not** construct its own collaborators. The composition site is `Tk` at artifact
 * 26090 (unported), which reads:
 *
 *   const settings = BE(), events = c(), model = Bk(events, legacyEvents, settings),
 *         drawing = mk(imageCache);
 *   let controller = WE(events, legacyEvents, model, drawing, settings, imageCache);
 *   lk(inputSource, {model, controller, legacyEvents, events});
 *
 * so the parameter list here is the artifact's, and `bindTimeBarInput` is called by `Tk` on the
 * returned facade rather than from inside it.
 *
 * PARTIAL PORT — eleven facade members have no surviving declaration and two internal
 * behaviours (zoom stepping, and the dead `Rt` equality helper) are unrecoverable. Both are
 * documented below and behind seams that throw rather than guess.
 *
 * Artifact provenance (test.js, region 24000-25999):
 *
 *   `WE` -> `createTimebarController`  (24538-24958)
 *
 * The range ends immediately before `function NE(t, e)` at 24959, which is
 * `handleClick` in src/timebarPointer.js — verified against that module's header.
 *
 * Inner functions, in artifact order:
 *
 *   `M`  -> `notifyHoverChanged`         `B`  -> `requestRedraw`
 *   `T`  -> `buildLayersAndShadow`       `R`  -> `preloadControlBarImages`
 *   `Y`  -> `buildCursorTable`           `D`  -> `privateInit`
 *   `O`  -> `privateSetSize`             `P`  -> `destroy`
 *   `F`  -> `setContainer`               `U`  -> `draw`
 *   `j`  -> `reapplyInnerRange`          `K`  -> `load`
 *   `H`  -> `merge`                      `Q`  -> `range`
 *   `q`  -> `removeItem`                 `$`  -> `play`
 *   `tt` -> `pan`                        `et` -> `zoom`
 *   `nt` -> `pause`                      `ot` -> `options`
 *   `it` -> `createAnimatedHeight`       `lt` -> `getPointerEventInfo`
 *   `ct` -> `startPlaybackAnimation`     `ut` -> `animateRangeTo`
 *   `dt` -> `animateInnerTo`             `ft` -> `setInnerRange`
 *   `ht` -> `animateOuterTo`             `yt` -> `createSliderDragger`
 *   `bt` -> `highlightAt`                `xt` -> `clearHighlight`
 *   `vt` -> `drawButtonHighlight`        `At` -> `goToNextPage`
 *   `wt` -> `createScrollDragger`        `Et` -> `stopDrag`
 *   `Ct` -> `zoomOnTimeSlot`             `St` -> `fit`
 *   `Lt` -> `midSlidersTime`             `Rt` -> `valuesEqual` (dead + corrupt, NOT REPRODUCED)
 *   `Yt` -> `zoomIn`                     `Zt` -> `zoomOut`
 *   `Dt` -> `setZoomBusy`                `Ot` -> `setPanBusy`
 *   `Ft` -> `doClickAction`              `Gt` -> `createInertDragger`
 *   `zt` -> `createDragger`              `Vt` -> `setCursorByType`
 *
 * Inner state and tables (not functions, listed so nothing in the region is unaccounted for):
 *
 *   `s`  -> `layers`                     `a`  -> `animationRunner`
 *   `l`  -> `pixelWidth`                 `c`  -> `pixelHeight`
 *   `u`  -> `createCanvas`               `d`  -> `canvasTarget`
 *   `f`  -> `onContainerMoved`           `h`  -> `setCursor`
 *   `g`  -> `playing`                    `p`  -> `panBusy`
 *   `m`  -> `zoomBusy`                   `y`  -> `pointer`
 *   `b`  -> `shadowHitTester`            `x`  -> `hoveredId`
 *   `v`  -> `activeDragger`              `A`  -> `hoveredRange`
 *   `I`  -> `triggerHover` (throttled `M`) `E` -> `lastHover`
 *   `k`  -> `CONTROL_BAR_BUTTON_IDS`     `C`  -> `animateBarHeight`
 *   `S`  -> `animateSelHeight`           `L`  -> `shadowCustomPrimitives`
 *   `rt` -> `CONTROL_BAR_IMAGE_NAMES`    `st` -> `CONTROL_BAR_IMAGE_NAMES_DARK`
 *   `Mt` -> `cursorByType`               `It` -> `DRAGGER_FACTORIES`
 *   `jt` -> `facade`
 *
 * Facade members whose declarations are erased from the artifact (no declaration exists
 * anywhere between 24538 and 24958; every one of them is named only by the returned object at
 * 24956). Each is recovered from its consumers, or left as a seam where nothing constrains it:
 *
 *   `Z`  -> `getCanvas`            `() => canvasTarget` — the only canvas the closure holds, and
 *                                  the value `setContainer`/`clearCanvas`/`drawToCanvas` use.
 *   `Nt` -> `getConfig`            `() => settings` — src/timebarPointer.js reads
 *                                  `getConfig().playingExtend`, `getConfig().options.sliders`,
 *                                  `.options.showExtend`, `.options.showPlay`; only the settings
 *                                  container carries all four.
 *   `Wt` -> `getActiveDragger`     `() => activeDragger` — `handleClick` tests it for truthiness
 *                                  and `stopDrag` clears the same binding.
 *   `V`  -> `isPlaying`            `() => playing`.
 *   `W`  -> `isPlayingExtend`      `() => playing && !!settings.playingExtend`, and
 *   `X`  -> `isPlayingFixed`       `() => playing && !settings.playingExtend`. Recovered as a
 *                                  pair from src/timebarDrawing.js `drawControlBar`, which picks
 *                                  `isPlayingFixed() ? 'pause' : 'play'` for the play button and
 *                                  `isPlayingExtend() ? 'pause' : 'playextend'` for the extend
 *                                  button. The two buttons are independent, so the predicates
 *                                  have to split on `playingExtend`, and both have to be false
 *                                  while stopped.
 *   `N`  -> `selectionRegExp`      `() => TIMEBAR_LINE_ID_PATTERN` — src/timebarDrawing.js does
 *                                  `hoveredId.match(controller.selectionRegExp())` and reads
 *                                  capture group 1 as a selection index, which is exactly what
 *                                  `/^_tbLine(.)/` provides, and it is the only selection-id
 *                                  pattern in scope (this closure uses it directly three times).
 *   `G`  -> `imageNames`           `() => CONTROL_BAR_IMAGE_NAMES` and
 *   `z`  -> `imageNamesDM`         `() => CONTROL_BAR_IMAGE_NAMES_DARK` — the two local tables at
 *                                  artifact 24798 are otherwise unreferenced except by
 *                                  `preloadControlBarImages`, the facade keys spell "dark mode",
 *                                  and the dark table's values are the `*DM.png` assets.
 *   `at` -> `hittest`              pass-through to the shadow tester's `test`. See the seam note.
 *   `Ut` -> `getWidgets`           SEAM. Nothing in the artifact or in `src/` constrains what a
 *                                  time bar widget is; the only `getWidgets` consumers
 *                                  (src/imageExporter.js, src/interactionController.js) are wired
 *                                  to the *chart* controller, not to this one. Throws unless
 *                                  supplied.
 *
 * Repaired call sites (corruption signatures 1, 3, 7, 9 and 16; each is quoted at its site)
 * ----------------------------------------------------------------------------------------
 * Every repair below pairs a corrupted call with a function in this same closure that is
 * otherwise **dead** — an unreferenced nested function is a lost call site, and the argument
 * shape that survived identifies which one.
 *
 *   24583 `const C = rt(t, nt, t => false), S = rt(t, nt, t => false)`
 *     -> `animateBarHeight = createAnimatedHeight(); animateSelHeight = createAnimatedHeight()`
 *     `rt` here resolves to module-scope `cloneValue` (artifact 243) whose three arguments are
 *     (value, keyFilter, deepFilter) — passing the event bus and the `pause` function to it is
 *     meaningless, and the results are handed to the drawing module as height easings. `it`
 *     (`createAnimatedHeight`) takes no arguments, is otherwise unreferenced, and returns exactly
 *     a `height => height` easing built on `createTween`. It is also declared *after* this
 *     statement, so the local name was shadowed at the point the minifier folded it.
 *
 *   24700 `i >>> 0 === parseFloat(i);` in `pan`
 *     -> `goToNextPage(direction, mergedOptions, callback)`
 *     `At` is dead, takes exactly (direction, options, callback), and its body is
 *     `const page = model.nextPage(direction); setInnerRange(page.t1, page.t2, options, callback)`.
 *     `pan` validates `direction` against `'forward'`/`'back'` immediately above and then
 *     discards a predicate over it.
 *
 *   24838 `xt() { mt.includes(-1); }`
 *     -> `highlightAt(-1, -1)`
 *     Corruption signature 9/16: the callee was folded onto an out-of-scope `mt` (no module-scope
 *     `mt` array exists; `audit:provenance` resolves the name only to unrelated bindings in
 *     comboPendingChanges and timebarModel). The surviving argument is `-1`, the pointer sentinel
 *     is `{x: -1, y: -1}` initialised at 24545, and `highlightAt` is the only writer of it. A
 *     "clear the highlight" function that restores the sentinel is the only reading that uses the
 *     surviving `-1`.
 *
 *   24855 `_tbLeft: 45 * mt.indexOf("t1"), _tbRight: 45 * mt.indexOf("t2")`
 *     -> `_tbLeft: createSliderDragger('t1'), _tbRight: createSliderDragger('t2')`
 *     Corruption signature 9 exactly as catalogued (`45 * mt.indexOf(ARG)`, lost callee). `yt`
 *     is dead, takes a single range-side key, reads `model.getInnerRange()[side]` and
 *     `model.setInnerRangeSide(side, ...)`, and returns a dragger with an `ew-resize` cursor —
 *     which is what the left and right slider grips need. The two surviving arguments are the two
 *     range-side keys.
 *
 *   24925 `v = Object.prototype.hasOwnProperty.call(n, e);`  (drag start was prevented)
 *     -> `activeDragger = createInertDragger(pointerEvent)`
 *     `hasOwnProperty.call(pointerEvent, legacyEvents)` is meaningless — `e` is the event bus, not
 *     a property name. `Gt` is dead and returns a null-object dragger (`type: null`, cursor
 *     `'auto'`, `dragMove` records only, `endDrag` empty). Installing it is what makes a prevented
 *     drag still swallow the following `dragmove`/`dragend`/`click`, since `handleClick` in
 *     src/timebarPointer.js suppresses a click whenever `getActiveDragger()` is truthy. `null`
 *     would leave `Gt` with no call site at all.
 *
 *   24880 `_tbplay` branch: `t * (Math.PI / 180);`  -> `play()`
 *   24883 `_tbplayextend` branch: `({extend: true} * (Math.PI / 180));` -> `play({extend: true})`
 *   24897 `_tbprev` branch: `"back" * (180 / Math.PI);`
 *     -> `pan('back', undefined, () => setPanBusy(false))`
 *   24900 `_tbnext` branch: `"forward" * (180 / Math.PI);`
 *     -> `pan('forward', undefined, () => setPanBusy(false))`
 *     Corruption signature 7 (call replaced by a radian conversion) in all four. The surviving
 *     left operand is the lost call's argument, which is direct evidence for the extend and
 *     prev/next branches. The prev/next callback is taken from the two zoom branches four lines
 *     below, which survive intact and show the identical `setBusy(true) … setBusy(false)` pairing
 *     around an animated call. For plain `_tbplay` the surviving operand is the button id, which
 *     is not an argument shape at all; `play()` with no argument is used because `play` already
 *     normalises `undefined` to `{}` and the branch sets `settings.playingExtend = false` itself.
 *
 * NOT REPRODUCED
 * --------------
 *   24865 `Rt` (`valuesEqual`) is dead **and** gutted: every right-hand operand of what is
 *   plainly a deep-equality helper has been folded to `midSlidersTime()`, its recursive call has
 *   been folded to `fit`, and the whole expression statement is discarded. Two of its three
 *   parameters are unused. Reconstructing it would mean inventing both operands and the call
 *   site. Quoted verbatim at its site below and not ported.
 *
 *   24868 `Yt`/`Zt` (`zoomIn`/`zoomOut`) are reduced to
 *   `true && isFinite(1) && Math.floor(1) === 1;` and the same with `-1`. The direction sign
 *   survives; the zoom centre, the ratio, and which callee consumed them do not. `zoomOnTimeSlot`
 *   takes five arguments and only one of them is visible here, so the step is an injected seam
 *   (`hooks.applyZoomStep`) that throws unless supplied. It is reached by `zoom('in'|'out')`, by
 *   the `_tbzoomin`/`_tbzoomout` buttons, and by nothing else — `handleWheel` in
 *   src/timebarPointer.js calls `zoomOnTimeSlot` directly and is unaffected.
 *
 * Dropped anti-tamper padding
 * ---------------------------
 *   24541 `var JV = new Date / 12755;` — time-bomb family A, catalogued in PROGRESS.md.
 *   24619 `var TE = 141017264 - JV; if (TE !== Math.abs(TE)) { return; } TE = 1;` — its guard,
 *         sitting at the head of `draw` between `clearCanvas` and `drawToCanvas`, so tripping it
 *         leaves the time bar permanently blank. `JV` is referenced only here, so the guard is
 *         dropped together with the declaration; `TE` is referenced only by the guard. This is
 *         the one behavioural difference from the artifact, and only for wall clocks after
 *         141017264 * 12755 ms.
 *   No `window["D" + …]` expression and no stray numeric array occurs in 24538-24958.
 *
 * Minifier name collisions resolved by naming
 * -------------------------------------------
 *   Inside `range` and `valuesEqual` the artifact calls `ht(...)` intending module-scope
 *   `Number.isNaN` (artifact 288), but this closure declares its own `function ht` — the outer
 *   range tween — which hoists and wins. As written, `range()` would call the tween with a
 *   timestamp. `Number.isNaN` is used here explicitly. Likewise `Tt` (`Number.isInteger`,
 *   artifact 306), `Pt` (`applyDefaults`, 329), `Bt` (`callSync`, 303), `J` (`reparentElement`,
 *   215), `_` (`forEachValue`, 222) and `rt` (`cloneValue`, 243) all collide with local names.
 */
import { applyDefaults, callSync, forEachValue, reparentElement, throttle } from '../chart/coreUtils.js';
import { clearAppliedFont } from '../chart/textMeasurement.js';
import { clearCanvas, drawToCanvas } from '../render/canvasRenderer.js';
import { drawSmoothArea } from './canvasSmoothArea.js';
import { createAnimation, createAnimationRunner, createTween } from '../core/animationQueue.js';
import { createShadowHitTester } from '../draggers/shadowHitTest.js';
import { createPointerEvent } from '../core/eventPayloads.js';
import { CURSOR_ASSETS } from '../export/cursorAssets.js';
import { toUtcTimestamp } from '../core/dateFormat.js';
import {
  TIMEBAR_BAR_LINE_ID,
  TIMEBAR_LINE_ID_PATTERN,
  createTimebarLayers,
  histogramBarHitPoint,
  histogramLineHitPoint,
  normaliseTimebarLineId,
} from './timebarOptions.js';

/**
 * `xE` (24282). Reinterprets a UTC timestamp's calendar fields as local time, so the public API
 * hands out `Date` objects whose local getters read as the UTC instant the model stores.
 *
 * Declared at module scope in the artifact and used only by this function and its neighbours in
 * the region, so it is kept local rather than exported from a shared module.
 *
 * @param {number} utcTimestamp
 * @returns {Date}
 */
function utcTimestampToLocalDate(utcTimestamp) {
  const asUtc = new Date(utcTimestamp);
  return new Date(
    asUtc.getUTCFullYear(),
    asUtc.getUTCMonth(),
    asUtc.getUTCDate(),
    asUtc.getUTCHours(),
    asUtc.getUTCMinutes(),
    asUtc.getUTCSeconds(),
    asUtc.getUTCMilliseconds(),
  );
}

/**
 * `kE` (24377). The inverse of `utcTimestampToLocalDate`: reads a `Date`'s local fields as though
 * they were UTC, or rounds a number. Returns `undefined` for anything else, which is how `range`
 * can validate its arguments before converting them.
 *
 * @param {Date|number} dateOrTimestamp
 * @returns {number|undefined}
 */
function localDateToUtcTimestamp(dateOrTimestamp) {
  if (dateOrTimestamp instanceof Date) {
    return Date.UTC(
      dateOrTimestamp.getFullYear(),
      dateOrTimestamp.getMonth(),
      dateOrTimestamp.getDate(),
      dateOrTimestamp.getHours(),
      dateOrTimestamp.getMinutes(),
      dateOrTimestamp.getSeconds(),
      dateOrTimestamp.getMilliseconds(),
    );
  }
  if (typeof dateOrTimestamp === 'number') return Math.round(dateOrTimestamp);
  return undefined;
}

/** The `type` option value that swaps the histogram for a smoothed area. */
const AREA_TYPE = 'area';

/** Artifact 24586: the eight control-bar button ids, used as a membership set. */
const CONTROL_BAR_BUTTON_IDS = {
  _tbfit: 1,
  _tbzoomout: 1,
  _tbzoomin: 1,
  _tbprev: 1,
  _tbpause: 1,
  _tbplay: 1,
  _tbplayextend: 1,
  _tbnext: 1,
};

/** Artifact 24798. Light-theme control-bar assets, keyed by button name. */
const CONTROL_BAR_IMAGE_NAMES = {
  play: 'TBPlay.png',
  pause: 'TBPause.png',
  next: 'TBNext.png',
  prev: 'TBPrev.png',
  fit: 'TBFit.png',
  playextend: 'TBPlayExtend.png',
  zoomin: 'TBZoomIn.png',
  zoomout: 'TBZoomOut.png',
};

/** Artifact 24798. Dark-theme ("DM") control-bar assets. */
const CONTROL_BAR_IMAGE_NAMES_DARK = {
  play: 'TBPlayDM.png',
  pause: 'TBPauseDM.png',
  next: 'TBNextDM.png',
  prev: 'TBPrevDM.png',
  fit: 'TBFitDM.png',
  playextend: 'TBPlayExtendDM.png',
  zoomin: 'TBZoomInDM.png',
  zoomout: 'TBZoomOutDM.png',
};

/**
 * The date the artifact hard-codes as the lower bound of the initial inner range, at 24606:
 * `Date.UTC(new Date(2011, 4, 6).getFullYear(), … .getMilliseconds())` written out field by
 * field, which is `toUtcTimestamp(new Date(2011, 4, 6))`. Kept as the local-calendar date it is.
 */
const INITIAL_RANGE_START_DATE = () => new Date(2011, 4, 6);

/** Builds a seam that reports its own absence instead of silently doing nothing. */
function unsupplied(name, detail) {
  return () => {
    throw new Error(
      `timebarController: \`${name}\` is erased from the source artifact and was not injected. ${detail}`,
    );
  };
}

/**
 * @typedef {object} TimebarControllerHooks
 * @property {Function} [applyZoomStep] `(directionSign, options, callback) => void`. Performs one
 *   zoom step in or out. Artifact `Yt`/`Zt` (24868) survive only as their direction sign; see the
 *   NOT REPRODUCED note. Throws unless supplied.
 * @property {Function} [getWidgets] `() => *`. Artifact `Ut`, erased with no surviving consumer.
 *   Throws unless supplied.
 */

/**
 * Builds the time bar controller.
 *
 * @param {{fire: function(string, object): void,
 *          privateFire: function(string): void}} events modern event bus
 * @param {{trigger: function(...*): (boolean|undefined)}} legacyEvents positional-argument bus
 * @param {object} model `createTimebarModel` (src/timebarModel.js, artifact `Bk`)
 * @param {{generate: Function}} drawing `createTimeBarDrawing` (src/timebarDrawing.js, `mk`)
 * @param {object} settings `createTimebarOptions` (src/timebarOptions.js, `BE`)
 * @param {{get: Function, hasPendingImages: function(): boolean,
 *          destroy: function(): void, createImageLookup: Function}} imageStore
 * @param {TimebarControllerHooks} [hooks]
 * @returns {object} the time bar's public + private facade
 */
export function createTimebarController(
  events,
  legacyEvents,
  model,
  drawing,
  settings,
  imageStore,
  hooks = {},
) {
  const applyZoomStep =
    hooks.applyZoomStep
    || unsupplied(
      'applyZoomStep',
      'Artifact 24868 preserves only the direction sign of zoomIn/zoomOut, not the zoom centre '
        + 'or ratio. Supply `(directionSign, options, callback) => void`.',
    );
  const getWidgetsHook =
    hooks.getWidgets
    || unsupplied('getWidgets', 'No consumer in the artifact constrains its return value.');

  /** The primitive layer stack, rebuilt on every resize. `s`. */
  let layers;

  /** Drives playback, range tweens and the two height easings. `a`. */
  const animationRunner = createAnimationRunner(requestRedraw);

  /** Canvas pixel size, as last given to `buildLayersAndShadow`. `l`, `c`. */
  let pixelWidth;
  let pixelHeight;

  /** The canvas context wrapper painted into. `d`. */
  let canvasTarget;

  /** `(width, height, isShadow, contextAttributes) => canvasWrapper`. `u`. */
  let createCanvas;

  /** `(cursor) => void`, supplied by the host. `h`. */
  let setCursor = () => {};

  /** Called after the canvas element is reparented. `f`. */
  let onContainerMoved;

  /** Playback state. `g`, `p`, `m`. */
  let playing = false;
  let panBusy = false;
  let zoomBusy = false;

  /** Pointer position, `-1/-1` when outside. `y`. */
  const pointer = { x: -1, y: -1 };

  /** The shadow-canvas hit tester. `b`. */
  let shadowHitTester;

  /** Id currently under the pointer, and the time range it resolves to. `x`, `A`. */
  let hoveredId;
  let hoveredRange = null;

  /** The live drag, or null. `v`. */
  let activeDragger = null;

  /**
   * Last hover reported, so a re-hover of the same id/range/group stays quiet. `E`.
   *
   * Declared after `notifyHoverChanged` in the artifact; it is only read when a hover fires.
   */
  const lastHover = { lastId: null, lastRange: null, lastGroupIndex: null };

  /**
   * `M`. Fires `hover` on both buses, but only when something actually changed: a different id, a
   * different hovered range, or — for a repeat of the same id — a different group index.
   *
   * @param {string|null} id
   * @param {object} info the payload from `getPointerEventInfo`
   */
  function notifyHoverChanged(id, info) {
    const {
      type,
      index,
      value,
      tooltipX,
      tooltipY,
      rangeStart,
      rangeEnd,
      groupIndex,
      groupValues,
    } = info;
    const rangeChanged =
      !hoveredRange
      || !lastHover.lastRange
      || hoveredRange.t1 !== lastHover.lastRange.t1
      || hoveredRange.t2 !== lastHover.lastRange.t2;
    const idChanged = id !== lastHover.lastId;
    const normalisedGroupIndex = groupIndex !== null && groupIndex !== undefined ? groupIndex : null;
    if (idChanged || rangeChanged || (!idChanged && normalisedGroupIndex !== lastHover.lastGroupIndex)) {
      legacyEvents.trigger(
        'hover',
        type,
        index,
        value,
        tooltipX,
        tooltipY,
        rangeStart,
        rangeEnd,
        groupIndex,
        groupValues,
      );
      events.fire('hover', info);
    }
    lastHover.lastId = id;
    lastHover.lastRange = hoveredRange;
    lastHover.lastGroupIndex = normalisedGroupIndex;
  }

  /** `I`. Hover is throttled at the configured interval rather than fired per pointer move. */
  const triggerHover = throttle(notifyHoverChanged, settings.hoverTime);

  /**
   * `L`. Custom shadow-canvas painters, handed to both the layer stack and `drawToCanvas` so a
   * smooth area is hit-tested against its real silhouette rather than a bounding box.
   */
  const shadowCustomPrimitives = { smootharea: drawSmoothArea };

  /** `B`. */
  function requestRedraw() {
    events.privateFire('redraw');
  }

  /**
   * `T`. Rebuilds the layer stack, the model's pixel size and the shadow hit tester for a new
   * canvas size. The shadow canvas is created with `willReadFrequently`, since every hit test
   * reads a pixel back out of it.
   *
   * @param {object} newCanvasTarget
   * @param {number} width
   * @param {number} height
   */
  function buildLayersAndShadow(newCanvasTarget, width, height) {
    layers = createTimebarLayers();
    canvasTarget = newCanvasTarget;
    pixelWidth = width;
    pixelHeight = height;
    model.setSize(width, height);
    const shadowCanvas = createCanvas(pixelWidth, pixelHeight, true, { willReadFrequently: true });
    shadowHitTester = createShadowHitTester(shadowCanvas.context2d, newCanvasTarget, null, null);
    layers.setShadowColourMap(shadowHitTester.getShadowColourMap());
    layers.setShadowCustomCanvasPrimitives(shadowCustomPrimitives);
  }

  /**
   * `R`. Warms the image store for both control-bar themes, then asks for a redraw so the bar
   * repaints as the assets land.
   */
  function preloadControlBarImages() {
    forEachValue(CONTROL_BAR_IMAGE_NAMES, assetName => {
      imageStore.get(CURSOR_ASSETS[assetName], false, true);
    });
    forEachValue(CONTROL_BAR_IMAGE_NAMES_DARK, assetName => {
      imageStore.get(CURSOR_ASSETS[assetName], false, true);
    });
    requestRedraw();
  }

  /** `Mt`. Cursor to use per hit-test type, filled in by `buildCursorTable`. */
  const cursorByType = {};

  /**
   * `Y`. The slider grips get the open-hand cursor; every control-bar button gets `pointer`.
   * Keys are the hit-test type names, i.e. the ids with their `_tb` prefix removed.
   */
  function buildCursorTable() {
    const grabCursor = `url("${CURSOR_ASSETS['openhand.png']}"), pointer`;
    cursorByType.left = grabCursor;
    cursorByType.right = grabCursor;
    forEachValue(CONTROL_BAR_BUTTON_IDS, (unusedFlag, buttonId) => {
      const typeName = buttonId.replace('_tb', '');
      cursorByType[typeName] = 'pointer';
    });
  }

  /**
   * `D`. One-time setup. The initial inner range runs from a fixed 2011-05-06 to now, which the
   * first `load`/`range` call replaces; it exists so the scale has something to draw before any
   * data arrives.
   *
   * @param {object} newCanvasTarget
   * @param {number} width
   * @param {number} height
   * @param {Function} createCanvasFn
   * @param {Function} setCursorFn
   * @param {Function} onContainerMovedFn
   */
  function privateInit(
    newCanvasTarget,
    width,
    height,
    createCanvasFn,
    setCursorFn,
    onContainerMovedFn,
  ) {
    createCanvas = createCanvasFn;
    setCursor = setCursorFn;
    onContainerMoved = onContainerMovedFn;
    buildCursorTable();
    buildLayersAndShadow(newCanvasTarget, width, height);
    model.setInner(toUtcTimestamp(INITIAL_RANGE_START_DATE()), toUtcTimestamp(new Date()));
    preloadControlBarImages();
  }

  /**
   * `O`. Resize. The cached font state is dropped because the new context has none, and the inner
   * range is re-applied afterwards so the new pixel width re-derives the scale — quietly, since a
   * resize is not a range change.
   *
   * @param {object} newCanvasTarget
   * @param {number} width
   * @param {number} height
   */
  function privateSetSize(newCanvasTarget, width, height) {
    clearAppliedFont();
    const currentRange = range();
    buildLayersAndShadow(newCanvasTarget, width, height);
    range(currentRange.dt1, currentRange.dt2, { animate: false, quiet: true });
  }

  /** `P`. */
  function destroy() {
    setContainer(null);
    layers.destroy();
    imageStore.destroy();
    layers = null;
    canvasTarget = null;
  }

  /**
   * `F`. Moves the canvas element into a new parent, or detaches it when passed null.
   *
   * @param {Element|null} container
   */
  function setContainer(container) {
    reparentElement(canvasTarget.canvas, container, onContainerMoved);
  }

  /**
   * `U`. Paints one frame — but only once every control-bar image has loaded; while any is still
   * pending it asks to be called again instead, so the bar never appears with holes in it.
   *
   * @param {boolean} shouldDraw
   */
  function draw(shouldDraw) {
    if (!shouldDraw) return;
    if (imageStore.hasPendingImages()) {
      requestRedraw();
      return;
    }
    layers.resetExtras();
    drawing.generate(facade, model, canvasTarget, layers, settings, pointer, hoveredId);
    clearCanvas(canvasTarget);
    // 24619: the `JV` time-bomb guard sat here and returned before the draw. Dropped; see header.
    drawToCanvas(
      layers,
      canvasTarget,
      undefined,
      null,
      {},
      false,
      false,
      null,
      false,
      0,
      0,
      undefined,
      imageStore,
      shadowCustomPrimitives,
    );
    shadowHitTester.dirty();
  }

  /**
   * `j`. Re-applies the current inner range without announcing a change, which is how a data
   * mutation gets the bars rebuilt.
   *
   * @param {Function} [callback]
   */
  function reapplyInnerRange(callback) {
    const innerRange = model.getInnerRange();
    return setInnerRange(innerRange.t1, innerRange.t2, { quiet: true }, callback);
  }

  /**
   * `K`.
   *
   * @param {Array|object} items
   * @param {Function} [callback]
   */
  function load(items, callback) {
    model.load(items);
    return reapplyInnerRange(callback);
  }

  /**
   * `H`.
   *
   * @param {Array|object} items
   * @param {Function} [callback]
   */
  function merge(items, callback) {
    model.merge(items);
    return reapplyInnerRange(callback);
  }

  /**
   * `Q`. Reads or sets the inner range. With no arguments it answers with local-time `Date`s;
   * with two it validates them, converts, clamps through the model and applies the result.
   *
   * @param {Date|number} [dt1]
   * @param {Date|number} [dt2]
   * @param {{animate?: boolean, quiet?: boolean, time?: number}} [rangeOptions]
   * @param {Function} [callback]
   * @returns {{dt1: Date, dt2: Date}|undefined}
   */
  function range(dt1, dt2, rangeOptions, callback) {
    if (arguments.length === 0) {
      const innerRange = model.getInnerRange();
      return {
        dt1: utcTimestampToLocalDate(innerRange.t1),
        dt2: utcTimestampToLocalDate(innerRange.t2),
      };
    }
    if (dt1 === null || dt1 === undefined || dt2 === null || dt2 === undefined) {
      throw new Error('range error: both dt1 and dt2 dates must be passed.');
    }
    // `ht` in the artifact is module-scope `Number.isNaN`, shadowed here by the outer-range
    // tween; `Tt` is `Number.isInteger`. See the collision note in the header.
    const isDateOrTimestamp = value =>
      (Object.prototype.toString.call(value) === '[object Date]' && !Number.isNaN(value.getTime()))
      || Number.isInteger(value);
    if (!isDateOrTimestamp(dt1) || !isDateOrTimestamp(dt2)) {
      throw new Error('range error: both dt1 and dt2 must be dates, timestamps or ranges.');
    }
    const mergedOptions = applyDefaults(rangeOptions, { animate: true });
    const t1 = localDateToUtcTimestamp(dt1);
    const t2 = localDateToUtcTimestamp(dt2);
    const limited = model.limitInnerRange(t1, t2, true);
    setInnerRange(limited.t1, limited.t2, mergedOptions, callback);
    return undefined;
  }

  /**
   * `q`.
   *
   * @param {string} id
   */
  function removeItem(id) {
    model.removeItem(id);
    reapplyInnerRange();
  }

  /**
   * `$`. Starts playback. `extend` grows the range from its end rather than sliding it.
   *
   * @param {{extend?: boolean}} [playOptions]
   */
  function play(playOptions) {
    const options = playOptions || {};
    const mode = options.extend ? 'extend' : 'normal';
    legacyEvents.trigger('play', mode);
    events.fire('play', { type: mode });
    startPlaybackAnimation(options);
  }

  /**
   * `tt`. Steps the inner range one page forward or back.
   *
   * @param {'forward'|'back'} [direction]
   * @param {object} [panOptions]
   * @param {Function} [callback]
   */
  function pan(direction, panOptions, callback) {
    const mergedOptions = applyDefaults(panOptions, { animate: true });
    const resolvedDirection = direction || 'forward';
    if (resolvedDirection !== 'forward' && resolvedDirection !== 'back') {
      throw new Error(`Timebar.pan: Invalid direction option (${resolvedDirection}) passed.`);
    }
    // 24700 read `resolvedDirection >>> 0 === parseFloat(resolvedDirection);`. Repaired; see header.
    goToNextPage(resolvedDirection, mergedOptions, callback);
  }

  /**
   * `et`.
   *
   * @param {'in'|'out'|'fit'} how
   * @param {object} [zoomOptions]
   * @param {Function} [callback]
   */
  function zoom(how, zoomOptions, callback) {
    switch (how) {
      case 'in':
        zoomIn(zoomOptions, callback);
        break;
      case 'out':
        zoomOut(zoomOptions, callback);
        break;
      case 'fit':
        fit(zoomOptions, callback);
        break;
      default:
        throw new Error(`Timebar.zoom: Invalid how option (${how}) passed.`);
    }
  }

  /** `nt`. Also the animation's own way of reporting that it ran out of range. */
  function pause() {
    playing = false;
    settings.playingExtend = false;
    legacyEvents.trigger('pause');
    events.fire('pause');
  }

  /**
   * `ot`. Reads or updates options. `_showShadowCanvas` is a debug switch that mirrors the shadow
   * canvas onto the visible one.
   *
   * @param {object} [newOptions]
   * @param {Function} [callback]
   * @returns {object} the current options
   */
  function options(newOptions, callback) {
    if (newOptions) {
      settings.setOptions(newOptions);
      model.updateOptions();
      if (typeof newOptions === 'object' && newOptions && '_showShadowCanvas' in newOptions) {
        shadowHitTester.debugCanvas(newOptions._showShadowCanvas ? canvasTarget : null);
      }
      requestRedraw();
    }
    callSync(callback);
    return settings.getOptions();
  }

  /**
   * `it`. Builds one animated height accessor: calling it with a height either tweens towards
   * that height (when `heightChange.animate` is on and a height has been seen already) or snaps
   * to it, and in both cases answers with the height to draw at right now.
   *
   * @returns {(height: number) => number}
   */
  function createAnimatedHeight() {
    let currentHeight = null;
    // Deliberately a `function`, not an arrow: `createTween` reads through the accessor with no
    // argument and writes through it with one, and the artifact distinguishes the two with
    // `arguments.length`, which an arrow would resolve to the enclosing scope.
    const tweenTo = createTween(animationRunner, function heightAccessor(nextHeight) {
      if (arguments.length === 0) return currentHeight;
      currentHeight = nextHeight;
      return undefined;
    });
    return targetHeight => {
      if (settings.options.heightChange.animate && currentHeight !== null) {
        tweenTo(targetHeight, settings.options.heightChange.time);
      } else {
        currentHeight = targetHeight;
      }
      return currentHeight;
    };
  }

  /** `C`, `S`. Bar and selection heights ease independently. See the 24583 repair note. */
  const animateBarHeight = createAnimatedHeight();
  const animateSelHeight = createAnimatedHeight();

  /**
   * `lt`. Resolves a pointer position into everything an event payload needs: the hit type, the
   * hovered time range, and — over a bar or an area — the value under the pointer and the anchor
   * the tooltip should hang from.
   *
   * @param {{id: string|null, x: number, y: number}} pointerPosition
   * @returns {object} hover/click info
   */
  function getPointerEventInfo(pointerPosition) {
    const { id, x, y } = pointerPosition;
    hoveredId = id;
    const overBarArea = () =>
      model.inMainBarOrHistogram(x, y) || (!!hoveredId && TIMEBAR_LINE_ID_PATTERN.test(hoveredId));
    if (overBarArea()) {
      hoveredRange = model.findRange(x, y);
      if (settings.options.type === AREA_TYPE && hoveredRange.bar === 'histogram') {
        // A smooth area has no discrete bar, so the "range" is the one pixel under the pointer.
        hoveredRange.t1 = model.xtot(x);
        hoveredRange.t2 = model.xtot(x + 1);
      }
    }
    let rangeStart;
    let rangeEnd;
    let index;
    let value;
    let groupIndex;
    let groupValues;
    let tooltipX = x;
    let tooltipY = y;
    let type = null;
    const overHistogramBar = hoveredRange && hoveredRange.bar === 'histogram';
    if (overBarArea()) {
      rangeStart = utcTimestampToLocalDate(hoveredRange.t1);
      rangeEnd = utcTimestampToLocalDate(hoveredRange.t2);
      type = overHistogramBar ? null : 'scale';
    }
    if (
      hoveredId === TIMEBAR_BAR_LINE_ID
      || (!!hoveredId && TIMEBAR_LINE_ID_PATTERN.test(hoveredId))
    ) {
      type = settings.options.type === AREA_TYPE ? 'area' : 'bar';
      if (hoveredId !== TIMEBAR_BAR_LINE_ID) {
        type = 'selection';
        index = +hoveredId.match(TIMEBAR_LINE_ID_PATTERN)[1];
        if (!overHistogramBar) {
          // A selection line can be hit above the bars, so re-resolve against the histogram row.
          hoveredRange = model.findRange(x, y, 'histogram');
          rangeStart = utcTimestampToLocalDate(hoveredRange.t1);
          rangeEnd = utcTimestampToLocalDate(hoveredRange.t2);
        }
      }
      const hitPoint =
        settings.options.type === AREA_TYPE
          ? histogramLineHitPoint(model.getSmoothArea(), model.getBounds(), hoveredId, x)
          : histogramBarHitPoint(model.getHistogram(), model.getBounds(), hoveredId, index, x, y);
      tooltipX = hitPoint.x;
      tooltipY = hitPoint.y;
      value = hitPoint.v;
      if (settings.options.type === AREA_TYPE) {
        groupIndex = undefined;
        groupValues = undefined;
      } else {
        groupIndex = hitPoint.groupIndex;
        groupValues = hitPoint.groupValues;
      }
    }
    // Anything else identified by id — a control-bar button, a slider — reports its bare name.
    if (!type && hoveredId) {
      type = (hoveredId.indexOf('_tb') === 0 ? hoveredId.substr(3) : hoveredId).toLowerCase();
    }
    return {
      type,
      index,
      value,
      tooltipX,
      tooltipY,
      rangeStart,
      rangeEnd,
      groupIndex,
      groupValues,
    };
  }

  /**
   * `ct`. Installs the playback animation, once. Each frame offsets the ranges by the play speed
   * scaled to the elapsed time; the animation stops itself when the model refuses to move further,
   * and reports a `pause` only in that case — a user-requested stop has already fired one.
   *
   * @param {{extend?: boolean}} playOptions
   */
  function startPlaybackAnimation(playOptions) {
    settings.playingExtend = !!playOptions.extend;
    if (playing) return;
    playing = true;
    animationRunner.push(
      createAnimation(elapsedMs => {
        const moved = model.offsetRanges(
          Math.floor(
            model.getTimeRate()
              * (settings.options.playSpeed || settings.defaultPlaySpeed)
              * (elapsedMs / 1e3),
          ),
          !!settings.playingExtend,
        );
        if (!playing || !moved) {
          playing = false;
          settings.playingExtend = false;
          if (!moved) {
            legacyEvents.trigger('pause');
            events.fire('pause');
          }
          return false;
        }
        model.triggerTimeBarChanged('range');
        return true;
      }),
    );
  }

  /**
   * `ut`. Tweens a range's two ends towards a target over a fixed duration, writing through the
   * supplied setter each frame. Progress is time-based, so a dropped frame is caught up rather
   * than skipped.
   *
   * @param {{t1: number, t2: number}} fromRange
   * @param {function(number, number): void} applyRange
   * @param {number} toT1
   * @param {number} toT2
   * @param {{time?: number, quiet?: boolean}} [tweenOptions]
   * @param {Function} [callback]
   */
  function animateRangeTo(fromRange, applyRange, toT1, toT2, tweenOptions, callback) {
    const startT1 = fromRange.t1;
    const startT2 = fromRange.t2;
    const deltaT1 = toT1 - startT1;
    const deltaT2 = toT2 - startT2;
    const mergedOptions = tweenOptions || {};
    const duration = mergedOptions.time || settings.defaultAnimationTime;
    let remaining = duration;
    animationRunner.push(
      createAnimation(elapsedMs => {
        remaining = Math.max(0, remaining - elapsedMs);
        const progress = 1 - remaining / duration;
        applyRange(startT1 + deltaT1 * progress, startT2 + deltaT2 * progress);
        if (remaining <= 0) {
          if (!mergedOptions.quiet) model.triggerTimeBarChanged('range');
          callSync(callback);
        }
        return remaining > 0;
      }),
    );
  }

  /**
   * `dt`. Animates the inner range, clamped to what the model allows.
   *
   * @param {number} t1
   * @param {number} t2
   * @param {object} [tweenOptions]
   * @param {Function} [callback]
   */
  function animateInnerTo(t1, t2, tweenOptions, callback) {
    const limited = model.limitInnerRange(t1, t2);
    animateRangeTo(
      model.getInnerRange(),
      model.setInner,
      limited.t1,
      limited.t2,
      tweenOptions,
      callback,
    );
  }

  /**
   * `ft`. The single path every range change goes through: animate, or set and announce.
   *
   * @param {number} t1
   * @param {number} t2
   * @param {{animate?: boolean, quiet?: boolean, time?: number}} rangeOptions
   * @param {Function} [callback]
   */
  function setInnerRange(t1, t2, rangeOptions, callback) {
    if (rangeOptions.animate) {
      animateInnerTo(t1, t2, rangeOptions, callback);
      return;
    }
    model.setInner(t1, t2);
    if (!rangeOptions.quiet) model.triggerTimeBarChanged('range');
    callSync(callback);
  }

  /**
   * `ht`. The outer (visible) range equivalent, used when releasing a fixed slider.
   *
   * @param {number} t1
   * @param {number} t2
   * @param {object} [tweenOptions]
   * @param {Function} [callback]
   */
  function animateOuterTo(t1, t2, tweenOptions, callback) {
    animateRangeTo(model.getOuterRange(), model.setOuter, t1, t2, tweenOptions, callback);
  }

  /**
   * `yt`. Builds the dragger for one slider grip. The grab offset is captured at drag start so
   * the grip does not jump to the cursor, and each move clamps against the model's side limits.
   *
   * With `sliders: 'fixed'` the grips stay put and the outer range moves instead, so releasing
   * one eases the outer range back out around the new inner range.
   *
   * @param {'t1'|'t2'} side
   * @returns {(dragStart: {x: number}) => object} dragger factory
   */
  function createSliderDragger(side) {
    return dragStart => {
      const { x: startX } = dragStart;
      const startTime = model.getInnerRange()[side];
      const grabOffset = startX - model.ttox(startTime);
      let lastProps = dragStart;
      return {
        type: 'slider',
        getCursor: () => 'ew-resize',
        setLastProps: props => {
          lastProps = props;
        },
        getLastProps: () => lastProps,
        dragMove: props => {
          lastProps = props;
          const limits = model.getSideLimits(side);
          model.setInnerRangeSide(
            side,
            Math.min(limits.max, Math.max(limits.min, model.xtot(props.x - grabOffset))),
          );
          model.triggerTimeBarChanged('range');
          setCursor('ew-resize');
        },
        endDrag: cancelled => {
          if (cancelled) model.setInnerRangeSide(side, startTime);
          if (settings.options.sliders === 'fixed') {
            const innerRange = model.getInnerRange();
            const margin = (innerRange.t2 - innerRange.t1) * settings.fixedSideFactor;
            animateOuterTo(innerRange.t1 - margin, innerRange.t2 + margin, {
              time: settings.sliderReleaseTime,
            });
          }
        },
      };
    };
  }

  /**
   * `bt`. Records the pointer position, redrawing only when it actually moved.
   *
   * @param {number} x
   * @param {number} y
   */
  function highlightAt(x, y) {
    if (pointer.x !== x || pointer.y !== y) {
      pointer.x = x;
      pointer.y = y;
      requestRedraw();
    }
  }

  /** `xt`. Restores the off-canvas sentinel. Artifact read `mt.includes(-1)`; see header. */
  function clearHighlight() {
    highlightAt(-1, -1);
  }

  /** `vt`. Redraws only if a control-bar button is, or just was, under the pointer. */
  function drawButtonHighlight() {
    if (
      (hoveredId && hoveredId in CONTROL_BAR_BUTTON_IDS)
      || (lastHover.lastId && lastHover.lastId in CONTROL_BAR_BUTTON_IDS)
    ) {
      requestRedraw();
    }
  }

  /**
   * `At`. One page step. See the 24700 repair note.
   *
   * @param {'forward'|'back'} direction
   * @param {object} pageOptions
   * @param {Function} [callback]
   */
  function goToNextPage(direction, pageOptions, callback) {
    const page = model.nextPage(direction);
    setInnerRange(page.t1, page.t2, pageOptions, callback);
  }

  /**
   * `wt`. The dragger for scrolling the bar itself. Every move recomputes the offset from the
   * drag's *origin* rather than from the previous frame, so rounding cannot accumulate; the
   * `+ (startT1 - current.t1)` term cancels whatever the last frame applied.
   *
   * With `sliders: 'free'` the sliders move and the background stays, so the drag inverts.
   *
   * @param {{x: number}} dragStart
   * @returns {object} dragger
   */
  function createScrollDragger(dragStart) {
    const { x: startX } = dragStart;
    const startT1 = model.getInnerRange().t1;
    let lastProps = dragStart;
    return {
      type: 'scroll',
      getCursor: () => 'move',
      setLastProps: props => {
        lastProps = props;
      },
      getLastProps: () => lastProps,
      dragMove: props => {
        lastProps = props;
        let offset = Math.floor((startX - props.x) * model.getTimeRate());
        if (settings.options.sliders === 'free') offset *= -1;
        model.offsetRanges(offset + (startT1 - model.getInnerRange().t1));
        model.triggerTimeBarChanged('range');
      },
      endDrag: cancelled => {
        if (cancelled) model.offsetRanges(startT1 - model.getInnerRange().t1);
      },
    };
  }

  /**
   * `It`. Which dragger each draggable id installs. Everything but the two grips scrolls.
   * The grip entries are the 24855 repair; see header.
   */
  const DRAGGER_FACTORIES = {
    _tbBar: createScrollDragger,
    _tbSlider: createScrollDragger,
    _tbHisto: createScrollDragger,
    _tbLine: createScrollDragger,
    _tbMain: createScrollDragger,
    _tbMajor: createScrollDragger,
    _tbMinor: createScrollDragger,
    _tbLeft: createSliderDragger('t1'),
    _tbRight: createSliderDragger('t2'),
  };

  /**
   * `Et`. Ends the live drag. The legacy bus can veto the drop, in which case the dragger is told
   * to roll back; `dragcomplete` fires either way, after the dragger has settled.
   */
  function stopDrag() {
    if (!activeDragger) return;
    const lastProps = activeDragger.getLastProps();
    const legacyVetoed = legacyEvents.trigger(
      'dragend',
      activeDragger.type,
      lastProps.x,
      lastProps.y,
    );
    const dragEndEvent = createPointerEvent(lastProps, getPointerEventInfo(lastProps));
    events.fire('drag-end', dragEndEvent);
    activeDragger.endDrag(legacyVetoed || dragEndEvent.defaultPrevented);
    legacyEvents.trigger('dragcomplete', activeDragger.type, lastProps.x, lastProps.y);
    activeDragger = null;
    setCursor('auto');
  }

  /**
   * `Ct`. Zooms about a time, keeping that time at the same fraction across the bar — so a wheel
   * zoom holds the point under the cursor still.
   *
   * @param {number} directionSign positive zooms in
   * @param {number} aboutTime
   * @param {number} [ratio] defaults to 0.5
   * @param {object} [zoomOptions]
   * @param {Function} [callback]
   */
  function zoomOnTimeSlot(directionSign, aboutTime, ratio, zoomOptions, callback) {
    const mergedOptions = applyDefaults(zoomOptions, { animate: true, time: 200 });
    const resolvedRatio = ratio || 0.5;
    const scale = directionSign > 0 ? resolvedRatio : 1 / resolvedRatio;
    const innerRange = model.getInnerRange();
    let t1 = innerRange.t1;
    let t2 = innerRange.t2;
    const span = t2 - t1;
    const scaledSpan = span * scale;
    const anchorFraction = (aboutTime - innerRange.t1) / (innerRange.t2 - innerRange.t1);
    t1 = Math.floor(t1 - (scaledSpan - span) * anchorFraction);
    t2 = Math.floor(t2 + (scaledSpan - span) * (1 - anchorFraction));
    setInnerRange(t1, t2, mergedOptions, callback);
  }

  /**
   * `St`. Fits the range to the data, or to the given ids. The result is snapped so the histogram
   * shows whole bars. With nothing to fit to, the callback still runs.
   *
   * @param {{id?: string|Array}} [fitOptions]
   * @param {Function} [callback]
   */
  function fit(fitOptions, callback) {
    let fitted = fitOptions && fitOptions.id ? model.getRangeForIds(fitOptions.id) : model.dataRange();
    if (fitted) {
      fitted = model.fitHistogramBarsExactly(fitted);
      range(fitted.t1, fitted.t2, fitOptions, callback);
    } else {
      callSync(callback);
    }
  }

  /** `Lt`. The midpoint between the sliders — the anchor a keyboard or button zoom uses. */
  function midSlidersTime() {
    const innerRange = model.getInnerRange();
    return (innerRange.t1 + innerRange.t2) / 2;
  }

  /*
   * `Rt` (24865) is NOT REPRODUCED. Quoted verbatim from the artifact:
   *
   *   function Rt(t, e, n) {
   *     undefined === t && undefined === Lt() || (!(!ht(t) || !ht(Lt()) || "number" != typeof t
   *       || "number" != typeof Lt()) || (Array.isArray(t) && Array.isArray(Lt())
   *       ? t.length === Lt().length && t.every((t, n) => St(t, Lt()[n]))
   *       : t instanceof Date && Lt() instanceof Date
   *         ? t.getTime() === Lt().getTime() : t === Lt()));
   *   }
   *
   * A deep-equality helper in which every right-hand operand has been folded to `midSlidersTime()`
   * and the recursive call to `fit`. It is dead, its two remaining parameters are unused, and its
   * one expression statement is discarded. See the header.
   */

  /**
   * `Yt`. One zoom step in. Reduced in the artifact to
   * `true && isFinite(1) && Math.floor(1) === 1;` — only the direction survives, so the step
   * itself is an injected seam.
   *
   * @param {object} [zoomOptions]
   * @param {Function} [callback]
   */
  function zoomIn(zoomOptions, callback) {
    applyZoomStep(1, zoomOptions, callback);
  }

  /**
   * `Zt`. One zoom step out; artifact residue `Math.floor(-1) === -1`.
   *
   * @param {object} [zoomOptions]
   * @param {Function} [callback]
   */
  function zoomOut(zoomOptions, callback) {
    applyZoomStep(-1, zoomOptions, callback);
  }

  /** `Dt`. Guards the zoom buttons against re-entry while a step animates. */
  function setZoomBusy(busy) {
    zoomBusy = busy;
  }

  /** `Ot`. The same guard for the page buttons. */
  function setPanBusy(busy) {
    panBusy = busy;
  }

  /**
   * `Ft`. Runs the action for a clicked control-bar id.
   *
   * The zoom buttons swap meaning under `sliders: 'free'`: there the sliders move rather than the
   * background, so zooming the *view* in is zooming the *range* out. Prev/next and the two zoom
   * buttons latch their busy flag for the duration of the animation.
   *
   * @param {string} id
   */
  function doClickAction(id) {
    if (id === '_tbplay') {
      settings.playingExtend = false;
      play(); // 24880: `t * (Math.PI / 180)`. See header.
    } else if (id === '_tbplayextend') {
      settings.playingExtend = true;
      play({ extend: true }); // 24883: `({extend: true} * (Math.PI / 180))`.
    } else if (id === '_tbpause') {
      pause();
    } else if (id === '_tbnext') {
      if (!panBusy) {
        setPanBusy(true);
        // 24900: `"forward" * (180 / Math.PI)`.
        pan('forward', undefined, () => {
          setPanBusy(false);
        });
      }
    } else if (id === '_tbprev') {
      if (!panBusy) {
        setPanBusy(true);
        // 24897: `"back" * (180 / Math.PI)`.
        pan('back', undefined, () => {
          setPanBusy(false);
        });
      }
    } else if (id === '_tbfit') {
      fit();
    } else if (id === '_tbzoomin') {
      if (!zoomBusy) {
        setZoomBusy(true);
        if (settings.options.sliders === 'free') {
          zoomOut(undefined, () => {
            setZoomBusy(false);
          });
        } else {
          zoomIn(undefined, () => {
            setZoomBusy(false);
          });
        }
      }
    } else if (id === '_tbzoomout') {
      if (!zoomBusy) {
        setZoomBusy(true);
        if (settings.options.sliders === 'free') {
          zoomIn(undefined, () => {
            setZoomBusy(false);
          });
        } else {
          zoomOut(undefined, () => {
            setZoomBusy(false);
          });
        }
      }
    }
  }

  /**
   * `Gt`. The null-object dragger installed when a drag start is prevented: it tracks the pointer
   * so `stopDrag` has coordinates to report, and does nothing else.
   *
   * @param {object} dragStart
   * @returns {object} dragger
   */
  function createInertDragger(dragStart) {
    let lastProps = dragStart;
    return {
      type: null,
      getCursor: () => 'auto',
      setLastProps: props => {
        lastProps = props;
      },
      getLastProps: () => lastProps,
      dragMove: props => {
        lastProps = props;
      },
      endDrag: () => {},
    };
  }

  /**
   * `zt`. Starts a drag, if the id under the pointer is draggable. Selection line ids carry their
   * index (`_tbLine3`), so they are normalised back to `_tbLine` before the table lookup.
   *
   * Both buses get a veto; either one turns the drag into an inert one.
   *
   * @param {{id: string|null, x: number, y: number}} dragStart
   */
  function createDragger(dragStart) {
    const { id, x, y } = dragStart;
    const draggableId = normaliseTimebarLineId(id);
    if (!draggableId || !DRAGGER_FACTORIES[draggableId]) return;
    let dragType = 'hand';
    if (/left|right/i.test(draggableId)) {
      dragType = (
        draggableId.indexOf('_tb') === 0 ? draggableId.substr(3) : draggableId
      ).toLowerCase();
    }
    const legacyVetoed = legacyEvents.trigger('dragstart', dragType, x, y);
    const dragStartEvent = createPointerEvent(dragStart, getPointerEventInfo(dragStart));
    events.fire('drag-start', dragStartEvent);
    if (legacyVetoed || dragStartEvent.defaultPrevented) {
      // 24925: `v = Object.prototype.hasOwnProperty.call(n, e)`. See header.
      activeDragger = createInertDragger(dragStart);
    } else {
      activeDragger = DRAGGER_FACTORIES[draggableId](dragStart);
      activeDragger.type = dragType;
      setCursor(activeDragger.getCursor(x, y));
    }
  }

  /**
   * `Vt`.
   *
   * @param {string|null} type
   */
  function setCursorByType(type) {
    setCursor((type && cursorByType[type]) || 'auto');
  }

  /**
   * `at`. The shadow-canvas hit test. Its declaration is erased; recovered as a pass-through to
   * the tester built in `buildLayersAndShadow`, whose `test(x, y, renderSource)` needs a
   * `drawShadowCanvas` provider the closure does not hold. The caller supplies it.
   *
   * @param {number} x
   * @param {number} y
   * @param {{drawShadowCanvas: Function}} renderSource
   * @returns {string|null}
   */
  function hittest(x, y, renderSource) {
    return shadowHitTester.test(x, y, renderSource);
  }

  /** `jt`. Key order is the artifact's, at 24956. */
  const facade = {
    animate: animationRunner.animate,
    animateInnerTo,
    animateBarHeight,
    animateSelHeight,
    createDragger,
    destroy,
    doClickAction,
    draw,
    getActiveDragger: () => activeDragger,
    getCanvas: () => canvasTarget,
    getConfig: () => settings,
    getPointerEventInfo,
    hittest,
    imageNames: () => CONTROL_BAR_IMAGE_NAMES,
    imageNamesDM: () => CONTROL_BAR_IMAGE_NAMES_DARK,
    isPlaying: () => playing,
    isPlayingExtend: () => playing && !!settings.playingExtend,
    isPlayingFixed: () => playing && !settings.playingExtend,
    load,
    merge,
    midSlidersTime,
    options,
    pan,
    pause,
    play,
    privateInit,
    privateSetSize,
    range,
    removeItem,
    selectionRegExp: () => TIMEBAR_LINE_ID_PATTERN,
    setContainer,
    setCursorByType,
    stopDrag,
    triggerHover,
    zoom,
    zoomOnTimeSlot,
    drawButtonHighlight,
    highlightAt,
    clearHighlight,
    getWidgets: (...args) => getWidgetsHook(...args),
  };
  return facade;
}
