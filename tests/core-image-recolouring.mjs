/**
 * Persisted suite for `src/imageRecolouring.js` (4 importers).
 *
 * The bundled navigation and overview controls ship as images drawn in the library's brand blue, and there
 * is no vector source to re-render from — so when a chart is given a different control colour the pixels
 * are recoloured directly, in HSL, replacing hue and saturation while preserving lightness so that
 * anti-aliasing and shading survive.
 *
 * **TWO DECODER RECONSTRUCTIONS, AND THEY ARE FALSIFIABLE.** Both `hslToRgb` calls were damaged
 * identically:
 *
 *     return Tn("arrange", "createLink", t[2]);          // in setColour
 *     const s = Tn("arrange", "createLink", i);          // in colouriseImage
 *
 * `"arrange"` and `"createLink"` decode to `e[0]` and `e[1]`, and in both cases the local `e` holds the
 * **target** HSL. The corroboration is that the same repair falls out of both sites independently — but
 * the stronger argument is that only that reading *does anything*: had the array been `t` (the reference
 * colour), `setColour` would return the reference colour it was just handed and `colouriseImage` would
 * repaint brand-coloured pixels brand-coloured.
 *
 * That is directly testable, so the suite asserts it rather than restating it: `setColour('red')` returns
 * a red, and the reference reading is asserted to return the brand blue — the two are compared, so the
 * wrong reading is ruled out by evidence rather than by argument.
 *
 * Run: node tests/core-image-recolouring.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';

/**
 * A minimal canvas DOM.
 *
 * `pixelsFor` lets a test seed the buffer `getImageData` returns, and every canvas records what was
 * written back through `putImageData` — which is how the recolouring is observed.
 */
const dom = {
  created: [],
  attached: new Map(),
  bodyOps: [],
  /** Pixel buffer handed to the next canvas that asks, if set. */
  nextPixels: null,
};

const makeCanvas = () => {
  const canvas = {
    id: '',
    width: 0,
    height: 0,
    drawCalls: [],
    clearCalls: [],
    written: null,
    seeded: dom.nextPixels,
    getContext(kind) {
      canvas.contextKind = kind;
      return {
        clearRect: (...args) => canvas.clearCalls.push(args),
        drawImage: (...args) => canvas.drawCalls.push(args),
        getImageData: (x, y, width, height) => ({
          data: canvas.seeded || new Uint8ClampedArray(width * height * 4),
        }),
        putImageData: (imageData, x, y) => { canvas.written = { imageData, x, y }; },
      };
    },
    parentNode: {
      replaceChild(fresh, old) {
        dom.bodyOps.push({ op: 'replaceChild', id: old.id });
        dom.attached.set(old.id, fresh);
      },
    },
  };
  dom.created.push(canvas);
  dom.nextPixels = null;
  return canvas;
};

globalThis.document = {
  createElement: () => makeCanvas(),
  getElementById: id => dom.attached.get(id) || null,
  getElementsByTagName: () => [{
    appendChild(canvas) { dom.bodyOps.push({ op: 'appendChild', id: canvas.id }); dom.attached.set(canvas.id, canvas); },
    removeChild(canvas) { dom.bodyOps.push({ op: 'removeChild', id: canvas.id }); dom.attached.delete(canvas.id); },
  }],
};

const { createImageRecolourer, createDebugCanvas } = await import('../src/export/imageRecolouring.js');
const { NAMED_COLORS, parseColorChannels, rgbToHsl, hslToRgb } = await import('../src/core/color.js');

const BRAND = parseColorChannels(NAMED_COLORS.ci);
const BRAND_HSL = rgbToHsl(BRAND[0], BRAND[1], BRAND[2]);
const DARK_DEFAULT = parseColorChannels(NAMED_COLORS.darkmodedefault);
const DARK_HSL = rgbToHsl(DARK_DEFAULT[0], DARK_DEFAULT[1], DARK_DEFAULT[2]);

