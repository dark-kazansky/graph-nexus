/**
 * Bubbles — the callout box with a tail that a link or node can carry.
 *
 * Artifact provenance (18481-18534, 22557-22591):
 *
 *   `Ww` -> `largestOf`   `Nw` -> `emitBubble`   `Uw` -> `emitBubbleTail`
 *   `qM` -> `buildBubbleDescriptor`
 *   `Xw` -> the sub-id separator
 *
 * A bubble is a rounded rectangle holding one or more lines of text, optionally preceded by a single
 * glyph, with a triangular tail pointing back at the item it belongs to. Its `p` property places it
 * in one of four quadrants relative to the anchor, spelt as a compass direction.
 *
 * Everything here is sized in *screen* pixels: the caller's scale is multiplied by
 * `viewOptions.unzoom` up front, so a bubble stays the same size on screen no matter how far the
 * chart is zoomed. That is the whole reason bubbles are laid out separately from the items they
 * annotate.
 */
import { NAMED_COLORS } from '../core/color.js';
import { ID_SUFFIX_SEPARATOR, LinkShape, STYLE } from '../core/constants.js';
import { truncateAndSplitLines } from '../text/autoFitFontSize.js';
import { applyDefaults } from '../chart/coreUtils.js';
import { emitGlyph } from './glyphRendering.js';
import { glyphContent, glyphRadius, glyphStyle } from '../text/glyphSizing.js';
import { makeCircleDescriptor, makeRectangleDescriptor } from '../items/itemStyleRendering.js';
import { LAYER } from './layerStack.js';
import { DEFAULT_FONT_SIZE, measureText } from '../chart/textMeasurement.js';

const {
  bubbleBorderRadius, bubbleBorderWidth, bubbleGlyphDx, bubbleTriangleHeight,
  bubbleTriangleOutlineYOffset, bubbleTriangleWidth, bubbleTriangleXOffset,
  bubbleXMargin, bubbleYMargin, lineGap,
} = STYLE;

/**
 * Half-pixel nudge applied to every edge of the box, scaled.
 *
 * Canvas strokes straddle their coordinate, so an even-width border on an integer coordinate lands
 * half a pixel into each neighbouring row and renders as two grey lines instead of one crisp one.
 * Offsetting by half a pixel puts the stroke back inside a single row.
 */
const HALF_PIXEL = 0.5;

/** Extra leading between text lines, on top of the font size. */
const LINE_PITCH_PADDING = 3;

/** Space reserved for the border on each side, inside the box's own margins. */
const BORDER_ALLOWANCE = 2;

/** How far left of the text's own x the label backing starts. */
const TEXT_BACKING_INSET = 1.5;

/**
 * Largest value in a list, or 0 for an empty one.
 *
 * Distinct from `coreUtils.maxOf`, which takes an accessor and seeds from the first element; this
 * seeds from 0, so an empty list yields 0 rather than `-Infinity` and a bubble with no text still
 * produces a box of finite width.
 */
export function largestOf(values) {
  let largest = 0;
  for (let index = 0; index < values.length; index++) {
    largest = Math.max(largest, values[index]);
  }
  return largest;
}

/**
 * Emits a bubble's tail: an outlined triangle, then an unstroked copy shifted over the join.
 *
 * The two-triangle trick is what makes the tail look continuous with the box. The first triangle is
 * drawn with the bubble's border, which means it also draws a line across its own base — right where
 * the box's edge already is, and the two strokes together read as a thick smudge. The second
 * triangle carries the *fill* colour, no stroke, and is nudged by half a border width horizontally
 * and up by the outline offset, so it paints over that base line and leaves the two sloping edges
 * intact.
 *
 * The nudge direction is the caller's business: it flips the offsets for a west or south bubble so
 * the cover always moves *into* the box rather than out of it.
 *
 * @param {object} emitter primitive emitter
 * @param {{x1: number, y1: number, x2: number, y2: number, x3: number, y3: number}} points
 * @param {{dx: number, dy: number}} coverOffset displacement of the unstroked copy
 * @param {string} borderColour
 * @param {number} borderWidth
 * @param {string} fillColour
 * @param {string} id
 * @param {number} anchorIndex
 */
