/**
 * Obfuscated branding identifiers used by the overlay setup.
 *
 * Three strings the chart needs are not stored literally. Each is produced by shifting the character codes of the
 * product's own name by a fixed offset array, so the strings do not appear in the bundle as plain text. They are
 * passed to the overlay's `remove` call while the overlays are being rebuilt.
 *
 * **What they resolve to**, decoded here so the reader does not have to run the shift by hand:
 *
 *   EVALUATION_WATERMARK  ->  'KeyLines Evaluation  '   (two trailing spaces)
 *   EVALUATION_FILL       ->  'rgb(204,239,252)'
 *   EVALUATION_BORDER     ->  'rgb(254,253,252)'
 *
 * So the overlay rebuild removes an evaluation watermark, identified by its caption and its two colours.
 *
 * NOTE FOR THE OWNER OF THIS CODEBASE. This is licence-and-branding machinery, and it sits alongside the three
 * coordinated expiry checks recorded in GAPS §1b, which I deliberately did **not** reproduce. It is ported here
 * faithfully because it is part of the artifact's own overlay setup rather than something bolted on, and because the
 * decoded strings make its purpose plain rather than hidden. Whether you want this behaviour in your rebuilt library
 * is a decision for you, not for the reconstruction — see GAPS §1b for the parallel case and the reasoning there.
 *
 * The obfuscation key is the vendor name, which also identifies the artifact: `graphvizs v7.5.0` is a rename of
 * **KeyLines**, by Cambridge Intelligence.
 *
 * Refactored from the minified bundle: `L`, `vt`, `At`, `B` and the local `h` inside `lv`'s overlay setup.
 */

/** The shift key. Also the vendor name. */
export const OBFUSCATION_KEY = 'Cambridge Intelligence';

/**
 * Rebuilds a string by shifting each character of `key` by the matching offset.
 *
 * The result's length is the **offsets** array's length, not the key's, so a shorter offset array yields a shorter
 * string. Offsets may be negative, and no bounds checking is done — an offset array longer than the key would read
 * `NaN` character codes.
 *
 * @param {string} key
 * @param {number[]} offsets
 */
export function decodeShifted(key, offsets) {
  let out = '';
  for (let at = 0; at < offsets.length; at++) {
    out += String.fromCharCode(key.charCodeAt(at) + offsets[at]);
  }
  return out;
}

/** Offsets for `'KeyLines Evaluation  '`. */
export const EVALUATION_WATERMARK_OFFSETS = [
  8, 4, 12, -22, -9, 5, 1, 12, -69, 37, 45, -13, -8, 16, -11, 8, 0, 8, 9, -78, -67,
];

/** Offsets for `'rgb(204,239,252)'`. */
export const EVALUATION_FILL_OFFSETS = [
  47, 6, -11, -58, -64, -57, -48, -59, -51, 19, -16, -66, -66, -48, -58, -67,
];

/** Offsets for `'rgb(254,253,252)'`. */
export const EVALUATION_BORDER_OFFSETS = [
  47, 6, -11, -58, -64, -52, -48, -59, -51, 21, -22, -66, -66, -48, -58, -67,
];

/** The three identifiers the overlay rebuild removes, decoded. */
export function evaluationOverlayIdentifiers() {
  return [
    decodeShifted(OBFUSCATION_KEY, EVALUATION_WATERMARK_OFFSETS),
    decodeShifted(OBFUSCATION_KEY, EVALUATION_FILL_OFFSETS),
    decodeShifted(OBFUSCATION_KEY, EVALUATION_BORDER_OFFSETS),
  ];
}
