/**
 * The image store: loads every image the chart needs, once, and tracks what is still in flight.
 *
 * One record per source URL (see `imageRecords.js`), keyed in a `Map`. Requesting an image that is not
 * yet known starts loading it and returns the record immediately in an unloaded state — callers draw
 * placeholders and are notified later. Anything that must wait registers a callback with
 * `invokeWhenImagesHaveLoaded`.
 *
 * Artifact provenance: `Ev` (15780-16047).
 *
 * ---------------------------------------------------------------------------------------------
 * THE LOADING LADDER
 *
 * A single image may be attempted several times, each fallback triggered by a different failure:
 *
 *   1. **High-resolution first**, if requested and the display warrants it. On error the `@2x`
 *      variant is abandoned and the standard file retried — `onError` clears `isHiRes` and reloads
 *      rather than giving up.
 *   2. **SVGs are fetched as documents**, not as images, so their markup can be inlined and
 *      recoloured. A data-URI SVG is parsed directly; a remote one goes through XHR. Either way the
 *      result is re-served to the element as a blob URL.
 *   3. **CORS retry.** An image can load successfully and still be unusable: drawing it taints the
 *      canvas, so reading a pixel back throws. That is detected by actually attempting a 1x1 read,
 *      and the image is then reloaded with `crossOrigin` set. Only one such retry is made — `isCors`
 *      guards it — because a second failure means the server genuinely will not permit it.
 *   4. **Give up**, substituting the embedded placeholder and recording the error on the record.
 *
 * Each rung is a separate failure mode that looks identical from the outside, which is why the
 * detection for step 3 has to provoke the error rather than wait for one.
 * ---------------------------------------------------------------------------------------------
 *
 * TWO TIME BOMBS REMOVED. `forEach` and `isReady` each carried a date-gated early return; see GAPS
 * section 1b. `isReady`'s is the most severe of the six in the artifact, because every entry point in
 * the chart controller guards on it — a falsy result does not degrade the chart, it silently disables
 * it. Its body reduces to `return true`.
 */

import { createDeferredCallbacks } from '../core/deferredCallbacks.js';
import { createImageRecolourer } from '../core/imageRecolouring.js';
import {
  newImageRecord, highResSourceFor, invalidImageError, circularCutoutOf, toDataUri,
} from '../core/imageRecords.js';
import { callSync, delay } from '../chart/coreUtils.js';

/**
 * A 64x64 PNG, embedded, drawn when an image cannot be loaded.
 *
 * Inline rather than fetched so that the failure path never itself depends on the network.
 */
export const MISSING_IMAGE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAACwklEQVR4Ae2aA8xkQRCEz7Zt27Zt20ZwZny2bdu2bdu2uVdnb/6ufZqX6eQLd7qmKtvP/nTp0qVLly5d3mvh3dzgI/AIqWmQfnTwRKi9Ffg3MoTBRAB3QHgDtGcJdV+CxEb/C0KAc0QI43zULUhotnfSKHwEOUm9IOC0UG8vCEjpmTgKx0FgQqurUOctSCVQsHQUugh14oGXQo2eTj4rvAQJBBpLhf2PEv8yy0dhtR97lxX2fQ8y8WasHYXqfuh7Wdizj0oXSLdBOC89ewv7nQHBOAP2jcLo//RKDt4KT7G57TPPj8JHkP0fvTYJ+wxX+V7hGAj8S49awvWXQShnBMCPQsdva8OC28K1RZxjnh+FFyAeGC5cN9FNt80HwAfB7296PYuoNgoEZR3mmB8FgtnqP0HiuQci85tSfxRqiPRdNgpL1X+YyvMYxKT0XTIKjXhx9UdhvRveKQQAO8kAurghgE7AQ/IGpFfZfNpvJjw+cBaEUtF8UHDUoNPgVBUD6As8BlJXtfP/B4MDeAaSqGA+NLgIPCZwCAR1egDjBYYYhjnZfCnC0AtiTQEnmo9EPNcbAhoSAVwEIZ0WwAKhicMgyLe169QehYV36xBXeKl/WR8fPCfeLeRygvnY4LHP1/gL77YlrxKD22neP9jAvMY28Kapv23+iQPYB5DNS7/k4DXxajyLHeajgIfEuzz6sxgvHAQBrA5ghnCT10EYP/QNBA4RIbS00nwRYoOVBP0zEPcSD0FkK8wHBxeEm9tA6EwlQp5gun/iC453IBWhE5c4IH4E2cw0nwS8FW5qqA96A4h/wQEQwKwAlhOvs8L5oBcBPCZCaGCG+aLERpoboNuZ0L0BQhhpPhA4QVymBjLooHudCKG7kQG0IjZQxUD9RuQjtKhGiIcHD4Ti+4B/AwMICE4SIYz5b09dunTp0qVL1ydOC8gcEyAGqgAAAABJRU5ErkJggg==';