export function emitBubbleTail(
  emitter, points, coverOffset, borderColour, borderWidth, fillColour, id, anchorIndex,
) {
  const { x1, x2, x3, y1, y2, y3 } = points;
  emitter.triangle(
    x1, y1, x2, y2, x3, y3,
    borderColour, borderWidth, fillColour, true, id, anchorIndex, LinkShape.None,
  );
  const { dx, dy } = coverOffset;
  emitter.triangle(
    x1 + dx, y1 + dy, x2 + dx, y2 + dy, x3 + dx, y3 + dy,
    // -1: no stroke. This copy exists only to cover the outline's base.
    borderColour, -1, fillColour, true, id, anchorIndex, LinkShape.None,
  );
}

/**
 * Emits a bubble: box, optional glyph, text lines, and tail.
 *
 * Does nothing at all when the bubble has no text (`t`), including no box — a bubble is a label
 * carrier, and an empty one has nothing to point at.
 *
 * ### Layout
 * The anchor is the origin. `verticalOffset` is how far above it the tail's tip sits, and the tail's
 * own height is added to that, so the box floats `verticalOffset + tailHeight` clear of the item.
 * From there the box is grown right and up, and then *translated* if the requested quadrant calls
 * for it:
 *
 * - a **west** position shifts left by the box's full width, so its right edge meets the anchor;
 * - a **south** position shifts down by the box's height plus both vertical gaps, so it hangs below.
 *
 * That is why the shifts are computed before any coordinate is derived and folded in as `shiftX` and
 * `shiftY` rather than applied afterwards.
 *
 * ### The layer switch
 * Unless `keepLayer` is set, the bubble is emitted into the dedicated `BUBBLES` layer and the
 * previous layer restored on the way out. Bubbles must paint above every item — a callout hidden
 * behind a node is useless — and layer order is the only thing that guarantees it. The restore runs
 * unconditionally, which is harmless when no switch happened.
 *
 * ### `delete bubbleStyle.g.e` — a mutation of caller data, deliberately
 * A bubble's glyph has its scale property *removed* before it is drawn, which makes
 * `effectiveScale` return 1. A bubble is already unzoomed, so a glyph scale would compound with the
 * unzoom and give a badge that grows as the chart shrinks. Deleting rather than overriding means the
 * glyph object handed in by the caller is modified in place, and permanently: re-rendering the same
 * bubble at a different zoom cannot recover the original `e`. Transcribed as found — it is
 * observable through the public API — and worth knowing before anything else starts sharing glyph
 * objects between a bubble and a node.
 *
 * ### DEFECT IN THE ORIGINAL, transcribed as-written
 * The per-line width measurement is
 *
 *     lines.map(line => measureText(context, lines, fontSize, ...).width)
 *
 * — it measures `lines`, the **array**, not `line`. The array stringifies to its elements joined by
 * commas, so every line is assigned the width of the whole block run together, and the box is sized
 * from that. For single-line text, which is the overwhelmingly common case, a one-element array
 * stringifies to exactly its element and the result is correct, which is how this survived. For two
 * or more lines the bubble is far wider than it needs to be and each line's recorded `textWidth` is
 * wrong.
 *
 * Left as-is and pinned by test: fixing it would silently narrow every multi-line bubble, which is a
 * visible change to charts that presumably look the way their authors expect.
 *
 * @param {object} emitter primitive emitter
 * @param {object} measureContext canvas-like context for `measureText`
 * @param {string} id owning item
 * @param {number} verticalOffset clearance between the anchor and the tail's tip
 * @param {number} scale
 * @param {object} bubbleStyle reads `t`, `p`, `fs`, `fb`, `fc`, `ff`, `b`, `c`, `g`
 * @param {boolean} keepLayer emit into the current layer instead of `BUBBLES`
 * @param {object} viewOptions reads `unzoom`
 * @param {object} options chart options; reads `truncateLabel` and `fontFamily`
 * @param {object} specialOptions reads `showFullLabel`
 * @param {object} unicode supplies the unicode-aware length and truncation helpers
 * @param {number} defaultFontSize
 * @param {number} anchorIndex
 * @param {{getImage: Function}} imageStore
 */