/** Resets the DOM recording between cases. */
const resetDom = () => {
  dom.created.length = 0;
  dom.attached.clear();
  dom.bodyOps.length = 0;
  dom.nextPixels = null;
};

/** Runs `colouriseImage` against a seeded pixel buffer and returns what was written back. */
const recolour = (recolourer, pixels, { width = pixels.length / 4, height = 1 } = {}) => {
  resetDom();
  dom.nextPixels = new Uint8ClampedArray(pixels);
  const canvas = recolourer.colouriseImage({ im: { marker: 'source' }, width, height });
  return { canvas, written: [...canvas.written.imageData.data], source: dom.created[0] };
};

// --- THE RECONSTRUCTION: setColour, and why the alternative reading is ruled out --------------------
{
  // `setColour` returns the TARGET's hue and saturation at the REFERENCE's lightness. Asserted against a
  // value derived independently from `color.js`, not against a literal.
  const recolourer = createImageRecolourer();
  const targetHsl = rgbToHsl(255, 0, 0);
  const returned = recolourer.setColour('rgb(255, 0, 0)', false);
  assert.deepStrictEqual(returned, hslToRgb(targetHsl[0], targetHsl[1], BRAND_HSL[2]),
    'target hue and saturation, reference lightness');
  // Concretely: a full red at the brand blue's lightness is a darker red, not pure red.
  assert.deepStrictEqual(returned, [239, 0, 0]);
  assert.ok(returned[0] < 255, 'darkened to the reference lightness');
}
{
  // THE ALTERNATIVE READING IS RULED OUT BY EVIDENCE. Had the decoded array been `t` (the reference)
  // rather than `e` (the target), the call would be `hslToRgb(referenceH, referenceS, referenceL)` --
  // which reconstructs the reference colour exactly, so `setColour` would hand back the brand blue it was
  // never asked for and do no work at all.
  //
  // Both values are computed here and compared, so this is a falsification rather than a restatement.
  const recolourer = createImageRecolourer();
  const returned = recolourer.setColour('rgb(255, 0, 0)', false);
  const wrongReading = hslToRgb(BRAND_HSL[0], BRAND_HSL[1], BRAND_HSL[2]);
  assert.deepStrictEqual(wrongReading, BRAND, 'the reference reading reproduces the brand colour');
  assert.notDeepStrictEqual(returned, wrongReading,
    'and the actual result is not the brand colour, so the target reading is the one in effect');
}
{
  // NO TARGET MEANS "USE THE REFERENCE", i.e. leave the images as they were drawn -- and then the two
  // readings coincide, which is exactly why a fixture must supply a target to tell them apart.
  const recolourer = createImageRecolourer();
  assert.deepStrictEqual(recolourer.setColour(undefined, false), BRAND,
    'no target: the brand colour comes back');
  assert.deepStrictEqual(recolourer.setColour('', false), BRAND, 'an empty string is also no target');
  assert.deepStrictEqual(recolourer.setColour(null, false), BRAND);
}
{
  // DARK MODE USES A DIFFERENT REFERENCE, because the dark-mode assets are drawn in that colour rather
  // than in the brand blue.
  const recolourer = createImageRecolourer();
  assert.deepStrictEqual(recolourer.setColour(undefined, true), DARK_DEFAULT,
    'the dark-mode default comes back when no target is given');
  // And a target is applied at the DARK reference's lightness, not the brand's -- which is what makes the
  // two modes differ for the same target.
  const targetHsl = rgbToHsl(255, 0, 0);
  assert.deepStrictEqual(recolourer.setColour('rgb(255, 0, 0)', true),
    hslToRgb(targetHsl[0], targetHsl[1], DARK_HSL[2]));
  assert.notDeepStrictEqual(recolourer.setColour('rgb(255, 0, 0)', true),
    recolourer.setColour('rgb(255, 0, 0)', false),
    'the same target gives a different result in each mode');
}
{
  // `darkMode` defaults to false, so the brand reference is the default.
  const recolourer = createImageRecolourer();
  assert.deepStrictEqual(recolourer.setColour('rgb(255, 0, 0)'),
    recolourer.setColour('rgb(255, 0, 0)', false));
}
{
  // It returns CHANNELS, not a CSS string -- callers hand the array straight to a renderer.
  const recolourer = createImageRecolourer();
  const returned = recolourer.setColour('rgb(0, 255, 0)', false);
  assert.ok(Array.isArray(returned));
  assert.strictEqual(returned.length, 3, 'three channels, no alpha');
  returned.forEach(channel => {
    assert.ok(Number.isInteger(channel) && channel >= 0 && channel <= 255, `${channel} is a byte`);
  });
}
{
  // A named colour is accepted, since `parseColorChannels` resolves the table first.
  const recolourer = createImageRecolourer();
  const byName = recolourer.setColour('red', false);
  const byChannels = recolourer.setColour('rgb(255, 0, 0)', false);
  assert.deepStrictEqual(byName, byChannels, 'a name and its channels agree');
}

