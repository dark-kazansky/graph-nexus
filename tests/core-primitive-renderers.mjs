/**
 * Persisted suite for `src/primitiveRenderers.js` (1 importer: `drawLoop.js`).
 *
 * Refactored from the minified bundle:
 *   Tf -> renderText    Yf -> renderTriangle    Zf -> createUnboundedViewport
 *   Df -> PRIMITIVE_RENDERERS               Of -> renderPrimitive
 *
 * WHY THIS FILE EXISTS. `core-draw-loop.mjs` is nominated as this module's owner because it is
 * alphabetically first among the files that mention it, but all it imports is
 * `createUnboundedViewport`, and it uses it as a comparison oracle for the world-space viewport
 * `drawLayers` builds — a collaborator, not a subject. `suite-rendering.mjs` exercises the module as
 * part of the end-to-end build-and-replay chain. Neither characterises it, so this is the dedicated
 * home.
 *
 * THE VIEWPORT DOUBLE IS THE POINT OF THIS FILE. `suite-rendering.mjs` drives these renderers through
 * `createUnboundedViewport(1)`, where `x`, `y`, `w`, `sw`, `scale` and `worldToViewDistance` are all the
 * identity function. Every read of the viewport therefore produces the same number as every other, so
 * no assertion in that suite can see one being swapped for another — a whole class of defect is
 * invisible there. `view` below gives each method a distinct fingerprint, which is what lets the
 * coordinate assertions below say which transform was applied and not merely that some transform was.
 *
 * The four things a plausible refactor would break, each pinned on its own:
 *
 *  - **Small text has two entirely different behaviours, and which applies depends on `adaptiveStyling`.**
 *    Adaptive on: fade below 5px, drop below 3px. Adaptive off: replace with a translucent block. The
 *    thresholds are on the VIEW font size, not the world one, so they move with the zoom.
 *  - **The browser minimum font size is a second, independent trigger for greeking**, and it defaults to
 *    1 — which means the branch is dead until something sets it. It is set here.
 *  - **Off-view culling is opt-in and uses a single conservative radius**, so the test holds whatever the
 *    rotation. Untested elsewhere: no fixture anywhere sets `options._rendering`.
 *  - **`renderPrimitive`'s visibility rules are four different rules**, selected by whether a shadow
 *    configuration is present and whether this is the shadow pass.
 *
 * Run: node core-primitive-renderers.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  PRIMITIVE_RENDERERS, createUnboundedViewport, renderPrimitive, renderText, renderTriangle,
} from '../src/render/primitiveRenderers.js';
import { AreaType, PrimitiveType, STYLE } from '../src/core/constants.js';
import { NAMED_COLORS } from '../src/core/color.js';
import { getBrowserFontState, setBrowserMinimumFontSize } from '../src/chart/textMeasurement.js';
import { renderArc } from '../src/render/arcRendering.js';
import { renderBezier } from '../src/render/bezierRendering.js';
import { renderCircle } from '../src/render/shapeRendering.js';
import { renderCustomShape, renderImage, renderLine, renderRect } from '../src/render/rectRendering.js';

/**
 * A viewport whose every method returns a DISTINCT function of its argument.
 *
 * Distinctness is the whole design: `x` and `y` differ by their constant, `worldToViewDistance`, `w`
 * and `sw` by their multiplier, and `scale` again. So `1002` can only have come from `x` composed with
 * `worldToViewDistance`, and a renderer that read `y` where it meant `x`, or `sw` where it meant `w`,
 * produces a number no correct implementation produces.
 *
 * The two constants on `x`/`y` also stand in for a PAN, which the unbounded viewport does not have.
 */
const view = {
  x: value => value * 10 + 1,
  y: value => value * 10 + 2,
  worldToViewDistance: value => value * 2,
  viewToWorldDistance: value => value / 2,
  w: value => value * 5,
  sw: value => value * 7,
  scale: value => value * 3,
  width: () => 100,
  height: () => 50,
  getZoomScale: () => 1,
};

/** The layer-membership record every primitive carries. */
const itemOf = (over = {}) => ({
  bg: false, gh: false, isHitTested: true, hiddenByGenerator: false,
  positionIndex: [-1, -1, -1], ...over,
});

/**
 * An `itemPrimitives` that ANCHORS slot 0 at `(x, y)` with `angle`.
 *
 * `transformPointByAnchor` reads `positionIndex[slot]` for an offset into the anchor buffer and takes
 * `[x, y, angle]` from there, so this is the minimum shape that moves a primitive's origin. Needed
 * because with no anchor the origin is fixed at `view.x(0), view.y(0)` and the culling tests below have
 * to put the origin on all four sides of the viewport.
 */
const anchoredAt = (x, y, angle = 0, over = {}) => itemOf({
  positionIndex: [0, -1, -1],
  anchorBuffer: { getData: () => [x, y, angle] },
  ...over,
});

/** Collects emitted draw commands, in order. */
const collector = () => {
  const commands = [];
  const emit = command => commands.push(command);
  emit.commands = commands;
  emit.types = () => commands.map(command => command.type);
  return emit;
};

/** A text primitive, as `primitiveFactory` would have built it. */
const textShape = (over = {}) => ({
  type: PrimitiveType.text, x: 1, y: 2, yOffset: 3, text: 'Label', anchorIndex: -1,
  fontSize: 12, isBold: false, fontFamily: 'Arial', fontColour: 'rgb(0,0,0)',
  isCentred: true, textWidth: 40, isFontIcon: false, back: false, backColour: 'rgb(255,255,255)',
  x1: -20, y1: -8, x2: 20, y2: 8, paddingFactor: STYLE.textPaddingFactor,
  itemPrimitives: itemOf(), ...over,
});

/** A triangle primitive. */
const triangleShape = (over = {}) => ({
  type: PrimitiveType.triangle, x1: 0, y1: 0, x2: 10, y2: 0, x3: 5, y3: 8, anchorIndex: -1,
  borderWidth: 2, borderColour: 'rgb(0,0,0)', isFilled: true, fillColour: 'rgb(255,0,0)',
  itemPrimitives: itemOf(), ...over,
});

/** A circle, used as `renderPrimitive`'s dispatch payload. */
const circleShape = (over = {}) => ({
  type: PrimitiveType.circle, x: 0, y: 0, r: 20, anchorIndex: -1,
  borderWidth: 2, borderColour: 'rgb(0,0,0)', borderStyle: 'solid',
  isFilled: true, fillColour: 'rgb(255,0,0)', itemPrimitives: itemOf(), ...over,
});

/** Culling is opt-in, so it is off unless a case asks for it. */
const CULL = { _rendering: { canvasSkipItemsOutOfView: true } };

