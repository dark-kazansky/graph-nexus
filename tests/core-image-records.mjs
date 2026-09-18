/**
 * Persisted suite for `src/imageRecords.js` (3 importers, 204 lines).
 *
 * One record per image source — the loaded element, its dimensions, its atlas coordinates and any derived
 * copies — plus the canvas work that produces those copies.
 *
 * Two of the seven exports touch the DOM, so a canvas double is installed before the module is imported. It
 * records every call in order, which is the point: `circularCutoutOf`'s correctness is entirely in the *sequence*
 * of context operations and the nine arguments to `drawImage`, and a stub that only reported a canvas back would
 * show none of it.
 *
 * Three findings drive the suite, and all three are cases where the code does less than its name suggests:
 *
 *  1. **`invalidImageError`'s SVG refinement is DEAD**, because `hasExtension` compares the last *five*
 *     characters against a four-character `'.svg'`. It is reachable only when `src` is the bare string `'.svg'`.
 *     This is the consumer that defect 1 in PROGRESS.md refers to, and the suite pins both the dead path and the
 *     one degenerate input that reaches it.
 *  2. **`highResSourceFor` assumes a three-character extension** — it blindly drops the last four characters. A
 *     `.jpeg` source leaves a stray dot; a two-character name is eaten entirely.
 *  3. **`imageTypeOf` is defeated by a query string**, since its extension pattern is anchored to the end.
 *
 * `imageTypeOf` is also a RECONSTRUCTION, so it gets the widest input sweep here.
 *
 * Run: node core-image-records.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

// --- The canvas double, installed before the module under test is imported ------------------------
/** Every DOM/context call, in order. Cleared per fixture. */
const calls = [];
/** What `getContext` should return; set to null to simulate an exhausted canvas allowance. */
let contextToReturn;
const recordingContext = () => ({
  save: () => calls.push(['save']),
  restore: () => calls.push(['restore']),
  beginPath: () => calls.push(['beginPath']),
  clip: () => calls.push(['clip']),
  arc: (...args) => calls.push(['arc', ...args]),
  drawImage: (...args) => calls.push(['drawImage', ...args]),
});
globalThis.document = {
  createElement: (tag) => {
    calls.push(['createElement', tag]);
    const canvas = {
      width: 0,
      height: 0,
      getContext: (kind) => { calls.push(['getContext', kind]); return contextToReturn; },
      // The canvas dimensions are recorded AT RASTERISE TIME, not read back afterwards. `toDataUri` returns
      // only the string, so without this a mutant that never sizes the canvas -- or swaps the two -- is
      // invisible.
      toDataURL: (...args) => {
        calls.push(['toDataURL', ...args]);
        calls.push(['canvasSizeAtRasterise', canvas.width, canvas.height]);
        return 'data:image/png;base64,STUB';
      },
    };
    return canvas;
  },
};

const {
  UNASSIGNED_ATLAS_COORDINATES, newImageRecord, highResSourceFor, imageTypeOf, invalidImageError,
  circularCutoutOf, toDataUri,
} = await import('../src/chart/imageRecords.js');
const { hasExtension } = await import('../src/chart/coreUtils.js');

/** Runs `work` with a fresh call log and a working context, returning the log. */
const withCanvas = (work) => {
  calls.length = 0;
  contextToReturn = recordingContext();
  const result = work();
  return { result, calls: [...calls] };
};
const callNamed = (log, name) => log.find(entry => entry[0] === name);

// --- `UNASSIGNED_ATLAS_COORDINATES` --------------------------------------------------------------
{
  // Spread into every new record so the fields exist from the start -- the WebGL layer reads them
  // unconditionally, and `textureBank: -1` is the sentinel for "not in any bank".
  assert.deepStrictEqual({ ...UNASSIGNED_ATLAS_COORDINATES }, {
    colourComponentTexture: 0,
    textureBank: -1,
    u1: 0,
    u2: 0,
    v1: 0,
    v2: 0,
  });
  assert.ok(Object.isFrozen(UNASSIGNED_ATLAS_COORDINATES), 'frozen, since it is spread into every record');
  assert.strictEqual(UNASSIGNED_ATLAS_COORDINATES.textureBank, -1,
    'the "not packed" sentinel is -1, not 0 -- bank 0 is a real bank');
}

