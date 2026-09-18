/**
 * Persisted suite for `src/mapTileCapture.js` (2 importers).
 *
 * Exporting a chart in map mode means compositing the basemap by hand: walk Leaflet's panes, read every tile's CSS
 * transform to find where it sits, register its image for loading, wait, and draw. Nothing in the DOM tells you the
 * layout directly, so the whole module is transform parsing and z-order.
 *
 * The module itself asks for this suite. `accumulateTranslate` carries a **defect the port deliberately did not fix** —
 * its `[-\d]+` pattern discards decimal points, so `translate(1.5px, 2.5px)` parses as `15` and `25`, out by an order
 * of magnitude rather than slightly. There is no corruption signature, so it is the original's own defect and repairing
 * it is a behaviour change. The comment says "tests pin the current behaviour so a repair shows up as deliberate";
 * these are those tests, and they state the correct pattern alongside so the repair is easy when someone chooses it.
 *
 * That defect has a second-order consequence which is also pinned: `renderMapToDataUri` floors its placements,
 * apparently to avoid seams from fractional pixels, but **the floor can never do anything** because the integer-only
 * parse guarantees integers. It is defensive code that reads as load-bearing, and it becomes live the moment the
 * parsing is fixed. Asserted from both directions — the floor is a no-op today, and a fractional transform reaches the
 * canvas as an integer for the wrong reason.
 *
 * What else is worth pinning:
 *
 *  - **Tiles sort by their *container's* z-index; overlays sort by their *own*.** Leaflet keeps several tile layers
 *    alive during a zoom, so the container decides which is on top — but an overlay is a lone element. Two different
 *    rules four lines apart, and unifying them would reorder one of the two.
 *  - **`minX`/`minY` come from the *first sorted* tile, then the running minimum.** The first-iteration special case
 *    exists because there is no sentinel to compare against; seeding with 0 instead would clamp the corner to the
 *    origin and shift the whole basemap on any map whose tiles are all at positive offsets.
 *  - **An `<img>` overlay's scale is displayed size over natural size; the chart canvas's is CSS width over backing
 *    width.** Different formulas for different reasons — resampling versus device pixel ratio — and the canvas one
 *    applies *only* to the chart's own canvas.
 *  - **A captured `<img>` is drawn from the image store's copy, not from the DOM element.** The element may be subject
 *    to cross-origin restrictions that would taint the canvas; the store has already resolved that. A tile that failed
 *    to load is skipped so a missing basemap tile leaves a gap rather than a broken-image mark.
 *  - **The `try/finally` around `toDataURL`.** A tainted canvas throws, and the callback must still run or the caller
 *    waits forever. Asserted by making `toDataURL` throw and checking the callback fired *and* the error propagated.
 *  - **`forEachElement` walks a live `HTMLCollection` without copying**, which matters at hundreds of tiles. The
 *    visitor only reads, so the liveness is not a hazard — pinned as the contract it relies on.
 *
 * Run: node core-map-tile-capture.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  accumulateTranslate, forEachElement, captureTiles, captureOverlays, captureMapLayers,
  renderMapToDataUri, drawCapturedMapLayers,
} from '../src/core/mapTileCapture.js';

/** The class names and pane names the module looks for, restated so the suite does not read them from the module. */
const TILE_CONTAINER_CLASS = 'leaflet-tile-container';
const TILE_CLASS = 'leaflet-tile';

/**
 * An element double.
 *
 * `children` and `getElementsByClassName` are the two access paths `forEachElement` uses, and both are backed by the
 * same child list so a fixture cannot accidentally disagree with itself.
 */
const elementOf = ({
  tagName = 'DIV', transform = '', zIndex = '', width, height, naturalWidth, src,
  styleWidth, children = [], className = '',
} = {}) => {
  const element = {
    tagName,
    className,
    src,
    width,
    height,
    naturalWidth,
    style: { transform, zIndex, width: styleWidth },
    children,
    parentElement: null,
    getElementsByClassName(wanted) {
      const found = [];
      const walk = node => {
        for (const child of node.children) {
          if (child.className === wanted) found.push(child);
          walk(child);
        }
      };
      walk(element);
      return found;
    },
  };
  children.forEach(child => { child.parentElement = element; });
  return element;
};

/** A tile container, wrapped in the z-indexed parent Leaflet gives it. */
const tileContainerOf = (zIndex, transform, tiles) => {
  const container = elementOf({ className: TILE_CONTAINER_CLASS, transform, children: tiles });
  const wrapper = elementOf({ zIndex: String(zIndex), children: [container] });
  return { container, wrapper };
};

/** A basemap tile. */
const tileOf = (src, transform, width = 256, height = 256) =>
  elementOf({ tagName: 'IMG', className: TILE_CLASS, src, transform, width, height });

/** An image store double. Records every `get`, and resolves `waitForImages` synchronously by default. */
const imageStoreOf = ({ records = {}, defer = false } = {}) => {
  const requested = [];
  let pending;
  return {
    requested,
    get(src) {
      requested.push(src);
      return records[src] || { im: { source: src }, isMissing: false };
    },
    waitForImages(done) {
      if (defer) pending = done;
      else done();
    },
    release: () => pending && pending(),
  };
};

/** A capture accumulator, as the module's own functions build it. */
const captureOf = () => ({ minX: 0, minY: 0, tiles: new Map() });

