/**
 * Capturing a Leaflet map's rendered tiles for export.
 *
 * When the chart is in map mode the basemap is not something the chart drew — Leaflet has assembled it from
 * `<img>` tiles positioned by CSS transforms. There is no API to ask for the composed result, so exporting
 * means **walking Leaflet's DOM**, reading each tile's transform, and re-drawing everything onto one canvas.
 *
 * Artifact provenance (16880-16940):
 *
 *   `pA` -> `accumulateTranslate`  `mA` -> `forEachElement`   `hA` -> `captureTiles`
 *   `gA` -> `captureOverlays`      `dA` -> `captureMapLayers` `fA` -> `renderMapToDataUri`
 *
 * This is inherently coupled to Leaflet's internal class names (`leaflet-tile-container`, `leaflet-tile`) and
 * pane names. Those are stable across Leaflet 1.x but are not a public contract, which is worth knowing
 * before upgrading Leaflet.
 */

import { callSync } from '../chart/coreUtils.js';

/**
 * Replays a captured map into an export renderer.
 *
 * Artifact provenance (17708-17724): `EA` -> `drawCapturedMapLayers`.
 */
export function drawCapturedMapLayers(sourceView, exportView, imageStore, capture, renderer, primitiveTypes) {
  const ratio = exportView.settings().zoom / sourceView.settings().zoom;
  const origin = {
    x: -capture.minX,
    y: -capture.minY,
    scaledX: capture.minX * ratio,
    scaledY: capture.minY * ratio,
  };

  capture.tiles.forEach((placement, element) => {
    let source;
    if (element.tagName === 'IMG') {
      const record = imageStore.get(element.src);
      if (record.isMissing) return;
      source = record.im;
    } else if (element.tagName === 'CANVAS') source = element;
    else return;

    const x1 = (placement.x - origin.x) * ratio - origin.scaledX;
    const y1 = (placement.y - origin.y) * ratio - origin.scaledY;
    renderer.drawPrimitive({
      type: primitiveTypes.image,
      src: { type: 'html', el: source },
      specifier: null,
      x1,
      y1,
      x2: x1 + placement.width * ratio,
      y2: y1 + placement.height * ratio,
      alpha: 1,
    });
  });
}

/** Leaflet pane names. */
const TILE_PANE = 'mapPane';
const OVERLAY_PANE = 'overlayPane';

/** Leaflet's class names for a tile layer's container and its individual tiles. */
const TILE_CONTAINER_CLASS = 'leaflet-tile-container';
const TILE_CLASS = 'leaflet-tile';

/**
 * Adds a CSS `translate` to a base offset.
 *
 * Leaflet positions everything with `transform: translate3d(...)`, and the offsets **nest** — a tile's
 * transform is relative to its container's, which is relative to the pane's. So this accumulates rather than
 * replaces, and callers thread the parent's result in as the base.
 *
 * RECONSTRUCTION (decoder table). The artifact reads:
 *
 *     const o = t.split(/translate(3d)?\(|\);?/);
 *     if ("close" && "close".length) {
 *       const t = "close".match(/[-\d]+/g).map(Number);
 *
 * `"close"` is `o[2]`, and the local `o` is the split result. Verified against the regex: splitting
 * `translate(10px, 20px)` yields `['', null, '10px, 20px', null, '']`, so index 2 is exactly the argument
 * list — and it is `undefined` for a non-translate transform such as `none`, which is why the guard exists
 * at all.
 *
 * As written the code is not merely wrong but **throws**: `"close"` is a non-empty string so the guard always
 * passes, and `"close".match(/[-\d]+/g)` is `null`, so `.map` fails. Every call would have raised.
 *
 * ⚠️ **LATENT BUG IN THE ORIGINAL: fractional offsets are mis-parsed, not rounded.** The pattern
 * `/[-\d]+/g` has no decimal point, so a decimal splits into two separate matches:
 *
 *     translate(10px, 20px)        -> ['10', '20']            -> x=10,  y=20   correct
 *     translate(10.5px, 20.5px)    -> ['10','5','20','5']     -> x=10,  y=5    WRONG
 *     translate(-3.25px, 4px)      -> ['-3','25','4']         -> x=-3,  y=25   WRONG
 *
 * The fractional part is consumed as the *next* coordinate, so y takes the decimal digits of x. Leaflet does
 * emit fractional transforms during some zoom animations, so an export taken mid-animation would place tiles
 * badly wrong rather than slightly off.
 *
 * NOT CHANGED — there is no corruption signature here, so this is the original's own defect and fixing it is
 * a behaviour change. The fix would be `/-?\d+(\.\d+)?/g`. Tests pin the current behaviour so a repair shows
 * up as deliberate. See GAPS section 5.
 *
 * @param {string} transform the CSS `transform` value
 * @param {{x: number, y: number}} base the parent's accumulated offset
 * @returns {object} a copy of `base` with this transform added
 */
