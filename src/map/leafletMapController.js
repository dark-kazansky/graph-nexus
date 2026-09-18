/**
 * Map mode: hosting the chart's canvas inside a Leaflet map.
 *
 * Artifact provenance (19715-20183): `mM` -> `createLeafletMapController`. This is a **partial**
 * reconstruction, and the split is worth stating precisely because it is not a matter of effort.
 *
 * ### What is recovered in full
 * Everything structural. The canvas is lifted out of its container, absolutely positioned, and
 * re-parented into a Leaflet pane; a custom `L.Layer` subclass ties the chart's redraw to the map's
 * zoom and move events; a second canvas rides along as a Leaflet control for overlays; the pointer
 * stream is re-pointed at the map's container. Coordinate conversion, sizing, dragging, event
 * locking, tile-layer swapping and the version check are all intact and ported as found.
 *
 * ### What is not, and why
 * The **transition choreography** — the animated sequences that run when entering and leaving map
 * mode — is destroyed. Thirteen nested functions in `mM` are dead (`audit:deadfns`), and the ones
 * that would drive those sequences have lost their operative expressions rather than merely their
 * call sites:
 *
 * | Artifact | Line | What is left |
 * |---|---|---|
 * | `nt`'s completion | 19908 | `(() => { 45 * mt.indexOf(options.animate) }) * (180 / Math.PI)` |
 * | `tt` | 19846 | `const angle = chartApi * (Math.PI / 180)` — the chart object as a number |
 * | `it` | 19910 | `"function" == typeof pendingSize[0]` — a bare type-guard fragment |
 * | `ft`'s inner `f` | 20080 | `({...} != {...})` — two fresh object literals compared |
 * | `gt` | 20053 | `mt.includes(options.animate)` where `mt` is a *function* in this scope |
 * | `Ct` | 20138 | `45 * mt.indexOf(false)` |
 * | `St` | 20146 | `({...} != {...})` |
 *
 * Each is corruption signature 9 (`45 * mt.indexOf(ARG)`, a lost callee whose argument survived) or
 * a folded fragment. Unlike the recovered sites elsewhere in this codebase, **there is no dead
 * binding to pair them with**: the functions that would have been called are themselves among the
 * thirteen dead ones, so both halves of each call are gone. Reconstructing the sequences would mean
 * inventing an animation order — which combos close first, whether the zoom or the positions
 * animate, how the two are interleaved — and that is invention, not recovery.
 *
 * So the damaged paths take an injected callback and throw a *specific* error naming the artifact
 * lines if it is absent. That is deliberate: a silently-degraded transition would look like a bug in
 * the caller's code, while this points at the artifact.
 *
 * ### What *is* recovered from the dead functions
 * Nine of the thirteen have intact bodies and only lost their call sites. Those are ported below
 * under `/* recovered, currently uncalled *\/` — they are real code, and leaving them out would
 * misrepresent how much of `mM` survived. `collectNodePositions` additionally has one recoverable
 * signature-9 site; see its comment.
 *
 * ### Three lost declarations in the returned object
 * `{ ..., isLeafletLoaded: G, isMapLoaded: Tt, ... }` — neither `G` nor `Tt` is declared in `mM`, and
 * both resolve outward to module-level constants, so in the artifact `isLeafletLoaded` is the
 * **number 0.05** and `isMapLoaded` is **`Number.isInteger`**. This is the third occurrence of that
 * pattern in this region, after `itemGenerator`'s `animated`/`currentArrowLength` and
 * `interactionsController`'s two dragger getters.
 *
 * `isLeafletLoaded` is genuinely **recovered**, not guessed: the identical test is written out in
 * surviving code at the top of this same function, guarding the `_panInsideMaxBounds` patch —
 * `'object' == typeof L && L && 'Map' in L && 'version' in L`. There is no reason for the same
 * function to hold two different notions of "Leaflet is present".
 *
 * `isMapLoaded` is constrained by four consumers (17068, 17138, 17356, and the overlay manager),
 * all of which use it to decide whether to read zoom limits from the map rather than the chart. So
 * it means "the map is up", which is `!!map` at minimum. The reconstruction also requires the chart
 * layer, on the grounds that a map without the chart's own layer cannot yet answer for the chart's
 * zoom — a defensible reading rather than a certainty, and the one place a caller might see a
 * difference is a single frame during `addLayers`.
 */