// --- createUnboundedViewport ----------------------------------------------------------------------
{
  // Infinite extent, so every culling test fails to exclude anything: an export must contain the whole
  // graph, not just what happened to be on screen.
  const scaled = createUnboundedViewport(2);
  assert.strictEqual(scaled.width(), Infinity);
  assert.strictEqual(scaled.height(), Infinity);
  // ALL SIX FORWARD TRANSFORMS ARE THE SAME `scale`, and the inverse is its reciprocal. Asserted at 3
  // rather than at 1, because at a scale of 1 every one of these is the identity and the row proves
  // nothing about which function is which.
  assert.deepStrictEqual(
    [scaled.x(3), scaled.y(3), scaled.w(3), scaled.sw(3), scaled.scale(3), scaled.worldToViewDistance(3)],
    [6, 6, 6, 6, 6, 6],
  );
  assert.strictEqual(scaled.viewToWorldDistance(6), 3);
  assert.strictEqual(scaled.getZoomScale(), 2);
  // NO PAN: the origin maps to the origin. This is the property that separates it from a live
  // viewport, and it is why `drawLayers` can share one instance across every world-space layer.
  assert.deepStrictEqual([scaled.x(0), scaled.y(0)], [0, 0]);
  // The round trip is exact, which matters because hit testing converts back.
  assert.strictEqual(scaled.viewToWorldDistance(scaled.worldToViewDistance(7)), 7);
  // A scale of 1 really is the identity -- the case every screen-space offscreen draw uses.
  assert.strictEqual(createUnboundedViewport(1).worldToViewDistance(7), 7);
  assert.strictEqual(Object.keys(scaled).length, 10);
}

// --- the dispatch table ---------------------------------------------------------------------------
{
  // Nine primitive types, each to its own renderer. A missing entry means that primitive silently never
  // draws, so the mapping is pinned by identity.
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.arc], renderArc);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.circle], renderCircle);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.image], renderImage);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.line], renderLine);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.rectangle], renderRect);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.text], renderText);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.triangle], renderTriangle);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.bezier], renderBezier);
  assert.strictEqual(PRIMITIVE_RENDERERS[AreaType.smoothArea], renderCustomShape);
  assert.strictEqual(Object.keys(PRIMITIVE_RENDERERS).length, 9);
}

// --- renderText: the coordinates, and which transform produced each ------------------------------
{
  // THE FULL TEXT COMMAND, as exact numbers, each traceable to one viewport method:
  //   x = worldToViewDistance(x) + view.x(anchorX)  = 2*1 + 1  = 3
  //   y = (worldToViewDistance(y) + worldToViewDistance(yOffset)) + view.y(anchorY)
  //                                                 = (2*2 + 2*3) + 2 = 12
  //   size = worldToViewDistance(fontSize)          = 2*12 = 24
  // A renderer that read `view.y` for the horizontal offset would produce 4, not 3.
  const emit = collector();
  renderText(textShape(), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 1);
  const [command] = emit.commands;
  assert.deepStrictEqual(command, {
    type: PrimitiveType.text,
    rotation: undefined,
    x: 3,
    y: 12,
    text: 'Label',
    colour: { colour: 'rgb(0,0,0)', opacity: 1 },
    size: 24,
    isBold: false,
    isFontIcon: false,
    fontFamily: 'Arial',
    textAlign: 'center',
  });
  // `isCentred` becomes a canvas `textAlign`, not a boolean -- the backend takes the string.
  const left = collector();
  renderText(textShape({ isCentred: false }), view, false, 1, 1, left, {});
  assert.strictEqual(left.commands[0].textAlign, 'left');
}
{
  // THE VERTICAL NUDGE separates a label from its node and is a WORLD distance, so it scales:
  // dropping it moves y from 12 to 6, and applying it unscaled would give 9.
  const emit = collector();
  renderText(textShape({ yOffset: 0 }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].y, 6);
}
{
  // AN INLINE LABEL is already positioned along its link, so `yOffset` does not apply to it. Asserted
  // as the exact y rather than as a difference, so the case cannot pass by both values being wrong.
  const inline = collector();
  renderText(textShape(), view, false, 1, 1, inline, { linkStyle: { inline: true } });
  assert.strictEqual(inline.commands[0].y, 6, 'no nudge for an inline label');
  const stacked = collector();
  renderText(textShape(), view, false, 1, 1, stacked, { linkStyle: { inline: false } });
  assert.strictEqual(stacked.commands[0].y, 12);
  // `linkStyle` present but without `inline` is the stacked case, not the inline one.
  const bare = collector();
  renderText(textShape(), view, false, 1, 1, bare, { linkStyle: {} });
  assert.strictEqual(bare.commands[0].y, 12);
}
{
  // THE BACKING is a separate rectangle emitted BEFORE the text so it sits behind it, in absolute
  // coordinates, and padded at the BOTTOM ONLY by a fraction of the VIEW font size -- descenders, which
  // the measured box does not include. Padding the wrong edge is invisible to a bounds check.
  const emit = collector();
  renderText(textShape({ back: true }), view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.types(), [PrimitiveType.rectangle, PrimitiveType.text]);
  const [backing] = emit.commands;
  assert.deepStrictEqual([backing.x1, backing.y1, backing.x2, backing.y2], [
    2 * -20 + 1,                                  // -39
    2 * -8 + 2,                                   // -14
    2 * 20 + 1,                                   // 41
    2 * 8 + 2 + 24 * STYLE.textPaddingFactor,     // 18 + 1.92
  ]);
  assert.strictEqual(backing.stroke, undefined, 'a backing is never stroked');
  assert.deepStrictEqual(backing.fill, { type: 'solid', colour: 'rgb(255,255,255)', opacity: 1 });
  assert.strictEqual(backing.rotation, undefined);
}
{
  // A FONT ICON is a single glyph sized to its box, so it gets NO padding -- the backing's bottom edge
  // is the box edge exactly. `paddingFactor` is not consulted at all.
  const emit = collector();
  renderText(textShape({ back: true, isFontIcon: true }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].y2, 18, 'no descender allowance for an icon');
  assert.strictEqual(emit.commands[1].isFontIcon, true);
}
{
  // LAYER OPACITY reaches both the text and its backing. `combinedOpacity` returns null for a shape in
  // no opacity-controlled layer, which becomes 1; a background-layer shape picks up the background
  // opacity. Both opacities at once multiply, so 0.5 * 0.25.
  const opacityOf = (over, bg = 0.5, gh = 0.25) => {
    const emit = collector();
    renderText(textShape({ back: true, itemPrimitives: itemOf(over) }), view, false, bg, gh, emit, {});
    return [emit.commands[0].fill.opacity, emit.commands[1].colour.opacity];
  };
  assert.deepStrictEqual(opacityOf({}), [1, 1], 'in neither layer, so undimmed');
  assert.deepStrictEqual(opacityOf({ bg: true }), [0.5, 0.5]);
  assert.deepStrictEqual(opacityOf({ gh: true }), [0.25, 0.25]);
  assert.deepStrictEqual(opacityOf({ bg: true, gh: true }), [0.125, 0.125]);
}