// --- accumulateTranslate: the parse, and the defect ------------------------------------------------
{
  // The base is copied, not mutated -- each element adds its own offset to its parent's accumulated one, so
  // a shared base would accumulate across siblings.
  const base = { x: 10, y: 20, scale: 1 };
  const result = accumulateTranslate('translate(5px, 6px)', base);
  assert.deepStrictEqual(result, { x: 15, y: 26, scale: 1 });
  assert.deepStrictEqual(base, { x: 10, y: 20, scale: 1 }, 'the base is untouched');
  assert.notStrictEqual(result, base);
  // Other properties on the base ride along, which is how `width`, `height` and `scale` reach the placement.
  assert.deepStrictEqual(
    accumulateTranslate('translate(0px, 0px)', { x: 0, y: 0, width: 7, height: 8, scale: 2 }),
    { x: 0, y: 0, width: 7, height: 8, scale: 2 });
}
{
  // NO TRANSFORM leaves the base unchanged -- the common case for an untransformed pane. Note a transform
  // that is not a translate is also a no-op, rather than being partially parsed.
  for (const transform of ['', 'none', 'rotate(45deg)', 'scale(2)', 'matrix(1,0,0,1,10,20)']) {
    assert.deepStrictEqual(
      accumulateTranslate(transform, { x: 3, y: 4 }), { x: 3, y: 4 },
      `transform ${JSON.stringify(transform)} contributes nothing`);
  }
  // AN UNDEFINED transform THROWS rather than being treated as absent -- there is no guard before the
  // `split`. Harmless in practice, because `element.style.transform` on a real DOM element is `''` and never
  // undefined, so every call site supplies a string. Pinned as observed, since a caller passing a plain
  // object as a style double would hit it -- which is exactly what happened while writing this suite.
  assert.throws(() => accumulateTranslate(undefined, { x: 0, y: 0 }), TypeError);
  assert.throws(() => accumulateTranslate(null, { x: 0, y: 0 }), TypeError);
}
{
  // `translate3d` is parsed by the same path, and its THIRD value is ignored -- the export is
  // two-dimensional, so a z translation must not leak into x or y.
  assert.deepStrictEqual(
    accumulateTranslate('translate3d(10px, 20px, 30px)', { x: 0, y: 0 }), { x: 10, y: 20 });
  assert.deepStrictEqual(
    accumulateTranslate('translate3d(10px, 20px, 0px)', { x: 0, y: 0 }),
    accumulateTranslate('translate3d(10px, 20px, 999px)', { x: 0, y: 0 }));
  // A trailing semicolon, as a serialised style carries, is handled.
  assert.deepStrictEqual(
    accumulateTranslate('translate(1px, 2px);', { x: 0, y: 0 }), { x: 1, y: 2 });
}
{
  // NEGATIVE offsets work, which matters because Leaflet's panes are routinely at negative translates.
  assert.deepStrictEqual(
    accumulateTranslate('translate(-100px, -200px)', { x: 0, y: 0 }), { x: -100, y: -200 });
  assert.deepStrictEqual(
    accumulateTranslate('translate(-5px, 10px)', { x: 5, y: 0 }), { x: 0, y: 10 });
}
{
  // A SINGLE-ARGUMENT translate leaves y alone via `|| 0`, rather than adding `NaN` -- which would poison
  // every offset downstream of it.
  const single = accumulateTranslate('translate(10px)', { x: 0, y: 5 });
  assert.strictEqual(single.x, 10);
  assert.strictEqual(single.y, 5);
  assert.ok(Number.isFinite(single.y));
}
{
  // THE DEFECT, pinned as-written.
  //
  // The pattern is `[-\d]+`, which matches runs of digits and minus signs and DISCARDS the decimal point --
  // so `1.5px` becomes two matches, `1` and `5`, and the first is taken as x while the second becomes y.
  // The result is wrong by an order of magnitude and by axis, not slightly off.
  //
  // No corruption signature, so this is the original's own defect. The correct pattern is
  // `/-?\d+(\.\d+)?/g`. These assertions record the current behaviour so a repair is a visible decision.
  const fractional = accumulateTranslate('translate(1.5px, 2.5px)', { x: 0, y: 0 });
  assert.deepStrictEqual(fractional, { x: 1, y: 5 },
    'THE DEFECT: `1.5px, 2.5px` parses as x=1, y=5 -- the fraction becomes the next axis');
  // What it should be, stated so the intended values are on the record next to the actual ones.
  const correctly = 'translate(1.5px, 2.5px)'.match(/-?\d+(\.\d+)?/g).map(Number);
  assert.deepStrictEqual(correctly, [1.5, 2.5]);
  assert.notStrictEqual(fractional.x, correctly[0]);

  // A single fractional value is enough to corrupt y even when y was absent.
  assert.deepStrictEqual(accumulateTranslate('translate(1.5px)', { x: 0, y: 0 }), { x: 1, y: 5 });
  // And whole-number transforms -- which is what Leaflet actually emits for tiles -- are unaffected, which
  // is why the defect has never bitten.
  assert.deepStrictEqual(accumulateTranslate('translate(256px, 512px)', { x: 0, y: 0 }),
    { x: 256, y: 512 });
  // A NEGATIVE fraction is worse still: the minus sign is captured but the fraction still splits.
  assert.deepStrictEqual(accumulateTranslate('translate(-1.5px, 3px)', { x: 0, y: 0 }),
    { x: -1, y: 5 }, 'and the real y of 3 is lost entirely');
}