// --- colouriseImage: the recolouring itself --------------------------------------------------------
{
  // A BRAND-COLOURED PIXEL IS RECOLOURED, a differently-hued one is left alone, and ALPHA SURVIVES in
  // both cases -- transparency must not be disturbed by a colour change.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);

  const { written } = recolour(recolourer, [
    0, 174, 239, 255,   // the brand blue, opaque
    0, 255, 0, 128,     // green: a different hue
  ]);
  assert.deepStrictEqual(written.slice(0, 4), [239, 0, 0, 255], 'recoloured, alpha kept');
  assert.deepStrictEqual(written.slice(4, 8), [0, 255, 0, 128], 'left alone, alpha kept');
}
{
  // IN LIGHT MODE EACH PIXEL KEEPS ITS OWN LIGHTNESS, which is what preserves shading and anti-aliasing.
  // Two brand-hued pixels at different lightnesses must come out at different lightnesses.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);

  const { written } = recolour(recolourer, [
    0, 174, 239, 255,   // full-lightness brand blue
    0, 87, 120, 255,    // the same hue, about half the lightness
  ]);
  const bright = written.slice(0, 3);
  const dim = written.slice(4, 7);
  assert.notDeepStrictEqual(bright, dim, 'the two shades stayed distinct');
  assert.ok(dim[0] < bright[0], `the darker pixel is still darker (${dim[0]} < ${bright[0]})`);
  // Each is the target hue at its own lightness, computed independently.
  const targetHsl = rgbToHsl(255, 0, 0);
  const dimHsl = rgbToHsl(0, 87, 120);
  assert.deepStrictEqual(dim, hslToRgb(targetHsl[0], targetHsl[1], dimHsl[2]));
}
{
  // IN DARK MODE EVERY MATCHED PIXEL TAKES THE REFERENCE LIGHTNESS, flattening them to one tone.
  //
  // The asymmetry is deliberate: dark-mode assets are drawn flat, and preserving per-pixel lightness there
  // would carry over light-mode shading that no longer suits the background. Pinned by giving two
  // different lightnesses and asserting they come out identical -- the opposite of the light-mode case.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', true);

  // Two pixels at the dark-mode reference hue, at different lightnesses.
  const referenceHue = DARK_HSL[0];
  const bright = hslToRgb(referenceHue, 0.8, 0.7);
  const dim = hslToRgb(referenceHue, 0.8, 0.3);
  const { written } = recolour(recolourer, [
    bright[0], bright[1], bright[2], 255,
    dim[0], dim[1], dim[2], 200,
  ]);
  assert.deepStrictEqual(written.slice(0, 3), written.slice(4, 7),
    'both flattened to the same tone');
  const targetHsl = rgbToHsl(255, 0, 0);
  assert.deepStrictEqual(written.slice(0, 3), hslToRgb(targetHsl[0], targetHsl[1], DARK_HSL[2]),
    'and that tone is the target at the REFERENCE lightness');
  // Alpha still differs, so only the colour was flattened.
  assert.strictEqual(written[3], 255);
  assert.strictEqual(written[7], 200);
}
{
  // THE HUE TOLERANCE is about 7 degrees on a 0..1 scale -- tight enough to leave other coloured content
  // alone, loose enough to catch the compression artefacts around a brand-coloured edge.
  //
  // Both sides of the boundary are pinned, since a tolerance is only meaningful if it excludes something.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);
  const tolerance = 0.02;

  const atHue = hue => {
    const channels = hslToRgb(hue, 1, BRAND_HSL[2]);
    const { written } = recolour(recolourer, [channels[0], channels[1], channels[2], 255]);
    return written.slice(0, 3);
  };
  // Just inside: recoloured.
  const inside = atHue(BRAND_HSL[0] + tolerance * 0.5);
  assert.ok(inside[0] > inside[2], `a hue just inside is recoloured towards red (${inside})`);
  // Comfortably outside: untouched.
  const outsideHue = BRAND_HSL[0] + tolerance * 5;
  const outsideInput = hslToRgb(outsideHue, 1, BRAND_HSL[2]);
  assert.deepStrictEqual(atHue(outsideHue), outsideInput, 'a hue well outside is left exactly as it was');
  // The comparison is on ABSOLUTE difference, so the tolerance is two-sided.
  const below = atHue(BRAND_HSL[0] - tolerance * 0.5);
  assert.ok(below[0] > below[2], 'a hue just below is also recoloured');
  const farBelowHue = BRAND_HSL[0] - tolerance * 5;
  assert.deepStrictEqual(atHue(farBelowHue), hslToRgb(farBelowHue, 1, BRAND_HSL[2]),
    'and one well below is left alone');
}
{
  // The boundary itself is EXCLUSIVE: `>= tolerance` skips, so a pixel exactly at the tolerance is not
  // recoloured. Pinned because `>` and `>=` are otherwise indistinguishable.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);
  // A hue offset by exactly the tolerance. Built through the same HSL round trip so the difference really
  // is the tolerance after the conversion.
  const exact = hslToRgb(BRAND_HSL[0] + 0.02, 1, BRAND_HSL[2]);
  const roundTripped = rgbToHsl(exact[0], exact[1], exact[2]);
  const difference = Math.abs(roundTripped[0] - BRAND_HSL[0]);
  const { written } = recolour(recolourer, [exact[0], exact[1], exact[2], 255]);
  if (difference >= 0.02) {
    assert.deepStrictEqual(written.slice(0, 3), exact, 'at or beyond the tolerance: untouched');
  } else {
    // The round trip landed just inside, so it must have been recoloured -- either way the branch is
    // asserted rather than assumed.
    assert.notDeepStrictEqual(written.slice(0, 3), exact, 'just inside the tolerance: recoloured');
  }
}
{
  // EVERY PIXEL IS VISITED, four bytes at a time -- so a buffer of many pixels is fully processed and the
  // stride is right. A stride of 3 would drift out of alignment and corrupt later pixels.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);
  const pixelCount = 16;
  const pixels = [];
  for (let index = 0; index < pixelCount; index += 1) pixels.push(0, 174, 239, 255);

  const { written } = recolour(recolourer, pixels, { width: 4, height: 4 });
  assert.strictEqual(written.length, pixelCount * 4);
  for (let index = 0; index < pixelCount; index += 1) {
    assert.deepStrictEqual(written.slice(index * 4, index * 4 + 4), [239, 0, 0, 255],
      `pixel ${index} was recoloured`);
  }
}
{
  // A FULLY TRANSPARENT PIXEL is still recoloured if its hue matches -- alpha is not consulted by the
  // match. Pinned as the actual behaviour: it costs nothing and the alpha is preserved anyway.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);
  const { written } = recolour(recolourer, [0, 174, 239, 0]);
  assert.deepStrictEqual(written, [239, 0, 0, 0], 'recoloured, alpha still zero');
}
{
  // A COPY IS MADE rather than the source mutated, because the same image is recoloured again whenever
  // the control colour changes. Observable as: a fresh canvas is created, and the image is drawn into it.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);
  const source = { marker: 'the-source-image' };
  resetDom();
  dom.nextPixels = new Uint8ClampedArray([0, 174, 239, 255]);
  const canvas = recolourer.colouriseImage({ im: source, width: 1, height: 1 });

  assert.strictEqual(dom.created.length, 1, 'exactly one canvas created');
  assert.strictEqual(canvas, dom.created[0], 'and it is what was returned');
  assert.strictEqual(canvas.drawCalls.length, 1, 'the source was drawn into it');
  assert.strictEqual(canvas.drawCalls[0][0], source, 'the source image, by reference');
}
{
  // THE IMAGE IS DRAWN SCALED TO THE DESCRIPTOR'S DIMENSIONS, so a descriptor may resize as well as
  // recolour -- the draw carries width and height rather than just an origin.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);
  resetDom();
  dom.nextPixels = new Uint8ClampedArray(4 * 6);
  const canvas = recolourer.colouriseImage({ im: {}, width: 3, height: 2 });
  assert.strictEqual(canvas.width, 3, 'the canvas is sized from the descriptor');
  assert.strictEqual(canvas.height, 2);
  assert.deepStrictEqual(canvas.drawCalls[0].slice(1), [0, 0, 3, 2],
    'and the draw is scaled to those dimensions');
  // Cleared first, so a reused canvas cannot show stale pixels through transparent regions.
  assert.deepStrictEqual(canvas.clearCalls, [[0, 0, 3, 2]]);
  assert.strictEqual(canvas.contextKind, '2d');
}
{
  // THE RESULT IS WRITTEN BACK with `putImageData` at the origin -- without that the recolouring would
  // exist only in the detached buffer.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);
  const { canvas } = recolour(recolourer, [0, 174, 239, 255]);
  assert.ok(canvas.written, 'something was written back');
  assert.strictEqual(canvas.written.x, 0);
  assert.strictEqual(canvas.written.y, 0);
}
{
  // THE RECOLOURER IS STATEFUL: the colours are set once and applied to many images, and changing them
  // changes subsequent results without re-setting anything else.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);
  const asRed = recolour(recolourer, [0, 174, 239, 255]).written.slice(0, 3);
  recolourer.setColour('rgb(0, 255, 0)', false);
  const asGreen = recolour(recolourer, [0, 174, 239, 255]).written.slice(0, 3);
  assert.notDeepStrictEqual(asRed, asGreen, 'the new target took effect');
  assert.ok(asRed[0] > asRed[1], 'the first was reddish');
  assert.ok(asGreen[1] > asGreen[0], 'the second is greenish');
  // Two recolourers are independent.
  const other = createImageRecolourer();
  other.setColour('rgb(255, 0, 0)', false);
  assert.deepStrictEqual(recolour(other, [0, 174, 239, 255]).written.slice(0, 3), asRed);
  assert.deepStrictEqual(recolour(recolourer, [0, 174, 239, 255]).written.slice(0, 3), asGreen,
    'the first recolourer is unaffected');
}
{
  // AN EMPTY IMAGE is handled without throwing.
  const recolourer = createImageRecolourer();
  recolourer.setColour('rgb(255, 0, 0)', false);
  resetDom();
  dom.nextPixels = new Uint8ClampedArray(0);
  assert.doesNotThrow(() => recolourer.colouriseImage({ im: {}, width: 0, height: 0 }));
}
{
  // The factory returns exactly the two methods.
  const recolourer = createImageRecolourer();
  assert.deepStrictEqual(Object.keys(recolourer).sort(), ['colouriseImage', 'setColour']);
}

