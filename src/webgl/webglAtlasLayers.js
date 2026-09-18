/**
 * The font-icon texture atlas, and the per-frame controller that keeps atlases and layer buffers in
 * step with the scene.
 *
 * Artifact provenance:
 *
 *   `xS` -> `buildFontIconAtlas`      (27622-27675)
 *   `vS` -> `chooseFontIconAtlasSize` (27676-27684)
 *   `wS` -> `createTextureUpdater`    (27686-27965)
 *   `MS` -> `copyLayerDescriptor`     (27966-27982)
 *   `IS` -> `createLayerState`        (27983-27996)
 *
 * Inner functions of `wS` -> `createTextureUpdater`:
 *
 *   `d` -> `updateImageTextures`      `f` -> `generate`
 *   `h` -> `noteFontFamily`           `g` -> `noteIconFontFamily`
 *   `p` -> `markLayerForRebuild`      `x` -> `resetPrimitiveCounts`
 *   `v` -> `PACKERS_BY_TYPE`          `A` -> `packImage`
 *   `w` -> `packText`                 `M` -> `packLayerPrimitives`
 *   `I` -> `refreshTextAtlas`         `E` -> `refreshFontIconAtlas`
 *   `k` -> `refreshImageAtlas`        `C` -> `resizeLayerBuffers`
 *   `S` -> `markResizeIfChanged`      `L` -> `resizeLineBuffers`
 *   `B` -> `resizeArcBuffers`         `T` -> `resizeBezierBuffers`
 *   `R` -> `resizeTriangleBuffers`    `Y` -> `countPrimitives`
 *   `Z` -> `getOrCreateLayerState`
 *
 * ## What this module is for
 *
 * A WebGL frame cannot be drawn until two questions are settled, and they are circular:
 *
 *  1. *how large must each layer's vertex arrays be?* — which needs a count of the primitives, which
 *     for text needs to know how many glyph quads the string resolves to;
 *  2. *does every glyph and icon the scene uses exist in a texture atlas?* — which is only discovered
 *     while walking those same primitives.
 *
 * `createTextureUpdater` walks the layer stack once to answer (1) and to *accumulate* the answer to
 * (2), rebuilds whichever atlases came up short, and — if any did — **restarts the whole walk at full
 * rebuild level**, because quads packed against the old atlas hold stale UV coordinates. That restart
 * is the recursive `generate(...)` call near the end, and it is the reason the walk is cheap enough to
 * repeat: nothing is uploaded to the GPU here, only counted and written into typed arrays.
 *
 * ## The three atlases
 *
 * Text glyphs and images live in atlases owned elsewhere (`createTextAtlas`, `packImageAtlas`). Font
 * icons are built here, by `buildFontIconAtlas`, and they are packed in an unusual way worth stating
 * up front: **three icons share one texture, one per colour channel.** The canvas is filled black,
 * `globalCompositeOperation` is set to `lighter`, and each icon set is drawn in pure red, then pure
 * green, then pure blue. Additive compositing keeps the three channels independent, so the shader
 * recovers one icon by reading a single channel — three times the icons per texture unit, at the cost
 * of icons being monochrome masks. A fourth set has nowhere to go, hence the hard throw.
 */

import { FALLBACK_FONT_FAMILY, isContainerRtl, measureText } from '../chart/textMeasurement.js';
import { quoteIfNeeded } from '../chart/coreUtils.js';
import { resolveBidi } from '../core/bidi.js';
import { createDebugCanvas } from '../core/imageRecolouring.js';
import { packImageAtlas } from './textureAtlas.js';
import { PrimitiveType, LinkShape } from '../core/constants.js';
import {
  ARC_SEGMENTS, packArcPrimitive, packCircle, shouldRebuildItem,
} from '../core/webglQuadPacking.js';
import {
  ARC_COLOUR_BYTES,
  ARC_CORE_FLOATS,
  ARC_POSITION_FLOATS,
  ARC_SHADOW_BYTES,
  BEZIER_VERTEX_FLOATS,
  LINE_VERTEX_FLOATS,
  TRIANGLE_COLOUR_BYTES,
  TRIANGLE_POSITION_FLOATS,
  TRIANGLE_SHADOW_BYTES,
  TRIANGLE_TEXTURE_FLOATS,
} from './webglShaders.js';
import { FINE_SAMPLE_COUNT as BEZIER_SEGMENTS } from '../core/bezierMath.js';
// The primitive packers this module dispatches to, from the two neighbouring artifact spans.
import {
  packBezierPrimitive,
  packFontIconPrimitive,
  packImagePrimitive,
  packLinePrimitive,
  packRectanglePrimitive,
} from './webglLineWriters.js';
import {
  buildTextAtlas,
  packTextPrimitive,
  packTrianglePrimitive,
} from './webglPrimitiveWriters.js';

/**
 * NOTE ON `TRIANGLE_COLOUR_BYTES` / `TRIANGLE_SHADOW_BYTES`.
 *
 * The artifact sizes the triangle **colour** array with `gS` and the **shadow** array with `fS`
 * (27492-27493 defines `dS = 4, fS = 4, hS = 14, gS = 4`), and the triangle shader binds the colour
 * buffer with `gS`'s stride and the shadow buffer with `fS`'s stride (artifact 27495, 27550, 27574).
 * `webglShaders.js` names them the other way round — `fS` -> `TRIANGLE_COLOUR_BYTES`,
 * `gS` -> `TRIANGLE_SHADOW_BYTES`. Both are 4, so nothing observable differs; one of the two names is
 * simply mis-assigned. This module reproduces the artifact's *identifier* usage, so the colour array
 * below is sized with `TRIANGLE_SHADOW_BYTES` and the shadow array with `TRIANGLE_COLOUR_BYTES`. Read
 * those two lines as "`gS`" and "`fS`", not as their English meaning. Left as found rather than
 * swapped, since the fix belongs in whichever of the two modules is wrong and the values are equal.
 */

/** `mS` — the largest font-icon atlas edge, in pixels. */
const MAX_FONT_ICON_ATLAS_SIZE = 2048;

/** `yS` — the pitch between icon cells along a row, in pixels. */
const FONT_ICON_CELL_SIZE = 256;