// --- renderText: rotation, and the local-space emission it forces ---------------------------------
{
  // ROTATION is honoured ONLY in inline-label mode AND only with an anchor angle to rotate by. Both
  // conditions are required, so each is withheld in turn.
  const angled = anchoredAt(0, 0, 0.5);
  const rotated = collector();
  renderText(textShape({ anchorIndex: 0, itemPrimitives: angled }), view, false, 1, 1, rotated,
    { linkStyle: { inline: true } });
  assert.strictEqual(rotated.commands[0].rotation.angle, 0.5);
  // WITHOUT `inline` the angle is discarded even though the anchor carries one.
  const notInline = collector();
  renderText(textShape({ anchorIndex: 0, itemPrimitives: angled }), view, false, 1, 1, notInline, {});
  assert.strictEqual(notInline.commands[0].rotation, undefined);
  // Inline WITHOUT an angle -- a link that happens to be horizontal -- is also unrotated, which is why
  // a zero angle has to read as "no rotation" rather than as "rotate by zero".
  const flat = collector();
  renderText(textShape({ anchorIndex: 0, itemPrimitives: anchoredAt(0, 0, 0) }), view, false, 1, 1,
    flat, { linkStyle: { inline: true } });
  assert.strictEqual(flat.commands[0].rotation, undefined);
}
{
  // THE ANGLE IS TRUNCATED TO SINGLE PRECISION, because the module's `textScratch` and
  // `triangleScratch` are `Float32Array`s. Recorded as observed behaviour, not endorsed: it is
  // imperceptible for a label's rotation, but it means the emitted angle is NOT the angle the anchor
  // buffer was given, and a refactor to a plain array -- which looks like a pure simplification --
  // would change every rotated command's output.
  const emit = collector();
  renderText(textShape({ anchorIndex: 0, itemPrimitives: anchoredAt(0, 0, Math.PI / 2) }),
    view, false, 1, 1, emit, { linkStyle: { inline: true } });
  assert.notStrictEqual(emit.commands[0].rotation.angle, Math.PI / 2);
  assert.strictEqual(emit.commands[0].rotation.angle, Math.fround(Math.PI / 2));
}
{
  // A ROTATED PRIMITIVE IS EMITTED IN LOCAL SPACE: the origin moves into `rotation.origin` and the
  // coordinate offset becomes ZERO, so the backend applies the transform rather than the renderer
  // baking it in. Baking it in AND supplying the origin would rotate about the wrong point.
  //
  // The anchor is at world (4, 7) with an angle of 0.5 rad, so `transformPointByAnchor` maps the local
  // origin to exactly (4, 7) -- the rotation of (0, 0) is (0, 0) whatever the angle -- and the view
  // origin is (view.x(4), view.y(7)) = (41, 72).
  //
  // 0.5 rather than a nicer-looking `Math.PI / 2` because the scratch is a `Float32Array`: the angle is
  // truncated to single precision on the way through, and `Math.PI / 2` comes out as
  // 1.5707963705062866. 0.5 and the coordinates 4 and 7 are all exact in float32, so the numbers below
  // are the arithmetic and not the rounding. The truncation itself is pinned separately.
  const emit = collector();
  renderText(
    textShape({ anchorIndex: 0, back: true, itemPrimitives: anchoredAt(4, 7, 0.5) }),
    view, false, 1, 1, emit, { linkStyle: { inline: true } },
  );
  const [backing, text] = emit.commands;
  assert.deepStrictEqual(backing.rotation, { origin: { x: 41, y: 72 }, angle: 0.5 });
  assert.deepStrictEqual(text.rotation, { origin: { x: 41, y: 72 }, angle: 0.5 });
  // Offsets are ZERO, so these are the box and text coordinates unshifted.
  assert.deepStrictEqual([backing.x1, backing.y1, backing.x2], [-40, -16, 40]);
  assert.deepStrictEqual([text.x, text.y], [2, 4], 'local space, and no yOffset because inline');
  // The UNROTATED case is the opposite arrangement: no `rotation`, and the origin folded into every
  // coordinate. Pinned side by side because a refactor that always folded would pass either alone.
  const plain = collector();
  renderText(textShape({ anchorIndex: 0, back: true, itemPrimitives: anchoredAt(4, 7, 0) }),
    view, false, 1, 1, plain, { linkStyle: { inline: true } });
  assert.strictEqual(plain.commands[0].rotation, undefined);
  assert.deepStrictEqual([plain.commands[0].x1, plain.commands[0].y1], [-40 + 41, -16 + 72]);
  assert.deepStrictEqual([plain.commands[1].x, plain.commands[1].y], [2 + 41, 4 + 72]);
}

