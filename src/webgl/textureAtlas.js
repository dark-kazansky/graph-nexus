/**
 * Packing node images into WebGL texture atlases.
 *
 * A WebGL draw call can bind only a handful of textures, so every image used by the chart is packed
 * into a small number of large square textures ("banks") and referenced by UV coordinates within
 * them. This module decides the atlas size, scales oversized images down, packs them, and records
 * each image's coordinates back onto its descriptor.
 *
 * The packing is a **shelf** algorithm: images are sorted by size and laid left to right along a
 * row; when a row is full the next starts above it, and when the bank is full a new bank opens.
 * Sorting first is what makes this efficient — similar heights end up on the same shelf, so little
 * vertical space is wasted.
 *
 * Artifact provenance:
 *
 *   `yv` -> `newTextureBank`     `bv` -> `packImageAtlas`   `xv` -> `chooseAtlasSize`
 *   `vv` -> `downscaleFor`       `Av` -> `prepareImages`    `wv` -> `renderGlyphToCanvas`
 */

import { createDebugCanvas } from '../export/imageRecolouring.js';

/**
 * Artifact constants from line 15629.
 *
 * `LARGE_IMAGE_LIMIT` (512) and `NORMAL_IMAGE_LIMIT` (264) are the two thresholds an image may be
 * scaled down to; `MAX_BANKS_BEFORE_GROWING` (4) decides when to use a bigger atlas instead of more
 * banks; `IMAGE_PADDING` (8) separates packed images so that texture filtering cannot bleed one into
 * its neighbour.
 */
const LARGE_IMAGE_LIMIT = 512;
const MAX_BANKS_BEFORE_GROWING = 4;
const NORMAL_IMAGE_LIMIT = 264;
const IMAGE_PADDING = 8;
const ATLAS_KIND = 'Image';

/** Candidate atlas dimensions, smallest first. */
const ATLAS_SIZES = [1024, 2048, 4096];

/** The size `chooseAtlasSize` probes with before deciding. */
const PROBE_SIZE = 1024;

/**
 * The exclusive upper bound on image bank indices: the shader declares `uniform sampler2D u_image[7]`,
 * so unit 6 is the last one that exists. Short atlases are padded with 1x1 placeholders up to it, which
 * keeps the sampler array's shape fixed.
 *
 * NOT a bank count — see `IMAGE_ATLAS_FIRST_BANK`. Banks run 4, 5, 6, so there are three of them, and
 * reading this as a count is what led an earlier port to start `bankIndex` at 0.
 */
const BANK_LIMIT = 7;

/**
 * The texture unit of the first image bank, and therefore the first bank index.
 *
 * Units 0-2 are the text atlas's banks and 3 is the font-icon atlas; the triangle fragment shader
 * samples those four through a colour-channel coverage path and only units 4-6 as images. Mirrors
 * `IMAGE_ATLAS_FIRST_UNIT` in `webglShaders.js`, which is what `bindTextures` adds to each atlas's
 * array index. Declared here rather than imported to keep this module free of a shader dependency,
 * which is how the artifact has it.
 */
const IMAGE_ATLAS_FIRST_BANK = 4;

// That leaves three image banks — units 4, 5 and 6 — which is exactly the number of placeholder
// atlases `webglRendererCore` pushes for an empty scene. Not declared as a constant because nothing
// computes with it; the loop bound and the first bank are what the code reads.

/** Images are given at most this many pixels on their longest side when rasterised from SVG. */
const SVG_RASTER_SIZE = 256;

/** How many oversized images may keep the larger limit before the tighter one applies. */
const LARGE_IMAGE_ALLOWANCE = 2;

/** Glyph rasterisation, artifact `wv`. */
const GLYPH_CANVAS_SIZE = 128;
const GLYPH_FONT = '105px sans-serif';
const GLYPH_BASELINE = 96;

/**
 * Ratio between a glyph's advance width and the canvas width it needs.
 *
 * The artifact writes this as the literal `1.2190476190476192`, which is `128 / 105` — the canvas
 * size over the font size. Kept as the derived expression so the relationship is visible, and it is
 * bit-identical: both evaluate to the same double.
 */
const GLYPH_WIDTH_FACTOR = GLYPH_CANVAS_SIZE / 105;

/**
 * A texture bank: one canvas, ready to be uploaded.
 *
 * `rebuild` and `size` start out false and zero; the renderer maintains them.
 *
 * @param {HTMLCanvasElement} canvas
 */