/** `bS` — half a cell; the x of the first cell's centre, since icons are drawn `textAlign: center`. */
const FONT_ICON_CELL_HALF = FONT_ICON_CELL_SIZE / 2;

/** The padding taken off a cell before an icon is fitted into it. */
const FONT_ICON_CELL_PADDING = 8;

/** Texture unit the font-icon atlas is bound to; see the triangle shader's `u_image[3]`. */
const FONT_ICON_TEXTURE_BANK = 3;

/**
 * The additive fill colours, one per colour-channel slot, plus a fully transparent fourth.
 *
 * The fourth entry is never usefully reached: the slot counter is bumped *before* the colour is
 * selected and a slot above 2 throws first. It is transcribed as found — a transparent fill is a safe
 * value for an unreachable branch, and reading it as intentional belt-and-braces is more plausible
 * than reading it as a lost fourth channel.
 */
const FONT_ICON_CHANNEL_FILLS = [
  'rgba(255,0,0,1)',
  'rgba(0,255,0,1)',
  'rgba(0,0,255,1)',
  'rgba(0,0,0,0)',
];

/**
 * `AS` — quads per arc, used only to size the arc buffers.
 *
 * Numerically equal to `ARC_SEGMENTS` (4) from `webglQuadPacking.js`, and the packer does write one
 * quad per segment, so the two are the same quantity. The artifact declares it separately at 27684
 * and it is kept separate here rather than folded into the import, because a bundler-level constant
 * coincidence is not evidence that the author meant them to move together.
 */
const ARC_QUADS_PER_PRIMITIVE = 4;

/** Full rebuild: every buffer is rewritten and the layer list is rebuilt from scratch. */
const REBUILD_FULL = 2;

/**
 * Chooses the smallest square atlas that holds `iconCount` icons — `vS`.
 *
 * The capacity ladder is 12 icons at 512px and then times four per doubling (48 at 1024, 192 at
 * 2048), which is the area growing four-fold while the cell size stays fixed. Past the top of the
 * ladder it returns the maximum anyway; overflow is caught later, by the channel-slot throw.
 */
export function chooseFontIconAtlasSize(iconCount) {
  let atlasSize = 512;
  let capacity = 12;
  while (atlasSize < MAX_FONT_ICON_ATLAS_SIZE) {
    if (iconCount <= capacity) return atlasSize;
    atlasSize *= 2;
    capacity *= 4;
  }
  return MAX_FONT_ICON_ATLAS_SIZE;
}

/**
 * Rasterises every requested font icon into one additively-composited atlas — `xS`.
 *
 * Each request is measured at the cell's usable size and scaled down if it overflows, then drawn with
 * `textBaseline: top` at the cell centre. The UV coordinates written back onto the request describe a
 * square of side `usableCellSize` centred on that x — so the icon's own aspect ratio is preserved by
 * the *font size*, not by the sampled rectangle.
 *
 * Rows advance when the next cell would pass `atlasSize + FONT_ICON_CELL_HALF`; when rows run off the
 * bottom the colour-channel slot advances and packing restarts at the top left.
 *
 * With no icons requested it still returns a descriptor, backed by a 1x1 canvas, because the renderer
 * binds this atlas unconditionally and a missing texture would be a GL error rather than a blank draw.
 *
 * @param {object} iconRequests keyed by text+family; each value has `t` (text) and optional `ff`
 *   (family), and is mutated with `textureBank`, `colourComponentTexture` and `u1`/`v1`/`u2`/`v2`
 * @param {string} iconFontFamily family used when a request carries none
 * @param {boolean} showAtlas attach the atlas canvas to the document for debugging
 * @returns {object} a texture descriptor for the renderer core
 */
export function buildFontIconAtlas(iconRequests, iconFontFamily, showAtlas) {
  const requestKeys = Object.keys(iconRequests);
  let atlasCanvas;

  if (requestKeys.length) {
    const atlasSize = chooseFontIconAtlasSize(requestKeys.length);
    const context = createDebugCanvas(atlasSize, 0, showAtlas, 'FontIcon');
    atlasCanvas = context.canvas;
    const usableCellSize = FONT_ICON_CELL_SIZE - FONT_ICON_CELL_PADDING;
    let cellCentreX = FONT_ICON_CELL_HALF;
    let rowTop = 0;
    const toUv = 1 / atlasSize;
    // Written, then immediately overwritten with `"black"` two statements later. Transcribed as
    // found; `"rgb(0,0,0)"` and `"black"` are the same colour, so this is dead but harmless.
    context.fillStyle = 'rgb(0,0,0)';
    context.textAlign = 'center';
    let channelSlot = 0;
    context.fillStyle = 'black';
    context.fillRect(0, 0, atlasSize, atlasSize);
    context.fillStyle = FONT_ICON_CHANNEL_FILLS[0];
    context.globalCompositeOperation = 'lighter';

    for (let index = 0, count = requestKeys.length; index < count; index++) {
      const request = iconRequests[requestKeys[index]];
      const measured = measureText(
        context, request.t, usableCellSize, false, request.ff || iconFontFamily, true,
      );
      let fontSize = Math.max(measured.width, measured.height);
      let verticalInset = 0;
      if (fontSize > usableCellSize) {
        // Scaling down by the overflow ratio, applied twice over: once to the size and once as the
        // inset that re-centres the now-shorter glyph in its cell.
        fontSize = usableCellSize * (usableCellSize / fontSize);
        verticalInset = (usableCellSize - fontSize) / 2;
      }
      // `l + yS > r + 128` in the artifact. The literal 128 is `FONT_ICON_CELL_HALF`, which is also
      // where `cellCentreX` starts, so the test allows the last cell of a row to hang half a cell
      // past the right edge — deliberate, since only `usableCellSize` around the centre is sampled.
      if (cellCentreX + FONT_ICON_CELL_SIZE > atlasSize + FONT_ICON_CELL_HALF) {
        cellCentreX = FONT_ICON_CELL_HALF;
        rowTop += FONT_ICON_CELL_SIZE;
      }
      if (rowTop >= atlasSize) {
        cellCentreX = FONT_ICON_CELL_HALF;
        rowTop = 0;
        channelSlot++;
        if (channelSlot > 2) throw Error('Maximum number of icons exceeded!');
        context.fillStyle = FONT_ICON_CHANNEL_FILLS[channelSlot];
      }
      request.textureBank = FONT_ICON_TEXTURE_BANK;
      request.colourComponentTexture = channelSlot;
      request.u1 = (cellCentreX - usableCellSize / 2) * toUv;
      request.v1 = rowTop * toUv;
      request.u2 = (cellCentreX + usableCellSize / 2) * toUv;
      request.v2 = (rowTop + usableCellSize) * toUv;
      context.textBaseline = 'top';
      context.font = `${fontSize}px ${quoteIfNeeded(request.ff || iconFontFamily)}, ${FALLBACK_FONT_FAMILY}`;
      context.fillText(request.t, cellCentreX, rowTop + verticalInset);
      cellCentreX += FONT_ICON_CELL_SIZE;
    }
  } else {
    atlasCanvas = document.createElement('canvas');
    atlasCanvas.id = 'webglFontIconDebugCanvas';
    atlasCanvas.width = 1;
    atlasCanvas.height = 1;
  }

  return {
    alphaChannel: false, img: atlasCanvas, texture: undefined, rebuild: false, size: 0,
  };
}