export function accumulateTranslate(transform, base) {
  // `Object.assign({}, base)` in the artifact; a spread is the same thing and needs no helper.
  const offset = { ...base };
  const parts = transform.split(/translate(3d)?\(|\);?/);

  const args = parts[2];
  if (args && args.length) {
    // Digits and minus signs only, so `10px` yields 10 and the units are discarded. A `translate3d` third
    // value is parsed but ignored — the export is two-dimensional.
    const values = args.match(/[-\d]+/g).map(Number);
    offset.x += values[0] || 0;
    offset.y += values[1] || 0;
  }

  return offset;
}

/**
 * Visits an element's children, or its descendants with a given class.
 *
 * A plain loop over a live `HTMLCollection` rather than `Array.from(...).forEach`. Preserved from the
 * artifact: the visitor here only reads, so the live collection is not a hazard, and avoiding the copy
 * matters when a zoomed-out map has hundreds of tiles.
 *
 * @param {Element} parent
 * @param {string|null} className null means direct children
 * @param {(element: Element, index: number) => void} visit
 */
export function forEachElement(parent, className, visit) {
  const elements = className ? parent.getElementsByClassName(className) : parent.children;
  for (let i = 0; i < elements.length; i += 1) visit(elements[i], i);
}

/**
 * Records every basemap tile's position and size, and the top-left corner of the whole set.
 *
 * Tiles are gathered from every container first, then **sorted by their container's z-index**, because
 * Leaflet keeps several tile layers alive during a zoom and the draw order decides which is on top.
 *
 * `minX`/`minY` are tracked because tile coordinates are in Leaflet's own space, which has no particular
 * relationship to the export's origin — the caller shifts everything by this corner.
 *
 * Each tile's `src` is passed to the image store, which registers it for loading. The return value is
 * deliberately discarded: this is a preload, and `captureMapLayers` waits for all of them afterwards.
 *
 * @param {Element} pane the map pane
 * @param {object} baseOffset the pane's accumulated translate
 * @param {object} imageStore
 * @param {{minX: number, minY: number, tiles: Map}} capture OUTPUT
 */
export function captureTiles(pane, baseOffset, imageStore, capture) {
  const gathered = [];

  forEachElement(pane, TILE_CONTAINER_CLASS, container => {
    const containerOffset = accumulateTranslate(container.style.transform, baseOffset);
    const zIndex = parseInt(container.parentElement.style.zIndex, 10) || 0;

    forEachElement(container, TILE_CLASS, tile => {
      gathered.push({ tile, zIndex, containerOffset });
    });
  });

  gathered.sort((a, b) => a.zIndex - b.zIndex);

  gathered.forEach(({ tile, containerOffset }, index) => {
    const offset = accumulateTranslate(tile.style.transform, containerOffset);

    // Registers the tile for loading; the record itself is not needed here.
    imageStore.get(tile.src);

    if (index === 0) {
      capture.minX = offset.x;
      capture.minY = offset.y;
    } else {
      capture.minX = Math.min(capture.minX, offset.x);
      capture.minY = Math.min(capture.minY, offset.y);
    }

    capture.tiles.set(tile, { ...offset, width: tile.width, height: tile.height });
  });
}

/**
 * Records the overlay pane's contents — image overlays, and the chart's own canvas.
 *
 * Sorted by each element's **own** z-index here, unlike tiles which sort by their container's.
 *
 * The two element kinds need different scale handling:
 *
 * - An `<img>` overlay may be displayed at other than its natural size, so its scale is the ratio of the
 *   two. Drawing at the displayed size without it would resample twice.
 * - A `<canvas>` is already at device resolution. Its scale is read from the CSS `width` instead, and only
 *   for the chart's own canvas — for which `style.width` is the authority, since the backing store is
 *   larger on a retina display.
 *
 * `includeChartCanvas` false skips the chart canvas, which is how a basemap-only capture is taken.
 *
 * @param {object} map the Leaflet map
 * @param {object} baseOffset
 * @param {object} imageStore
 * @param {object} capture OUTPUT
 * @param {Element} chartCanvas the chart's own canvas, to be recognised
 * @param {boolean} includeChartCanvas
 */