export function emitBubble(
  emitter, measureContext, id, verticalOffset, scale, bubbleStyle, keepLayer,
  viewOptions, options, specialOptions, unicode, defaultFontSize, anchorIndex, imageStore,
) {
  const screenScale = scale * viewOptions.unzoom;
  if (!bubbleStyle.t) return;

  let shiftX = 0;
  let shiftY = 0;
  const previousLayer = emitter.getLayer();
  if (!keepLayer) emitter.setLayer(LAYER.BUBBLES);

  const position = bubbleStyle.p ? `${bubbleStyle.p}` : 'ne';
  const isWest = 'w' === position.substring(1, 2);
  const isSouth = 's' === position.substring(0, 1);
  const bubbleId = `${id + ID_SUFFIX_SEPARATOR}bu`;
  const fontSize = +(bubbleStyle.fs ? bubbleStyle.fs : defaultFontSize);
  const borderColour = bubbleStyle.b ? bubbleStyle.b : NAMED_COLORS.graphviz;
  const fillColour = bubbleStyle.c ? bubbleStyle.c : NAMED_COLORS.white;
  const fontColour = bubbleStyle.fc ? bubbleStyle.fc : NAMED_COLORS.black;
  const lines = truncateAndSplitLines(
    bubbleStyle, bubbleStyle.t, options.truncateLabel, specialOptions.showFullLabel || null, unicode,
  );
  // DEFECT, as documented above: `lines` is measured, not the individual line.
  const lineWidths = lines
    .map(() => measureText(
      measureContext, lines, fontSize, !!bubbleStyle.fb,
      bubbleStyle.ff || options.fontFamily,
    ).width)
    .map(width => width * screenScale);
  const widestLine = largestOf(lineWidths);

  const screenFontSize = fontSize * screenScale;
  const linePitch = (fontSize + LINE_PITCH_PADDING) * screenScale;
  const textHeight = linePitch * lines.length;
  const marginX = bubbleXMargin * screenScale;
  const marginY = bubbleYMargin * screenScale;
  const borderAllowance = BORDER_ALLOWANCE * screenScale;
  let tailX = bubbleTriangleXOffset * screenScale;
  let tailHeight = bubbleTriangleHeight * screenScale;
  let tailWidth = bubbleTriangleWidth * screenScale;
  const totalGap = verticalOffset + tailHeight;
  const boxHeight = textHeight + 2 * marginY;
  const borderWidth = bubbleBorderWidth * screenScale;
  // One value, two roles: it insets the tail's base from the box edge *and* it is the horizontal
  // displacement of the cover triangle. They are the same quantity because the cover has to move by
  // exactly the amount the border overhangs.
  let halfBorder = borderWidth / 2;
  let coverDy = bubbleTriangleOutlineYOffset * screenScale;

  // See the note above: a bubble's glyph must not carry its own scale.
  if (bubbleStyle.g) delete bubbleStyle.g.e;
  const glyphGutter = bubbleStyle.g ? bubbleGlyphDx * screenScale : 0;

  if (isWest) {
    shiftX -= widestLine + 2 * borderAllowance + 2 * marginX + glyphGutter;
  }
  if (isSouth) {
    shiftY += (screenFontSize + lineGap * screenScale) * lines.length + 2 * totalGap + 2 * marginY;
  }

  let boxLeft = shiftX + borderAllowance + HALF_PIXEL * screenScale;
  const boxRight = shiftX + borderAllowance + 2 * marginX + widestLine + glyphGutter
    + HALF_PIXEL * screenScale;
  const boxTop = shiftY - totalGap - boxHeight + HALF_PIXEL * screenScale;
  const boxBottom = shiftY - totalGap + HALF_PIXEL * screenScale;
  const cornerRadius = bubbleBorderRadius * screenScale;

  emitter.rect(
    boxLeft, boxTop, boxRight, boxBottom, borderColour, borderWidth, fillColour, true,
    bubbleId, anchorIndex, [cornerRadius, cornerRadius, cornerRadius, cornerRadius],
  );
  emitGlyph(
    emitter, measureContext, bubbleId, shiftX + glyphGutter, (boxTop + boxBottom) / 2,
    screenScale, bubbleStyle.g, viewOptions, options, anchorIndex, imageStore,
  );

  let lineY = boxTop - HALF_PIXEL * screenScale + marginY + linePitch / 2;
  const textX = boxLeft + marginX + glyphGutter - HALF_PIXEL * screenScale;
  for (let index = 0; index < lines.length; index++) {
    emitter.text(
      textX, lineY, lines[index], fontColour, screenFontSize, !!bubbleStyle.fb,
      bubbleId, anchorIndex, bubbleStyle.ff || options.fontFamily, false,
      lineWidths[index], false, false,
      textX - TEXT_BACKING_INSET * screenScale, lineY - screenFontSize / 2, boxRight, boxBottom,
    );
    lineY += linePitch;
  }

  if (isWest) {
    // The tail hangs off the box's right edge instead of its left, so every horizontal
    // displacement reverses.
    boxLeft = boxRight;
    tailX = -tailX;
    tailWidth = -tailWidth;
    halfBorder = -halfBorder;
  }
  let tailBaseY = boxBottom - halfBorder;
  if (isSouth) {
    tailBaseY = boxTop + halfBorder;
    tailHeight = -tailHeight;
    coverDy = -coverDy;
  }

  emitBubbleTail(
    emitter,
    {
      x1: boxLeft + tailX, y1: tailBaseY,
      x2: boxLeft + tailX + tailWidth, y2: tailBaseY,
      x3: boxLeft + tailX, y3: tailBaseY + tailHeight,
    },
    { dx: halfBorder, dy: -coverDy },
    borderColour, borderWidth, fillColour, bubbleId, anchorIndex,
  );
  emitter.setLayer(previousLayer);
}