/**
 * Copies the mutable descriptor fields onto an existing layer state — `MS`.
 *
 * Called instead of `createLayerState` when a layer is already known, so the typed arrays it holds
 * survive the frame. The three framebuffer handles are cleared rather than copied, because they are
 * GPU objects owned by the core and sized from the drawing buffer, not properties of the descriptor.
 * `rebuildBuffers` is reset to 0 and `useAbsolutePosition` to `false`; the caller sets both straight
 * afterwards.
 */
export function copyLayerDescriptor(layerState, descriptor) {
  layerState.useFramebuffer = descriptor.useFramebuffer;
  layerState.drawFramebuffer = descriptor.drawFramebuffer;
  layerState.framebuffer = null;
  layerState.renderbuffer = null;
  layerState.framebufferTexture = null;
  layerState.fbAlpha = descriptor.fbAlpha;
  layerState.useView = descriptor.useView;
  layerState.shadowType = descriptor.shadowType;
  layerState.rebuildBuffers = 0;
  layerState.alwaysUpdate = descriptor.alwaysUpdate;
  layerState.isOverviewImage = descriptor.isOverviewImage;
  layerState.numOfPrimitives = descriptor.numOfPrimitives;
  layerState.primitives = descriptor.primitives;
  layerState.overview = descriptor.overview;
  layerState.useAbsolutePosition = false;
}

/**
 * Builds the per-layer buffer state for a descriptor — `IS`.
 *
 * The four buffer groups each carry write cursors and a `skip` helper. `skip` advances the cursor by
 * exactly one primitive's worth of data without writing anything: it is what a packer calls when an
 * item is *unchanged* on an incremental rebuild, so the untouched bytes already in the buffer stay
 * where the vertex attributes expect them. Only the triangle group needs `skipMany`, because a text
 * item occupies an unknown number of quads.
 *
 * The skip strides are the artifact's, and only the triangle one is a plain "one quad":
 *
 *  - triangle: `6 * TRIANGLE_POSITION_FLOATS` — six vertices, two triangles;
 *  - line: `4 * LINE_VERTEX_FLOATS` — four vertices per line quad, in the element-data array;
 *  - arc: `6 * ARC_POSITION_FLOATS * ARC_SEGMENTS` — six vertices for each of the four segments;
 *  - bezier: `2 * BEZIER_VERTEX_FLOATS * (1 + BEZIER_SEGMENTS)` — two vertices per sample point, one
 *    more point than segments.
 *
 * The self-reference is deliberate and not a transcription artefact: each `skip` reaches back through
 * `layerState` rather than closing over its own group object, so the helper survives the group being
 * reassigned.
 */
export function createLayerState(descriptor) {
  const layerState = {
    triangleBuffers: {
      colourIndex: 0,
      needsResize: false,
      numOfTriangles: 0,
      positionIndex: 0,
      shadowIndex: 0,
      textureIndex: 0,
      totalnumOfVertices: 0,
      skip() {
        layerState.triangleBuffers.positionIndex += 6 * TRIANGLE_POSITION_FLOATS;
      },
      skipMany(quadCount) {
        layerState.triangleBuffers.positionIndex += 6 * TRIANGLE_POSITION_FLOATS * quadCount;
      },
    },
    lineBuffers: {
      numOfLines: 0,
      numOfArrowheads: 0,
      needsResize: false,
      elementDataIndex: 0,
      elementDataIndexIndex: 0,
      elementIndexIndex: 0,
      elementIntegerDataIndex: 0,
      elementMappingIndex: 0,
      skip() {
        layerState.lineBuffers.elementDataIndex += 4 * LINE_VERTEX_FLOATS;
      },
    },
    arcBuffers: {
      colourIndex: 0,
      coreIndex: 0,
      numOfTriangles: 0,
      needsResize: false,
      positionIndex: 0,
      shadowIndex: 0,
      totalnumOfVertices: 0,
      skip() {
        layerState.arcBuffers.positionIndex += 6 * ARC_POSITION_FLOATS * ARC_SEGMENTS;
      },
    },
    bezierBuffers: {
      elementDataIndex: 0,
      elementIndexIndex: 0,
      elementIntegerDataIndex: 0,
      elementMappingIndex: 0,
      numOfBeziers: 0,
      totalnumOfVertices: 0,
      numOfArrowheads: 0,
      needsResize: false,
      skip() {
        layerState.bezierBuffers.elementDataIndex
          += 2 * BEZIER_VERTEX_FLOATS * (1 + BEZIER_SEGMENTS);
      },
    },
    id: descriptor.id,
    useFramebuffer: descriptor.useFramebuffer,
    drawFramebuffer: descriptor.drawFramebuffer,
    framebuffer: null,
    renderbuffer: null,
    framebufferTexture: null,
    fbAlpha: descriptor.fbAlpha,
    useView: descriptor.useView,
    shadowType: descriptor.shadowType,
    rebuildBuffers: 0,
    alwaysUpdate: descriptor.alwaysUpdate,
    isOverviewImage: descriptor.isOverviewImage,
    numOfPrimitives: descriptor.numOfPrimitives,
    primitives: descriptor.primitives,
    overview: descriptor.overview,
    useAbsolutePosition: false,
  };
  return layerState;
}