export function newTextureBank(canvas) {
  return { alphaChannel: true, img: canvas, rebuild: false, size: 0 };
}

/**
 * How much to shrink an image, and whether it counted as large.
 *
 * Images below `NORMAL_IMAGE_LIMIT` are left alone. Above it, the limit depends on whether any
 * large-image allowance remains: while it does, the image may keep up to `LARGE_IMAGE_LIMIT` pixels;
 * once exhausted, everything is squeezed to `NORMAL_IMAGE_LIMIT`. That lets a chart with a couple of
 * detailed images keep them sharp without letting fifty of them exhaust the atlas.
 *
 * @param {number} dimension the image's size on the axis being checked
 * @param {number} allowanceRemaining
 * @returns {{imageRatio: number, largeImage: boolean}} divide by `imageRatio` to get the packed size
 */
export function downscaleFor(dimension, allowanceRemaining) {
  let imageRatio = 1;
  let largeImage = false;

  if (dimension > NORMAL_IMAGE_LIMIT) {
    if (allowanceRemaining > 0) {
      // Still permitted to be large — only scale if it exceeds even the generous limit.
      if (dimension > LARGE_IMAGE_LIMIT) imageRatio = dimension / LARGE_IMAGE_LIMIT;
    } else {
      imageRatio = dimension / NORMAL_IMAGE_LIMIT;
    }
    largeImage = true;
  }

  return { imageRatio, largeImage };
}

/**
 * Normalises and orders the loaded images ready for packing.
 *
 * Three things happen per image. SVGs are rasterised to a fixed budget on their longest side, since
 * a vector has no natural pixel size — a degenerate SVG reporting no dimensions falls back to a
 * square. Then a downscale ratio is chosen, consuming the large-image allowance. Finally the image
 * records which axis is longer, or `false` when it is square.
 *
 * The result is **sorted by packed size, smallest first**, which is what makes the shelf packing
 * behave: similar heights land on the same shelf.
 *
 * Unloaded images are dropped — they have no dimensions yet, and will be packed on a later rebuild.
 *
 * @param {object} imageStore iterable of image descriptors, via `forEach`
 * @returns {object[]} the packable descriptors, sorted
 */
export function prepareImages(imageStore) {
  const packable = [];
  let largeAllowance = LARGE_IMAGE_ALLOWANCE;

  imageStore.forEach(image => {
    if (!image.isLoaded) return;

    const longerAxis = image.width > image.height ? 'width' : 'height';

    if (image.src && image.src.indexOf('.svg') > -1) {
      const longest = Math.trunc(Math.max(image.width, image.height));
      if (longest) {
        const scale = SVG_RASTER_SIZE / longest;
        image.width = Math.round(image.width * scale);
        image.height = Math.round(image.height * scale);
      } else {
        image.width = SVG_RASTER_SIZE;
        image.height = SVG_RASTER_SIZE;
      }
    }

    // Note the allowance is judged on HEIGHT only, not the longer axis. Preserved from the artifact.
    const downscale = downscaleFor(image.height, largeAllowance);
    if (downscale.largeImage && largeAllowance > 0) largeAllowance -= 1;

    image.size = image[longerAxis] / downscale.imageRatio;
    image.imageRatio = downscale.imageRatio;
    image.nonSquare = image.width !== image.height && longerAxis;

    packable.push(image);
  });

  return packable.sort((a, b) => a.size - b.size);
}

/**
 * Picks an atlas size big enough for the images without wasting texture memory.
 *
 * Runs the same shelf walk as the packer against a `PROBE_SIZE` atlas and counts how many banks that
 * would need. Few banks means the images fit comfortably, so the smallest atlas will do; many banks
 * means a larger atlas is cheaper than the extra bind calls.
 *
 * This is a dry run, not a real pack: it mutates nothing and records no coordinates.
 *
 * @param {object[]} images output of `prepareImages`
 * @returns {number} one of `ATLAS_SIZES`
 */