// --- forEachElement -------------------------------------------------------------------------------
{
  // A null class name means DIRECT CHILDREN; a class name means descendants carrying it. Two different
  // traversals behind one signature, and the callers depend on both.
  const grandchild = elementOf({ className: 'wanted' });
  const child = elementOf({ className: 'other', children: [grandchild] });
  const another = elementOf({ className: 'wanted' });
  const parent = elementOf({ children: [child, another] });

  const direct = [];
  forEachElement(parent, null, element => direct.push(element));
  assert.deepStrictEqual(direct, [child, another], 'direct children only');

  const byClass = [];
  forEachElement(parent, 'wanted', element => byClass.push(element));
  assert.strictEqual(byClass.length, 2, 'both descendants with the class, at any depth');
  assert.ok(byClass.includes(grandchild), 'including the nested one');
  assert.ok(byClass.includes(another));
}
{
  // The visitor receives the INDEX as well, which `captureTiles` relies on for its first-iteration case.
  const parent = elementOf({ children: [elementOf(), elementOf(), elementOf()] });
  const indices = [];
  forEachElement(parent, null, (element, index) => indices.push(index));
  assert.deepStrictEqual(indices, [0, 1, 2]);
}
{
  // No children visits nothing, rather than erroring.
  const parent = elementOf({ children: [] });
  let calls = 0;
  forEachElement(parent, null, () => { calls += 1; });
  forEachElement(parent, 'nothing-matches', () => { calls += 1; });
  assert.strictEqual(calls, 0);
}
{
  // IT WALKS THE LIVE COLLECTION rather than a copy, which is what avoids an allocation at hundreds of
  // tiles. The visitor only reads, so the liveness is not a hazard -- but that IS the contract, so it is
  // pinned: a visitor that removed elements would skip some.
  //
  // Demonstrated with a live-shrinking collection: the loop's `i < elements.length` is re-evaluated, so
  // removing during iteration is visible.
  const children = [elementOf(), elementOf(), elementOf(), elementOf()];
  const parent = elementOf({ children });
  const visited = [];
  forEachElement(parent, null, element => {
    visited.push(element);
    children.pop();
  });
  assert.strictEqual(visited.length, 2, 'a mutating visitor sees a shortened walk -- hence read-only');
}

// --- captureTiles ---------------------------------------------------------------------------------
{
  // Each tile's offset is its own transform on top of its container's on top of the pane's, so the three
  // levels compose. Distinct numbers at every level, or a missing level would be invisible.
  // Non-square again, for the same reason: the placement records width and height separately.
  const tile = tileOf('a.png', 'translate(3px, 4px)', 256, 128);
  const { container, wrapper } = tileContainerOf(0, 'translate(10px, 20px)', [tile]);
  const pane = elementOf({ children: [wrapper] });
  const capture = captureOf();
  const store = imageStoreOf();

  captureTiles(pane, { x: 100, y: 200, scale: 1 }, store, capture);
  assert.strictEqual(capture.tiles.size, 1);
  const placement = capture.tiles.get(tile);
  assert.strictEqual(placement.x, 113, 'pane 100 + container 10 + tile 3');
  assert.strictEqual(placement.y, 224);
  assert.strictEqual(placement.width, 256);
  assert.strictEqual(placement.height, 128, 'the tile\'s own height, not its width');
  // Registered for loading, and the record is deliberately discarded -- this is a preload and
  // `captureMapLayers` waits afterwards.
  assert.deepStrictEqual(store.requested, ['a.png']);
  assert.ok(container);
}
{
  // TILES SORT BY THEIR CONTAINER'S Z-INDEX, because Leaflet keeps several tile layers alive during a zoom
  // and the container decides which is on top. The fixture puts the higher-z container FIRST in the DOM, so
  // DOM order and draw order disagree -- which is what makes the sort observable.
  const lowTile = tileOf('low.png', 'translate(0px, 0px)');
  const highTile = tileOf('high.png', 'translate(0px, 0px)');
  // A z-index of 9 rather than 5: `parseInt('9', 8)` is NaN, so the explicit radix of 10 is load-bearing
  // and an octal read would collapse this container to 0 and reverse the order.
  const high = tileContainerOf(9, '', [highTile]);
  const low = tileContainerOf(1, '', [lowTile]);
  const pane = elementOf({ children: [high.wrapper, low.wrapper] });
  const capture = captureOf();
  const store = imageStoreOf();

  captureTiles(pane, { x: 0, y: 0, scale: 1 }, store, capture);
  assert.deepStrictEqual([...capture.tiles.keys()], [lowTile, highTile],
    'insertion order follows z-index, not DOM order');
  assert.deepStrictEqual(store.requested, ['low.png', 'high.png']);
}
{
  // A MISSING or non-numeric z-index coerces to 0 via `|| 0`, so a container Leaflet has not styled yet
  // sorts at the bottom rather than producing `NaN` and an unstable sort.
  const untagged = tileContainerOf('', '', [tileOf('untagged.png', '')]);
  const tagged = tileContainerOf(3, '', [tileOf('tagged.png', '')]);
  const pane = elementOf({ children: [tagged.wrapper, untagged.wrapper] });
  const capture = captureOf();
  captureTiles(pane, { x: 0, y: 0, scale: 1 }, imageStoreOf(), capture);
  assert.deepStrictEqual([...capture.tiles.values()].length, 2);
  assert.strictEqual([...capture.tiles.keys()][0].src, 'untagged.png', 'the untagged one sorts first');
}
{
  // `minX`/`minY` ARE SEEDED FROM THE FIRST SORTED TILE and then reduced. The first-iteration special case
  // exists because there is no sentinel to compare against -- and seeding with 0 instead would clamp the
  // corner to the origin, shifting the whole basemap on any map whose tiles are all at positive offsets.
  //
  // This fixture is exactly that case: every tile is at a positive offset.
  const first = tileOf('a.png', 'translate(500px, 600px)');
  const second = tileOf('b.png', 'translate(300px, 800px)');
  const third = tileOf('c.png', 'translate(700px, 400px)');
  const { wrapper } = tileContainerOf(0, '', [first, second, third]);
  const pane = elementOf({ children: [wrapper] });
  const capture = captureOf();
  captureTiles(pane, { x: 0, y: 0, scale: 1 }, imageStoreOf(), capture);
  assert.strictEqual(capture.minX, 300, 'the smallest x, not 0');
  assert.strictEqual(capture.minY, 400, 'and the smallest y, from a different tile');
  assert.notStrictEqual(capture.minX, 0);
}
{
  // Negative offsets reduce correctly too -- the two axes are tracked independently, so the corner need not
  // belong to any single tile.
  const a = tileOf('a.png', 'translate(-100px, 50px)');
  const b = tileOf('b.png', 'translate(50px, -100px)');
  const { wrapper } = tileContainerOf(0, '', [a, b]);
  const capture = captureOf();
  captureTiles(elementOf({ children: [wrapper] }), { x: 0, y: 0, scale: 1 }, imageStoreOf(), capture);
  assert.strictEqual(capture.minX, -100);
  assert.strictEqual(capture.minY, -100);
}
{
  // NO TILES leaves the corner at its incoming value, so an empty basemap does not corrupt the capture.
  const capture = captureOf();
  const pane = elementOf({ children: [] });
  captureTiles(pane, { x: 0, y: 0, scale: 1 }, imageStoreOf(), capture);
  assert.strictEqual(capture.minX, 0);
  assert.strictEqual(capture.tiles.size, 0);
}