// --- `imageTypeOf` (RECONSTRUCTION) --------------------------------------------------------------
{
  // The artifact read `return n && "getGraphEngine".toLowerCase() || ""`, where the string is a decoder-table
  // artefact standing in for `n[1]`. Reconstructed as the captured group, corroborated by the one consumer:
  // `newImageRecord` tests `imageTypeOf(src).slice(0, 3) === 'svg'`, which a constant could never satisfy.
  // So the widest sweep in this suite goes here.
  const cases = [
    ['a.png', 'png', 'a plain extension'],
    ['a.PNG', 'png', 'lowercased'],
    ['a.SVG', 'svg'],
    ['path/to/x.jpeg', 'jpeg', 'a path is fine'],
    ['http://host/a.gif', 'gif', 'and a URL'],
    ['a.b.c.webp', 'webp', 'only the last extension'],
    ['a.p9', 'p9', 'digits are allowed'],
    ['noext', '', 'no extension at all'],
    ['a.', '', 'a trailing dot is not an extension'],
    ['', '', 'the empty string'],
  ];
  for (const [src, expected, why] of cases) {
    assert.strictEqual(imageTypeOf(src), expected, `${JSON.stringify(src)} ${why || ''}`.trim());
  }
}
{
  // Data URIs are matched FIRST, because `data:image/svg+xml,...` has no file extension to find. The MIME
  // subtype is taken whole, up to the comma -- so a base64 marker comes along with it.
  assert.strictEqual(imageTypeOf('data:image/png,AAAA'), 'png');
  assert.strictEqual(imageTypeOf('data:image/svg+xml,<svg/>'), 'svg+xml', 'the whole subtype, plus is fine');
  assert.strictEqual(imageTypeOf('data:image/svg+xml;base64,AAA'), 'svg+xml;base64',
    'the parameters are not stripped');
  // Which is harmless for the one consumer, since it only compares the first three characters.
  assert.strictEqual(imageTypeOf('data:image/svg+xml;base64,AAA').slice(0, 3), 'svg');
  // The pattern requires at least one character after the comma, so an empty payload does not match either
  // branch and falls through to the empty string.
  assert.strictEqual(imageTypeOf('data:image/png,'), '', 'an empty payload matches nothing');
  assert.strictEqual(imageTypeOf('data:image/png'), '', 'and neither does a missing comma');
}
{
  // The ORDER matters only when a source matches both patterns, which needs a data URI whose payload ends in
  // something extension-shaped. `data:image/png,logo.svg` matches the data-URI form as `png` and the extension
  // form as `svg` -- so this is the fixture that pins which is tried first.
  assert.strictEqual(imageTypeOf('data:image/png,logo.svg'), 'png',
    'the data-URI branch wins, so the MIME type is reported rather than the payload text');
  assert.strictEqual(imageTypeOf('data:image/svg+xml,a.png'), 'svg+xml');
  // And the consequence for the one consumer: a PNG data URI carrying `.svg` text is not treated as an SVG.
  assert.strictEqual(newImageRecord('data:image/png,logo.svg', null).isSVG, false);
}
{
  // The data-URI pattern is anchored to the START, so a `data:image/` appearing later in a URL is not treated as
  // one -- it falls through to the extension branch.
  assert.strictEqual(imageTypeOf('http://host/data:image/png,x.gif'), 'gif',
    'anchored, so the embedded data-URI text is ignored');
  assert.strictEqual(imageTypeOf('data:image/png,x.gif'), 'png', 'while the same string at the start matches');
}
{
  // LIMITATION: the extension pattern is anchored to the end of the string, so any suffix defeats it -- a query
  // string or a fragment yields no type at all, and therefore `isSVG: false` for `x.svg?v=2`.
  assert.strictEqual(imageTypeOf('x.png?q=1'), '', 'a query string defeats the extension match');
  assert.strictEqual(imageTypeOf('x.png#frag'), '', 'as does a fragment');
  assert.strictEqual(newImageRecord('x.svg?v=2', null).isSVG, false,
    'so a versioned SVG URL is not recognised as SVG');
  assert.strictEqual(newImageRecord('x.svg', null).isSVG, true, 'while the plain form is');
}

