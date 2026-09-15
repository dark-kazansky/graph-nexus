/**
 * Enums for the bidirectional text algorithm.
 *
 * Refactored from the minified bundle:
 *   Jn -> BidiClass          (plus aliases _n, qn, $n, to, eo, ...)
 *   Hn -> DirectionOverride
 *   yo -> JoiningType        (plus aliases bo, xo)
 */

/**
 * Unicode bidi character classes (UAX #9, table 4). Numeric values match the
 * bundle so the generated lookup tables stay valid.
 */
export const BidiClass = Object.freeze({
  L: 0, // Left-to-right
  R: 1, // Right-to-left
  EN: 2, // European number
  AN: 3, // Arabic number
  ON: 4, // Other neutral
  B: 5, // Paragraph separator
  S: 6, // Segment separator
  AL: 7, // Right-to-left Arabic
  WS: 8, // Whitespace
  CS: 9, // Common number separator
  ES: 10, // European number separator
  ET: 11, // European number terminator
  NSM: 12, // Non-spacing mark
  LRE: 13, // Left-to-right embedding
  RLE: 14, // Right-to-left embedding
  PDF: 15, // Pop directional format
  LRO: 16, // Left-to-right override
  RLO: 17, // Right-to-left override
  BN: 18, // Boundary neutral
});

/** Explicit directional override state pushed by LRO/RLO. */
export const DirectionOverride = Object.freeze({
  Neutral: 0,
  Ltr: 1,
  Rtl: 2,
});

/** Arabic joining classes. Values match the `t` field of the shaping table. */
export const JoiningType = Object.freeze({
  RightJoining: 1, // joins only to the preceding letter
  DualJoining: 2, // joins on both sides
  JoinCausing: 3, // tatweel, ZWJ
  NonJoining: 4,
  Transparent: 5, // marks, ignored when determining joining
});

/** The explicit formatting codes, which are stripped before resolution. */
export const EXPLICIT_FORMATTING_CLASSES = Object.freeze([
  BidiClass.BN,
  BidiClass.RLE,
  BidiClass.LRE,
  BidiClass.RLO,
  BidiClass.LRO,
  BidiClass.PDF,
]);

/** Classes that carry a strong or numeric direction. */
export const DIRECTIONAL_CLASSES = Object.freeze([
  BidiClass.R,
  BidiClass.AL,
  BidiClass.EN,
  BidiClass.AN,
  BidiClass.L,
]);

/** Classes treated as neutral by rules N1/N2. */
export const NEUTRAL_CLASSES = Object.freeze([
  BidiClass.B,
  BidiClass.S,
  BidiClass.WS,
  BidiClass.ON,
]);