// --- captureOverlays ------------------------------------------------------------------------------
/** A Leaflet map double exposing just the two panes the module asks for. */
const mapOf = ({ tilePane, overlayPane }) => ({
  getPane: name => (name === 'overlayPane' ? overlayPane : tilePane),
});

{
  // OVERLAYS SORT BY THEIR OWN Z-INDEX, unlike tiles -- an overlay is a lone element, so there is no
  // container to consult. Two different rules four lines apart in the module, and unifying them would
  // reorder one of the two. The fixture again puts the higher first in the DOM.
  const high = elementOf({ tagName: 'IMG', src: 'high.png', zIndex: '9', width: 10, naturalWidth: 10 });
  const low = elementOf({ tagName: 'IMG', src: 'low.png', zIndex: '1', width: 10, naturalWidth: 10 });
  const overlayPane = elementOf({ children: [high, low] });
  const capture = captureOf();
  const store = imageStoreOf();
  captureOverlays(mapOf({ overlayPane }), { x: 0, y: 0, scale: 1 }, store, capture, null, true);
  assert.deepStrictEqual([...capture.tiles.keys()].map(element => element.src), ['low.png', 'high.png']);
}
{
  // `0 | +zIndex` coerces a missing or non-numeric z-index to 0 -- a bitwise-or trick that also truncates,
  // so a fractional z-index floors. Preserved.
  const missing = elementOf({ tagName: 'IMG', src: 'missing.png', zIndex: '', width: 1, naturalWidth: 1 });
  const auto = elementOf({ tagName: 'IMG', src: 'auto.png', zIndex: 'auto', width: 1, naturalWidth: 1 });
  const real = elementOf({ tagName: 'IMG', src: 'real.png', zIndex: '2', width: 1, naturalWidth: 1 });
  const overlayPane = elementOf({ children: [real, missing, auto] });
  const capture = captureOf();
  captureOverlays(mapOf({ overlayPane }), { x: 0, y: 0, scale: 1 }, imageStoreOf(), capture, null, true);
  const order = [...capture.tiles.keys()].map(element => element.src);
  assert.strictEqual(order[order.length - 1], 'real.png', 'the only real z-index sorts last');
}
{
  // AN `<img>` OVERLAY'S SCALE is displayed size over natural size, because it may be shown at other than
  // its natural size and drawing at the displayed size without the ratio would resample twice.
  const overlay = elementOf({
    tagName: 'IMG', src: 'overlay.png', transform: 'translate(5px, 5px)',
    width: 200, height: 100, naturalWidth: 400,
  });
  const overlayPane = elementOf({ children: [overlay] });
  const capture = captureOf();
  captureOverlays(mapOf({ overlayPane }), { x: 10, y: 20, scale: 1 }, imageStoreOf(), capture, null, true);
  const placement = capture.tiles.get(overlay);
  assert.strictEqual(placement.scale, 0.5, '200 displayed over 400 natural');
  assert.strictEqual(placement.width, 200);
  assert.strictEqual(placement.x, 15);
  assert.strictEqual(placement.y, 25);
}
{
  // THE CHART CANVAS'S SCALE is CSS width over BACKING width -- a different formula for a different reason,
  // since a canvas is already at device resolution and `style.width` is the authority on a retina display.
  const chartCanvas = elementOf({ tagName: 'CANVAS', width: 1600, height: 1200, styleWidth: '800px' });
  const overlayPane = elementOf({ children: [chartCanvas] });
  const capture = captureOf();
  captureOverlays(mapOf({ overlayPane }), { x: 0, y: 0, scale: 1 }, imageStoreOf(), capture,
    chartCanvas, true);
  assert.strictEqual(capture.tiles.get(chartCanvas).scale, 0.5, '800 CSS over 1600 backing');
  // AND ONLY FOR THE CHART'S OWN CANVAS. Another canvas with the same styling keeps the inherited scale.
  const otherCanvas = elementOf({ tagName: 'CANVAS', width: 1600, height: 1200, styleWidth: '800px' });
  const otherPane = elementOf({ children: [otherCanvas] });
  const otherCapture = captureOf();
  captureOverlays(mapOf({ overlayPane: otherPane }), { x: 0, y: 0, scale: 1 }, imageStoreOf(),
    otherCapture, chartCanvas, true);
  assert.strictEqual(otherCapture.tiles.get(otherCanvas).scale, 1, 'the base scale, unchanged');
}
{
  // A chart canvas with NO CSS width keeps the inherited scale -- the guard requires both conditions.
  const chartCanvas = elementOf({ tagName: 'CANVAS', width: 800, height: 600 });
  const overlayPane = elementOf({ children: [chartCanvas] });
  const capture = captureOf();
  captureOverlays(mapOf({ overlayPane }), { x: 0, y: 0, scale: 3 }, imageStoreOf(), capture,
    chartCanvas, true);
  assert.strictEqual(capture.tiles.get(chartCanvas).scale, 3);
  // The recorded size is the BACKING size, width and height separately -- and they differ here, so they
  // cannot be swapped. Every other canvas fixture is square or checks only the scale.
  assert.strictEqual(capture.tiles.get(chartCanvas).width, 800);
  assert.strictEqual(capture.tiles.get(chartCanvas).height, 600);
}
{
  // AN EMPTY MAP leaves the corner at the ORIGIN. `captureMapLayers` seeds `minX`/`minY` at 0 and
  // `captureTiles` overwrites them from the first tile -- so with no tiles at all the seed is the answer,
  // and it is the only input that can see what the seed is. A non-zero seed would shift every export of a
  // map whose basemap has not loaded yet.
  const store = imageStoreOf();
  let captured;
  captureMapLayers(
    mapOf({ tilePane: elementOf({ children: [] }), overlayPane: elementOf({ children: [] }) }),
    null, true, store, result => { captured = result; });
  assert.strictEqual(captured.minX, 0, 'the seeded corner, since no tile replaced it');
  assert.strictEqual(captured.minY, 0);
  assert.strictEqual(captured.tiles.size, 0);
  assert.deepStrictEqual(store.requested, [], 'and nothing was preloaded');
}
{
  // `includeChartCanvas` false SKIPS the chart canvas, which is how a basemap-only capture is taken -- and
  // it skips only that one, leaving other canvases and images in place.
  const chartCanvas = elementOf({ tagName: 'CANVAS', width: 100, height: 100 });
  const otherCanvas = elementOf({ tagName: 'CANVAS', width: 50, height: 50 });
  const image = elementOf({ tagName: 'IMG', src: 'o.png', width: 10, naturalWidth: 10 });
  const overlayPane = elementOf({ children: [chartCanvas, otherCanvas, image] });
  const capture = captureOf();
  captureOverlays(mapOf({ overlayPane }), { x: 0, y: 0, scale: 1 }, imageStoreOf(), capture,
    chartCanvas, false);
  assert.strictEqual(capture.tiles.has(chartCanvas), false, 'the chart canvas was skipped');
  assert.strictEqual(capture.tiles.has(otherCanvas), true);
  assert.strictEqual(capture.tiles.has(image), true);
}
{
  // ANY OTHER TAG IS IGNORED -- only IMG and CANVAS are captured, so a stray div in the overlay pane does
  // not become a placement with no source to draw from.
  const div = elementOf({ tagName: 'DIV' });
  const svg = elementOf({ tagName: 'SVG' });
  const overlayPane = elementOf({ children: [div, svg] });
  const capture = captureOf();
  captureOverlays(mapOf({ overlayPane }), { x: 0, y: 0, scale: 1 }, imageStoreOf(), capture, null, true);
  assert.strictEqual(capture.tiles.size, 0);
}
{
  // A CANVAS IS NOT REGISTERED WITH THE IMAGE STORE -- there is nothing to load. Only images are.
  const canvas = elementOf({ tagName: 'CANVAS', width: 10, height: 10 });
  const image = elementOf({ tagName: 'IMG', src: 'i.png', width: 10, naturalWidth: 10 });
  const overlayPane = elementOf({ children: [canvas, image] });
  const store = imageStoreOf();
  captureOverlays(mapOf({ overlayPane }), { x: 0, y: 0, scale: 1 }, store, captureOf(), null, true);
  assert.deepStrictEqual(store.requested, ['i.png']);
}