import { forEachValue } from '../chart/coreUtils.js';
import { wireLeafletInput } from '../input/leafletInput.js';
import { onceEvent } from '../core/onceEvent.js';

const INTERACTIONS = [
  'doubleClickZoom', 'dragging', 'keyboard', 'scrollWheelZoom', 'touchZoom',
];
/**
 * Chart options forced while map mode is on, and restored when it is off.
 *
 * The three that go false are chrome the map replaces or would fight with; `handMode` goes true
 * because dragging the background must pan the map rather than marquee-select.
 */
const MAP_MODE_OVERRIDES = {
  watermark: false, overview: false, gestures: false, handMode: true,
};

/** Zoom window over which the size ramp interpolates, and the multipliers at its ends. */
const ZOOM_RAMP_LOW = 4;
const ZOOM_RAMP_HIGH = 15;
const MIN_ZOOM_SCALE = 0.75;
const MAX_ZOOM_SCALE = 1.25;

/** Transitions run at two thirds their configured time when combos also have to close. */
const OPEN_COMBO_TIME_FRACTION = 2 / 3;

const DEFAULT_MAP_OPTIONS = {
  boxZoom: false,
  zoomAnimationThreshold: 20,
  zoomControl: false,
  preferCanvas: true,
};

function complete(callback) {
  callback?.();
}

function unsupported(name, lines) {
  return new Error(
    `${name} requires an injected transition callback; artifact mM lines ${lines} are erased or corrupt.`,
  );
}

function siblingIndex(element) {
  if (!element) return -1;
  let index = 0;
  let current = element;
  while ((current = current.previousSibling)) index += 1;
  return index;
}

/**
 * @param {object} dependencies
 * @param {object} dependencies.chart chart public/private API
 * @param {object} dependencies.events modern event bus
 * @param {object} dependencies.legacyEvents legacy event bus
 * @param {object} dependencies.navigation map navigation facade
 * @param {object} dependencies.mapState map-mode state manager
 * @param {object} dependencies.options mutable map-mode options
 * @param {object} dependencies.leaflet Leaflet namespace (normally global L)
 * @param {Function} dependencies.compareVersions semantic version comparator
 * @param {Function} dependencies.createPointerInput pointer-input constructor/factory
 * @param {Function} dependencies.initializeCanvas canvas setup hook
 * @param {Function} [dependencies.normalizeItems] item/list normalizer
 * @param {Function} [dependencies.mergePositions] position merge helper
 * @param {Function} [dependencies.isCoordinate] coordinate validator
 * @param {object} [dependencies.transitions] required damaged-path callbacks
 */