/**
 * The eight per-primitive packers this controller dispatches to, none of which is ported yet.
 *
 * PARTIAL PORT SEAM. All eight live in artifact spans 26499-26742 and 26743-27207, which are being
 * ported separately. The names below are the ones this module expects, with the artifact identifier
 * and definition line for each, so wiring them up is one object literal at the call site:
 *
 *   `aC` 26592 -> `packBezierPrimitive`    `cC` 26629 -> `packImagePrimitive`
 *   `uC` 26636 -> `packFontIconPrimitive`  `pC` 26690 -> `packLinePrimitive`
 *   `yC` 26719 -> `packRectPrimitive`      `CC` 26743 -> `createTextAtlas`
 *   `GC` 26904 -> `packTextPrimitive`      `_C` 27201 -> `packTrianglePrimitive`
 *
 * These are injected rather than imported because their module paths are not yet decided; an import
 * of a guessed path would break every consumer of this file rather than just the unwired call. Each
 * default throws, so an unsupplied packer surfaces at the primitive that needed it rather than
 * silently dropping geometry.
 */
function missingPacker(name, artifactId, artifactLine) {
  return function throwOnUse() {
    throw Error(
      `createTextureUpdater: packer "${name}" (artifact \`${artifactId}\`, line ${artifactLine}) `
      + 'was not supplied; it is still unported.',
    );
  };
}

/**
 * The packer set this module dispatches to.
 *
 * These eight were seams when this file was written, because the two artifact spans that own them
 * (26499-26742 and 26743-27207) were being ported concurrently in `webglLineWriters.js` and
 * `webglPrimitiveWriters.js`. All eight now exist, so they are wired to the real implementations and
 * the `packers` parameter is only an override point for tests.
 *
 * Two of the names are easy to mix up, and the mapping here is the one the artifact's own dispatch at
 * 27771 dictates: `uC` handles `isFontIcon` primitives, `GC` handles glyph runs.
 */
export const DEFAULT_PACKERS = {
  packBezierPrimitive,      // `aC` 26592, webglLineWriters.js
  packImagePrimitive,       // `cC` 26629, webglLineWriters.js
  packFontIconPrimitive,    // `uC` 26636, webglLineWriters.js
  packLinePrimitive,        // `pC` 26690, webglLineWriters.js
  packRectPrimitive: packRectanglePrimitive, // `yC` 26719, webglLineWriters.js
  packTextPrimitive,        // `GC` 26904, webglPrimitiveWriters.js
  packTrianglePrimitive,    // `_C` 27201, webglPrimitiveWriters.js
  createTextAtlas: buildTextAtlas, // `CC` 26743, webglPrimitiveWriters.js
};
/**
 * Retained so a caller can deliberately run without a packer and get a named error rather than a
 * `TypeError`. Nothing uses it by default any more.
 */
export const UNPORTED_PACKERS = {
  packBezierPrimitive: missingPacker('packBezierPrimitive', 'aC', 26592),
  packImagePrimitive: missingPacker('packImagePrimitive', 'cC', 26629),
  packFontIconPrimitive: missingPacker('packFontIconPrimitive', 'uC', 26636),
  packLinePrimitive: missingPacker('packLinePrimitive', 'pC', 26690),
  packRectPrimitive: missingPacker('packRectPrimitive', 'yC', 26719),
  packTextPrimitive: missingPacker('packTextPrimitive', 'GC', 26904),
  packTrianglePrimitive: missingPacker('packTrianglePrimitive', '_C', 27201),
  createTextAtlas: missingPacker('createTextAtlas', 'CC', 26743),
};

/**
 * Builds the per-frame atlas and buffer controller — `wS`.
 *
 * @param {object} scene the renderer's scene state: `allLayers`, `layersToDraw`, `canvas`,
 *   `textAtlas`, `fontIconAtlas`, `imageAtlases`, `alpha`, `stringSplitter`
 * @param {object} glyphResolver `createGlyphResolver`'s result; supplies `getGlyphsFromText`
 * @param {object} imageStore the image store, packed into the image atlas and read by the image packer
 * @param {object} [packers] override the primitive packers; defaults to `DEFAULT_PACKERS`
 * @returns {{generate: Function, updateImageTextures: Function}}
 */