export function chooseAtlasSize(images) {
  let banksNeeded = 1;
  let x = IMAGE_PADDING;
  let y = IMAGE_PADDING;
  let shelfHeight = 0;

  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];
    const width = image.width / image.imageRatio;
    const height = image.height / image.imageRatio;

    if (x + width + IMAGE_PADDING > PROBE_SIZE) {
      x = 0;
      y += shelfHeight + IMAGE_PADDING;
      shelfHeight = 0;
    }
    if (y + height > PROBE_SIZE) {
      banksNeeded += 1;
      y = IMAGE_PADDING;
    }
    if (height > shelfHeight) shelfHeight = height;
    x += width + IMAGE_PADDING;
  }

  if (banksNeeded < MAX_BANKS_BEFORE_GROWING) return ATLAS_SIZES[0];
  if (banksNeeded <= 4 * (MAX_BANKS_BEFORE_GROWING - 1)) return ATLAS_SIZES[1];
  return ATLAS_SIZES[2];
}

/**
 * Packs every loaded image into texture banks, recording UV coordinates on each descriptor.
 *
 * Coordinates are normalised by `1 / atlasSize`, since WebGL samples in 0..1 rather than pixels.
 *
 * Two per-image details are easy to mistake for errors:
 *
 * **Emoji have their V coordinates inverted** — `v1` and `v2` are assigned the other way round.
 * Emoji are rasterised through a canvas whose Y axis runs opposite to the texture's, so flipping the
 * coordinates is cheaper than flipping the pixels.
 *
 * **Non-square images get a second, centred coordinate set** (`cu1`..`cv2`) inset along the longer
 * axis to describe the largest square inside the image. Callers that need a square crop — a circular
 * node, say — sample those instead, so one packed image serves both shapes.
 *
 * **Missing images are not packed individually.** They are collected and then all pointed at the
 * missing-image placeholder's coordinates, so one packed sprite serves every broken image on the
 * chart.
 *
 * @param {object} imageStore supplies `forEach` and `getMissingImage()`
 * @param {boolean} showDebugCanvases attach each bank's canvas to the document
 * @returns {object[]} the three image banks, for texture units `IMAGE_ATLAS_FIRST_BANK`..6
 */