// --- `newImageRecord` ---------------------------------------------------------------------------
{
  // The full shape, asserted in one go -- a record is read field by field all over the WebGL and layout code,
  // so a missing or renamed field is a real break and this is the cheapest place to catch it.
  assert.deepStrictEqual(newImageRecord('pic.png', 'ELEMENT'), {
    src: 'pic.png',
    im: 'ELEMENT',
    co: null,
    ci: null,
    width: 64,
    height: 64,
    imageRatio: 1,
    isLoaded: false,
    hasControlColour: false,
    hasCutout: false,
    isCors: false,
    isHiRes: false,
    isMissing: false,
    isAsset: false,
    isEmoji: false,
    isSVG: false,
    uri: {},
    colourComponentTexture: 0,
    textureBank: -1,
    u1: 0,
    u2: 0,
    v1: 0,
    v2: 0,
  });
}
{
  // The placeholder size is 64, NOT zero. A record may be measured before it finishes loading, and a zero size
  // propagates into layout as a degenerate box.
  const record = newImageRecord('a.png', null);
  assert.strictEqual(record.width, 64);
  assert.strictEqual(record.height, 64);
  assert.strictEqual(record.imageRatio, 1, 'and a square ratio to match');
  // The derived-canvas slots start null and are filled lazily.
  assert.strictEqual(record.co, null, 'the control-coloured variant');
  assert.strictEqual(record.ci, null, 'and the circular cutout');
}
{
  // `isSVG` comes from `imageTypeOf(src).slice(0, 3) === 'svg'`, so it is a PREFIX test -- which is what lets it
  // catch `svg+xml` from a data URI, and also means it accepts anything else starting `svg`.
  assert.strictEqual(newImageRecord('a.svg', null).isSVG, true);
  assert.strictEqual(newImageRecord('data:image/svg+xml,<svg/>', null).isSVG, true, 'the data-URI form too');
  assert.strictEqual(newImageRecord('data:image/svg+xml;base64,AAA', null).isSVG, true);
  assert.strictEqual(newImageRecord('a.png', null).isSVG, false);
  assert.strictEqual(newImageRecord('a.svgz', null).isSVG, true,
    'a prefix test, so `svgz` also reads as SVG');
  assert.strictEqual(newImageRecord('noext', null).isSVG, false);
}
{
  // The two flags are coerced with `Boolean`, so a truthy non-boolean becomes `true` rather than being stored
  // as-is -- consumers test them with `===` in places.
  assert.deepStrictEqual(
    [undefined, null, 0, '', false, 1, 'x', {}].map(value => newImageRecord('a.png', null, value).isHiRes),
    [false, false, false, false, false, true, true, true],
  );
  assert.deepStrictEqual(
    [undefined, 0, 1, 'x'].map(value => newImageRecord('a.png', null, false, value).isAsset),
    [false, false, true, true],
  );
}
{
  // `uri` is a fresh cache per record, not a shared object -- otherwise one image's rasterisations would be
  // served for another.
  const first = newImageRecord('a.png', null);
  const second = newImageRecord('b.png', null);
  assert.notStrictEqual(first.uri, second.uri);
  first.uri['64'] = 'data:...';
  assert.deepStrictEqual(second.uri, {}, 'and writing to one does not reach the other');
  // The atlas coordinates are spread, so each record owns its own copy and packing one does not affect another.
  first.textureBank = 3;
  assert.strictEqual(second.textureBank, -1);
  assert.strictEqual(UNASSIGNED_ATLAS_COORDINATES.textureBank, -1, 'nor the frozen source');
}

// --- `highResSourceFor` -------------------------------------------------------------------------
{
  // Replaces the last four characters -- an extension plus its dot -- with `@2x.png`.
  assert.strictEqual(highResSourceFor('icon.png'), 'icon@2x.png');
  assert.strictEqual(highResSourceFor('ab.gif'), 'ab@2x.png');
  assert.strictEqual(highResSourceFor('path/to/icon.png'), 'path/to/icon@2x.png', 'a path survives');
  // ALWAYS produces a `.png`, whatever went in -- retina assets are png by convention.
  assert.strictEqual(highResSourceFor('icon.svg'), 'icon@2x.png', 'an svg source still yields png');
  assert.strictEqual(highResSourceFor('icon.gif'), 'icon@2x.png');
}
{
  // LIMITATION, preserved: it assumes a THREE-character extension, because it drops a fixed four characters
  // rather than finding the dot. Only ever applied to bundled assets, whose names the library controls -- but
  // the failure modes are worth pinning, since a future caller might not know that.
  assert.strictEqual(highResSourceFor('icon.jpeg'), 'icon.@2x.png',
    'a four-character extension leaves a stray dot');
  assert.strictEqual(highResSourceFor('icon.bmp'), 'icon@2x.png', 'three is the assumed length');
  assert.strictEqual(highResSourceFor('x.p'), '@2x.png', 'a short name is eaten entirely');
  assert.strictEqual(highResSourceFor(''), '@2x.png', 'and so is the empty string');
  assert.strictEqual(highResSourceFor('icon@2x.png'), 'icon@2x@2x.png',
    'it is not idempotent -- applying it twice doubles the suffix');
}