export function createTextureUpdater(scene, glyphResolver, imageStore, packers = DEFAULT_PACKERS) {
  // These shadow the module-level imports of the same names, so an override in `packers` wins and
  // the default path still calls the real implementation.
  const {
    packBezierPrimitive, packImagePrimitive, packFontIconPrimitive, packLinePrimitive,
    packRectPrimitive, packTextPrimitive, packTrianglePrimitive, createTextAtlas,
  } = { ...DEFAULT_PACKERS, ...packers };

  /** `o` — every font icon the scene has asked for, keyed by text + family. Never pruned. */
  const fontIconRequests = {};

  /** `i` — the families the *current* text atlas was built from. */
  let packedFontFamilies = {};

  /** `r` — the family last seen on the options; the fallback for primitives that carry none. */
  let currentFontFamily = '';

  /** `s` — the icon family last seen on the options. */
  let currentIconFontFamily = '';

  /** `a` — the families seen during *this* walk. Becomes `packedFontFamilies` on a text rebuild. */
  let frameFontFamilies = {};

  /** `l` — which atlases came up short during the walk. Mutated by the glyph resolver too. */
  const pendingRebuilds = { textAtlas: false, fontIcons: false, imageAtlas: false };

  /** `c` — whether the canvas reads right-to-left. Re-read only on a full rebuild. */
  let isRightToLeft;

  /** `u` — whether float textures are usable; decides whether positions can be view-relative. */
  let floatTexturesSupported;

  /**
   * Rebuilds the image atlas — `d`, also exported as `updateImageTextures`.
   *
   * FINDING, not repaired. The second argument reaches `packImageAtlas` as its `showDebugCanvases`
   * flag, but the artifact calls this from two places with two different kinds of value:
   * `refreshImageAtlas` passes `options._rendering.showImageAtlas` (a boolean, as intended), while
   * the public `updateImageTextures` is called by the renderer facade as
   * `builder.updateImageTextures(core, changedImageIds)` (artifact 28389) — an *array*, which is
   * always truthy and so attaches every atlas bank's canvas to the document. Left as found: the
   * plumbing is unambiguous in the artifact and any fix here would be a guess about which caller is
   * wrong.
   */
  function updateImageTextures(rendererCore, showImageAtlas) {
    rendererCore.clearTextureAtlas(scene.imageAtlases);
    scene.imageAtlases = packImageAtlas(imageStore, showImageAtlas);
  }

  /**
   * Walks the draw list, sizing and filling every layer's buffers — `f`.
   *
   * @param {object[]} layerDescriptors the flattened draw list
   * @param {number} rebuildLevel 0 incremental, 1 positions only, 2 full
   * @param {object} options chart options; reads `fontFamily`, `iconFontFamily`, `linkStyle` and
   *   `_rendering.{disableFloatTexture,showTextAtlas,showFontIconAtlas,showImageAtlas}`
   * @param {object} rendererCore supplies `isFloatingPointSupported` and `clearTextureAtlas`
   * @returns {number} the rebuild level actually used — 2 if an atlas rebuild forced a restart
   */
  function generate(layerDescriptors, rebuildLevel, options, rendererCore) {
    let effectiveRebuildLevel = rebuildLevel;
    floatTexturesSupported = rendererCore.isFloatingPointSupported(
      options._rendering.disableFloatTexture,
    );

    if (effectiveRebuildLevel === REBUILD_FULL) {
      scene.layersToDraw.length = 0;
      isRightToLeft = isContainerRtl(scene.canvas);
      pendingRebuilds.textAtlas = false;
      pendingRebuilds.fontIcons = false;
      pendingRebuilds.imageAtlas = false;
    }

    const { linkStyle } = options;
    const glyphsAlongLinks = !(!linkStyle || linkStyle.glyphs !== 'along');

    for (let index = 0; index < layerDescriptors.length; index++) {
      const descriptor = layerDescriptors[index];
      const layerState = getOrCreateLayerState(
        scene.allLayers, descriptor, effectiveRebuildLevel === REBUILD_FULL,
      );
      if (effectiveRebuildLevel === REBUILD_FULL) scene.layersToDraw.push(layerState);
      /**
       * Absolute (world) positions instead of view-relative ones. Two independent reasons:
       *
       *  - without float textures the per-item view offset cannot be uploaded, so every layer must
       *    hold absolute positions whenever it is being rewritten anyway;
       *  - glyphs drawn *along* a link have to be re-laid-out as the link moves, and the artifact
       *    detects those layers by `id.indexOf("LINK") > -1` — a substring test on the layer id,
       *    transcribed as found.
       */
      layerState.useAbsolutePosition = (!floatTexturesSupported
        && (effectiveRebuildLevel !== 0 || descriptor.alwaysUpdate))
        || (glyphsAlongLinks && layerState.id.indexOf('LINK') > -1);
      markLayerForRebuild(layerState, effectiveRebuildLevel, descriptor.fbAlpha);

      if (effectiveRebuildLevel !== 0 || descriptor.alwaysUpdate
        || layerState.useAbsolutePosition) {
        const { primitives } = descriptor;
        const primitiveCount = descriptor.numOfPrimitives;
        noteFontFamily(options);
        noteIconFontFamily(options);

        if (effectiveRebuildLevel === REBUILD_FULL || descriptor.alwaysUpdate) {
          const { lineBuffers, arcBuffers, triangleBuffers, bezierBuffers } = layerState;
          resetPrimitiveCounts(lineBuffers, arcBuffers, bezierBuffers, triangleBuffers);
          countPrimitives(
            descriptor.primitives, lineBuffers, arcBuffers, bezierBuffers, triangleBuffers,
          );
        }
        /**
         * Packing is skipped entirely once any atlas is known to be short, because the UVs it would
         * write are about to be invalidated. The counts above are still worth doing — they are what
         * the restarted walk reuses.
         */
        if (!pendingRebuilds.textAtlas && !pendingRebuilds.fontIcons
          && !pendingRebuilds.imageAtlas) {
          resizeLayerBuffers(layerState);
          packLayerPrimitives(primitives, primitiveCount, layerState);
        }
      }
    }

    refreshTextAtlas(rendererCore, options._rendering.showTextAtlas);
    refreshFontIconAtlas(rendererCore, options._rendering.showFontIconAtlas);
    refreshImageAtlas(rendererCore, options._rendering.showImageAtlas);

    if (pendingRebuilds.textAtlas || pendingRebuilds.fontIcons || pendingRebuilds.imageAtlas) {
      pendingRebuilds.fontIcons = false;
      pendingRebuilds.textAtlas = false;
      pendingRebuilds.imageAtlas = false;
      effectiveRebuildLevel = REBUILD_FULL;
      /**
       * The restart. Its return value is discarded — the flags were just cleared, so the recursive
       * call cannot escalate any further, and `effectiveRebuildLevel` is already 2.
       */
      generate(layerDescriptors, effectiveRebuildLevel, options, rendererCore);
    }

    frameFontFamilies = {};
    return effectiveRebuildLevel;
  }

  /**
   * Tracks the options' text family, flagging a text-atlas rebuild when it changes — `h`.
   *
   * The `|| currentFontFamily === null` half of the test is unreachable: the variable is initialised
   * to `''` and only ever assigned from a family that has just been defaulted away from null.
   * Transcribed as found.
   */
  function noteFontFamily(options) {
    if (options.fontFamily === null || options.fontFamily === undefined) {
      options.fontFamily = 'sans-serif';
    }
    if (currentFontFamily !== options.fontFamily || currentFontFamily === null) {
      currentFontFamily = options.fontFamily;
      pendingRebuilds.textAtlas = true;
    }
    frameFontFamilies[currentFontFamily] = true;
    packedFontFamilies[currentFontFamily] = true;
  }

  /** Tracks the options' icon family, flagging a font-icon rebuild when it changes — `g`. */
  function noteIconFontFamily(options) {
    if (options.iconFontFamily && currentIconFontFamily !== options.iconFontFamily) {
      currentIconFontFamily = options.iconFontFamily;
      pendingRebuilds.fontIcons = true;
    }
  }

  /** Stamps the frame's rebuild level and framebuffer alpha onto a layer — `p`. */
  function markLayerForRebuild(layerState, rebuildLevel, fbAlpha) {
    layerState.fbAlpha = fbAlpha;
    layerState.rebuildBuffers = rebuildLevel;
  }

  /**
   * Zeroes the six primitive counters before a counting pass — `x`.
   *
   * `arcBuffers.numOfArrowheads` is absent because arcs have no arrowhead counter; arc-shaped
   * arrowheads are counted as ordinary arc triangles instead (see `countPrimitives`).
   */
  function resetPrimitiveCounts(lineBuffers, arcBuffers, bezierBuffers, triangleBuffers) {
    arcBuffers.numOfTriangles = 0;
    lineBuffers.numOfLines = 0;
    lineBuffers.numOfArrowheads = 0;
    triangleBuffers.numOfTriangles = 0;
    bezierBuffers.numOfBeziers = 0;
    bezierBuffers.numOfArrowheads = 0;
  }

  /**
   * Primitive type to packer — `v`.
   *
   * Note `PrimitiveType.rectangle` for the artifact's `y.rect`: the enum key was renamed during the
   * `constants.js` port while the value stayed `"rectangle"`, which is what primitives carry.
   */
  const PACKERS_BY_TYPE = {
    [PrimitiveType.arc]: packArcPrimitive,
    [PrimitiveType.bezier]: packBezierPrimitive,
    [PrimitiveType.line]: packLinePrimitive,
    [PrimitiveType.image]: packImage,
    [PrimitiveType.triangle]: packTrianglePrimitive,
    [PrimitiveType.rectangle]: packRectPrimitive,
    [PrimitiveType.circle]: packCircle,
    [PrimitiveType.text]: packText,
  };

  /** Adapts the image packer to the common six-argument shape by closing over the store — `A`. */
  function packImage(shouldWrite, layerState, primitive, alpha, force, rebuildLevel) {
    packImagePrimitive(
      shouldWrite, layerState, primitive, alpha, force, rebuildLevel, imageStore,
    );
  }

  /**
   * Packs a text primitive, resolving its glyphs first — `w`.
   *
   * Guarded so text is only repacked on a full rebuild, on an always-update layer, or when the layer
   * holds absolute positions — text is by far the most expensive primitive to pack, and unlike the
   * geometry primitives its quads do not move when only the view changes.
   *
   * The glyph lookup is where an atlas shortfall is *discovered*: `getGlyphsFromText` sets
   * `pendingRebuilds.textAtlas` itself when a character is missing, which is why the same
   * `pendingRebuilds` object is handed to it.
   */
  function packText(shouldWrite, layerState, primitive, alpha, force, rebuildLevel) {
    if (rebuildLevel === REBUILD_FULL || force || layerState.useAbsolutePosition) {
      if (primitive.isFontIcon) {
        packFontIconPrimitive(
          shouldWrite, layerState, primitive, alpha, force, rebuildLevel, fontIconRequests,
        );
      } else {
        packTextPrimitive(
          shouldWrite, layerState, primitive, alpha, force, rebuildLevel,
          glyphResolver.getGlyphsFromText(
            primitive.text, primitive.fontFamily, currentFontFamily, primitive.isBold,
            pendingRebuilds, isRightToLeft, scene.textAtlas,
          ),
          scene.textAtlas.fontSize,
        );
      }
    }
  }

  /**
   * Dispatches every primitive in a layer to its packer — `M`.
   *
   * The per-item alpha is the product of the scene's background and ghost alphas, applied only when
   * the item declares itself as one or the other — so a ghosted background node is faded twice, which
   * is the artifact's arithmetic and is presumably intended (a ghosted item in the background layer is
   * doubly de-emphasised).
   *
   * `shouldRebuildItem` also *decrements* the item's dirty counter, so this loop must run exactly once
   * per item per frame.
   */
  function packLayerPrimitives(primitives, primitiveCount, layerState) {
    const rebuildLevel = layerState.rebuildBuffers;
    const force = layerState.alwaysUpdate;
    let primitive;
    for (let index = 0; index < primitiveCount; index++) {
      let alpha = 1;
      primitive = primitives[index];
      if (primitive.itemPrimitives.bg) alpha *= scene.alpha.background;
      if (primitive.itemPrimitives.gh) alpha *= scene.alpha.ghost;
      const shouldWrite = shouldRebuildItem(primitive, force, rebuildLevel);
      PACKERS_BY_TYPE[primitive.type](
        shouldWrite, layerState, primitive, alpha, force, rebuildLevel,
      );
    }
  }

  /**
   * Rebuilds the text atlas from the families seen this frame — `I`.
   *
   * `packedFontFamilies` is replaced by `frameFontFamilies` rather than merged, so families that fell
   * out of use are dropped from the next atlas. `frameFontFamilies` itself is *not* cleared here; the
   * caller clears it at the end of the walk, after the restart has had a chance to use it.
   */
  function refreshTextAtlas(rendererCore, showTextAtlas) {
    if (pendingRebuilds.textAtlas || showTextAtlas) {
      if (scene.textAtlas) rendererCore.clearTextureAtlas(scene.textAtlas.atlases);
      scene.textAtlas = createTextAtlas(frameFontFamilies, glyphResolver, showTextAtlas);
      packedFontFamilies = frameFontFamilies;
    }
  }

  /**
   * Rebuilds the font-icon atlas — `E`.
   *
   * Also fires when `scene.fontIconAtlas` is absent, which is how the first frame gets its
   * unconditionally-bound placeholder atlas without any icons having been requested.
   */
  function refreshFontIconAtlas(rendererCore, showFontIconAtlas) {
    if (pendingRebuilds.fontIcons || !scene.fontIconAtlas || showFontIconAtlas) {
      rendererCore.clearTextureAtlas(scene.fontIconAtlas);
      scene.fontIconAtlas = buildFontIconAtlas(
        fontIconRequests, currentIconFontFamily, showFontIconAtlas,
      );
    }
  }

  /** Rebuilds the image atlas if it came up short — `k`. */
  function refreshImageAtlas(rendererCore, showImageAtlas) {
    if (pendingRebuilds.imageAtlas || showImageAtlas) {
      updateImageTextures(rendererCore, showImageAtlas);
    }
  }

  /** Resizes all four buffer groups of one layer — `C`. */
  function resizeLayerBuffers(layerState) {
    resizeLineBuffers(layerState.lineBuffers);
    resizeArcBuffers(layerState.arcBuffers);
    resizeBezierBuffers(layerState.bezierBuffers);
    resizeTriangleBuffers(layerState.triangleBuffers);
  }

  /**
   * Latches `needsResize` when an array is missing or the wrong length — `S`.
   *
   * Sticky by design: `needsResize` is only cleared by the shader after it has uploaded with
   * `bufferData` rather than `bufferSubData`, so a resize discovered by one array's check survives
   * until the whole group has been re-uploaded.
   */
  function markResizeIfChanged(buffers, existingArray, requiredLength) {
    buffers.needsResize = buffers.needsResize
      || !existingArray
      || requiredLength !== existingArray.length;
  }

  /**
   * Sizes the line buffers — `L`.
   *
   * Lines take four vertices each (a quad expanded in the shader) and arrowheads three, and the index
   * array is six per line (two triangles) plus three per arrowhead.
   *
   * `elementIntegerData` is a `Uint8Array` **view over the float array's buffer**, not a second
   * allocation: some vertex attributes are integers packed into the same interleaved records, and this
   * is how they are written without a copy. Its length argument is
   * `elementData.length * Float32Array.BYTES_PER_ELEMENT`, i.e. the whole buffer.
   */
  function resizeLineBuffers(buffers) {
    buffers.elementIndexIndex = 0;
    buffers.elementMappingIndex = 0;
    buffers.elementDataIndex = 0;
    buffers.elementIntegerDataIndex = 0;
    let dataLength = buffers.numOfLines * LINE_VERTEX_FLOATS * 4;
    dataLength += buffers.numOfArrowheads * LINE_VERTEX_FLOATS * 3;
    const indexLength = 6 * buffers.numOfLines + 3 * buffers.numOfArrowheads;
    markResizeIfChanged(buffers, buffers.elementData, dataLength);
    markResizeIfChanged(buffers, buffers.elementIndex, indexLength);
    if (buffers.needsResize) {
      buffers.elementData = new Float32Array(dataLength);
      buffers.elementIntegerData = new Uint8Array(
        buffers.elementData.buffer, 0,
        buffers.elementData.length * Float32Array.BYTES_PER_ELEMENT,
      );
      buffers.elementIndex = new Uint32Array(indexLength);
    }
  }

  /**
   * Sizes the arc buffers — `B`.
   *
   * Only the position array's length is checked against `needsResize`; the other three are reallocated
   * on the strength of that one verdict. That is sound because all four scale from the same vertex
   * count, and it is the artifact's structure: four nested no-argument functions, hoisted and called
   * before their declarations, each reading `needsResize`.
   */
  function resizeArcBuffers(buffers) {
    buffers.positionIndex = 0;
    buffers.colourIndex = 0;
    buffers.shadowIndex = 0;
    buffers.coreIndex = 0;
    buffers.totalnumOfVertices = 3 * buffers.numOfTriangles;
    markResizeIfChanged(
      buffers, buffers.positionData, buffers.totalnumOfVertices * ARC_POSITION_FLOATS,
    );
    resizePositions();
    resizeColours();
    resizeShadows();
    resizeCores();

    function resizePositions() {
      const length = buffers.totalnumOfVertices * ARC_POSITION_FLOATS;
      if (buffers.needsResize) buffers.positionData = new Float32Array(length);
    }
    function resizeColours() {
      const length = buffers.totalnumOfVertices * ARC_COLOUR_BYTES;
      if (buffers.needsResize) buffers.colourData = new Uint8Array(length);
    }
    function resizeShadows() {
      const length = buffers.totalnumOfVertices * ARC_SHADOW_BYTES;
      if (buffers.needsResize) buffers.shadowData = new Uint8Array(length);
    }
    function resizeCores() {
      const length = buffers.totalnumOfVertices * ARC_CORE_FLOATS;
      if (buffers.needsResize) buffers.coreData = new Float32Array(length);
    }
  }

  /**
   * Sizes the bezier buffers — `T`.
   *
   * A bezier is drawn as `BEZIER_SEGMENTS` quads, hence six vertices per segment, but its *data* array
   * holds two records per sample **point** — one more point than there are segments. Arrowheads add
   * three vertices each. See `resizeLineBuffers` for the `elementIntegerData` view.
   */
  function resizeBezierBuffers(buffers) {
    buffers.elementIndexIndex = 0;
    buffers.elementMappingIndex = 0;
    buffers.elementDataIndex = 0;
    buffers.elementIntegerDataIndex = 0;
    buffers.totalnumOfVertices = buffers.numOfBeziers * BEZIER_SEGMENTS * 6;
    let dataLength = buffers.numOfBeziers * (BEZIER_SEGMENTS + 1) * 2 * BEZIER_VERTEX_FLOATS;
    dataLength += buffers.numOfArrowheads * BEZIER_VERTEX_FLOATS * 3;
    const indexLength = buffers.totalnumOfVertices + 3 * buffers.numOfArrowheads;
    markResizeIfChanged(buffers, buffers.elementData, dataLength);
    markResizeIfChanged(buffers, buffers.elementIndex, indexLength);
    if (buffers.needsResize) {
      buffers.elementData = new Float32Array(dataLength);
      buffers.elementIntegerData = new Uint8Array(
        buffers.elementData.buffer, 0,
        buffers.elementData.length * Float32Array.BYTES_PER_ELEMENT,
      );
      buffers.elementIndex = new Uint32Array(indexLength);
    }
  }

  /**
   * Sizes the triangle buffers — `R`.
   *
   * Three vertices per triangle, and as in `resizeArcBuffers` only the position length is checked.
   * The colour array is sized with `TRIANGLE_SHADOW_BYTES` and the shadow array with
   * `TRIANGLE_COLOUR_BYTES` — that is the artifact's identifier usage, not a slip here. See the note
   * near the imports.
   */
  function resizeTriangleBuffers(buffers) {
    const verticesPerTriangle = 3;
    buffers.positionIndex = 0;
    buffers.colourIndex = 0;
    buffers.textureIndex = 0;
    buffers.shadowIndex = 0;
    buffers.totalnumOfVertices = buffers.numOfTriangles * verticesPerTriangle;
    const positionLength = buffers.totalnumOfVertices * TRIANGLE_POSITION_FLOATS;
    markResizeIfChanged(buffers, buffers.positionData, positionLength);
    resizePositions();
    resizeColours();
    resizeTextures();
    resizeShadows();

    function resizePositions() {
      if (buffers.needsResize) {
        buffers.positionData = new Float32Array(
          buffers.totalnumOfVertices * TRIANGLE_POSITION_FLOATS,
        );
      }
    }
    function resizeColours() {
      if (buffers.needsResize) {
        buffers.colourData = new Uint8Array(buffers.totalnumOfVertices * TRIANGLE_SHADOW_BYTES);
      }
    }
    function resizeTextures() {
      if (buffers.needsResize) {
        buffers.textureData = new Float32Array(
          buffers.totalnumOfVertices * TRIANGLE_TEXTURE_FLOATS,
        );
      }
    }
    function resizeShadows() {
      if (buffers.needsResize) {
        buffers.shadowData = new Uint8Array(buffers.totalnumOfVertices * TRIANGLE_COLOUR_BYTES);
      }
    }
  }

  /**
   * Counts the triangles, lines and beziers a layer's primitives will need — `Y`.
   *
   * Everything here is a count, not a write, and several cases are worth reading carefully:
   *
   *  - **arcs** go to the triangle buffers as a *donut* (2 triangles, a quad) or to the arc buffers as
   *    `2 * ARC_QUADS_PER_PRIMITIVE` triangles — four quads, one per segment;
   *  - **circles and rects** contribute a quad for the fill and another for the border, independently,
   *    so a filled bordered shape is two quads. The rect's border also requires a `borderColour`;
   *  - **text** is the only case that has to resolve content to get a count. It splits the string into
   *    graphemes, then re-orders them bidirectionally and counts the *visual* result — which can
   *    differ from the grapheme count — and takes two triangles per character plus two more for a
   *    background plate. `characterCount` is assigned from the grapheme count first and then
   *    overwritten by the bidi length; the initial value is dead for non-icon text and unused for
   *    icons, and is transcribed as found;
   *  - **font icons** take a single quad regardless of length, and register themselves in
   *    `fontIconRequests`, flagging a font-icon atlas rebuild on first sight. The key is text plus
   *    family, so the same glyph in two families is packed twice;
   *  - **non-icon text** registers its family the same way, against `packedFontFamilies`;
   *  - **triangles** are either an arrowhead — routed to the line, bezier or arc buffers by the shape
   *    of the link it caps — or a standalone triangle contributing one triangle for its fill and
   *    another for its border. Note an arc arrowhead lands on `arcBuffers.numOfTriangles`, which is
   *    why arcs need no arrowhead counter.
   */
  function countPrimitives(primitives, lineBuffers, arcBuffers, bezierBuffers, triangleBuffers) {
    for (let index = 0; index < primitives.length; index++) {
      const primitive = primitives[index];
      switch (primitive.type) {
        case PrimitiveType.arc:
          if (primitive.isDonut) triangleBuffers.numOfTriangles += 2;
          else arcBuffers.numOfTriangles += 2 * ARC_QUADS_PER_PRIMITIVE;
          break;
        case PrimitiveType.bezier:
          if (primitive.bezier) bezierBuffers.numOfBeziers += 1;
          break;
        case PrimitiveType.line:
          lineBuffers.numOfLines += 1;
          break;
        case PrimitiveType.circle:
          if (primitive.borderWidth > 0) triangleBuffers.numOfTriangles += 2;
          if (primitive.isFilled) triangleBuffers.numOfTriangles += 2;
          break;
        case PrimitiveType.rectangle:
          if (primitive.isFilled) triangleBuffers.numOfTriangles += 2;
          if (primitive.borderWidth > 0 && primitive.borderColour) {
            triangleBuffers.numOfTriangles += 2;
          }
          break;
        case PrimitiveType.text: {
          const { text } = primitive;
          const graphemes = scene.stringSplitter.unicodeAwareCharacters(text);
          let characterCount = graphemes.length;
          if (primitive.isFontIcon) {
            const requestKey = text + (primitive.fontFamily || '');
            triangleBuffers.numOfTriangles += 2;
            if (!fontIconRequests[requestKey]) {
              pendingRebuilds.fontIcons = true;
              fontIconRequests[requestKey] = { t: text, ff: primitive.fontFamily };
            }
          } else {
            if (primitive.fontFamily) {
              frameFontFamilies[primitive.fontFamily] = true;
              if (!packedFontFamilies[primitive.fontFamily]) {
                pendingRebuilds.textAtlas = true;
                packedFontFamilies[primitive.fontFamily] = true;
              }
            }
            if (primitive.back) triangleBuffers.numOfTriangles += 2;
            characterCount = resolveBidi(graphemes, text, isRightToLeft).result.length;
            triangleBuffers.numOfTriangles += 2 * characterCount;
          }
          break;
        }
        case PrimitiveType.triangle:
          if (primitive.arrowhead > 0) {
            if (primitive.arrowhead === LinkShape.Line) lineBuffers.numOfArrowheads++;
            else if (primitive.arrowhead === LinkShape.Bezier) bezierBuffers.numOfArrowheads++;
            else arcBuffers.numOfTriangles++;
          } else {
            if (primitive.isFilled) triangleBuffers.numOfTriangles++;
            if (primitive.borderWidth > 0) triangleBuffers.numOfTriangles++;
          }
          break;
        case PrimitiveType.image:
          triangleBuffers.numOfTriangles += 2;
      }
    }
  }

  /**
   * Finds or creates the buffer state for a descriptor — `Z`.
   *
   * On a full rebuild an existing state has the descriptor's fields copied over it, keeping its typed
   * arrays; on an incremental rebuild an existing state is returned untouched, because the descriptor
   * cannot have changed shape without a full rebuild having been requested.
   */
  function getOrCreateLayerState(allLayers, descriptor, isFullRebuild) {
    let layerState = allLayers.get(descriptor.id);
    if (layerState && isFullRebuild) copyLayerDescriptor(layerState, descriptor);
    else if (!layerState) {
      layerState = createLayerState(descriptor);
      allLayers.set(descriptor.id, layerState);
    }
    return layerState;
  }

  return { generate, updateImageTextures };
}