/**
 * Builds a bubble as a **descriptor tree** rather than emitting it. Artifact `qM` (22557).
 *
 * `emitBubble` above and this function are twins: same box, same glyph gutter, same tail geometry,
 * one painting immediately into an emitter and one returning plain objects for the widget cache to
 * hold on to and re-emit later. The retained form is what lets a node's bubble be hit-tested,
 * measured for extents, and redrawn without re-running layout.
 *
 * The shape returned is a rectangle descriptor (so it can be treated as a body like any other)
 * carrying four extra fields:
 *
 * - `glyphContent` — a circle descriptor, or `undefined` when the bubble has no glyph;
 * - `textContent`  — one rectangle descriptor per line, each with the line as its `content`;
 * - `triangle`     — the tail's three points, in the order the triangle emitter wants;
 * - `outline`      — the `{dx, dy}` displacement for the tail's unstroked cover copy, exactly as
 *                    `emitBubbleTail` consumes it.
 *
 * ### No unzoom here
 * Unlike `emitBubble`, nothing is multiplied by a screen scale. This path is called from the widget
 * builder with coordinates already in the item's own space; the unzoom is applied when the cached
 * descriptors are finally drawn. That is why the constants appear bare.
 *
 * ### Coordinate derivation
 * `x` and `y` are the anchor. `y - tailHeight` is where the box's near edge wants to sit, then:
 *
 * - a **west** bubble puts its *right* edge at the anchor, hence `left = -(x + boxWidth)`;
 * - a **south** bubble hangs below, so the near edge becomes the *top* and the box grows downward.
 *
 * Both cases are folded into `left`/`top` before anything else is derived, so no coordinate is ever
 * computed twice.
 *
 * ### DEFECT IN THE ORIGINAL, transcribed as-written: the array is measured, not the line
 * As in `emitBubble` — see the long note there — the per-line width is
 * `measureText(context, lines, ...)`, passing the **array**. For one line this is exactly right,
 * because a one-element array stringifies to its element; for two or more every line is credited
 * with the comma-joined width of the whole block. Kept, for the same reason: correcting it would
 * silently narrow every multi-line bubble in every existing chart.
 *
 * ### CORRUPTION, transcribed as found: bold is lost from the measurement
 * The artifact reads `C.map(t => wi(i, C, g, !!t.fb, h || r).width)`. The arrow's parameter is named
 * `t` — the same name as the function's own first parameter, the bubble style — so `t.fb` inside the
 * callback resolves to a *string's* `fb`, which is always `undefined`. Bold bubbles are therefore
 * measured as if they were not bold, and come out slightly too narrow. The `bold` flag placed on
 * each line's content object, a few lines further down, reads the outer `t` correctly, so the bubble
 * *renders* bold at a width computed for regular.
 *
 * The twin at 18493 writes `E.map(t => wi(e, E, A, !!r.fb, ...))` with the style under a distinct
 * name, which shows what the measurement is *meant* to see. But whether the collision here was
 * introduced by the bundler's name reuse or was already in the source is not decidable from the
 * artifact alone, and the two possibilities differ in behaviour. Left as found rather than guessed
 * at, and pinned by test. **This is a live disagreement between the two bubble paths**: the same
 * bold bubble measures wider through `emitBubble` than through this function.
 *
 * ### CORRUPTION, transcribed as found: `fontFamily || unicode`
 * The family argument is `h || r`, where `h` is the resolved font family and `r` is the *unicode
 * helper object*. `h` is only falsy when neither the bubble nor `fontFamilies.text` supplies a
 * family, and in that case an object is handed to `measureText` as a font name. The twin's second
 * operand is `options.fontFamily`, which `applyDefaults` has already folded into `h` here, so `|| r`
 * looks like a stale operand left behind by that folding. Transcribed rather than dropped: dropping
 * it would change behaviour in exactly the case it covers.
 *
 * ### Consequences of that defect, established by mutation testing
 * Because every entry of `lineWidths` is the *same* measurement, three things in this function are
 * unreachable code:
 *
 * - `Math.max(...lineWidths)` cannot differ from `Math.min(...lineWidths)`;
 * - `lineWidths[index]` cannot differ from `lineWidths[0]`;
 * - the `Math.max(borderWidth / 2, 1)` floor is never engaged, because `bubbleBorderWidth` is the
 *   constant 2 and half of it is exactly the floor.
 *
 * All three are kept in the form the artifact has them: they are correct code sitting behind a
 * defect, and they become live the moment the defect is fixed. Similarly, whether `isWest` reads the
 * *defaulted* position or the raw `p` makes no observable difference, because the default `'ne'` is
 * neither western nor southern — which is why this function can read one and `isSouth` the other
 * without disagreeing.
 *
 * ### Divergences from `emitBubble`, both transcribed
 * - The tail's cover displacement is `max(borderWidth / 2, 1)` here but `borderWidth / 2` there, so
 *   a hairline border produces a 1px cover in this path and a sub-pixel one in the other.
 * - The glyph's centre x is `left + (marginX + glyphGutter) / 2` here and `shiftX + glyphGutter`
 *   there.
 *
 * @param {object} bubbleStyle reads `t`, `p`, `fs`, `fb`, `fc`, `ff`, `b`, `c`, `g`
 * @param {string} id id carried by every descriptor produced, including the text lines
 * @param {number} x anchor x
 * @param {number} y anchor y
 * @param {object} measureContext canvas-like context for `measureText`
 * @param {object} unicode supplies the unicode-aware length and truncation helpers
 * @param {number|false} truncateLabel max label length, or `false` for no truncation
 * @param {{text: string, icon: string}} fontFamilies chart-level text and icon families
 * @returns {object} rectangle descriptor plus `glyphContent`, `textContent`, `triangle`, `outline`
 */