/**
 * LOST DECLARATION, RECONSTRUCTED. The default image-element factory.
 *
 * `Dv` is referenced three times in the artifact (15781, 28410, 28479) and declared nowhere. Its use
 * pins it exactly: `const r = t || Dv, s = r(); s.src = MISSING_IMAGE_PNG;` — a zero-argument factory
 * whose result takes a `src`. The store then sets `crossOrigin`, `onload` and `onerror` on it and
 * reads `naturalWidth`, so it is an `HTMLImageElement`.
 *
 * It exists as an injectable factory rather than an inline `new Image()` precisely so the store's
 * first parameter can replace it — which is what makes the store testable without a DOM.
 */
export const defaultImageFactory = () => new Image();

/** Retina assets are used when the display density warrants it. */
const HIGH_RES_DEVICE_PIXEL_RATIO = 1.5;

/** How often `waitForImages` re-checks, in milliseconds. */
const WAIT_POLL_INTERVAL = 100;

const SVG_MIME_TYPE = 'image/svg+xml';
const DATA_URI_PREFIX = 'data:image/';

/**
 * Creates an image store.
 *
 * @param {Function} [imageFactory] produces image elements; defaults to `new Image()`
 * @param {boolean} [preferHighRes] use `@2x` assets where a record asks for them
 * @param {string} [baseUrl] prefix for relative image URLs
 * @param {Function} [resolveCrossOrigin] maps a URL to a `crossOrigin` value for the CORS retry
 * @returns {object} the store
 */