// --- captureMapLayers -----------------------------------------------------------------------------
{
  // Both panes are walked, and the callback fires only after the images have loaded. THE WAIT IS ESSENTIAL:
  // tiles are registered during the walk and are almost certainly still in flight, so drawing immediately
  // would produce a blank or partial basemap.
  const tile = tileOf('tile.png', 'translate(10px, 10px)');
  const { wrapper } = tileContainerOf(0, '', [tile]);
  const tilePane = elementOf({ transform: 'translate(100px, 200px)', children: [wrapper] });
  const overlay = elementOf({ tagName: 'IMG', src: 'overlay.png', width: 10, naturalWidth: 10 });
  const overlayPane = elementOf({ children: [overlay] });
  const store = imageStoreOf({ defer: true });

  let captured = null;
  captureMapLayers(mapOf({ tilePane, overlayPane }), null, true, store, capture => {
    captured = capture;
  });
  assert.strictEqual(captured, null, 'not yet -- the images are still loading');
  assert.deepStrictEqual(store.requested, ['tile.png', 'overlay.png'], 'but both were registered');

  store.release();
  assert.ok(captured, 'and now the callback fired');
  assert.strictEqual(captured.tiles.size, 2);
  // THE TILE PANE'S OWN TRANSFORM IS THE BASE for both walks, so the overlay is offset by it too.
  assert.strictEqual(captured.tiles.get(tile).x, 110, 'pane 100 + tile 10');
  assert.strictEqual(captured.tiles.get(overlay).x, 100, 'the overlay inherits the tile pane\'s offset');
}
{
  // The base offset seeds `scale: 1` and zero width/height, so every placement has those keys even when
  // nothing set them -- which is what lets the draw step multiply by `scale` unconditionally.
  const tile = tileOf('t.png', '');
  const { wrapper } = tileContainerOf(0, '', [tile]);
  const tilePane = elementOf({ children: [wrapper] });
  let captured;
  captureMapLayers(mapOf({ tilePane, overlayPane: elementOf({ children: [] }) }), null, true,
    imageStoreOf(), capture => { captured = capture; });
  assert.strictEqual(captured.tiles.get(tile).scale, 1);
}