// --- `invalidImageError` ------------------------------------------------------------------------
{
  // `naturalWidth === 0` after load is the browser's way of reporting a failed decode: the load event fires
  // either way, so this is the only reliable signal.
  assert.strictEqual(invalidImageError({ naturalWidth: 10, src: 'a.png' }), null, 'a decoded image is fine');
  const error = invalidImageError({ naturalWidth: 0, src: 'a.png' });
  assert.ok(error instanceof Error, 'a zero natural width is a failure');
  assert.strictEqual(error.message, 'Invalid Image');
  // A missing `naturalWidth` is NOT treated as a failure -- the guard requires the property to exist, which is
  // what lets a canvas element (used for emoji) pass through.
  assert.strictEqual(invalidImageError({ src: 'a.png' }), null, 'absent naturalWidth is not zero');
  assert.strictEqual(invalidImageError({}), null, 'nor is an empty element');
}
{
  // The SVG refinement is DEAD CODE, and this is the consumer PROGRESS.md defect 1 names. `hasExtension`
  // compares the last FIVE characters against the four-character `'.svg'`, so it is false for every realistic
  // filename -- meaning SVG validity rests on `naturalWidth` alone and the extra `width === 0` test never runs.
  assert.strictEqual(hasExtension('svg', 'a.svg'), false, 'the defect, restated at the source');
  assert.strictEqual(hasExtension('svg', 'icon.svg'), false);
  assert.strictEqual(hasExtension('svg', '.svg'), true, 'true ONLY for the bare four-character string');

  // So an SVG with a zero natural width but a usable rendered width is still rejected -- the refinement that
  // would have saved it is unreachable.
  assert.ok(invalidImageError({ naturalWidth: 0, width: 10, src: 'a.svg' }) instanceof Error,
    'the width check did not apply');
  assert.ok(invalidImageError({ naturalWidth: 0, width: 10, src: 'icon.svg' }) instanceof Error);
  assert.strictEqual(invalidImageError({ naturalWidth: 10, width: 0, src: 'a.svg' }), null,
    'and a zero rendered width alone is never a failure');

  // The one input that DOES reach the refinement is the degenerate src `'.svg'`. Pinned so the branch is known
  // to be live-but-unreachable-in-practice rather than simply broken -- and so that repairing `hasExtension`
  // has a test showing what would change.
  assert.strictEqual(invalidImageError({ naturalWidth: 0, width: 10, src: '.svg' }), null,
    'with src ".svg" the refinement runs and spares the image');
  assert.ok(invalidImageError({ naturalWidth: 0, width: 0, src: '.svg' }) instanceof Error,
    'while zero on both counts still fails');
}
{
  // The refinement is skipped for data URIs, whose content is inline and cannot half-arrive. Since the SVG test
  // is dead anyway this changes nothing today, but the guard is asserted so its intent survives.
  assert.ok(invalidImageError({ naturalWidth: 0, width: 10, src: 'data:image/svg+xml,x' }) instanceof Error);
  // The data-URI test is a prefix comparison on the first eleven characters, so a `src` that merely contains
  // the string elsewhere is not treated as one.
  assert.ok(invalidImageError({ naturalWidth: 0, width: 0, src: 'http://h/data:image/x' }) instanceof Error);
  // A missing `src` is treated as the empty string rather than throwing.
  assert.ok(invalidImageError({ naturalWidth: 0 }) instanceof Error, 'no src at all');
  assert.ok(invalidImageError({ naturalWidth: 0, src: null }) instanceof Error);
}