// --- createDebugCanvas ----------------------------------------------------------------------------
{
  // A DETERMINISTIC ID from the kind and bank index, so repeated calls address the same canvas rather
  // than accumulating them.
  resetDom();
  createDebugCanvas(64, 2, true, 'Image');
  assert.deepStrictEqual([...dom.attached.keys()], ['webglDebugImageCanvas2']);
  const canvas = dom.created[0];
  assert.strictEqual(canvas.id, 'webglDebugImageCanvas2');
  assert.strictEqual(canvas.width, 64, 'sized square from one argument');
  assert.strictEqual(canvas.height, 64);
  // The kind and index both participate, so two families do not collide.
  resetDom();
  createDebugCanvas(32, 7, true, 'Label');
  assert.deepStrictEqual([...dom.attached.keys()], ['webglDebugLabelCanvas7']);
}
{
  // THE CONTEXT IS RETURNED REGARDLESS of whether the canvas was attached -- callers draw into it to build
  // the texture even when it is not on screen. That is why `show` gates only the DOM work.
  resetDom();
  const shown = createDebugCanvas(16, 0, true, 'Image');
  assert.ok(shown && typeof shown.drawImage === 'function', 'a usable 2D context when shown');
  resetDom();
  const hidden = createDebugCanvas(16, 0, false, 'Image');
  assert.ok(hidden && typeof hidden.drawImage === 'function', 'and when not shown');
  assert.deepStrictEqual([...dom.attached.keys()], [], 'nothing was attached');
}
{
  // A SECOND SHOW REPLACES rather than appends, which is what keeps repeated debug renders from piling up
  // canvases in the body.
  resetDom();
  createDebugCanvas(16, 1, true, 'Image');
  assert.deepStrictEqual(dom.bodyOps.map(op => op.op), ['appendChild'], 'first time: appended');
  createDebugCanvas(16, 1, true, 'Image');
  assert.deepStrictEqual(dom.bodyOps.map(op => op.op), ['appendChild', 'replaceChild'],
    'second time: replaced');
  assert.strictEqual(dom.attached.size, 1, 'still exactly one');
  assert.strictEqual(dom.attached.get('webglDebugImageCanvas1'), dom.created[1],
    'and it is the newest canvas');
}
{
  // `show: false` REMOVES an existing canvas, so turning the debug option off cleans up.
  resetDom();
  createDebugCanvas(16, 3, true, 'Image');
  assert.strictEqual(dom.attached.size, 1);
  createDebugCanvas(16, 3, false, 'Image');
  assert.deepStrictEqual([...dom.attached.keys()], [], 'removed');
  assert.deepStrictEqual(dom.bodyOps.map(op => op.op), ['appendChild', 'removeChild']);
}
{
  // `show: false` with nothing attached is a no-op rather than an error -- so the debug option can be off
  // from the start.
  resetDom();
  assert.doesNotThrow(() => createDebugCanvas(16, 9, false, 'Image'));
  assert.deepStrictEqual(dom.bodyOps, [], 'the body was not touched at all');
}
{
  // A different bank index does not disturb an existing canvas, since the ids differ.
  resetDom();
  createDebugCanvas(16, 0, true, 'Image');
  createDebugCanvas(16, 1, true, 'Image');
  assert.deepStrictEqual([...dom.attached.keys()].sort(),
    ['webglDebugImageCanvas0', 'webglDebugImageCanvas1']);
  createDebugCanvas(16, 0, false, 'Image');
  assert.deepStrictEqual([...dom.attached.keys()], ['webglDebugImageCanvas1'],
    'only the addressed one was removed');
}

console.log('MODULE: all assertions passed');