export function buildBubbleDescriptor(
  bubbleStyle, id, x, y, measureContext, unicode, truncateLabel, fontFamilies,
) {
  const {
    p: position, b: borderColour, c: fillColour, fc: fontColour, ff: fontFamily,
  } = applyDefaults(bubbleStyle, {
    p: 'ne',
    b: NAMED_COLORS.graphviz,
    c: NAMED_COLORS.white,
    ff: fontFamilies.text,
  });
  const fontSize = bubbleStyle.fs || DEFAULT_FONT_SIZE;

  let tailHeight = bubbleTriangleHeight;
  let tailWidth = bubbleTriangleWidth;

  const glyphGutter = bubbleStyle.g ? bubbleGlyphDx : 0;
  const halfBorder = bubbleBorderWidth / 2;
  // Distance from the anchor to the box's near edge: the tail's height is the whole clearance.
  const nearEdgeOffset = y - tailHeight;

  const isWest = 'w' === position.substring(1, 2);
  // Deliberately the *raw* position, not the default: `emitBubble` reads the resolved one. Both
  // agree in practice, because the default 'ne' is not southern either way.
  const isSouth = 's' === bubbleStyle.p?.substring(0, 1);

  const lines = truncateAndSplitLines(bubbleStyle, bubbleStyle.t, truncateLabel, null, unicode);
  const linePitch = fontSize + lineGap;
  const textHeight = linePitch * lines.length;
  // DEFECT + CORRUPTION, both documented above: `lines` is measured rather than `line`, and the
  // callback's parameter shadows `bubbleStyle` so the bold flag is lost.
  const lineWidths = lines.map(
    line => measureText(
      measureContext, lines, fontSize, !!line.fb, fontFamily || unicode,
    ).width,
  );

  const boxHeight = textHeight + 2 * bubbleYMargin;
  const boxWidth = 2 * bubbleXMargin + Math.max(...lineWidths) + glyphGutter;

  const left = (isWest ? -(x + boxWidth) : x) + HALF_PIXEL;
  const right = left + boxWidth;
  const top = HALF_PIXEL + (isSouth ? -nearEdgeOffset : nearEdgeOffset - boxHeight);
  const bottom = top + boxHeight;

  let glyphDescriptor;
  if (bubbleStyle.g) {
    // See `emitBubble`'s note: a bubble's glyph must not carry its own scale, and the property is
    // removed from the caller's object rather than overridden.
    delete bubbleStyle.g.e;
    const { border, fill } = glyphStyle(bubbleStyle.g);
    const { content } = glyphContent(bubbleStyle.g, measureContext, false, fontFamilies);
    glyphDescriptor = makeCircleDescriptor(
      id,
      left - HALF_PIXEL + (bubbleXMargin + glyphGutter) / 2,
      (top + bottom) / 2,
      glyphRadius(bubbleStyle.g),
      border, fill, content,
    );
  }

  const textLeft = left + bubbleXMargin + glyphGutter - HALF_PIXEL;
  let lineCentreY = top - HALF_PIXEL + bubbleYMargin + linePitch / 2;
  const textContent = [];
  for (let index = 0; index < lines.length; index++) {
    const content = {
      text: lines[index],
      fontFamily,
      size: fontSize,
      colour: fontColour,
      bold: !!bubbleStyle.fb,
      width: lineWidths[index],
    };
    // Every line's rectangle runs to the box's own right edge and bottom, not to the line's own
    // extent: the rectangle is the *clip and backing* region for the text, and letting it reach the
    // box keeps a descender or an overhanging glyph from being cut off.
    textContent.push(
      makeRectangleDescriptor(
        id, textLeft, lineCentreY - fontSize / 2, right, bottom, content, undefined, undefined,
      ),
    );
    lineCentreY += linePitch;
  }

  let tailX = left + bubbleTriangleXOffset;
  let coverDx = Math.max(bubbleBorderWidth / 2, 1);
  if (isWest) {
    // The tail leaves the box's right edge instead of its left, so every horizontal displacement
    // reverses.
    tailX = right - bubbleTriangleXOffset;
    tailWidth = -tailWidth;
    coverDx = -coverDx;
  }

  let tailBaseY = bottom - halfBorder;
  let coverDy = -bubbleTriangleOutlineYOffset;
  if (isSouth) {
    tailBaseY = top + halfBorder;
    tailHeight = -tailHeight;
    coverDy = -coverDy;
  }

  const triangle = {
    x1: tailX, y1: tailBaseY,
    x2: tailX + tailWidth, y2: tailBaseY,
    x3: tailX, y3: tailBaseY + tailHeight,
  };

  return {
    ...makeRectangleDescriptor(
      id, left, top, right, bottom, undefined,
      { colour: borderColour, width: bubbleBorderWidth }, fillColour,
      [bubbleBorderRadius, bubbleBorderRadius, bubbleBorderRadius, bubbleBorderRadius],
    ),
    glyphContent: glyphDescriptor,
    textContent,
    triangle,
    outline: { dx: coverDx, dy: coverDy },
  };
}