// --- renderText: adaptive styling ------------------------------------------------------------------
{
  // WITH ADAPTIVE STYLING, text fades below 5px and vanishes below 3px. The thresholds are on the VIEW
  // font size, so they move with the zoom: `fontSize: 2` is 4px through this viewport, not 2px.
  const options = { zoom: { adaptiveStyling: true } };
  const opacityAt = (fontSize, over = {}) => {
    const emit = collector();
    renderText(textShape({ fontSize, ...over }), view, false, 1, 1, emit, options);
    return emit.commands.length ? emit.commands[0].colour.opacity : null;
  };
  assert.strictEqual(opacityAt(2), 0.5, '4px view: (4 - 3) / 2');
  assert.strictEqual(opacityAt(2.25), 0.75, '4.5px view');
  // EXACTLY ON THE THRESHOLD the fade is a no-op: `(5 - 3) / 2` is 1. So `<=` and `<` cannot be told
  // apart here by any fixture -- at 5px the branch is entered and changes nothing, and above 5px it is
  // not entered. The threshold VALUE is still load-bearing, which the rows either side of it show.
  assert.strictEqual(opacityAt(2.5), 1, '5px view: entered, but the fade factor is 1');
  assert.strictEqual(opacityAt(3), 1, '6px view: above the threshold, untouched');
  assert.strictEqual(opacityAt(1.5), null, '3px view: dropped entirely');
  assert.strictEqual(opacityAt(1), null, 'and below');
  // FONT ICONS ARE EXEMPT at any size, because an icon is legible when a word is not.
  assert.strictEqual(opacityAt(1.5, { isFontIcon: true }), 1, 'icons are exempt from the drop');
  assert.strictEqual(opacityAt(2, { isFontIcon: true }), 1, 'and from the fade');
}
{
  // THE FADE ALSO DIMS THE BACKING, by the same factor -- a solid backing behind faded text would look
  // like a blank box. `fadeScale` is applied on top of the layer opacity, so the two multiply.
  const emit = collector();
  renderText(textShape({ fontSize: 2, back: true, itemPrimitives: itemOf({ bg: true }) }),
    view, false, 0.5, 1, emit, { zoom: { adaptiveStyling: true } });
  assert.deepStrictEqual(emit.types(), [PrimitiveType.rectangle, PrimitiveType.text]);
  assert.strictEqual(emit.commands[0].fill.opacity, 0.25, 'layer 0.5 * fade 0.5');
  assert.strictEqual(emit.commands[1].colour.opacity, 0.25);
}
{
  // `skipAdaptive` BYPASSES BOTH small-size behaviours, which is what an export uses: an export renders
  // at its own scale and must not fade or greek anything on account of the on-screen zoom. The same
  // shape is run both ways so the flag's effect is the only difference.
  const adaptive = collector();
  renderText(textShape({ fontSize: 1.5 }), view, false, 1, 1, adaptive,
    { zoom: { adaptiveStyling: true } }, 1, 0, false);
  assert.strictEqual(adaptive.commands.length, 0, 'dropped');
  const skipped = collector();
  renderText(textShape({ fontSize: 1.5 }), view, false, 1, 1, skipped,
    { zoom: { adaptiveStyling: true } }, 1, 0, true);
  assert.deepStrictEqual(skipped.types(), [PrimitiveType.text], 'drawn at full strength');
  assert.strictEqual(skipped.commands[0].colour.opacity, 1);
  // And it bypasses GREEKING too, which is the other branch of the same `if`.
  const greeked = collector();
  renderText(textShape({ fontSize: 1.5 }), view, false, 1, 1, greeked, {}, 1, 0, false);
  assert.deepStrictEqual(greeked.types(), [PrimitiveType.rectangle]);
  const notGreeked = collector();
  renderText(textShape({ fontSize: 1.5 }), view, false, 1, 1, notGreeked, {}, 1, 0, true);
  assert.deepStrictEqual(notGreeked.types(), [PrimitiveType.text]);
}
{
  // `adaptiveStyling` OFF, but `zoom` PRESENT, takes the greeking branch -- the `else if`. So the two
  // behaviours are selected by the flag's value, not by the option object existing.
  const emit = collector();
  renderText(textShape({ fontSize: 1.5 }), view, false, 1, 1, emit,
    { zoom: { adaptiveStyling: false } });
  assert.deepStrictEqual(emit.types(), [PrimitiveType.rectangle], 'greeked, not faded');
}

// --- renderText: greeking -------------------------------------------------------------------------
{
  // Without adaptive styling, illegible text is REPLACED BY A TRANSLUCENT BLOCK the width of the string
  // rather than dropped: browsers refuse to render below their minimum size, so otherwise the text
  // would either vanish or jump to a larger size. The block is the backing rectangle's geometry, and
  // NO text command follows it.
  const emit = collector();
  renderText(textShape({ fontSize: 1.5 }), view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.types(), [PrimitiveType.rectangle]);
  const [block] = emit.commands;
  assert.deepStrictEqual([block.x1, block.y1, block.x2, block.y2], [
    -39, -14, 41, 18 + 3 * STYLE.textPaddingFactor,
  ]);
  assert.strictEqual(block.fill.opacity, 0.4, 'light enough to read as a smudge, not a bar');
  assert.strictEqual(block.fill.colour, 'rgb(0,0,0)', 'the FONT colour, not the backing colour');
  // The boundary is `<= 3` on the view size, so exactly 3px greeks and just above it does not.
  const onBoundary = collector();
  renderText(textShape({ fontSize: 1.5 }), view, false, 1, 1, onBoundary, {});
  assert.deepStrictEqual(onBoundary.types(), [PrimitiveType.rectangle]);
  const above = collector();
  renderText(textShape({ fontSize: 1.6 }), view, false, 1, 1, above, {});
  assert.deepStrictEqual(above.types(), [PrimitiveType.text], '3.2px is legible');
}
{
  // THE BLOCK'S OPACITY IS SCALED BY THE LAYER OPACITY, not fixed at 0.4 -- a greeked label on a dimmed
  // background layer must dim with it. Asserted at a layer opacity that is not 1, because at 1 the
  // product and the constant are the same number.
  const emit = collector();
  renderText(textShape({ fontSize: 1.5, itemPrimitives: itemOf({ bg: true }) }),
    view, false, 0.5, 1, emit, {});
  assert.strictEqual(emit.commands[0].fill.opacity, 0.2, '0.4 * 0.5');
}
{
  // The block needs a MEASURED WIDTH to be worth drawing: with no `textWidth` the branch is skipped and
  // the text is emitted as normal, however small. That is the un-measured case, where greeking would
  // have to guess a width.
  const emit = collector();
  renderText(textShape({ fontSize: 1.5, textWidth: 0 }), view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.types(), [PrimitiveType.text]);
  assert.strictEqual(emit.commands[0].size, 3, 'and at its real, tiny size');
}
{
  // A greeked label's OWN BACKING is skipped when it is the DEFAULT text backing -- it would be
  // indistinguishable from the block -- but a caller-chosen colour is drawn, under the block.
  const defaultBacking = collector();
  renderText(textShape({ fontSize: 1.5, back: true, backColour: NAMED_COLORS.textback }),
    view, false, 1, 1, defaultBacking, {});
  assert.strictEqual(defaultBacking.commands.length, 1, 'the default backing was skipped');
  assert.strictEqual(defaultBacking.commands[0].fill.opacity, 0.4, 'and what remains is the block');
  const custom = collector();
  renderText(textShape({ fontSize: 1.5, back: true, backColour: 'rgb(255,255,0)' }),
    view, false, 1, 1, custom, {});
  assert.strictEqual(custom.commands.length, 2, 'a chosen colour is still drawn');
  assert.strictEqual(custom.commands[0].fill.colour, 'rgb(255,255,0)', 'the backing, first');
  assert.strictEqual(custom.commands[1].fill.opacity, 0.4, 'then the block over it');
  // No backing at all: just the block.
  const noBack = collector();
  renderText(textShape({ fontSize: 1.5, back: false, backColour: 'rgb(255,255,0)' }),
    view, false, 1, 1, noBack, {});
  assert.strictEqual(noBack.commands.length, 1);
}
{
  // THE BROWSER MINIMUM FONT SIZE IS A SECOND, INDEPENDENT TRIGGER for greeking, and it DEFAULTS TO 1 --
  // so this whole disjunct is a dead branch until something sets it, and no other suite does. A 12px
  // world font is 24px in view here, far above the 3px threshold, and greeks only because the browser
  // refuses to draw below 30.
  assert.strictEqual(getBrowserFontState().browserMinimumFontSize, 1, 'the default, which disables it');
  const legible = collector();
  renderText(textShape(), view, false, 1, 1, legible, {});
  assert.deepStrictEqual(legible.types(), [PrimitiveType.text], 'drawn at the default minimum');
  setBrowserMinimumFontSize(30);
  try {
    const blocked = collector();
    renderText(textShape(), view, false, 1, 1, blocked, {});
    assert.deepStrictEqual(blocked.types(), [PrimitiveType.rectangle],
      '24px view is above 3px but below the browser minimum, so it is greeked');
    // The comparison is STRICT: a font size exactly at the minimum is drawable.
    const exactly = collector();
    renderText(textShape({ fontSize: 15 }), view, false, 1, 1, exactly, {});
    assert.deepStrictEqual(exactly.types(), [PrimitiveType.text], '30px view is exactly the minimum');
    // The state is read PER CALL, not captured at module load -- otherwise raising the minimum after
    // the first frame would have no effect.
    setBrowserMinimumFontSize(1);
    const restored = collector();
    renderText(textShape(), view, false, 1, 1, restored, {});
    assert.deepStrictEqual(restored.types(), [PrimitiveType.text]);
  } finally {
    setBrowserMinimumFontSize(1);
  }
}
{
  // DEAD ASSIGNMENT, PRESERVED (GAPS.md §5). The greeking branch adjusts `textX` for centring and then
  // emits only rectangles and returns, so the adjustment can never be used. Pinned by showing that
  // `isCentred` makes NO difference to the greeked output -- if the assignment were ever read, the two
  // blocks would differ in x.
  const centred = collector();
  renderText(textShape({ fontSize: 1.5, isCentred: true }), view, false, 1, 1, centred, {});
  const notCentred = collector();
  renderText(textShape({ fontSize: 1.5, isCentred: false }), view, false, 1, 1, notCentred, {});
  assert.deepStrictEqual(centred.commands, notCentred.commands,
    'the centring adjustment is computed and discarded');
}