// --- renderMapToDataUri ---------------------------------------------------------------------------
/** A 2D context double that records every draw. */
const contextOf = () => {
  const draws = [];
  return { draws, drawImage: (...args) => draws.push(args) };
};

/** A canvas double whose `toDataURL` can be made to throw, as a tainted canvas does. */
const canvasOf = ({ taint = false, uri = 'data:image/png;base64,AAAA' } = {}) => {
  const context = contextOf();
  return {
    context,
    getContext: () => context,
    toDataURL() {
      if (taint) throw new Error('SecurityError: tainted canvas');
      return uri;
    },
  };
};

{
  // The happy path: the chart is drawn into the target first, then every captured placement is composited,
  // then the URI is handed to the callback.
  // A NON-SQUARE tile: 256 by 128. A square one cannot see width and height swapped, which is the
  // plainest form of a fixture whose values agree.
  const tile = tileOf('tile.png', 'translate(20px, 30px)', 256, 128);
  const { wrapper } = tileContainerOf(0, '', [tile]);
  const tilePane = elementOf({ children: [wrapper] });
  const overlayPane = elementOf({ children: [] });
  const canvas = canvasOf();
  const chartDraws = [];

  let uri;
  renderMapToDataUri(
    mapOf({ tilePane, overlayPane }),
    (width, height) => { canvas.size = { width, height }; return canvas; },
    { width: 800, height: 600 },
    null,
    (context, flag) => chartDraws.push(flag),
    result => { uri = result; },
    () => imageStoreOf(),
  );

  assert.deepStrictEqual(canvas.size, { width: 800, height: 600 }, 'a canvas of the requested size');
  assert.deepStrictEqual(chartDraws, [true], 'the chart is drawn first, with the export flag');
  assert.strictEqual(uri, 'data:image/png;base64,AAAA');
  assert.strictEqual(canvas.context.draws.length, 1, 'one tile composited');
  const [source, x, y, width, height] = canvas.context.draws[0];
  assert.strictEqual(x, 20);
  assert.strictEqual(y, 30);
  assert.strictEqual(width, 256, 'width x scale, with scale 1');
  assert.strictEqual(height, 128, 'and the height is its own, not the width');
  // THE SOURCE IS THE IMAGE STORE'S COPY, not the DOM element -- the element may be cross-origin and would
  // taint the canvas, whereas the store has already resolved that through its CORS ladder.
  assert.notStrictEqual(source, tile);
  assert.deepStrictEqual(source, { source: 'tile.png' });
}
{
  // A TILE THAT FAILED TO LOAD IS SKIPPED, so a missing basemap tile leaves a gap rather than a
  // broken-image mark. The good tile beside it still draws, which is what makes this a gap and not a
  // failure.
  const missing = tileOf('missing.png', 'translate(0px, 0px)');
  const present = tileOf('present.png', 'translate(256px, 0px)');
  const { wrapper } = tileContainerOf(0, '', [missing, present]);
  const tilePane = elementOf({ children: [wrapper] });
  const canvas = canvasOf();

  renderMapToDataUri(
    mapOf({ tilePane, overlayPane: elementOf({ children: [] }) }),
    () => canvas,
    { width: 100, height: 100 },
    null,
    () => {},
    () => {},
    () => imageStoreOf({
      records: {
        // A truthy `im` on the MISSING record, so the `isMissing` test is the only thing that can
        // exclude it. With `im: null` the tile is skipped by the `if (source)` guard instead, and the
        // isMissing branch is never the reason -- a fixture that agrees with the code for the wrong
        // reason.
        'missing.png': { isMissing: true, im: { source: 'a stale placeholder' } },
        'present.png': { isMissing: false, im: { source: 'present.png' } },
      },
    }),
  );
  assert.strictEqual(canvas.context.draws.length, 1, 'only the tile that loaded');
  assert.deepStrictEqual(canvas.context.draws[0][0], { source: 'present.png' });
}
{
  // THE CHART CANVAS IS SUBSTITUTED BY THE COMPOSED SIZE, because the chart has already been rendered into
  // the target -- drawing the canvas into itself would double it. `drawImage(size, ...)` is odd-looking and
  // deliberate.
  const chartCanvas = elementOf({ tagName: 'CANVAS', width: 100, height: 100 });
  const overlayPane = elementOf({ children: [chartCanvas] });
  const canvas = canvasOf();
  const size = { width: 800, height: 600 };

  renderMapToDataUri(
    mapOf({ tilePane: elementOf({ children: [] }), overlayPane }),
    () => canvas, size, chartCanvas, () => {}, () => {}, () => imageStoreOf(),
  );
  assert.strictEqual(canvas.context.draws.length, 1);
  assert.strictEqual(canvas.context.draws[0][0], size, 'the size object itself is the draw source');
}
{
  // THE `try/finally`. A tainted canvas makes `toDataURL` throw, and the callback MUST still run or the
  // caller waits forever. So the error propagates AND the callback fires -- with `undefined`, since there is
  // no URI to give it.
  const canvas = canvasOf({ taint: true });
  let called = 0;
  let received = 'not called';
  assert.throws(() => renderMapToDataUri(
    mapOf({ tilePane: elementOf({ children: [] }), overlayPane: elementOf({ children: [] }) }),
    () => canvas,
    { width: 10, height: 10 },
    null,
    () => {},
    uri => { called += 1; received = uri; },
    () => imageStoreOf(),
  ), /Error exporting chart/);
  assert.strictEqual(called, 1, 'the callback ran despite the throw');
  assert.strictEqual(received, undefined, 'with no URI');
}
{
  // THE FLOOR IS A NO-OP TODAY, and that is worth an assertion in both directions.
  //
  // `renderMapToDataUri` floors its placements, apparently to avoid seams from resampling onto fractional
  // pixels -- but `accumulateTranslate`'s integer-only parse guarantees the offsets are already integers, so
  // the floor can never do anything. It is defensive code that reads as load-bearing, and it becomes live
  // the moment the parsing defect above is fixed.
  const tile = tileOf('t.png', 'translate(1.5px, 2.5px)');
  const { wrapper } = tileContainerOf(0, '', [tile]);
  const canvas = canvasOf();
  renderMapToDataUri(
    mapOf({ tilePane: elementOf({ children: [wrapper] }), overlayPane: elementOf({ children: [] }) }),
    () => canvas, { width: 10, height: 10 }, null, () => {}, () => {}, () => imageStoreOf(),
  );
  const [, x, y] = canvas.context.draws[0];
  // The fractional transform did NOT arrive as 1.5 -- it arrived as the defect's 1 and 5, both already
  // integral, so the floor had nothing to do.
  assert.strictEqual(x, 1);
  assert.strictEqual(y, 5);
  assert.strictEqual(Number.isInteger(x), true);
  assert.strictEqual(x, Math.floor(x), 'the floor was a no-op');
}
{
  // The scale multiplies the drawn size, which is how a retina chart canvas and a resized image overlay both
  // come out at the right dimensions.
  const overlay = elementOf({
    tagName: 'IMG', src: 'o.png', transform: '', width: 200, height: 100, naturalWidth: 400,
  });
  const canvas = canvasOf();
  renderMapToDataUri(
    mapOf({ tilePane: elementOf({ children: [] }), overlayPane: elementOf({ children: [overlay] }) }),
    () => canvas, { width: 10, height: 10 }, null, () => {}, () => {}, () => imageStoreOf(),
  );
  const [, , , width, height] = canvas.context.draws[0];
  assert.strictEqual(width, 100, '200 x scale 0.5');
  assert.strictEqual(height, 50);
}
{
  // A fresh image store is built per export, via the injected factory -- so one export's tile cache does not
  // leak into another's.
  let builds = 0;
  const canvas = canvasOf();
  renderMapToDataUri(
    mapOf({ tilePane: elementOf({ children: [] }), overlayPane: elementOf({ children: [] }) }),
    () => canvas, { width: 1, height: 1 }, null, () => {}, () => {},
    () => { builds += 1; return imageStoreOf(); },
  );
  assert.strictEqual(builds, 1);
}