export function captureOverlays(map, baseOffset, imageStore, capture, chartCanvas, includeChartCanvas) {
  const pane = map.getPane(OVERLAY_PANE);
  const elements = [];

  forEachElement(pane, null, element => {
    elements.push(element);
  });

  // `0 | +x` coerces a missing or non-numeric z-index to 0.
  elements.sort((a, b) => (0 | +a.style.zIndex) - (0 | +b.style.zIndex));

  elements.forEach(element => {
    const isChartCanvas = element === chartCanvas;
    const offset = accumulateTranslate(element.style.transform, baseOffset);

    if (element.tagName === 'IMG') {
      imageStore.get(element.src);
      capture.tiles.set(element, {
        ...offset,
        width: element.width,
        height: element.height,
        scale: element.width / element.naturalWidth,
      });
      return;
    }

    if (element.tagName === 'CANVAS') {
      if (!includeChartCanvas && isChartCanvas) return;

      if (element.style.width && isChartCanvas) {
        offset.scale = element.style.width.match(/[-\d]+/g).map(Number)[0] / element.width;
      }

      capture.tiles.set(element, { ...offset, width: element.width, height: element.height });
    }
  });
}

/**
 * Captures every layer of the map, then waits for the tile images to load.
 *
 * The wait is essential: the tiles are registered during the walk and are almost certainly still in flight,
 * so drawing immediately would produce a blank or partial basemap.
 *
 * @param {object} map
 * @param {Element} chartCanvas
 * @param {boolean} includeChartCanvas
 * @param {object} imageStore
 * @param {Function} onCaptured receives the capture
 */
export function captureMapLayers(map, chartCanvas, includeChartCanvas, imageStore, onCaptured) {
  const capture = { minX: 0, minY: 0, tiles: new Map() };
  const pane = map.getPane(TILE_PANE);
  const baseOffset = accumulateTranslate(
    pane.style.transform,
    { width: 0, height: 0, x: 0, y: 0, scale: 1 },
  );

  captureTiles(pane, baseOffset, imageStore, capture);
  captureOverlays(map, baseOffset, imageStore, capture, chartCanvas, includeChartCanvas);

  imageStore.waitForImages(() => {
    onCaptured(capture);
  });
}

/**
 * Renders the map and chart to a data URI.
 *
 * Note the substitution when drawing: a captured `<img>` tile is not drawn from the DOM element but from the
 * **image store's** copy of it. The DOM element may be subject to cross-origin restrictions that would taint
 * the canvas, whereas the store has already resolved that (see its CORS ladder). A tile that failed to load
 * is skipped rather than drawn as a placeholder — a missing basemap tile should leave a gap, not a broken
 * image icon.
 *
 * Positions are floored, apparently to avoid resampling tiles onto fractional pixels and producing seams.
 * **In practice the floor can never do anything**: `accumulateTranslate` parses offsets with an
 * integer-only pattern and sums them, so `placement.x` is always already an integer. Preserved as
 * defensive code, and flagged because it reads as load-bearing. It would become live if the fractional
 * parsing bug documented on `accumulateTranslate` were fixed.
 *
 * The `try/finally` matters: `toDataURL` throws on a tainted canvas, and the callback must still run so the
 * caller is not left waiting forever.
 *
 * @param {object} map
 * @param {Function} createCanvas makes a canvas of a given size
 * @param {{width: number, height: number}} size
 * @param {Element} chartCanvas
 * @param {Function} drawChart called with the target context to render the chart
 * @param {Function} onDone receives the data URI
 * @param {Function} createImageStore builds the image store used for tiles
 */
export function renderMapToDataUri(
  map, createCanvas, size, chartCanvas, drawChart, onDone, createImageStore,
) {
  const canvas = createCanvas(size.width, size.height);
  const context = canvas.getContext('2d');
  const imageStore = createImageStore();

  drawChart(context, true);

  captureMapLayers(map, chartCanvas, true, imageStore, capture => {
    capture.tiles.forEach((placement, element) => {
      let source = element;

      if (element.tagName === 'IMG') {
        const record = imageStore.get(element.src);
        // A missing tile leaves a gap rather than a broken-image mark.
        source = record.isMissing ? null : record.im;
      } else if (source === chartCanvas) {
        // The chart itself is already rendered into the target, so draw the composed size instead.
        source = size;
      }

      if (source) {
        context.drawImage(
          source,
          Math.floor(placement.x), Math.floor(placement.y),
          placement.width * placement.scale, placement.height * placement.scale,
        );
      }
    });

    let dataUri;
    try {
      dataUri = canvas.toDataURL();
    } catch (error) {
      throw new Error(`[toDataURL] Error exporting chart.${error}`);
    } finally {
      // Runs even on the throw above, so the caller is never left waiting.
      callSync(onDone, dataUri);
    }
  });
}