export function packImageAtlas(imageStore, showDebugCanvases) {
  const banks = [];
  const missingImage = imageStore.getMissingImage();
  const images = prepareImages(imageStore);
  const atlasSize = chooseAtlasSize(images);
  const toUv = 1 / atlasSize;

  // The initial 4,4 inset is half the padding, so the first image is not flush against the edge.
  let x = 4;
  let y = 4;
  let shelfHeight = 0;

  /**
   * **4 is the TEXTURE UNIT of the first image bank, not a miscopied pixel inset.**
   *
   * The artifact has `let o = 4, i = 4, r = 4, s = 0`, and an earlier port read the third `4` as
   * constant-coalescing damage and started this at 0. That was wrong, and the shader settles it: the
   * triangle fragment shader dispatches `textureBank` as a literal sampler index, and units 0-2 are
   * the *text* atlas's banks while 3 is the font-icon atlas. Those four go through a colour-channel
   * coverage path (`bL`); only units **4, 5 and 6** sample an image as an image. Tagging an image
   * `bank 0` does not merely renumber it — it reads it out of the text atlas as an alpha mask.
   *
   * Three further constraints agree, and the last is decisive because it is the artifact counting for
   * itself:
   *   - `IMAGE_ATLAS_FIRST_UNIT` is 4, and `bindTextures` uploads `imageAtlases[i]` to unit `i + 4`
   *     with the anchor texture at unit 7 — seven image banks would clobber the anchor and overrun
   *     `TEXTURE_UNITS` (8);
   *   - the pad loop's `bankIndex < 7` is the *sampler array bound*, not a target bank count, so
   *     starting at 4 fills exactly the 4/5/6 window;
   *   - `webglRendererCore`'s empty-scene fallback pushes exactly **three** placeholder image
   *     atlases (artifact: three consecutive `a.push(E())`), because "the triangle shader samples a
   *     fixed number of image atlases". Starting at 4 yields three banks. Starting at 0 yields seven.
   *
   * The three arguments the earlier deviation note gave all dissolve: the `0` passed to
   * `createDebugCanvas` is only a DOM id suffix and has no functional effect; `< 7` is the sampler
   * bound; and the increment-then-create order holds for any starting value. See GAPS.md.
   */
  let bankIndex = IMAGE_ATLAS_FIRST_BANK;

  let context = createDebugCanvas(atlasSize, 0, showDebugCanvases, ATLAS_KIND);
  const missingEntries = [];

  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];

    if (image.isMissing) {
      missingEntries.push(image);
      continue;
    }

    const width = image.width / image.imageRatio;
    const height = image.height / image.imageRatio;

    // Start a new shelf when this image would overflow the row.
    if (x + width + IMAGE_PADDING > atlasSize) {
      x = 0;
      y += shelfHeight + IMAGE_PADDING;
      shelfHeight = 0;
    }
    // Start a new bank when the shelf itself would overflow the atlas.
    if (y + height > atlasSize) {
      bankIndex += 1;
      y = IMAGE_PADDING;
      banks.push(newTextureBank(context.canvas));
      context = createDebugCanvas(atlasSize, bankIndex, showDebugCanvases, ATLAS_KIND);
    }

    image.u1 = x * toUv;
    image.v1 = y * toUv;
    image.u2 = (x + width) * toUv;
    image.v2 = (y + height) * toUv;

    if (image.isEmoji) {
      image.v2 = y * toUv;
      image.v1 = (y + height) * toUv;
    }

    image.maxDimension = image.nonSquare;
    image.textureBank = bankIndex;
    image.colourComponentTexture = -1;

    if (image.nonSquare) {
      const vSpan = image.v2 - image.v1;
      const uSpan = image.u2 - image.u1;
      if (image.nonSquare === 'width') {
        // Wider than tall: inset horizontally to the tallest square that fits.
        const aspect = vSpan / uSpan;
        const inset = (uSpan - uSpan * aspect) / 2;
        image.cu1 = image.u1 + inset;
        image.cv1 = image.v1;
        image.cu2 = image.u2 - inset;
        image.cv2 = image.v2;
      } else {
        const aspect = uSpan / vSpan;
        const inset = (vSpan - vSpan * aspect) / 2;
        image.cu1 = image.u1;
        image.cv1 = image.v1 + inset;
        image.cu2 = image.u2;
        image.cv2 = image.v2 - inset;
      }
    } else {
      image.cu1 = image.u1;
      image.cv1 = image.v1;
      image.cu2 = image.u2;
      image.cv2 = image.v2;
    }

    // Recoloured images have a prepared copy in `co`; everything else draws from its source.
    context.drawImage(image.hasControlColour ? image.co : image.im, x, y, width, height);

    if (height > shelfHeight) shelfHeight = height;
    x += width + IMAGE_PADDING;
  }

  // Every broken image shares the placeholder's sprite.
  missingEntries.forEach(entry => {
    entry.u1 = missingImage.u1;
    entry.v1 = missingImage.v1;
    entry.u2 = missingImage.u2;
    entry.v2 = missingImage.v2;
    entry.cu1 = missingImage.cu1;
    entry.cv1 = missingImage.cv1;
    entry.cu2 = missingImage.cu2;
    entry.cv2 = missingImage.cv2;
    entry.textureBank = missingImage.textureBank;
  });

  banks.push(newTextureBank(context.canvas));
  bankIndex += 1;

  // Pad to a fixed bank count with 1x1 placeholders, so the shader's samplers never change shape.
  while (bankIndex < BANK_LIMIT) {
    const placeholder = createDebugCanvas(1, bankIndex, false, ATLAS_KIND);
    bankIndex += 1;
    banks.push(newTextureBank(placeholder.canvas));
  }

  return banks;
}

/**
 * Rasterises a glyph — typically an emoji — onto its own canvas.
 *
 * The canvas is sized in two passes because a glyph's width is not known until it is measured, and
 * measuring requires a context with the font set. Note that **setting `width` resets the context**,
 * which is why the font is assigned twice: the first assignment is for measuring, the second for
 * drawing.
 *
 * Width is clamped to at least 1, since a zero-width canvas throws on some platforms.
 *
 * @param {string} text
 * @returns {HTMLCanvasElement}
 */
export function renderGlyphToCanvas(text) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  canvas.width = GLYPH_CANVAS_SIZE;
  canvas.height = GLYPH_CANVAS_SIZE;
  context.fillStyle = 'black';
  context.font = GLYPH_FONT;

  const advanceWidth = context.measureText(text).width;
  canvas.width = Math.max(1, advanceWidth * GLYPH_WIDTH_FACTOR);

  // Reassigned because the resize above cleared it.
  context.font = GLYPH_FONT;
  context.fillText(text, (canvas.width - advanceWidth) / 2, GLYPH_BASELINE);

  return canvas;
}
