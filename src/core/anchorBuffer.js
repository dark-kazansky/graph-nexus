/**
 * The shared anchor buffer: a growable `Float32Array` holding every item's anchor
 * positions in one contiguous block.
 *
 * This is the buffer `createShapeList` writes into. It exists as one allocation rather
 * than per-item arrays so the whole set can be uploaded to the GPU as a single texture
 * without gathering — which is why its capacity is always a **square** number. The
 * dimension is kept a power of two, since older WebGL requires that for textures.
 *
 * Growth copies into a new array rather than being amortised in place, because the
 * texture dimension has to change too.
 *
 * Refactored from the minified bundle:
 *   Ch -> createAnchorBuffer   Sh -> textureDimensionFor
 *   Eh -> TEXTURE_DIMENSIONS   kh -> FLOATS_PER_ANCHOR
 */

/** Permitted texture dimensions, smallest first. */
const TEXTURE_DIMENSIONS = [8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096];

/** Floats per anchor: x, y, angle. */
export const FLOATS_PER_ANCHOR = 3;

/**
 * Smallest permitted texture dimension whose square holds `floatCount` floats.
 *
 * PRESERVED LIMITATION (GAPS.md §5): a request beyond 4096x4096 — about 5.6 million
 * anchors — returns 4096 rather than failing, so the buffer would silently be too small.
 * Unreachable in practice, and the artifact has no larger size to offer.
 */
export function textureDimensionFor(floatCount) {
  const needed = Math.ceil(Math.sqrt(floatCount));
  let dimension = TEXTURE_DIMENSIONS[0];
  for (let at = 1; at < TEXTURE_DIMENSIONS.length && !(needed <= dimension); at++) {
    dimension = TEXTURE_DIMENSIONS[at];
  }
  return dimension;
}

/**
 * A growable anchor buffer.
 *
 * `add()` reserves one anchor's worth of space and returns nothing; the caller uses
 * `getUsedSize()` *before* adding to learn the offset it just claimed. That is the
 * contract `createShapeList.setAnchorPosition` relies on.
 *
 * @returns {{getData, add, getUsedSize, getTextureSize}}
 */
export function createAnchorBuffer() {
  let textureSize = TEXTURE_DIMENSIONS[0];
  let data = new Float32Array(textureSize * textureSize);
  let usedSize = 0;

  return {
    getData: () => data,

    /** Reserves space for one anchor, growing the buffer if necessary. */
    add() {
      if (usedSize + FLOATS_PER_ANCHOR > data.length) {
        const previous = data;
        textureSize = textureDimensionFor(usedSize + FLOATS_PER_ANCHOR);
        data = new Float32Array(textureSize * textureSize);
        // Existing anchors keep their offsets, so shape lists holding indices into the
        // old array remain valid.
        data.set(previous);
      }
      usedSize += FLOATS_PER_ANCHOR;
    },

    getUsedSize: () => usedSize,
    getTextureSize: () => textureSize,
  };
}