// --- `circularCutoutOf` -------------------------------------------------------------------------
{
  // The source is CENTRE-CROPPED to a square: the shorter side sets the diameter and the longer side is trimmed
  // equally from both ends, so a wide photograph yields its middle rather than its left edge.
  const { result, calls: log } = withCanvas(() => circularCutoutOf({ im: { width: 100, height: 60 } }));
  assert.strictEqual(result.width, 60, 'the canvas is square, at the shorter side');
  assert.strictEqual(result.height, 60);
  // The full operation sequence. Order matters: the clip must be established before the draw, and the save/
  // restore pair must bracket it so the clip does not leak to the next user of the context.
  assert.deepStrictEqual(log.map(entry => entry[0]), [
    'createElement', 'getContext', 'save', 'beginPath', 'arc', 'clip', 'drawImage', 'restore',
  ]);
  assert.deepStrictEqual(callNamed(log, 'createElement'), ['createElement', 'canvas']);
  assert.deepStrictEqual(callNamed(log, 'getContext'), ['getContext', '2d']);
  // The circle is inscribed: centred at the radius, full turn, anticlockwise flag false.
  assert.deepStrictEqual(callNamed(log, 'arc'), ['arc', 30, 30, 30, 0, 2 * Math.PI, false]);
  // Nine-argument `drawImage`: the source rect is the centred square, the destination fills the canvas.
  assert.deepStrictEqual(callNamed(log, 'drawImage'),
    ['drawImage', { width: 100, height: 60 }, 20, 0, 60, 60, 0, 0, 60, 60],
    'trimmed 20 from each side horizontally, nothing vertically');
}
{
  // A tall source is trimmed on the OTHER axis, which is what distinguishes a real centre-crop from a
  // hard-coded one.
  const { calls: log } = withCanvas(() => circularCutoutOf({ im: { width: 60, height: 100 } }));
  assert.deepStrictEqual(callNamed(log, 'drawImage'),
    ['drawImage', { width: 60, height: 100 }, 0, 20, 60, 60, 0, 0, 60, 60]);
}
{
  // An already-square source is not trimmed at all -- the `diameter < side` guards keep the offsets at zero
  // rather than computing a zero-width crop.
  const { calls: log, result } = withCanvas(() => circularCutoutOf({ im: { width: 80, height: 80 } }));
  assert.deepStrictEqual(callNamed(log, 'drawImage'),
    ['drawImage', { width: 80, height: 80 }, 0, 0, 80, 80, 0, 0, 80, 80]);
  assert.strictEqual(result.width, 80);
}
{
  // The offsets are FLOORED, so an odd trim rounds toward the left/top rather than producing a fractional
  // source rect.
  const { calls: log } = withCanvas(() => circularCutoutOf({ im: { width: 101, height: 60 } }));
  assert.deepStrictEqual(callNamed(log, 'drawImage')[2], 20, 'floor((101 - 60) / 2) is 20, not 20.5');
}
{
  // The radius is also floored, so for an ODD diameter the inscribed circle is a half-pixel short of the canvas
  // -- 41 gives radius 20 on a 41-wide canvas. Pinned as the actual behaviour rather than assumed to round up.
  const { calls: log, result } = withCanvas(() => circularCutoutOf({ im: { width: 41, height: 41 } }));
  assert.strictEqual(result.width, 41, 'the canvas takes the full odd diameter');
  assert.deepStrictEqual(callNamed(log, 'arc'), ['arc', 20, 20, 20, 0, 2 * Math.PI, false],
    'while the circle is floored to 20');
}

// --- `toDataUri` -------------------------------------------------------------------------------
{
  // Rasterises at the requested size and returns the data URI.
  const { result, calls: log } = withCanvas(() => toDataUri('ELEMENT', 30, 40));
  assert.strictEqual(result, 'data:image/png;base64,STUB');
  assert.deepStrictEqual(log.map(entry => entry[0]),
    ['createElement', 'getContext', 'drawImage', 'toDataURL', 'canvasSizeAtRasterise']);
  // The canvas is sized to the requested dimensions, in that order -- width to width. Asserted at rasterise
  // time, since `toDataUri` hands back only the string and the canvas is never exposed.
  assert.deepStrictEqual(callNamed(log, 'canvasSizeAtRasterise'), ['canvasSizeAtRasterise', 30, 40],
    'sized 30 wide by 40 tall, not transposed and not left at zero');
  // And the draw fills it -- a five-argument `drawImage`, not nine.
  assert.deepStrictEqual(callNamed(log, 'drawImage'), ['drawImage', 'ELEMENT', 0, 0, 30, 40]);
  assert.deepStrictEqual(callNamed(log, 'toDataURL'), ['toDataURL'], 'no format or quality argument');
}
{
  // Returns null when no 2D context can be obtained -- which happens when the browser has exhausted its canvas
  // allowance. The caller treats that as "cannot export this image" rather than failing outright, so it must
  // not throw, and must not attempt the draw.
  calls.length = 0;
  contextToReturn = null;
  assert.strictEqual(toDataUri('ELEMENT', 30, 40), null);
  assert.deepStrictEqual(calls.map(entry => entry[0]), ['createElement', 'getContext'],
    'it stopped before drawing');
}
{
  // Zero dimensions are passed through rather than guarded -- the caller decides what sizes make sense.
  const { calls: log } = withCanvas(() => toDataUri('ELEMENT', 0, 0));
  assert.deepStrictEqual(callNamed(log, 'drawImage'), ['drawImage', 'ELEMENT', 0, 0, 0, 0]);
}

console.log('MODULE: all assertions passed');