// --- drawCapturedMapLayers ------------------------------------------------------------------------
/*
 * This function needs no view. It reads exactly one thing from each of its two view arguments --
 * `settings().zoom` -- and writes to a `drawPrimitive` sink. Everything else is arithmetic over a placement
 * map. So the honest doubles below are complete rather than stubs, and the earlier judgement that "pinning a
 * stub of it would be worse than pinning nothing" left the whole function unmeasured: its zoom ratio, both
 * origin terms, the image-store substitution, the missing-tile skip, the tag dispatch and every coordinate
 * of the emitted rectangle.
 *
 * The two views are given DIFFERENT zooms and the capture a NON-ZERO corner, because the interesting terms
 * all vanish at a ratio of 1 or a corner of the origin.
 */
const viewOfZoom = zoom => ({ settings: () => ({ zoom }) });
/** A renderer that records the primitives it is handed. */
const rendererOf = () => {
  const drawn = [];
  return { drawn, drawPrimitive: primitive => drawn.push(primitive) };
};
const PRIMITIVE_TYPES = { image: 'IMAGE_PRIMITIVE' };

{
  assert.strictEqual(typeof drawCapturedMapLayers, 'function');
  assert.strictEqual(drawCapturedMapLayers.length, 6);
}
{
  // ONE IMAGE TILE, with every term non-trivial, checked as a full snapshot of the emitted primitive.
  //
  // The arithmetic, worked out independently here: ratio = 6 / 2 = 3. The capture corner is (10, 20), so
  // `origin` is `{ x: -10, y: -20, scaledX: 30, scaledY: 60 }` -- note `x`/`y` are NEGATED and
  // `scaledX`/`scaledY` are NOT. For a placement at (50, 70):
  //   x1 = (50 - (-10)) * 3 - 30 = 180 - 30 = 150
  //   y1 = (70 - (-20)) * 3 - 60 = 270 - 60 = 210
  //   x2 = 150 + 8 * 3 = 174     (width 8)
  //   y2 = 210 + 4 * 3 = 222     (height 4)
  // The width and height differ, so they cannot be swapped; the two coordinates differ, so nor can they.
  const tile = elementOf({ tagName: 'IMG', src: 'tile.png' });
  const capture = { minX: 10, minY: 20, tiles: new Map([[tile, { x: 50, y: 70, width: 8, height: 4 }]]) };
  const store = imageStoreOf();
  const renderer = rendererOf();
  drawCapturedMapLayers(
    viewOfZoom(2), viewOfZoom(6), store, capture, renderer, PRIMITIVE_TYPES);

  assert.strictEqual(renderer.drawn.length, 1);
  assert.deepStrictEqual(renderer.drawn[0], {
    type: 'IMAGE_PRIMITIVE',
    src: { type: 'html', el: { source: 'tile.png' } },
    specifier: null,
    x1: 150,
    y1: 210,
    x2: 174,
    y2: 222,
    alpha: 1,
  });
  // THE RATIO IS EXPORT OVER SOURCE, not the other way up. Stated separately because the snapshot above
  // would also be satisfied by the reciprocal if the two zooms were equal, and 3 versus 1/3 is the
  // difference between an export at the right size and one a ninth of it.
  assert.strictEqual(renderer.drawn[0].x2 - renderer.drawn[0].x1, 24, 'the width was scaled UP by 3');

  // THE SOURCE IS THE IMAGE STORE'S COPY, not the DOM element -- the element may be tainted by
  // cross-origin restrictions and the store has already resolved that.
  assert.notStrictEqual(renderer.drawn[0].src.el, tile);
  assert.deepStrictEqual(store.requested, ['tile.png']);
}
{
  // A RATIO OF 1 with a non-zero corner isolates the two origin terms from each other. At ratio 1 the
  // placement should come through shifted by exactly nothing: `(x + 10) * 1 - 10` is `x`. That is the
  // identity the two origin terms exist to produce, and it fails if either is negated or unscaled.
  const tile = elementOf({ tagName: 'IMG', src: 'a.png' });
  const capture = { minX: 10, minY: 20, tiles: new Map([[tile, { x: 50, y: 70, width: 8, height: 4 }]]) };
  const renderer = rendererOf();
  drawCapturedMapLayers(
    viewOfZoom(4), viewOfZoom(4), imageStoreOf(), capture, renderer, PRIMITIVE_TYPES);
  assert.strictEqual(renderer.drawn[0].x1, 50, 'at ratio 1 the placement is unchanged');
  assert.strictEqual(renderer.drawn[0].y1, 70);
  // And the corner's x and y are not interchangeable: they differ here, and using one for the other
  // would shift the tile by 10 in the wrong axis.
  assert.notStrictEqual(capture.minX, capture.minY);
}
{
  // A MISSING TILE IS SKIPPED ENTIRELY -- no primitive at all, so a basemap gap stays a gap rather than
  // becoming a broken-image mark. The missing record still carries a truthy `im`, so the skip is what
  // excludes it rather than an absent source falling through some other guard.
  const present = elementOf({ tagName: 'IMG', src: 'ok.png' });
  const missing = elementOf({ tagName: 'IMG', src: 'gone.png' });
  const capture = {
    minX: 0,
    minY: 0,
    tiles: new Map([
      [present, { x: 0, y: 0, width: 4, height: 4 }],
      [missing, { x: 8, y: 8, width: 4, height: 4 }],
    ]),
  };
  const store = imageStoreOf({
    records: { 'gone.png': { im: { source: 'a stale placeholder' }, isMissing: true } },
  });
  const renderer = rendererOf();
  drawCapturedMapLayers(viewOfZoom(1), viewOfZoom(1), store, capture, renderer, PRIMITIVE_TYPES);
  assert.strictEqual(renderer.drawn.length, 1, 'only the present tile was drawn');
  assert.deepStrictEqual(renderer.drawn[0].src.el, { source: 'ok.png' });
}
{
  // THE TAG DISPATCH, all three arms. A CANVAS is drawn from the ELEMENT ITSELF -- it is already pixels
  // and there is nothing to look up -- while anything that is neither IMG nor CANVAS is skipped rather
  // than being drawn as whatever it happens to be. A DIV in the overlay pane is ordinary: Leaflet puts
  // its own control containers there.
  const canvas = elementOf({ tagName: 'CANVAS' });
  const div = elementOf({ tagName: 'DIV' });
  const capture = {
    minX: 0,
    minY: 0,
    tiles: new Map([
      [canvas, { x: 1, y: 2, width: 4, height: 6 }],
      [div, { x: 3, y: 4, width: 4, height: 6 }],
    ]),
  };
  const renderer = rendererOf();
  drawCapturedMapLayers(viewOfZoom(1), viewOfZoom(1), imageStoreOf(), capture, renderer, PRIMITIVE_TYPES);
  assert.strictEqual(renderer.drawn.length, 1, 'the canvas only');
  assert.strictEqual(renderer.drawn[0].src.el, canvas, 'and by reference, not through the store');
  assert.deepStrictEqual(
    [renderer.drawn[0].x1, renderer.drawn[0].y1, renderer.drawn[0].x2, renderer.drawn[0].y2],
    [1, 2, 5, 8], 'width 4 and height 6 are not interchangeable');
}
{
  // THE ORDER OF THE PRIMITIVES FOLLOWS THE CAPTURE'S INSERTION ORDER, which is the z-order the capture
  // pass established. A `Map` preserves it, and that is the only thing keeping the basemap under the
  // overlays here -- so it is asserted rather than assumed.
  const first = elementOf({ tagName: 'IMG', src: '1.png' });
  const second = elementOf({ tagName: 'IMG', src: '2.png' });
  const third = elementOf({ tagName: 'IMG', src: '3.png' });
  const capture = {
    minX: 0,
    minY: 0,
    tiles: new Map([first, second, third].map(
      (element, at) => [element, { x: at, y: 0, width: 1, height: 1 }])),
  };
  const renderer = rendererOf();
  drawCapturedMapLayers(viewOfZoom(1), viewOfZoom(1), imageStoreOf(), capture, renderer, PRIMITIVE_TYPES);
  assert.deepStrictEqual(renderer.drawn.map(primitive => primitive.src.el.source),
    ['1.png', '2.png', '3.png']);
}

console.log('MODULE: all assertions passed');
