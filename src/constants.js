/**
 * Enums and style constants.
 *
 * Refactored from the minified bundle:
 *   m -> LinkShape      y -> PrimitiveType
 *   b -> AreaType       x -> PathCommand
 *   Q -> STYLE (was an Object.freeze of the loose single-letter constants)
 */

export const LinkShape = Object.freeze({
  None: 0,
  Line: 1,
  Arc: 2,
  Bezier: 3,
});

export const PrimitiveType = Object.freeze({
  arc: 'arc',
  bezier: 'bezier',
  circle: 'circle',
  image: 'image',
  line: 'line',
  rectangle: 'rectangle',
  text: 'text',
  triangle: 'triangle',
});

export const AreaType = Object.freeze({
  smoothArea: 'smootharea',
});

export const PathCommand = Object.freeze({
  MoveTo: 0,
  LineTo: 1,
});

export const DEFAULT_OPEN_COMBO_STYLE = Object.freeze({
  b: 'grey', // border colour
  bw: 1, // border width
  c: 'rgba(240,240,240,0.8)', // fill colour
  bs: 'solid', // border style
  re: false, // rounded edges
  w: 0,
  h: 0,
  t: '',
  g: [],
  borderRadius: [0, 0, 0, 0],
});

export const STYLE = Object.freeze({
  defaultBorderStyle: 'solid',
  defaultBorderWidth: 4,

  baseRadius: 27,
  glyphBaseRadius: 9,
  glyphBorderWidth: 2,
  glyphFontSizes: [12, 9, 7, 7],
  glyphLabelOverLap: 4,

  bubbleBorderWidth: 2,
  bubbleBorderRadius: 8,
  bubbleXMargin: 14,
  bubbleYMargin: 7,
  bubbleGlyphDx: 17,
  bubbleTriangleXOffset: 10,
  bubbleTriangleHeight: 13,
  bubbleTriangleWidth: 10,
  bubbleTriangleOutlineYOffset: 3,

  defaultOpenComboStyle: DEFAULT_OPEN_COMBO_STYLE,
  openComboFixedPadding: 5,
  openComboFractionalPaddingFactor: 0.05,

  // 1 - cos(45deg): how far a rounded corner's control point sits from the edge.
  borderRadiusFactor: 1 - Math.SQRT1_2,

  wmargin: 4,
  defaultLabelMargin: Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 }),
  defaultLabelPadding: Object.freeze({ top: 2, right: 2, bottom: 0, left: 2 }),
  defaultLabelBorderWidth: 2,
  textPaddingFactor: 0.08,

  lineGap: 3,
  selfLinkOff: 34,
  epsilon: 1e-7,
});

/** Compass directions, clockwise from north. */
export const COMPASS_DIRECTIONS = Object.freeze(['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);

/** Separator used to append a sub-id to an item id. */
export const ID_SUFFIX_SEPARATOR = '\u2704';

/** Fallback frame duration (~60fps) when requestAnimationFrame is unavailable. */
export const FRAME_DURATION_MS = 1000 / 60;