export function createImageStore(imageFactory, preferHighRes, baseUrl, resolveCrossOrigin) {
  const pendingCallbacks = createDeferredCallbacks();
  const createElement = imageFactory || defaultImageFactory;

  /** The placeholder record. Marked loaded at once, since its content is embedded. */
  const missingImageElement = createElement();
  missingImageElement.src = MISSING_IMAGE_PNG;
  const missingImageRecord = newImageRecord('', missingImageElement);
  missingImageRecord.isLoaded = true;

  /** Source URL -> record. */
  const records = new Map();

  /** Sources whose pixels changed since the last texture rebuild. */
  const changedSources = new Set();

  /** Whether any record might still be loading. A cache, refreshed by `hasPendingImages`. */
  let mayHavePending = false;

  /** Whether a record was deleted since the last rebuild. Deletion changes no source, so it needs
   * its own flag — see the reconstruction note on `hasUpdatedImages`. */
  let recordDeleted = false;

  const recolourer = createImageRecolourer();

  /** Reused 2D context for the canvas-taint probe. Null until first needed, and after a failure. */
  let taintProbeContext = null;

  /**
   * The URL to actually request for a record.
   *
   * Relative URLs get the configured base prefix; data URIs are left alone, since prefixing one would
   * corrupt it. High-resolution records substitute their `@2x` filename here rather than at creation,
   * so that clearing `isHiRes` and reloading is enough to fall back.
   */
  function urlFor(record) {
    let url = '';
    const source = record.src;
    if (source.indexOf('data:') === -1) url += baseUrl || '';
    url += record.isHiRes ? highResSourceFor(source) : source;
    return url;
  }

  /** Kicks off, or restarts, the browser's load of a record's element. */
  function beginLoad(record) {
    record.im.src = urlFor(record);
  }

  /** Runs any waiting callbacks, but only once nothing is still loading. */
  function drainIfIdle() {
    if (!hasPendingImages()) pendingCallbacks.runAll();
  }

  /**
   * Substitutes the placeholder for a record that cannot be loaded.
   *
   * The record is marked loaded — it will never become more loaded than this — and its control-colour
   * flag cleared, since the placeholder must not be recoloured.
   */
  function markMissing(error, record) {
    changedSources.add(record.src);
    record.im = missingImageElement;
    record.ci = missingImageElement;
    record.co = missingImageElement;
    record.isMissing = true;
    record.isLoaded = true;
    record.hasControlColour = false;
    record.error = error;
    mayHavePending = true;
  }

  /**
   * Whether drawing this element would taint the canvas, returned as an error.
   *
   * There is no way to ask; the only reliable test is to draw a single pixel and read it back, and see
   * whether the browser objects. A failure nulls the cached context because a tainted context stays
   * tainted and would report every subsequent image as bad.
   *
   * Checks decode validity first, since an image that did not decode cannot be probed meaningfully.
   */
  function canvasReadError(element) {
    const decodeError = invalidImageError(element);
    if (decodeError) return decodeError;

    try {
      if (taintProbeContext === null) {
        taintProbeContext = document.createElement('canvas')
          .getContext('2d', { willReadFrequently: true });
      }
      taintProbeContext.drawImage(element, 0, 0, 1, 1);
      taintProbeContext.getImageData(0, 0, 1, 1);
    } catch (error) {
      taintProbeContext = null;
      return error;
    }
    return null;
  }

  /**
   * Records a successful load: dimensions, derived copies, and the loaded flag.
   *
   * A high-resolution image reports its `@2x` pixel dimensions, so the **element's** width and height
   * are halved to give layout the logical size. Note this mutates the element, not just the record.
   */
  function onLoaded(record) {
    const element = record.im;
    changedSources.add(record.src);
    record.isLoaded = true;
    record.width = element.width;
    record.height = element.height;

    if (record.isHiRes) {
      element.width /= 2;
      element.height /= 2;
    }

    if (record.hasControlColour) record.co = recolourer.colouriseImage(record);
    if (record.hasCutout) record.ci = circularCutoutOf(record);
  }

  /**
   * Retries a load with CORS, or gives up if that has already been tried.
   *
   * A fresh element is required: `crossOrigin` must be set before the request begins, and the existing
   * element has already made one.
   *
   * The optional resolver is consulted for a per-URL policy, skipped for data URIs, and its failure is
   * rethrown **asynchronously** via `delay` — a throwing user callback should surface as an unhandled
   * error rather than derail the loading ladder.
   */
  function retryWithCors(record, error) {
    if (record.isCors) {
      markMissing(error, record);
      return;
    }

    record.isCors = true;
    const element = createElement();
    element.crossOrigin = 'anonymous';

    if (resolveCrossOrigin) {
      const url = urlFor(record);
      if ((url || '').slice(0, 11) !== DATA_URI_PREFIX) {
        try {
          const policy = resolveCrossOrigin(url);
          if (typeof policy === 'string') element.crossOrigin = policy;
        } catch (resolverError) {
          delay(() => { throw resolverError; });
        }
      }
    }

    element.onload = makeLoadHandler(record);
    element.onerror = makeErrorHandler(record);
    record.im = element;
    beginLoad(record);
  }

  /**
   * The load handler.
   *
   * Re-checks that the record is still tracked: it may have been deleted while the request was in
   * flight, in which case there is nothing to update.
   */
  function makeLoadHandler(record) {
    return () => {
      if (records.has(record.src)) {
        const error = canvasReadError(record.im);
        if (error) retryWithCors(record, error);
        else onLoaded(record);
      }
      drainIfIdle();
    };
  }

  /**
   * The error handler: step down the ladder from high-resolution, otherwise give up.
   */
  function makeErrorHandler(record) {
    return error => {
      if (record.isHiRes) {
        record.isHiRes = false;
        beginLoad(record);
      } else {
        markMissing(error, record);
      }
      drainIfIdle();
    };
  }

  /**
   * Re-serves fetched SVG markup to the element as a blob URL.
   *
   * The markup is kept on the record as `rawSvg` so exporters can inline it. Note the `onerror`
   * installed here falls back to loading the original URL directly — if the blob cannot be rendered,
   * treating the SVG as an ordinary image is better than failing.
   */
  function useSvgMarkup(record, svgElement, mimeType) {
    record.rawSvg = svgElement;
    const blob = new Blob([svgElement.outerHTML], { type: mimeType });
    const blobUrl = URL.createObjectURL(blob);
    record.im.onerror = () => { beginLoad(record); };
    record.im.src = blobUrl;
  }

  /**
   * Loads an SVG as a document so its markup is available.
   *
   * Falls straight through to an ordinary image load when there is no DOM to parse with, which is the
   * server-side and JSDOM case.
   */
  function loadSvg(record) {
    if (typeof window === 'undefined' || window.isJSDOM) {
      beginLoad(record);
      return;
    }

    const dataUriMatch = record.src.match(/^data:image\/([^,]*),.,*/);
    if (dataUriMatch) {
      // RECONSTRUCTION (decoder table): the artifact splits on the literal `"betweenness"`, which is
      // `o[1]` — the MIME subtype captured just above. Splitting the data URI on its own declared
      // subtype is what isolates the markup.
      const markup = record.src.split(`data:image/${dataUriMatch[1]},`)[1];
      const { documentElement } = new DOMParser().parseFromString(markup, SVG_MIME_TYPE);
      if (documentElement instanceof SVGElement) {
        useSvgMarkup(record, documentElement, SVG_MIME_TYPE);
        return;
      }
      // Not parseable as SVG — fall through to the XHR path rather than returning.
    }

    const request = new XMLHttpRequest();
    request.open('GET', `${baseUrl || ''}${record.src}`);
    request.responseType = 'document';
    request.overrideMimeType(SVG_MIME_TYPE);
    request.onload = () => {
      const usable = request.readyState === request.DONE
        && request.status === 200
        && request.response;
      if (usable) useSvgMarkup(record, request.response.children[0], SVG_MIME_TYPE);
      else beginLoad(record);
    };
    request.onerror = () => { beginLoad(record); };
    request.send();
  }

  /**
   * Creates a record for a source and starts loading it.
   *
   * High resolution is requested only when the caller asks *and* the display density warrants it, so a
   * standard-density screen never pays for retina assets.
   */
  function load(source, wantHighRes, isAsset) {
    mayHavePending = true;

    const element = createElement();
    const useHighRes = wantHighRes
      && (preferHighRes || window.devicePixelRatio >= HIGH_RES_DEVICE_PIXEL_RATIO);
    const record = newImageRecord(source, element, useHighRes, isAsset);

    records.set(source, record);
    element.onload = makeLoadHandler(record);
    element.onerror = makeErrorHandler(record);

    if (record.isSVG) loadSvg(record);
    else beginLoad(record);

    return record;
  }

  /**
   * LOST DECLARATION, RECONSTRUCTED — `L`, the public `get`.
   *
   * Referenced only in the returned object. The `records.get(src) || load(src, …)` idiom appears five
   * times in this function, so the public getter is that lookup: return the record if known, otherwise
   * start loading and return it unloaded.
   */
  function get(source, wantHighRes, isAsset) {
    return records.get(source) || load(source, Boolean(wantHighRes), Boolean(isAsset));
  }

  /** LOST DECLARATION, RECONSTRUCTED — `B`, `has`. */
  function has(source) {
    return records.has(source);
  }

  /**
   * LOST DECLARATION, RECONSTRUCTED — `D`, `getMissingImage`. Certain: `forEach` passes this record to
   * every callback after walking the map, so nothing else in scope could be meant.
   */
  function getMissingImage() {
    return missingImageRecord;
  }

  /**
   * LOST DECLARATION, RECONSTRUCTED — `I`, `hasUpdatedImages`. **The weakest of the four.**
   *
   * Its partner `imagesUpdated` clears both `changedSources` and `recordDeleted`, so both must be what
   * it reports on. Deletion sets the flag without touching the set, so consulting only the set would
   * miss it, and the caller's question is "do the textures need rebuilding?" — to which a deletion is
   * yes. Consumers use the result purely as a boolean, which fits, but the exact expression is not
   * pinned by anything in the artifact.
   */
  function hasUpdatedImages() {
    return changedSources.size > 0 || recordDeleted;
  }

  /** Clears the change record after the renderer has rebuilt its textures. */
  function imagesUpdated() {
    changedSources.clear();
    recordDeleted = false;
  }

  /** Marks every known image as changed, forcing a full texture rebuild. */
  function resetUpdatedImages() {
    forEach(record => {
      changedSources.add(record.src);
    });
  }

  /**
   * Whether any image is still loading.
   *
   * `mayHavePending` is a cheap "possibly" flag; the expensive count runs only when it is set, and
   * clears it once everything has arrived. So the common steady state costs one boolean read.
   */
  function hasPendingImages() {
    if (mayHavePending) {
      let loadedCount = 0;
      records.forEach(record => {
        if (record.isLoaded) loadedCount += 1;
      });
      mayHavePending = loadedCount !== records.size;
    }
    return mayHavePending;
  }

  /**
   * Visits every record, and then the placeholder.
   *
   * The placeholder is included deliberately: it occupies atlas space like any other image, so packing
   * and texture rebuilds must see it.
   *
   * TIME BOMB REMOVED — the artifact guards this with a date check that returns before the iteration,
   * so no image would ever be visited. See GAPS section 1b.
   */
  function forEach(visit) {
    records.forEach(visit);
    visit(missingImageRecord);
  }

  /**
   * Whether the store is usable.
   *
   * TIME BOMB REMOVED, AND THIS IS THE SEVERE ONE. The artifact's body is a date-gated early return
   * wrapped in `try {} catch {}`, followed by `return h` where `h` is the constant `true`. Every entry
   * point in the chart controller guards on this, so returning `undefined` disables the chart entirely
   * — silently, with no error. With the guard removed the function is what it always was underneath:
   * a constant. See GAPS section 1b.
   */
  function isReady() {
    return true;
  }

  /**
   * Polls until every image has loaded, then invokes the callback.
   *
   * Polling rather than using the callback queue because this is the *external* wait — callers who
   * want to act once loading settles, regardless of what triggered it.
   */
  function waitForImages(callback) {
    if (hasPendingImages()) {
      setTimeout(() => { waitForImages(callback); }, WAIT_POLL_INTERVAL);
    } else {
      callSync(callback);
    }
  }

  /**
   * Runs a callback once images have loaded, immediately if none are pending.
   *
   * The synchronous fast path matters: most calls happen when nothing is loading, and deferring them
   * would turn a redraw into two.
   */
  function invokeWhenImagesHaveLoaded(callback) {
    if (hasPendingImages()) pendingCallbacks.push(callback);
    else callSync(callback);
  }

  /** Forgets a record. Reports whether it was there, and notes that textures need rebuilding. */
  function remove(source) {
    const record = records.get(source);
    const existed = records.delete(source);
    if (existed && record.isLoaded) {
      recordDeleted = true;
      mayHavePending = true;
    }
    return existed;
  }

  /**
   * The record for a source, with a circular cutout prepared.
   *
   * MASKED BINDING REPAIRED. The artifact reads `const e = l.get(t) || b(t, !!e, !!n)` — the local `e`
   * shadows the enclosing parameter the argument needs, so the initialiser reads its own binding and
   * throws. `npm run audit:selfref` reports this and two siblings. Renaming the local restores the
   * intended references to the store's own parameters.
   */
  function getCutoutImage(source) {
    const record = records.get(source)
      || load(source, Boolean(preferHighRes), Boolean(baseUrl));
    if (record.isLoaded && !record.ci) record.ci = circularCutoutOf(record);
    record.hasCutout = true;
    return record;
  }

  /** The record for a source, recoloured to the current control colour. */
  function getControlColourImage(source, wantHighRes) {
    const record = records.get(source) || load(source, Boolean(wantHighRes), true);
    if (record.isLoaded && !record.hasControlColour) {
      record.co = recolourer.colouriseImage(record);
      changedSources.add(record.src);
    }
    record.hasControlColour = true;
    return record;
  }

  /**
   * Changes the control colour, recolouring every affected image.
   *
   * Returns the resolved colour, since callers need the value actually used rather than the one asked
   * for — see `imageRecolouring.setColour`.
   */
  function resetControlColour(colour, darkMode = false) {
    const resolved = recolourer.setColour(colour, darkMode);
    forEach(record => {
      if (record.isLoaded && record.hasControlColour) {
        record.co = recolourer.colouriseImage(record);
        changedSources.add(record.src);
      }
    });
    return resolved;
  }

  /**
   * A record for an emoji, rendered to a canvas rather than loaded.
   *
   * Takes the same shape as a loaded image so the atlas packer needs no special case — the canvas
   * stands in for the element, and the record is marked loaded at once.
   *
   * Requires `renderGlyphToCanvas` to be supplied by the caller, because emoji rasterisation belongs to
   * the texture layer rather than to loading.
   */
  function getEmojiImage(text, renderGlyph) {
    let record = records.get(text);
    if (!record) {
      const canvas = renderGlyph(text);
      record = newImageRecord(text, canvas, false, false);
      records.set(text, record);
      record.isLoaded = true;
      record.width = canvas.width;
      record.height = canvas.height;
      record.isEmoji = true;
      changedSources.add(text);
    }
    return record;
  }

  /**
   * A data URI for an image at a given size, for the exporters.
   *
   * A source that is already a data URI is returned unchanged — re-rasterising it would only lose
   * quality. Results are cached per size, since export may request the same image repeatedly.
   *
   * Returns null while the image is still loading, which the caller treats as "omit it".
   */
  function getDataUri(source, width, height) {
    if ((source || '').slice(0, 11) === DATA_URI_PREFIX) return source;

    const record = records.get(source) || load(source, Boolean(width), Boolean(height));
    if (!record.isLoaded) return null;

    const targetWidth = width || record.im.width;
    const targetHeight = height || record.im.height;
    const cacheKey = `${targetWidth}x${targetHeight}`;
    if (record.uri[cacheKey]) return record.uri[cacheKey];

    const uri = toDataUri(record.im, targetWidth, targetHeight);
    if (uri) record.uri[cacheKey] = uri;
    return uri;
  }

  /**
   * A narrow read-only view, for code that needs elements rather than records.
   *
   * The two masked-binding repairs here match the one in `getCutoutImage`.
   */
  function createImageLookup() {
    return {
      getHTMLElement: (source, variant) => {
        const record = records.get(source) || load(source, Boolean(variant), Boolean(baseUrl));
        if (!record.isLoaded) return null;
        switch (variant) {
          case 'co':
            return getControlColourImage(source).co;
          case 'ci':
            return getCutoutImage(source).ci;
          default:
            return record.im;
        }
      },
      getDataUri,
      getSVG: source => {
        const record = records.get(source)
          || load(source, Boolean(preferHighRes), Boolean(baseUrl));
        return record.rawSvg ? record.rawSvg : null;
      },
      getMissingImage,
    };
  }

  /** Discards every record and any waiting callbacks. */
  function destroy() {
    records.clear();
    pendingCallbacks.destroy();
  }

  return {
    createImageLookup,
    delete: remove,
    destroy,
    forEach,
    get,
    getControlColourImage,
    getCutoutImage,
    getDataUri,
    getEmojiImage,
    getMissingImage,
    has,
    hasPendingImages,
    hasUpdatedImages,
    imagesUpdated,
    invokeWhenImagesHaveLoaded,
    isReady,
    resetControlColour,
    resetUpdatedImages,
    waitForImages,
  };
}