export function createLeafletMapController({
  chart,
  events,
  legacyEvents,
  navigation,
  mapState,
  options,
  leaflet,
  compareVersions,
  createPointerInput,
  initializeCanvas,
  normalizeItems = value => (Array.isArray(value) ? value : [value]),
  mergePositions = (oldPosition, newPosition) => ({...oldPosition, ...newPosition}),
  isCoordinate = value => typeof value === 'number' && Number.isFinite(value),
  transitions = {},
}) {
  const initialOptions = structuredClone(options);
  let services;
  let controller;
  let view;
  let map;
  let chartLayer;
  let tileLayer;
  let pointerInput;
  let mapContainer;
  let overlayCanvas;
  let overlayControl;
  let canvas;
  let canvasParent;
  let canvasIndex;
  let oldPosition;
  let oldTop;
  let shown = false;
  let transitioning = false;
  let handMode = false;
  let pendingSize;
  let invalidatingSize = false;
  let warnedVersion = false;
  let savedOptions = {};

  if (leaflet?.Map?.prototype && 'version' in leaflet) {
    leaflet.Map.prototype._panInsideMaxBounds = function panInsideMaxBounds() {
      if (!this._enforcingBounds) {
        this.panInsideBounds(
          this.options.maxBounds,
          invalidatingSize ? {animate: false} : undefined,
        );
      }
    };
  }

  function requireCallback(name, lines) {
    if (typeof transitions[name] !== 'function') throw unsupported(name, lines);
    return transitions[name];
  }

  function captureCanvas() {
    if (canvas) return;
    canvas = chart.privateCanvasApi.privateGetElement();
    canvasIndex = siblingIndex(canvas);
  }

  function validateLeaflet() {
    if (!leaflet?.Map || typeof leaflet.version !== 'string') {
      throw new Error('Leaflet is not loaded.');
    }
    const version = leaflet.version.split('-')[0].split('+')[0];
    if (compareVersions(version, '1.3.4') < 0) {
      throw new Error('Cannot use an older version of Leaflet than 1.3.4');
    }
    if (!warnedVersion && compareVersions(version, '1.9.1') !== 0) {
      console.warn('You are using an unsupported version of Leaflet - please use 1.9.1 instead.');
      warnedVersion = true;
    }
  }

  function updateTouchAction() {
    if (map) mapContainer.style.touchAction = chart.lock() || !handMode ? 'none' : '';
  }

  function setMap(nextMap) {
    map = nextMap;
    navigation.setLeafletMap(map);
  }

  function getPointerInput() {
    return pointerInput;
  }

  function setInputEnabled(enabled) {
    if (map) {
      wireLeafletInput(chart, services, map, enabled, alignCanvas, getPointerInput);
    }
  }

  function lockEvents(locked) {
    if (!map) return;
    const commonAction = locked ? 'disable' : 'enable';
    const draggingAction = locked || !handMode ? 'disable' : 'enable';
    for (const name of INTERACTIONS) {
      map[name][name === 'dragging' ? draggingAction : commonAction]();
    }
    setInputEnabled(!locked);
    updateTouchAction();
  }

  function setHandMode(enabled) {
    if (enabled === handMode) return;
    handMode = enabled;
    updateTouchAction();
  }

  function alignCanvas() {
    const point = map.containerPointToLayerPoint([0, 0]);
    const rounded = new leaflet.Point(Math.round(point.x), Math.round(point.y));
    leaflet.DomUtil.setPosition(canvas, rounded);
    view.offsetX(-rounded.x);
    view.offsetY(-rounded.y);
  }

  function forceRedraw(mode = 1) {
    events.privateFire('forceRedraw', mode);
  }

  function currentGeoPositions() {
    const positions = [];
    chart.privateEach({type: 'node', items: 'toplevel'}, item => {
      const pos = item.pos;
      if (pos && typeof pos === 'object' && !(pos instanceof Date) && !Array.isArray(pos)
        && pos.lat != null && pos.lng != null) {
        positions.push({...latLngToWorldCoordinates(item), id: item.id});
      }
    });
    return positions;
  }

  function updateNodePositions(callback) {
    chart.setProperties(currentGeoPositions(), false);
    complete(callback);
  }

  function redraw(mode) {
    if (!map) return;
    updateNodePositions(() => forceRedraw(mode));
  }

  function createChartLayer() {
    return new (leaflet.Layer.extend({
      initialize(_url, layerOptions) {
        leaflet.Util.setOptions(this, layerOptions);
      },
      setOptions(layerOptions) {
        leaflet.Util.setOptions(this, layerOptions);
        return this.redraw();
      },
      redraw() {
        this._forceRedraw();
        return this;
      },
      onAdd() {
        this.getPane().appendChild(canvas);
        map.on('zoomend', this._onZoomEnd, this);
        map.on('moveend', this._onMoveEnd, this);
        if (map.options.zoomAnimation) map.on('zoomanim', this._animateZoom, this);
        map.on('zoom', this._zoom, this);
        pointerInput = createPointerInput(
          mapContainer,
          event => event.pointerEvent.type === 'pointer-move'
            ? null
            : controller.hittest(event.x, event.y),
        );
        setInputEnabled(true);
        leaflet.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
      },
      onRemove() {
        map.off('zoomend', this._onZoomEnd, this);
        map.off('moveend', this._onMoveEnd, this);
        pointerInput?.destroy();
        pointerInput = undefined;
        setInputEnabled(false);
        if (map.options.zoomAnimation) map.off('zoomanim', this._animateZoom, this);
        // DEFECT IN THE ORIGINAL, transcribed as-written. `onAdd` registers `_zoom` with `on` and
        // this line — in `onRemove` — registers it *again* rather than removing it. So every
        // enter/leave cycle of map mode leaks one more `zoom` listener, and the n-th cycle runs
        // `_zoom` n times per zoom event. `_zoom` only calls `updateNodePositions` on a pinch, so
        // the symptom is redundant position writes during pinch-zoom rather than anything visible.
        //
        // Not corrected, for the same reason the other five recorded defects are not: a one-character
        // change here is indistinguishable from a transcription slip once it is in the source, and
        // the whole point of this reconstruction is that its deviations are deliberate and visible.
        // Every other line of `onAdd`/`onRemove` pairs correctly, which is what makes this one
        // legible as a mistake rather than as intent.
        map.on('zoom', this._zoom, this);
      },
      addTo() {
        map.addLayer(this);
        return this;
      },
      _onZoomEnd() {
        alignCanvas();
        this._forceRedraw({all: true});
      },
      _onMoveEnd() {
        legacyEvents.trigger('viewchange');
        events.fire('view-change');
        this._forceRedraw();
      },
      _forceRedraw(mode) {
        redraw(mode);
      },
      _animateZoom(event) {
        const scale = map.getZoomScale(event.zoom);
        const offset = map._getCenterOffset(event.center)
          ._multiplyBy(-scale)
          .subtract(map._getMapPanePos());
        leaflet.DomUtil.setTransform(canvas, offset, scale);
      },
      _zoom(event) {
        if (event.pinch) updateNodePositions();
      },
    }))();
  }

  function hostCanvas() {
    oldPosition = canvas.style.position;
    oldTop = canvas.style.top;
    canvas.style.position = 'absolute';
    canvas.style.zIndex = '1000';
    canvas.classList.add('leaflet-zoom-animated');
    canvas.style.transformOrigin = '50% 50%';
    mapContainer = document.createElement('div');
    mapContainer.style.width = `${canvas.clientWidth}px`;
    mapContainer.style.height = `${canvas.clientHeight}px`;
    mapContainer.style.position = 'relative';
    mapContainer.style.top = canvas.style.top;
    mapContainer.style.left = canvas.style.left;
    canvasParent = canvas.parentNode;
    canvasParent.insertBefore(mapContainer, canvas);
    canvas.style.pointerEvents = 'none';
  }

  function createOverlay() {
    overlayCanvas = document.createElement('canvas');
    controller.setOverlayContext(overlayCanvas.getContext('2d'));
    const size = map.getSize();
    overlayCanvas.width = size.x;
    overlayCanvas.height = size.y;
    overlayCanvas.style.margin = '0';
    overlayCanvas.style.pointerEvents = 'none';
    initializeCanvas(overlayCanvas, overlayCanvas.getContext('2d'), false, false);
    const OverlayControl = leaflet.Control.extend({
      options: {position: 'topleft'},
      onAdd: () => overlayCanvas,
    });
    overlayControl = new OverlayControl();
    map.addControl(overlayControl);
  }

  function addLayers(callback) {
    let url;
    let tileOptions = {};
    if (typeof options.tiles === 'string') url = options.tiles;
    else if (options.tiles) {
      url = options.tiles.url || initialOptions.tiles?.url;
      tileOptions = leaflet.Util.extend(tileOptions, options.tiles);
    }
    const addChartLayer = () => {
      chartLayer = createChartLayer();
      chartLayer.addTo(map);
      complete(callback);
    };
    if (!url) return addChartLayer();
    tileLayer = new leaflet.TileLayer(url, tileOptions);
    onceEvent(tileLayer, 'loading', addChartLayer);
    map.addLayer(tileLayer);
  }

  function createMap(center, callback) {
    hostCanvas();
    leaflet.Draggable.include({
      _updatePosition() {
        const event = {originalEvent: this._lastEvent};
        this.fire('predrag', event);
        this._element._leaflet_pos = this._newPos;
        this._element.style.transform = leaflet.Browser.ie3d
          ? `translate(${Math.round(this._newPos.x)}px,${Math.round(this._newPos.y)}px)`
          : `translate3d(${Math.round(this._newPos.x)}px,${Math.round(this._newPos.y)}px, 0px)`;
        this.fire('drag', event);
      },
    });
    setMap(new leaflet.Map(mapContainer, {...DEFAULT_MAP_OPTIONS, ...options.leaflet}));
    createOverlay();
    lockEvents(true);
    if (center) navigation.centerView(center);
    else navigation.fitMapToBounds(null, false);
    addLayers(callback);
  }

  function finishShow(previousLock, callback) {
    shown = true;
    transitioning = false;
    legacyEvents.trigger('map', 'showend');
    events.fire('map', {type: 'showend'});
    if (!previousLock) chart.lock(false);
    if (pendingSize) {
      chart.zoom('fit');
      pendingSize = undefined;
    }
    complete(callback);
  }

  function showMap(callback) {
    if (chart.privateIsLayingOut()) return complete(callback);
    if (chart.privateCanvasApi.privateGetContainer() === null) {
      throw new Error('Cannot enter map mode while the chart is not on the page.');
    }
    validateLeaflet();
    captureCanvas();
    if (map || transitioning) return complete(callback);
    const runTransition = requireCallback('show', '19898-19909');
    handMode = true;
    transitioning = true;
    const previousLock = chart.lock();
    chart.lock(true);
    legacyEvents.trigger('map', 'showstart');
    events.fire('map', {type: 'showstart'});
    mapState.recordState();
    const hiddenIds = mapState.getHiddenOnMapIds();
    chart.hide(hiddenIds, {time: options.time, animate: options.animate}).then(() => {
      runTransition({
        chart,
        mapState,
        options,
        createMap,
        finish: () => finishShow(previousLock, callback),
      });
    });
  }

  function finishHide({lockChart = false, triggerEvent = true} = {}, callback) {
    mapState.clearState();
    transitioning = false;
    if (!lockChart) chart.lock(false);
    if (triggerEvent) {
      legacyEvents.trigger('map', 'hideend');
      events.fire('map', {type: 'hideend'});
    }
    complete(callback);
  }

  function hideMap(callback) {
    if (!map || transitioning) return complete(callback);
    if (chart.privateCanvasApi.privateGetContainer() === null) {
      throw new Error('Cannot exit map mode while the chart is not on the page.');
    }
    const runTransition = requireCallback('hide', '20031-20083');
    const previousLock = chart.lock();
    transitioning = true;
    chart.lock(true);
    legacyEvents.trigger('map', 'hidestart');
    events.fire('map', {type: 'hidestart'});
    navigation.fitMapToBounds(null, options.animate, shown);
    runTransition({
      chart,
      map,
      mapState,
      options,
      previousLock,
      prepareMapTeardown,
      finish: finishOptions => finishHide(finishOptions, callback),
    });
  }

  function prepareMapTeardown({restorePositions = false} = {}) {
    controller.setOverlayContext(null);
    canvas.style.top = `${mapContainer.offsetTop}px`;
    const reference = canvasIndex > 0
      ? canvasParent.childNodes[canvasIndex + 1]
      : canvasParent.firstChild;
    canvasParent.insertBefore(canvas, reference);
    canvas.style.transform = '';
    canvas.style.transformOrigin = '';
    if (restorePositions) updateNodePositions();
    forceRedraw(2);
    if (overlayControl) map.removeControl(overlayControl);
    // Map disposal and remaining canvas-style restoration are in mM's corrupt
    // teardown tail (20078-20083) and belong to the injected transition.
  }

  function restoreMapMode(center, callback) {
    const runTransition = requireCallback('restoreMapMode', '20132-20142');
    captureCanvas();
    shown = true;
    runTransition({
      chart,
      center,
      createMap,
      alignCanvas,
      updateNodePositions,
      finish: callback,
    });
  }

  function restoreNetworkMode(callback) {
    const runTransition = requireCallback('restoreNetworkMode', '20143-20151');
    captureCanvas();
    shown = false;
    runTransition({chart, map, mapState, prepareMapTeardown, finish: callback});
  }

  function changeTilesLayer(callback) {
    if (!map || transitioning) return complete(callback);
    if (tileLayer) map.removeLayer(tileLayer);
    tileLayer = undefined;
    addLayers(callback);
  }

  function setSize(width, height) {
    if (!shown) {
      pendingSize = [width, height];
      return;
    }
    mapContainer.style.height = `${height}px`;
    mapContainer.style.width = `${width}px`;
    const context = overlayCanvas.getContext('2d');
    overlayCanvas.width = width;
    overlayCanvas.height = height;
    initializeCanvas(overlayCanvas, context, false, false);
    invalidatingSize = true;
    map.invalidateSize(false);
    invalidatingSize = false;
  }

  function enableDragging(enabled) {
    if (!map || map.dragging.enabled() === enabled) return;
    map.dragging[enabled ? 'enable' : 'disable']();
  }

  function latLngToWorldCoordinates(item) {
    if (!map || !view) throw new Error('Map and chart view must be initialized before converting coordinates.');
    const point = map.latLngToContainerPoint([item.pos.lat, item.pos.lng]);
    return view.worldCoordinates(point.x, point.y);
  }

  function convertPos(items) {
    for (const item of normalizeItems(items)) {
      if (!Object.prototype.hasOwnProperty.call(item, 'pos')) continue;
      if (item.pos && isCoordinate(item.pos.lat) && isCoordinate(item.pos.lng)) {
        if (mapState.isHiddenOnMap(item.id)) item.hi = false;
        mapState.recordNodeState(item);
        const merged = {pos: mergePositions(chart.getItem(item.id).pos, item.pos)};
        const world = latLngToWorldCoordinates(merged);
        item.x = world.x;
        item.y = world.y;
      } else {
        mapState.setHiddenOnMap(item.id);
        item.hi = true;
      }
    }
  }

  /**
   * Whether Leaflet is present and usable.
   *
   * Lost declaration, recovered from the guard on `_panInsideMaxBounds` at the top of this function,
   * which spells out the same test in surviving code.
   */
  function isLeafletLoaded() {
    return Boolean(leaflet && typeof leaflet === 'object' && leaflet.Map && 'version' in leaflet);
  }

  /** Whether map mode is up far enough to answer for the chart's zoom. Lost declaration. */
  function isMapLoaded() {
    return Boolean(map && chartLayer);
  }

  /* ------------------------------------------- recovered, currently uncalled
   *
   * Nine helpers whose bodies survived intact but whose call sites did not. They are part of `mM`
   * and are ported for that reason; each belongs to one of the destroyed transition sequences, which
   * is exactly why nothing reaches them any more. Exposed on the returned object so they are
   * reachable rather than dead weight, and so an injected transition can use them instead of
   * reimplementing them.
   */

  /**
   * How long a map-mode transition should take.
   *
   * Two thirds of the configured time when any combo is open, because closing combos is itself
   * animated and the two run in sequence — the shorter leg keeps the total from feeling sluggish.
   */
  function transitionTime() {
    return mapState.anyOpenCombos()
      ? options.time * OPEN_COMBO_TIME_FRACTION
      : options.time;
  }

  /**
   * A size multiplier ramped from the map's zoom level.
   *
   * Linear from `MIN_ZOOM_SCALE` at zoom `ZOOM_RAMP_LOW` to `MAX_ZOOM_SCALE` at `ZOOM_RAMP_HIGH`, with
   * the zoom clamped into that window first — so the multiplier is flat outside it rather than
   * running away at extreme zooms. The window (4 to 15) covers the levels at which a chart drawn over
   * tiles is actually legible.
   */
  function zoomScaleRamp() {
    const zoom = Math.min(ZOOM_RAMP_HIGH, Math.max(ZOOM_RAMP_LOW, navigation.getZoom()));
    return MIN_ZOOM_SCALE
      + ((MAX_ZOOM_SCALE - MIN_ZOOM_SCALE) * (zoom - ZOOM_RAMP_LOW))
      / (ZOOM_RAMP_HIGH - ZOOM_RAMP_LOW);
  }

  /**
   * Visits every visible top-level node's chart position.
   *
   * Hidden nodes are skipped, which is what distinguishes this from `currentGeoPositions`: that one
   * collects *geographic* positions for every node that has them, this one collects *chart*
   * positions for the ones actually on screen.
   */
  function forEachVisibleNodePosition(visit) {
    chart.privateEach({ type: 'node', items: 'toplevel' }, (node) => {
      if (!node.hi) visit({ id: node.id, x: node.x, y: node.y });
    });
  }

  /**
   * Every visible top-level node's chart position, as an array.
   *
   * RECONSTRUCTION (corruption signature 9). The artifact's body is
   *
   *     const positions = [];
   *     "number" == typeof (p => { positions.push(p) }) && isFinite(p => { positions.push(p) });
   *     return positions;
   *
   * — the **argument survived and the callee did not**, twice over, with the module's numeric type
   * guard folded in where the call was. The recovery is `forEachVisibleNodePosition` and it is well
   * determined: that callback shape (`{id, x, y}` pushed into a list) matches exactly one function in
   * scope, `forEachVisibleNodePosition` is itself among the dead functions and so has a lost caller
   * to account for, and a builder that allocates a list, does nothing, and returns it empty cannot be
   * what shipped.
   *
   * The duplication is an artefact of the substitution template rather than evidence of two calls;
   * one call is emitted here. Residual risk is confined to that judgement.
   */
  function collectNodePositions() {
    const positions = [];
    forEachVisibleNodePosition(position => positions.push(position));
    return positions;
  }

  /**
   * Sets or animates the chart background's opacity.
   *
   * The animated and immediate paths differ in more than timing: the animated one hands the callback
   * to the animation to fire on completion, while the immediate one fires it itself. So a caller sees
   * the same contract either way, which is what lets the fade be switched off by configuration
   * without restructuring the sequence around it.
   */
  function setBackgroundOpacity(animate, opacity, callback) {
    if (animate) {
      chart.privateAnimateBackgroundOpacity(opacity, { time: options.time }, callback);
    } else {
      chart.privateSetBackgroundOpacity(opacity);
      complete(callback);
    }
  }

  /** Fades the chart background out, revealing the tiles beneath. */
  function fadeBackgroundOut(animate, callback) {
    setBackgroundOpacity(animate, 0, callback);
  }

  /** Fades the chart background back in, hiding the tiles. */
  function fadeBackgroundIn(animate, callback) {
    setBackgroundOpacity(animate, 1, callback);
  }

  /**
   * Saves the chart's current values for the options map mode overrides.
   *
   * Only the four keys in `MAP_MODE_OVERRIDES` are captured, so restoring cannot clobber anything the
   * user changed while in map mode.
   */
  function captureOverriddenOptions() {
    const current = chart.options();
    savedOptions = {};
    forEachValue(MAP_MODE_OVERRIDES, (_value, key) => {
      savedOptions[key] = current[key];
    });
  }

  /**
   * Applies either the map-mode overrides or the saved originals.
   *
   * The connection-offset reset afterwards is not incidental: link offsets are computed against a
   * link-style path, and both entering and leaving map mode can change it. The reset is skipped only
   * for `'direct'` paths, which carry no offsets to invalidate.
   *
   * @param {boolean} restore true to put the saved values back, false to apply the overrides
   */
  function applyOverriddenOptions(restore) {
    const applied = controller.options(
      restore ? savedOptions : MAP_MODE_OVERRIDES, undefined, !!restore,
    );
    if ('direct' !== applied.linkStyle?.path) controller.resetConnectionOffsets();
  }

  /**
   * Discards the saved options.
   *
   * PARTIALLY DESTROYED. The artifact guards the clear with
   * `!(true || false || true instanceof Date || Array.isArray(true))` — every operand replaced by a
   * literal, which makes the condition a constant `false` and the guard a no-op. The shape is the
   * codebase's plain-object test (`isPlainObject`), so the original was almost certainly
   * "clear it only if it is a plain object", but the *subject* of that test is gone and could have
   * been either the saved bag or something passed in. Transcribed as its observable behaviour —
   * unconditional clear — with the lost guard recorded rather than guessed.
   */
  function clearOverriddenOptions() {
    savedOptions = {};
  }

  return {
    changeTilesLayer,
    collectNodePositions,
    convertPos,
    captureOverriddenOptions,
    applyOverriddenOptions,
    clearOverriddenOptions,
    fadeBackgroundIn,
    fadeBackgroundOut,
    forEachVisibleNodePosition,
    setBackgroundOpacity,
    transitionTime,
    zoomScaleRamp,
    enableDragging,
    getLeafletMap: () => map,
    getMapContainer: () => mapContainer,
    showMap,
    hideMap,
    // Both bodies were lost; see the module comment for what each is recovered from.
    isLeafletLoaded,
    isMapLoaded,
    isShown: () => shown,
    isTransitioning: () => transitioning,
    latLngToWorldCoordinates,
    lockEvents,
    restoreMapMode,
    restoreNetworkMode,
    setDependencies(nextServices) {
      services = nextServices;
      controller = services.controller;
    },
    setHandMode,
    setSize,
    setView(nextView) {
      view = nextView;
    },
    updateNodePositions,
  };
}