// --- renderText: the shadow pass ------------------------------------------------------------------
{
  // ONLY THE BACKING CASTS A SHADOW -- glyphs themselves do not, since a shadow of text would be
  // unreadable noise in the hit-test image. The shadow rectangle takes the SHADOW colour at full
  // opacity, ignoring the layer opacities entirely: the hit-test image is read by exact colour, so
  // dimming it would break the lookup.
  const emit = collector();
  renderText(textShape({ back: true, shadowColour: 'rgb(1,2,3)', itemPrimitives: itemOf({ bg: true }) }),
    view, true, 0.5, 0.5, emit, {});
  assert.deepStrictEqual(emit.types(), [PrimitiveType.rectangle]);
  assert.deepStrictEqual(emit.commands[0].fill, { type: 'solid', colour: 'rgb(1,2,3)', opacity: 1 });
  assert.strictEqual(emit.commands[0].y2, 18 + 24 * STYLE.textPaddingFactor, 'padded like the backing');
  // NO BACKING means no shadow at all.
  const none = collector();
  renderText(textShape({ shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, none, {});
  assert.strictEqual(none.commands.length, 0);
  // NO SHADOW COLOUR means no shadow, even with a backing.
  const colourless = collector();
  renderText(textShape({ back: true }), view, true, 1, 1, colourless, {});
  assert.strictEqual(colourless.commands.length, 0);
}
{
  // The shadow pass returns BEFORE the adaptive and greeking logic, so a tiny label still casts its
  // full-size backing shadow. That keeps the hit-test target the size of the thing on screen rather
  // than the size of the thing that was drawn.
  const emit = collector();
  renderText(textShape({ fontSize: 1.5, back: true, shadowColour: 'rgb(1,2,3)' }),
    view, true, 1, 1, emit, {});
  assert.deepStrictEqual(emit.types(), [PrimitiveType.rectangle]);
  assert.strictEqual(emit.commands[0].fill.colour, 'rgb(1,2,3)', 'not greeked');
}

// --- renderText: off-view culling -----------------------------------------------------------------
{
  // CULLING IS OPT-IN. Without `options._rendering.canvasSkipItemsOutOfView` an off-view label is still
  // emitted, which is what an export needs -- everything is off-view relative to the screen.
  const far = { anchorIndex: 0, itemPrimitives: anchoredAt(1000, 1000) };
  const uncullled = collector();
  renderText(textShape(far), view, false, 1, 1, uncullled, {});
  assert.strictEqual(uncullled.commands.length, 1, 'no culling without the flag');
  const culled = collector();
  renderText(textShape(far), view, false, 1, 1, culled, CULL);
  assert.strictEqual(culled.commands.length, 0);
  // The flag's container has to be there for it to be read; `_rendering` absent is not an error.
  const noContainer = collector();
  renderText(textShape(far), view, false, 1, 1, noContainer, { _rendering: {} });
  assert.strictEqual(noContainer.commands.length, 1);
}
{
  // THE FOUR EDGES, one at a time. The bounds are `scale(width())` = 300 and `scale(height())` = 150 --
  // the SCALED extent, not the raw one, which is what makes culling correct on a high-DPI canvas. The
  // conservative reach is 2*20 = 40, so an origin at 401 is off the right and one at -99 off the left.
  //
  // Each origin is placed just outside, and its mirror just inside, so a flipped comparison or a
  // dropped clause changes exactly one row.
  const emitted = (anchorX, anchorY) => {
    const emit = collector();
    renderText(textShape({ anchorIndex: 0, itemPrimitives: anchoredAt(anchorX, anchorY) }),
      view, false, 1, 1, emit, CULL);
    return emit.commands.length;
  };
  assert.strictEqual(emitted(0, 0), 1, 'origin (1, 2) is on screen');
  assert.strictEqual(emitted(40, 0), 0, 'origin x 401: 401 - 40 > 300, off the right');
  assert.strictEqual(emitted(33, 0), 1, 'origin x 331: 331 - 40 = 291 <= 300, still on');
  assert.strictEqual(emitted(-10, 0), 0, 'origin x -99: -99 + 40 < 0, off the left');
  assert.strictEqual(emitted(-4, 0), 1, 'origin x -39: -39 + 40 = 1, still on');
  assert.strictEqual(emitted(0, 20), 0, 'origin y 202: 202 - 40 > 150, off the bottom');
  assert.strictEqual(emitted(0, 18), 1, 'origin y 182: 182 - 40 = 142 <= 150, still on');
  assert.strictEqual(emitted(0, -10), 0, 'origin y -98: -98 + 40 < 0, off the top');
  assert.strictEqual(emitted(0, -4), 1, 'origin y -38: -38 + 40 = 2, still on');
}
{
  // THE REACH IS THE MAX OF ALL FOUR BOX EDGES, as a magnitude. A box that extends much further left
  // than right is kept on screen by its LEFT edge, so a reach computed from x2 alone -- or without the
  // absolute value -- would cull it. This is the assertion the source comment's "single conservative
  // radius, so the test holds whatever the rotation" is about.
  const lopsided = { x1: -150, y1: -1, x2: 1, y2: 1, anchorIndex: 0 };
  const kept = collector();
  renderText(textShape({ ...lopsided, itemPrimitives: anchoredAt(-30, 0) }), view, false, 1, 1, kept, CULL);
  assert.strictEqual(kept.commands.length, 1, 'origin -299, reach 300, so -299 + 300 = 1 >= 0');
  const dropped = collector();
  renderText(textShape({ ...lopsided, itemPrimitives: anchoredAt(-31, 0) }), view, false, 1, 1, dropped, CULL);
  assert.strictEqual(dropped.commands.length, 0, 'origin -309: one pixel further and it goes');
  // The same, driven by y1 rather than x1, so no single edge can be standing in for the max.
  const tallUp = { x1: -1, y1: -150, x2: 1, y2: 1, anchorIndex: 0 };
  const keptY = collector();
  renderText(textShape({ ...tallUp, itemPrimitives: anchoredAt(0, -30) }), view, false, 1, 1, keptY, CULL);
  assert.strictEqual(keptY.commands.length, 1, 'origin y -298, reach 300');
  const droppedY = collector();
  renderText(textShape({ ...tallUp, itemPrimitives: anchoredAt(0, -31) }), view, false, 1, 1, droppedY, CULL);
  assert.strictEqual(droppedY.commands.length, 0);
}
{
  // Culling happens BEFORE the shadow branch, so an off-view label casts no shadow either -- the
  // hit-test image is culled with the visible one, and they must agree or clicks land on nothing.
  const emit = collector();
  renderText(textShape({ anchorIndex: 0, back: true, shadowColour: 'rgb(1,2,3)',
    itemPrimitives: anchoredAt(1000, 1000) }), view, true, 1, 1, emit, CULL);
  assert.strictEqual(emit.commands.length, 0);
}

// --- renderTriangle -------------------------------------------------------------------------------
{
  // A triangle's coordinates are SCALED DISTANCES plus the anchor origin. With no anchor the scratch is
  // untouched, so the origin is `view.x(0), view.y(0)` = (1, 2) -- NOT zero, because this viewport pans.
  // Recorded because it is where the source's `|| 0` guard is a no-op: the guard only bites for a
  // viewport whose `x(0)` is falsy, which the unbounded one is and a live one is not.
  const emit = collector();
  renderTriangle(triangleShape(), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 1);
  const [command] = emit.commands;
  assert.deepStrictEqual(
    [command.x1, command.y1, command.x2, command.y2, command.x3, command.y3],
    [0 + 1, 0 + 2, 20 + 1, 0 + 2, 10 + 1, 16 + 2],
  );
  assert.strictEqual(command.type, PrimitiveType.triangle);
  assert.strictEqual(command.rotation, undefined);
  assert.deepStrictEqual(command.fill, { colour: 'rgb(255,0,0)', opacity: 1 });
  // THE BORDER WIDTH COMES FROM `w` ON A NORMAL PASS. `w` and `sw` are the same function on the
  // unbounded viewport, so this distinction is invisible to any suite that uses it.
  assert.strictEqual(command.stroke.width, 10, 'w: 2 * 5');
}
{
  // ...AND FROM `sw` ON THE SHADOW PASS. A shadow's outline is widened differently from a visible one
  // so that a thin border still presents a clickable target.
  const emit = collector();
  renderTriangle(triangleShape({ shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].stroke.width, 14, 'sw: 2 * 7');
  assert.strictEqual(emit.commands[0].stroke.colour, 'rgb(1,2,3)');
  assert.strictEqual(emit.commands[0].fill.colour, 'rgb(1,2,3)');
}
{
  // A triangle with NOTHING TO DRAW is declined by `resolveFillAndStroke` rather than emitted empty --
  // an unfilled, unbordered shape would be an invisible command the backend still pays for.
  const emit = collector();
  renderTriangle(triangleShape({ borderWidth: 0, isFilled: false }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 0);
  // On the shadow pass, no shadow colour is likewise declined.
  const noShadow = collector();
  renderTriangle(triangleShape(), view, true, 1, 1, noShadow, {});
  assert.strictEqual(noShadow.commands.length, 0);
}
{
  // A triangle rotates WHENEVER IT IS ANCHORED with an angle -- unlike text, there is no inline-mode
  // condition, because an arrowhead always follows its link. `anchorIndex > -1` is the gate.
  const emit = collector();
  renderTriangle(triangleShape({ anchorIndex: 0, itemPrimitives: anchoredAt(4, 7, 0.5) }),
    view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.commands[0].rotation, { origin: { x: 41, y: 72 }, angle: 0.5 });
  // Rotated means LOCAL SPACE: the offset is zero and the origin lives in `rotation`.
  assert.deepStrictEqual([emit.commands[0].x1, emit.commands[0].y1], [0, 0]);
  // A zero angle is no rotation, and the origin folds back into the coordinates.
  const flat = collector();
  renderTriangle(triangleShape({ anchorIndex: 0, itemPrimitives: anchoredAt(4, 7, 0) }),
    view, false, 1, 1, flat, {});
  assert.strictEqual(flat.commands[0].rotation, undefined);
  assert.deepStrictEqual([flat.commands[0].x1, flat.commands[0].y1], [41, 72]);
}
{
  // A triangle's off-view test uses the ACTUAL BOUNDING BOX of the three points, not a radius: it is
  // never rotated in a way the box would not cover, because the rotation is applied about the origin
  // that is already in the box. The bounds are the same scaled 300 x 150.
  //
  // Points span x 0..20, y 0..16 in view distances, so with origin (1, 2) the box is 1..21 by 2..18.
  const emitted = (anchorX, anchorY) => {
    const emit = collector();
    renderTriangle(triangleShape({ anchorIndex: 0, itemPrimitives: anchoredAt(anchorX, anchorY) }),
      view, false, 1, 1, emit, CULL);
    return emit.commands.length;
  };
  assert.strictEqual(emitted(0, 0), 1, 'box 1..21 by 2..18 is on screen');
  assert.strictEqual(emitted(30, 0), 0, 'minX 301 > 300, off the right');
  assert.strictEqual(emitted(29, 0), 1, 'minX 291, still on');
  assert.strictEqual(emitted(-3, 0), 0, 'maxX -29 + 20 = -9 < 0, off the left');
  assert.strictEqual(emitted(-2, 0), 1, 'maxX -19 + 20 = 1, still on');
  assert.strictEqual(emitted(0, 15), 0, 'minY 152 > 150, off the bottom');
  assert.strictEqual(emitted(0, 14), 1, 'minY 142, still on');
  assert.strictEqual(emitted(0, -2), 0, 'maxY -18 + 16 = -2 < 0, off the top');
  assert.strictEqual(emitted(0, -1), 1, 'maxY -8 + 16 = 8, still on');
  // Opt-in, here too.
  const uncullled = collector();
  renderTriangle(triangleShape({ anchorIndex: 0, itemPrimitives: anchoredAt(1000, 1000) }),
    view, false, 1, 1, uncullled, {});
  assert.strictEqual(uncullled.commands.length, 1);
}
{
  // THE BOX IS THE MIN AND MAX OF ALL THREE POINTS. `Math.min(x1, Math.min(x2, x3))` is easy to reduce
  // to two arguments by accident, and a triangle is a shape where the third vertex is routinely the
  // extreme one -- it is the apex of every arrowhead.
  //
  // FOUR fixtures, because there are four independent reductions to catch: the third vertex is made the
  // sole minimum and the sole maximum, in each axis in turn. Each is placed where the true bound keeps
  // it and the two-argument bound would cull it, with the neighbouring position that really does cull it
  // alongside -- so a row that passes by culling everything is not available.
  const cull = (over, anchorX, anchorY) => {
    const emit = collector();
    renderTriangle(triangleShape({ ...over, anchorIndex: 0,
      itemPrimitives: anchoredAt(anchorX, anchorY) }), view, false, 1, 1, emit, CULL);
    return emit.commands.length;
  };
  // minX is the third vertex (0), the others are far right (200, 202). Kept at origin 191 because
  // 0 + 191 <= 300; a minX of 200 would give 391 and cull.
  const minXSpike = { x1: 100, y1: 0, x2: 101, y2: 1, x3: 0, y3: 0 };
  assert.strictEqual(cull(minXSpike, 19, 0), 1, 'minX comes from x3');
  assert.strictEqual(cull(minXSpike, 30, 0), 0, 'and 0 + 301 > 300 really does cull');
  // minY, the same arrangement rotated.
  const minYSpike = { x1: 0, y1: 100, x2: 10, y2: 101, x3: 5, y3: 0 };
  assert.strictEqual(cull(minYSpike, 0, 0), 1, 'minY comes from y3');
  assert.strictEqual(cull(minYSpike, 0, 15), 0, 'and 0 + 152 > 150 really does cull');
  // maxX is the third vertex (0), the others far left (-200, -198). Kept at origin 1 because
  // 0 + 1 >= 0; a maxX of -198 would give -197 and cull.
  const maxXSpike = { x1: -100, y1: 0, x2: -99, y2: 0, x3: 0, y3: 8 };
  assert.strictEqual(cull(maxXSpike, 0, 0), 1, 'maxX comes from x3');
  assert.strictEqual(cull(maxXSpike, -1, 0), 0, 'and 0 + -9 < 0 really does cull');
  // maxY likewise.
  const maxYSpike = { x1: 0, y1: -100, x2: 10, y2: -99, x3: 5, y3: 0 };
  assert.strictEqual(cull(maxYSpike, 0, 0), 1, 'maxY comes from y3');
  assert.strictEqual(cull(maxYSpike, 0, -1), 0, 'and 0 + -8 < 0 really does cull');
}

// --- renderPrimitive: visibility ------------------------------------------------------------------
{
  // A HIDDEN ITEM is dropped before anything else, on either pass. This is the flag consumers actually
  // read, as opposed to the per-primitive one the builders set.
  for (const isShadow of [false, true]) {
    const emit = collector();
    renderPrimitive(circleShape({ shadowColour: 'rgb(1,2,3)',
      itemPrimitives: itemOf({ hiddenByGenerator: true }) }),
    view, isShadow, undefined, 1, 1, emit, {}, 1, 0);
    assert.strictEqual(emit.commands.length, 0, `hidden on isShadow=${isShadow}`);
  }
}
{
  // NO SHADOW CONFIG. A normal pass draws everything; a shadow pass needs BOTH a shadow colour and an
  // item that is hit-tested. `isHitTested` doubles as the test because a shape excluded from hit
  // testing is decoration, and decoration casting a shadow would imply depth it does not have.
  const drawn = (isShadow, over) => {
    const emit = collector();
    renderPrimitive(circleShape(over), view, isShadow, undefined, 1, 1, emit, {}, 1, 0);
    return emit.commands.length;
  };
  assert.strictEqual(drawn(false, {}), 1, 'normal pass: always drawn');
  assert.strictEqual(drawn(false, { itemPrimitives: itemOf({ isHitTested: false }) }), 1,
    'and hit-testing is irrelevant to it');
  assert.strictEqual(drawn(true, { shadowColour: 'rgb(1,2,3)' }), 1);
  assert.strictEqual(drawn(true, {}), 0, 'no shadow colour');
  assert.strictEqual(drawn(true, { shadowColour: 'rgb(1,2,3)',
    itemPrimitives: itemOf({ isHitTested: false }) }), 0, 'not hit-tested');
}
{
  // WITH A SHADOW CONFIG, `shadowType` restricts which pass a shape appears in: `> -1` lets it cast a
  // shadow, `< 1` lets it draw normally. So a type of 1 is shadow-only and -1 is normal-only, and 0 --
  // being falsy -- is neither restriction and draws in both.
  const drawn = (isShadow, shadowType, over = {}) => {
    const emit = collector();
    renderPrimitive(circleShape({ shadowColour: 'rgb(1,2,3)', ...over }),
      view, isShadow, { shadowType }, 1, 1, emit, {}, 1, 0);
    return emit.commands.length;
  };
  assert.strictEqual(drawn(true, 1), 1, 'shadow-only casts a shadow');
  assert.strictEqual(drawn(false, 1), 0, '...and does not draw normally');
  assert.strictEqual(drawn(true, -1), 0, 'normal-only casts none');
  assert.strictEqual(drawn(false, -1), 1, '...and draws');
  assert.strictEqual(drawn(true, 0), 1, 'zero is falsy, so both passes draw');
  assert.strictEqual(drawn(false, 0), 1);
  assert.strictEqual(drawn(true, undefined), 1, 'a config with no type restricts nothing');
  assert.strictEqual(drawn(false, undefined), 1);
  // A config does NOT waive the shadow-colour and hit-test requirements on the shadow pass -- they are
  // conjoined with the type test, not replaced by it.
  assert.strictEqual(drawn(true, 1, { shadowColour: undefined }), 0);
  assert.strictEqual(drawn(true, 1, { itemPrimitives: itemOf({ isHitTested: false }) }), 0);
  // ...but it DOES waive them on a normal pass, which is the asymmetry between the two rules.
  assert.strictEqual(drawn(false, 0, { itemPrimitives: itemOf({ isHitTested: false }) }), 1);
}
{
  // AN UNKNOWN TYPE is dropped rather than throwing, which is what keeps one bad primitive from killing
  // a frame. It is dropped AFTER the visibility test, so this is not a shortcut around it.
  const emit = collector();
  assert.doesNotThrow(() => renderPrimitive({ type: 'no-such-type', itemPrimitives: itemOf() },
    view, false, undefined, 1, 1, emit, {}, 1, 0));
  assert.strictEqual(emit.commands.length, 0);
}
{
  // LAYER OPACITIES ARE PASSED THROUGH ONLY FOR THE LAYERS THE SHAPE BELONGS TO; the others arrive as 1
  // so they cannot dim it. That gating is `renderPrimitive`'s, not the renderer's -- the renderer
  // multiplies whatever it is given.
  const opacityOf = over => {
    const emit = collector();
    renderPrimitive(circleShape({ itemPrimitives: itemOf(over) }), view, false, undefined,
      0.5, 0.25, emit, {}, 1, 0);
    return emit.commands[0].fill.opacity;
  };
  assert.strictEqual(opacityOf({}), 1);
  assert.strictEqual(opacityOf({ bg: true }), 0.5);
  assert.strictEqual(opacityOf({ gh: true }), 0.25);
  assert.strictEqual(opacityOf({ bg: true, gh: true }), 0.125);
}
{
  // THE ELEVEN-ARGUMENT CALL INTO THE RENDERER, in order. `zoomScale`, `timeMs` and `skipAdaptive` are
  // passed straight through and the text and circle renderers between them ignore two of the three, so
  // no assertion on their output can see the tail of the list. A probe renderer under a spare type key
  // is the only way to observe it; the key is removed again in a `finally`, because
  // `PRIMITIVE_RENDERERS` is module state shared with every other case here.
  const PROBE = '_probe_type';
  const calls = [];
  PRIMITIVE_RENDERERS[PROBE] = (...args) => calls.push(args);
  try {
    const shape = { type: PROBE, itemPrimitives: itemOf({ bg: true, gh: true }) };
    const emit = collector();
    renderPrimitive(shape, view, false, undefined, 0.5, 0.25, emit, { o: 1 }, 3.5, 1234, true);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].length, 10, 'ten positional arguments');
    assert.strictEqual(calls[0][0], shape, 'the shape itself, not a copy');
    assert.strictEqual(calls[0][1], view);
    assert.strictEqual(calls[0][2], false, 'isShadow');
    assert.strictEqual(calls[0][3], 0.5, 'the gated background opacity');
    assert.strictEqual(calls[0][4], 0.25, 'the gated glyph opacity');
    assert.strictEqual(calls[0][5], emit);
    assert.deepStrictEqual(calls[0][6], { o: 1 }, 'options');
    assert.strictEqual(calls[0][7], 3.5, 'zoomScale');
    assert.strictEqual(calls[0][8], 1234, 'timeMs, which most renderers ignore');
    assert.strictEqual(calls[0][9], true, 'skipAdaptive');
    // The SHADOW CONFIG is NOT forwarded -- it is consumed here. A renderer receiving it would be
    // reading a decision already made.
    assert.strictEqual(calls[0].includes(undefined), false, 'no gap in the list');

    // THE OPACITY GATING IS `renderPrimitive`'S OWN, and the probe is the only way to see it. Through a
    // real renderer it is invisible: `resolveFillAndStroke` calls `combinedOpacity`, which checks
    // `layers.bg` and `layers.gh` a SECOND time and returns null for a shape in neither layer. So a
    // build that forwarded the raw opacities ungated would produce identical output for every real
    // primitive, and the `? : 1` here would look like dead code.
    calls.length = 0;
    renderPrimitive({ type: PROBE, itemPrimitives: itemOf() }, view, false, undefined,
      0.5, 0.25, collector(), {}, 1, 0);
    assert.deepStrictEqual([calls[0][3], calls[0][4]], [1, 1],
      'in neither layer, so BOTH arrive as 1 rather than as the frame opacities');
    calls.length = 0;
    renderPrimitive({ type: PROBE, itemPrimitives: itemOf({ bg: true }) }, view, false, undefined,
      0.5, 0.25, collector(), {}, 1, 0);
    assert.deepStrictEqual([calls[0][3], calls[0][4]], [0.5, 1], 'the background layer only');
    calls.length = 0;
    renderPrimitive({ type: PROBE, itemPrimitives: itemOf({ gh: true }) }, view, false, undefined,
      0.5, 0.25, collector(), {}, 1, 0);
    assert.deepStrictEqual([calls[0][3], calls[0][4]], [1, 0.25], 'the glyph layer only');

    // THE SHADOW-COLOUR REQUIREMENT, likewise. `drawn(true, 1, { shadowColour: undefined })` above
    // returns 0, but it would do that even without this check, because `resolveFillAndStroke` declines
    // a colourless shape on the shadow pass anyway. The probe has no such second opinion, so it is the
    // only fixture that can show the visibility test doing the work.
    calls.length = 0;
    renderPrimitive({ type: PROBE, itemPrimitives: itemOf() }, view, true, { shadowType: 1 },
      1, 1, collector(), {}, 1, 0);
    assert.strictEqual(calls.length, 0, 'no shadow colour, so the renderer is never reached');
    renderPrimitive({ type: PROBE, shadowColour: 'rgb(1,2,3)', itemPrimitives: itemOf() },
      view, true, { shadowType: 1 }, 1, 1, collector(), {}, 1, 0);
    assert.strictEqual(calls.length, 1, 'and with one, it is');
    // The hit-test requirement is the same story.
    calls.length = 0;
    renderPrimitive({ type: PROBE, shadowColour: 'rgb(1,2,3)',
      itemPrimitives: itemOf({ isHitTested: false }) },
    view, true, { shadowType: 1 }, 1, 1, collector(), {}, 1, 0);
    assert.strictEqual(calls.length, 0);
  } finally {
    delete PRIMITIVE_RENDERERS[PROBE];
  }
  assert.strictEqual(Object.keys(PRIMITIVE_RENDERERS).length, 9, 'the table is back as it was');
}

console.log('MODULE: all assertions passed');
