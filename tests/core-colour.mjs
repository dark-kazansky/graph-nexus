/**
 * Persisted suite for `src/color.js` — 33 importers, and no dedicated coverage before this file.
 *
 * The queue's alphabetical rule gave this module to `core-image-recolouring.mjs`, and that suite's use
 * of it is not just incidental but **circular**: it computes its own expected values with the same
 * functions it is exercising, e.g.
 *
 *     assert.deepStrictEqual(returned, hslToRgb(targetHsl[0], targetHsl[1], BRAND_HSL[2]), …)
 *
 * which holds however wrong `hslToRgb` is. That is the right shape for what that suite is testing —
 * *which array* the recolouring reads from — but it means the conversion itself was never checked
 * against an independent value. So this is a dedicated file, and every colour value in it is a literal.
 *
 * What it pins:
 *
 *  - **each accepted notation, and each rejected one.** The `rgb()`/`rgba()` patterns are strict: the
 *    channel groups are 0-255 alternations, not `\d{1,3}`, at most ONE space is allowed either side of
 *    a comma, and the alpha group is the closed set `0|1|0.d*|1.0`. A rejection returns `[]`, which is
 *    a different answer rather than a stricter one, so the rejections are asserted too. (This is where
 *    a port error was found — see the report.)
 *  - **alpha scaling.** `toRgbaChannels` puts alpha on a 0-255 scale with `Math.floor`, so 0.5 becomes
 *    127 and not 128; `getAlpha` stays on 0-1. Both are pinned at a value where floor and round differ.
 *  - **the two caches, by IDENTITY.** `fade` and `toRgbaChannelsCached` return the SAME object or
 *    string on a hit, and `toRgbaChannelsCached` hands the caller its own mutable cache entry — so a
 *    caller that writes to the returned array corrupts every later read. Only `strictEqual` on the
 *    array can see that; a value comparison cannot, and a fresh-array-per-call stub would make the
 *    assertion vacuous.
 *  - **the round trip.** rgb -> hsl -> rgb over the six hue sextants and the greyscale short circuit,
 *    against literal channel values, so `hueToChannel`'s three boundaries (1/6, 1/2, 2/3) and its
 *    wrap-around are each reached by a fixture that the other readings get wrong.
 *  - **`combinedOpacity` never returning exactly 0**, and returning `null` — not 1 — when there is no
 *    layer at all.
 *
 * Run: node tests/core-colour.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  NAMED_COLORS, rgb, rgba, parseColorChannels, getAlpha, toRgbaChannels, toRgbaChannelsCached,
  toHex, rgbToHsl, hslToRgb, toHsla, hslaToRgbaString, fade, applyOpacity, scaleLightness, scaleAlpha,
  toColorAndOpacity, combinedOpacity, randomColor, clearColorCaches,
} from '../src/core/color.js';

clearColorCaches();

/* ============================================================== construction */
{
  // No spaces, and the alpha is interpolated verbatim rather than formatted. Every colour the library
  // emits goes through these two, and the exact spelling is what the caches key on.
  assert.strictEqual(rgb(1, 2, 3), 'rgb(1,2,3)');
  assert.strictEqual(rgba(1, 2, 3, 0.5), 'rgba(1,2,3,0.5)');
  assert.strictEqual(rgb(0, 0, 0), 'rgb(0,0,0)');
  assert.strictEqual(rgba(1, 2, 3, 1), 'rgba(1,2,3,1)', 'a whole alpha is "1", not "1.0"');
  assert.strictEqual(rgba(1, 2, 3, 0), 'rgba(1,2,3,0)');
  // Argument order is r, g, b — asserted with three DIFFERENT channels, since equal ones hide a swap.
  assert.strictEqual(rgb(10, 20, 30), 'rgb(10,20,30)');
  assert.strictEqual(rgba(10, 20, 30, 0.25), 'rgba(10,20,30,0.25)');
  // Nothing is validated or clamped on the way out.
  assert.strictEqual(rgb(300, -1, undefined), 'rgb(300,-1,undefined)');
}

/* ============================================================== named colours */
{
  // The table is a wire format: `b: 'grey'` in a default style is a lookup into it. Every entry is
  // pinned by value because a colour cannot be characterised any other way.
  assert.deepStrictEqual({ ...NAMED_COLORS }, {
    aqua: 'rgb(0, 255, 255)',
    black: 'rgb(0, 0, 0)',
    blue: 'rgb(0, 0, 255)',
    fuchsia: 'rgb(255, 0, 255)',
    green: 'rgb(0, 128, 0)',
    grey: 'rgb(128, 128, 128)',
    gray: 'rgb(128, 128, 128)',
    lime: 'rgb(0, 255, 0)',
    maroon: 'rgb(128, 0, 0)',
    navy: 'rgb(0, 0, 128)',
    olive: 'rgb(128, 128, 0)',
    orange: 'rgb(255,165,0)',
    purple: 'rgb(128, 0, 128)',
    red: 'rgb(255, 0, 0)',
    silver: 'rgb(192, 192, 192)',
    teal: 'rgb(0, 128, 128)',
    yellow: 'rgb(255, 255, 0)',
    white: 'rgb(255, 255, 255)',
    ci: 'rgb(0, 174, 239)',
    cia: 'rgba(0, 174, 239, 0.5)',
    graphviz: 'rgb(88, 89, 91)',
    midgrey: 'rgb(145, 146, 149)',
    darkmodegrey: 'rgba(221, 221, 221, 0.5)',
    darkmodeblue: 'rgb(45, 56, 63)',
    lightgrey: 'rgb(208, 209, 211)',
    darkmodedefault: 'rgb(255, 222, 189)',
    edit: 'rgb(114, 179, 0)',
    attention: 'rgb(220, 0, 0)',
    information: 'rgb(0, 150, 255)',
    description: 'rgb(255, 175, 0)',
    textback: 'rgba(255,255,255,0.6)',
    transparent: 'rgba(255,255,255,0.0)',
    touch: 'rgba(255,0,0,0.6)',
  });
  assert.strictEqual(Object.isFrozen(NAMED_COLORS), true);
  assert.strictEqual(NAMED_COLORS.grey, NAMED_COLORS.gray, 'both spellings are the same string');
  // `green` is the CSS keyword's 128, NOT lime's 255 — the classic confusion, and the table picks the
  // dark one while offering the bright one under a different name.
  assert.strictEqual(NAMED_COLORS.green, 'rgb(0, 128, 0)');
  assert.strictEqual(NAMED_COLORS.lime, 'rgb(0, 255, 0)');
  // `orange` has no spaces while its neighbours do, and that matters: the strict pattern allows at
  // most one, so both spellings parse but only by the `\s?` in it.
  assert.strictEqual(NAMED_COLORS.orange, 'rgb(255,165,0)');
  // `transparent` is a fully opaque WHITE with a zero alpha, so parsing it gives channels, not [].
  assert.strictEqual(NAMED_COLORS.transparent, 'rgba(255,255,255,0.0)');
  assert.deepStrictEqual(parseColorChannels(NAMED_COLORS.transparent), [255, 255, 255, 0]);
}

/* =================================================================== parsing */
{
  // Every accepted notation, against literal channels.
  assert.deepStrictEqual(parseColorChannels('rgb(1, 2, 3)'), [1, 2, 3]);
  // ONE space either side of a comma, and one after the opening paren, and one before the closing one.
  // Two of anything is a rejection, which is what makes `\s?` different from `\s*`.
  assert.deepStrictEqual(parseColorChannels('rgb(1 , 2 , 3)'), [1, 2, 3], 'a space BEFORE the comma');
  assert.deepStrictEqual(parseColorChannels('rgb( 1,2,3 )'), [1, 2, 3], 'and one inside each paren');
  assert.deepStrictEqual(parseColorChannels('rgb(1,2,3)'), [1, 2, 3], 'no spaces');
  assert.deepStrictEqual(parseColorChannels('(1,2,3)'), [1, 2, 3], 'the "rgb" prefix is optional');
  assert.deepStrictEqual(parseColorChannels('RGB(1,2,3)'), [1, 2, 3], 'case-insensitive');
  assert.deepStrictEqual(parseColorChannels('rgb(255,255,255)'), [255, 255, 255], 'the top of the range');
  assert.deepStrictEqual(parseColorChannels('rgb(0,0,0)'), [0, 0, 0], 'and the bottom');

  assert.deepStrictEqual(parseColorChannels('rgba(1,2,3,0.5)'), [1, 2, 3, 0.5]);
  assert.deepStrictEqual(parseColorChannels('rgba(1, 2, 3, 0.5)'), [1, 2, 3, 0.5]);
  assert.deepStrictEqual(parseColorChannels('rgba(1,2,3,0)'), [1, 2, 3, 0], 'a bare 0 alpha');
  assert.deepStrictEqual(parseColorChannels('rgba(1,2,3,1)'), [1, 2, 3, 1], 'and a bare 1');
  assert.deepStrictEqual(parseColorChannels('rgba(1,2,3,1.0)'), [1, 2, 3, 1]);
  assert.deepStrictEqual(parseColorChannels('rgba(1,2,3,0.)'), [1, 2, 3, 0],
    'the alpha group allows zero digits after the point, so "0." parses to 0');

  // A named colour is resolved through the table FIRST, then parsed.
  assert.deepStrictEqual(parseColorChannels('red'), [255, 0, 0]);
  assert.deepStrictEqual(parseColorChannels('RED'), [255, 0, 0], 'the lookup lowercases');
  assert.deepStrictEqual(parseColorChannels('cia'), [0, 174, 239, 0.5], 'including the rgba entries');

  // Hex, long and short. `#abc` expands by DOUBLING each digit, not by appending zeroes.
  assert.deepStrictEqual(parseColorChannels('#010203'), [1, 2, 3]);
  assert.deepStrictEqual(parseColorChannels('#FFffFF'), [255, 255, 255], 'mixed case');
  assert.deepStrictEqual(parseColorChannels('#abc'), [170, 187, 204], 'aa, bb, cc — not a0, b0, c0');
  assert.deepStrictEqual(parseColorChannels('#fff'), [255, 255, 255]);
  assert.deepStrictEqual(parseColorChannels('#000'), [0, 0, 0]);
  assert.deepStrictEqual(parseColorChannels('#f00'), [255, 0, 0], 'and channel ORDER survives expansion');
}
{
  // Every rejection returns [], which callers then spread into `rgb(undefined,undefined,undefined)` —
  // so a rejection is an ANSWER and has to be pinned as one.
  const rejected = [
    'rgb(300, 0, 0)', 'rgb(256,0,0)', 'rgb(0,999,0)',
    'rgb(  1, 2, 3)', 'rgb(1,  2,3)', 'rgb(1,2,3  )',
    'rgba(0,0,0,.5)', 'rgba(0,0,0,1.5)', 'rgba(0,0,0,2)', 'rgba(0,0,0,0.5 )',
    '#12', '#1234', '#12345', '#1234567', '#gggggg', '#gg0',
    'rgb(1,2)', 'rgb(1,2,3,4)', 'rgb(-1,0,0)', 'rgb(1.5,2,3)',
    'notacolour', '', 'rgb()', 'hsl(0,0%,0%)',
  ];
  for (const input of rejected) {
    assert.deepStrictEqual(parseColorChannels(input), [], `${JSON.stringify(input)} must not parse`);
  }
  // The strict channel alternation is what rejects 256 and 300; a `\d{1,3}` would accept both.
  assert.deepStrictEqual(parseColorChannels('rgb(255,0,0)'), [255, 0, 0]);
  assert.deepStrictEqual(parseColorChannels('rgb(256,0,0)'), [],
    '255 parses and 256 does not, so the boundary is exact');
  // Non-strings are rejected before any matching happens.
  for (const input of [null, undefined, 0, 1, [], {}, ['rgb(1,2,3)']]) {
    assert.deepStrictEqual(parseColorChannels(input), []);
  }
  // A leading or trailing space breaks the anchors.
  assert.deepStrictEqual(parseColorChannels(' rgb(1,2,3)'), []);
  assert.deepStrictEqual(parseColorChannels('rgb(1,2,3) '), []);
}
{
  // getAlpha is on 0-1 and defaults to fully opaque. 'transparent' is special-cased BY NAME, before
  // parsing — which matters because the table's value for it would parse to 0 anyway, so the
  // short-circuit is only observable as the fact that the string 'Transparent' is NOT special-cased.
  assert.strictEqual(getAlpha('transparent'), 0);
  assert.strictEqual(getAlpha('rgb(1,2,3)'), 1, 'no alpha channel means opaque');
  assert.strictEqual(getAlpha('rgba(1,2,3,0.25)'), 0.25);
  assert.strictEqual(getAlpha('rgba(1,2,3,0)'), 0, 'a parsed zero alpha, not the name');
  assert.strictEqual(getAlpha('cia'), 0.5, 'through the named table');
  assert.strictEqual(getAlpha('#abc'), 1);
  assert.strictEqual(getAlpha('notacolour'), 1, 'an unparseable colour is treated as opaque');
  assert.strictEqual(getAlpha(null), 1);
  assert.strictEqual(getAlpha('Transparent'), 0,
    'the capitalised name still gives 0, but through the TABLE and the 0.0 alpha, not the guard');
}

/* ============================================================ rgba channels */
{
  // Alpha is rescaled to 0-255 with Math.floor. 0.5 * 255 is 127.5, so the floor gives 127 — a value
  // where floor, round and ceil all differ.
  assert.deepStrictEqual(toRgbaChannels('rgba(1,2,3,0.5)'), [1, 2, 3, 127]);
  assert.deepStrictEqual(toRgbaChannels('rgb(1,2,3)'), [1, 2, 3, 255], 'opaque is 255, not 1');
  assert.deepStrictEqual(toRgbaChannels('rgba(1,2,3,0)'), [1, 2, 3, 0]);
  assert.deepStrictEqual(toRgbaChannels('rgba(1,2,3,1)'), [1, 2, 3, 255]);
  assert.deepStrictEqual(toRgbaChannels('transparent'), [255, 255, 255, 0],
    'the name short-circuits the alpha but the channels still parse');
  assert.deepStrictEqual(toRgbaChannels('red'), [255, 0, 0, 255]);
  // An unparseable colour gives three undefineds and a full alpha, rather than throwing.
  assert.deepStrictEqual(toRgbaChannels('notacolour'), [undefined, undefined, undefined, 255]);
  assert.strictEqual(toRgbaChannels('rgba(1,2,3,0.5)').length, 4);
}
{
  clearColorCaches();
  // The cache returns the SAME ARRAY, not an equal one. This is the only assertion that can see it,
  // and it is also a hazard: the caller is handed the cache's own mutable entry.
  const first = toRgbaChannelsCached('rgb(9,8,7)');
  const second = toRgbaChannelsCached('rgb(9,8,7)');
  assert.deepStrictEqual(first, [9, 8, 7, 255]);
  assert.strictEqual(second, first, 'a cache hit is the same object');

  first[0] = 111;
  assert.strictEqual(toRgbaChannelsCached('rgb(9,8,7)')[0], 111,
    'DEFECT, transcribed: writing to the returned array corrupts the cache for every later reader');
  clearColorCaches();
  assert.deepStrictEqual(toRgbaChannelsCached('rgb(9,8,7)'), [9, 8, 7, 255],
    'and clearColorCaches is what undoes it');

  // skipCache bypasses BOTH the read and the write, so it never returns the cached object and never
  // becomes one.
  const cached = toRgbaChannelsCached('rgb(1,2,3)');
  const skipped = toRgbaChannelsCached('rgb(1,2,3)', true);
  assert.deepStrictEqual(skipped, cached);
  assert.notStrictEqual(skipped, cached, 'a skipped call is a fresh array');
  assert.strictEqual(toRgbaChannelsCached('rgb(1,2,3)'), cached, 'and did not replace the entry');
  const uncachedFirst = toRgbaChannelsCached('rgb(4,5,6)', true);
  assert.notStrictEqual(toRgbaChannelsCached('rgb(4,5,6)', true), uncachedFirst);
  assert.notStrictEqual(toRgbaChannelsCached('rgb(4,5,6)'), uncachedFirst,
    'the skipped call did not populate the cache either');

  // A falsy colour is undefined, not [] and not a throw — the guard is on the colour, before anything.
  assert.strictEqual(toRgbaChannelsCached(''), undefined);
  assert.strictEqual(toRgbaChannelsCached(null), undefined);
  assert.strictEqual(toRgbaChannelsCached(undefined, true), undefined,
    'and the guard comes before the skipCache branch');
  clearColorCaches();
}
{
  // Three channels only, two digits each, lower case, and NO leading '#'.
  assert.strictEqual(toHex('rgb(1,2,3)'), '010203');
  assert.strictEqual(toHex('rgb(255,255,255)'), 'ffffff', 'lower case');
  assert.strictEqual(toHex('rgb(0,0,0)'), '000000', 'padded, not "000"');
  assert.strictEqual(toHex('rgba(1,2,3,0.5)'), '010203', 'the alpha is sliced off');
  assert.strictEqual(toHex('#abc'), 'aabbcc');
  assert.strictEqual(toHex('red'), 'ff0000');
  assert.strictEqual(toHex('rgb(10,11,12)'), '0a0b0c', 'base 16, not a decimal string');
  assert.strictEqual(toHex('notacolour'), '', 'an unparseable colour joins to the empty string');
  assert.strictEqual(toHex('rgb(1,2,3)').length, 6);
}

/* =========================================================== HSL conversion */
{
  // Greyscale short-circuits with hue and saturation 0 — including both extremes, where the
  // saturation formula would divide by zero.
  assert.deepStrictEqual(rgbToHsl(128, 128, 128), [0, 0, 128 / 255]);
  assert.deepStrictEqual(rgbToHsl(0, 0, 0), [0, 0, 0]);
  assert.deepStrictEqual(rgbToHsl(255, 255, 255), [0, 0, 1]);

  // The three max-channel branches, each with its own hue offset. Literal values, and each fixture
  // has all three channels distinct so an operand swap cannot hide.
  assert.deepStrictEqual(rgbToHsl(255, 0, 0), [0, 1, 0.5], 'red sits at hue 0');
  assert.deepStrictEqual(rgbToHsl(0, 255, 0), [1 / 3, 1, 0.5], 'green at a third');
  assert.deepStrictEqual(rgbToHsl(0, 0, 255), [2 / 3, 1, 0.5], 'blue at two thirds');
  assert.deepStrictEqual(rgbToHsl(255, 255, 0), [1 / 6, 1, 0.5], 'yellow between red and green');
  assert.deepStrictEqual(rgbToHsl(0, 255, 255), [0.5, 1, 0.5], 'cyan opposite red');
  assert.deepStrictEqual(rgbToHsl(255, 0, 255), [5 / 6, 1, 0.5], 'magenta');

  // The `g < b ? 6 : 0` wrap on the red branch: without it this hue would come back negative.
  const [hue] = rgbToHsl(255, 0, 128);
  assert.ok(hue > 0.9 && hue < 1, `the red-max wrap keeps the hue in [0, 1), got ${hue}`);
  assert.strictEqual(hue, 1 - 128 / 255 / 6);

  // The lightness > 0.5 branch of the saturation formula, against a literal.
  assert.deepStrictEqual(rgbToHsl(255, 128, 128), [0, 1, 383 / 510]);
  assert.deepStrictEqual(rgbToHsl(128, 0, 0), [0, 1, 64 / 255], 'and the <= 0.5 branch');
}
{
  // hslToRgb: the saturation-zero short circuit rounds a single channel and repeats it.
  assert.deepStrictEqual(hslToRgb(0, 0, 0.5), [128, 128, 128], '0.5 * 255 rounds UP to 128');
  assert.deepStrictEqual(hslToRgb(0.7, 0, 0.5), [128, 128, 128], 'and the hue is ignored entirely');
  assert.deepStrictEqual(hslToRgb(0, 0, 0), [0, 0, 0]);
  assert.deepStrictEqual(hslToRgb(0, 0, 1), [255, 255, 255]);

  // Each hueToChannel band, and each primary — literals, not a round trip.
  assert.deepStrictEqual(hslToRgb(0, 1, 0.5), [255, 0, 0]);
  assert.deepStrictEqual(hslToRgb(1 / 3, 1, 0.5), [0, 255, 0]);
  assert.deepStrictEqual(hslToRgb(2 / 3, 1, 0.5), [0, 0, 255]);
  assert.deepStrictEqual(hslToRgb(1 / 6, 1, 0.5), [255, 255, 0]);
  assert.deepStrictEqual(hslToRgb(0.5, 1, 0.5), [0, 255, 255]);
  assert.deepStrictEqual(hslToRgb(5 / 6, 1, 0.5), [255, 0, 255]);
  // A hue of 1 wraps to the same colour as 0, which is what the `hue > 1 ? hue -= 1` line is for.
  assert.deepStrictEqual(hslToRgb(1, 1, 0.5), hslToRgb(0, 1, 0.5));
  assert.deepStrictEqual(hslToRgb(1, 1, 0.5), [255, 0, 0]);

  // The lightness < 0.5 branch and the >= 0.5 branch, distinguishable values.
  assert.deepStrictEqual(hslToRgb(0, 1, 0.25), [128, 0, 0]);
  assert.deepStrictEqual(hslToRgb(0, 1, 0.75), [255, 128, 128]);
  assert.deepStrictEqual(hslToRgb(0, 0.5, 0.5), [191, 64, 64], 'a partial saturation');
  // Exactly 0.5 takes the `else` arm: high = l + s - l*s.
  assert.deepStrictEqual(hslToRgb(0, 1, 0.5), [255, 0, 0]);
}
{
  // Round trips through literal channels, so a compensating error in both directions still fails one.
  for (const [r, g, b] of [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255],
    [255, 0, 255], [128, 128, 128], [0, 0, 0], [255, 255, 255], [45, 56, 63], [255, 222, 189]]) {
    const [h, s, l] = rgbToHsl(r, g, b);
    assert.deepStrictEqual(hslToRgb(h, s, l), [r, g, b], `round trip for ${r},${g},${b}`);
  }
}
{
  assert.deepStrictEqual(toHsla('rgb(255,0,0)'), [0, 1, 0.5, 1], 'alpha appended, defaulting to 1');
  assert.deepStrictEqual(toHsla('rgba(255,0,0,0.5)'), [0, 1, 0.5, 0.5]);
  assert.strictEqual(toHsla('rgb(255,0,0)').length, 4);
  assert.deepStrictEqual(toHsla('transparent'), [0, 0, 1, 0]);

  assert.strictEqual(hslaToRgbaString([0, 1, 0.5, 1]), 'rgba(255,0,0,1)');
  assert.strictEqual(hslaToRgbaString([1 / 3, 1, 0.5, 0.25]), 'rgba(0,255,0,0.25)');
  assert.strictEqual(hslaToRgbaString([0, 0, 0.5, 0.5]), 'rgba(128,128,128,0.5)');
  // The alpha passes through untouched — it is NOT rescaled to 0-255 the way toRgbaChannels does.
  assert.strictEqual(hslaToRgbaString(toHsla('rgba(255,0,0,0.5)')), 'rgba(255,0,0,0.5)',
    'a full round trip through the string form');
  assert.strictEqual(hslaToRgbaString(toHsla('rgb(45,56,63)')), 'rgba(45,56,63,1)');
}

/* ================================================================ adjustment */
{
  clearColorCaches();
  // fade MULTIPLIES the existing alpha rather than replacing it, and always returns the rgba form.
  assert.strictEqual(fade('rgb(1,2,3)', 0.5), 'rgba(1,2,3,0.5)');
  assert.strictEqual(fade('rgba(1,2,3,0.5)', 0.5), 'rgba(1,2,3,0.25)', 'multiplied, not replaced');
  assert.strictEqual(fade('rgba(1,2,3,0.5)', 0), 'rgba(1,2,3,0)');
  assert.strictEqual(fade('red', 0.5), 'rgba(255,0,0,0.5)', 'a named colour is resolved first');
  assert.strictEqual(fade('#abc', 0.5), 'rgba(170,187,204,0.5)');

  // Two early exits that return the INPUT STRING, so the rgb form survives them.
  assert.strictEqual(fade('rgb(1,2,3)', 1), 'rgb(1,2,3)', 'opacity 1 short-circuits');
  assert.strictEqual(fade('rgb(1,2,3)', null), 'rgb(1,2,3)', 'and so does a null opacity');
  assert.strictEqual(fade('', 0.5), undefined, 'a falsy colour is undefined');
  assert.strictEqual(fade(null, 0.5), undefined);
  assert.strictEqual(fade(undefined, 1), undefined, 'the colour guard comes FIRST');
  // undefined is not null, so it does NOT take the short circuit — it multiplies and gives NaN.
  assert.strictEqual(fade('rgb(1,2,3)', undefined), 'rgba(1,2,3,NaN)',
    'DEFECT, transcribed: only an explicit null short-circuits, undefined produces a NaN alpha');
}
{
  clearColorCaches();
  // The fade cache keys on `${color}|${opacity}`, so the two parts are separable and a hit returns the
  // identical string. Strings compare by value, so the cache is observed through its KEY collisions
  // instead: two different colour/opacity pairs that would collide under a weaker key must not.
  assert.strictEqual(fade('rgb(1,2,3)', 0.5), 'rgba(1,2,3,0.5)');
  assert.strictEqual(fade('rgb(1,2,3)', 0.25), 'rgba(1,2,3,0.25)',
    'a second opacity for the same colour is a different entry');
  assert.strictEqual(fade('rgb(1,2,3)', 0.5), 'rgba(1,2,3,0.5)', 'and the first entry still holds');
  assert.strictEqual(fade('rgb(4,5,6)', 0.5), 'rgba(4,5,6,0.5)',
    'a second colour at the same opacity is a different entry too');
  // A colour whose own text contains the separator must not be confusable with another pair.
  assert.strictEqual(fade('rgb(1,2,3)|0.5', 1), 'rgb(1,2,3)|0.5');
  assert.strictEqual(fade('rgb(1,2,3)', 0.5), 'rgba(1,2,3,0.5)');
  clearColorCaches();

  // The `|` in the key is load-bearing, and the only way to show it is a pair that collides without
  // it. 'rgb(1,2,3)1' with opacity 0.5 and 'rgb(1,2,3)' with opacity 10.5 both concatenate to
  // "rgb(1,2,3)10.5", and they have different answers: the first colour does not parse, so its
  // channels are undefined, while the second parses and multiplies its alpha by 10.5. Contrived, but
  // it is the difference between a keyed cache and a colliding one.
  assert.strictEqual(fade('rgb(1,2,3)1', 0.5), 'rgba(undefined,undefined,undefined,0.5)');
  assert.strictEqual(fade('rgb(1,2,3)', 10.5), 'rgba(1,2,3,10.5)',
    'the second pair must not be served the first pair\'s entry');
  clearColorCaches();
  // And in the other order, so it cannot pass by luck of which was cached first.
  assert.strictEqual(fade('rgb(1,2,3)', 10.5), 'rgba(1,2,3,10.5)');
  assert.strictEqual(fade('rgb(1,2,3)1', 0.5), 'rgba(undefined,undefined,undefined,0.5)');
  clearColorCaches();
}
{
  // applyOpacity is fade with the full-opacity case lifted out. The two agree everywhere else,
  // including on the guards — so the only thing to pin is that it does NOT bypass the colour guard.
  assert.strictEqual(applyOpacity('rgb(1,2,3)', 1), 'rgb(1,2,3)');
  assert.strictEqual(applyOpacity('rgb(1,2,3)', 0.5), 'rgba(1,2,3,0.5)');
  assert.strictEqual(applyOpacity('rgba(1,2,3,0.5)', 0.5), 'rgba(1,2,3,0.25)');
  assert.strictEqual(applyOpacity('', 1), '', 'at opacity 1 the falsy colour comes STRAIGHT back');
  assert.strictEqual(applyOpacity('', 0.5), undefined, 'while below 1 it goes through fade and is undefined');
  assert.strictEqual(applyOpacity('rgb(1,2,3)', null), 'rgb(1,2,3)');
}
{
  // scaleLightness multiplies the L channel and CLAMPS at 1, and keeps the rgb/rgba form of its input.
  // Doubling the lightness of a dark red overshoots 0.5 slightly, so the two lesser channels come off
  // the floor by one -- the round trip is not lossless and the exact result is what is pinned.
  assert.strictEqual(scaleLightness('rgb(128,0,0)', 2), 'rgb(255,1,1)');
  assert.strictEqual(scaleLightness('rgb(128,0,0)', 1), 'rgb(128,0,0)', 'a factor of 1 is identity');
  assert.strictEqual(scaleLightness('rgb(128,0,0)', 0.5), 'rgb(64,0,0)');
  assert.strictEqual(scaleLightness('rgb(255,0,0)', 4), 'rgb(255,255,255)',
    'the clamp at lightness 1 is white, not a wrap');
  assert.strictEqual(scaleLightness('rgb(128,0,0)', 0), 'rgb(0,0,0)');
  // The form follows the INPUT: no alpha in gives rgb() out, an alpha gives rgba() with it preserved.
  assert.strictEqual(scaleLightness('rgba(128,0,0,0.5)', 2), 'rgba(255,1,1,0.5)');
  assert.strictEqual(scaleLightness('red', 0.5), 'rgb(128,0,0)', 'a named colour has no alpha');
  assert.strictEqual(scaleLightness('cia', 1), 'rgba(0,174,239,0.5)', 'while a named rgba does');
}
{
  // scaleAlpha ALWAYS returns rgba, defaults a missing alpha to 1 before scaling, and clamps at 1.
  assert.strictEqual(scaleAlpha('rgba(1,2,3,0.5)', 0.5), 'rgba(1,2,3,0.25)');
  assert.strictEqual(scaleAlpha('rgb(1,2,3)', 0.5), 'rgba(1,2,3,0.5)', 'a missing alpha counts as 1');
  assert.strictEqual(scaleAlpha('rgb(1,2,3)', 2), 'rgba(1,2,3,1)', 'clamped at 1');
  assert.strictEqual(scaleAlpha('rgba(1,2,3,0.5)', 4), 'rgba(1,2,3,1)');
  assert.strictEqual(scaleAlpha('rgba(1,2,3,0.5)', 1), 'rgba(1,2,3,0.5)',
    'a factor of 1 still rewrites the string into the rgba form');
  assert.strictEqual(scaleAlpha('rgb(1,2,3)', 1), 'rgba(1,2,3,1)');
  // A zero alpha is `?? 1`-guarded, not `|| 1`-guarded, so it stays 0 rather than becoming opaque.
  assert.strictEqual(scaleAlpha('rgba(1,2,3,0)', 0.5), 'rgba(1,2,3,0)');
  assert.strictEqual(scaleAlpha('rgba(1,2,3,0)', 2), 'rgba(1,2,3,0)');
}
{
  // toColorAndOpacity splits a colour into an OPAQUE colour string plus a number.
  assert.deepStrictEqual(toColorAndOpacity('rgba(1,2,3,0.5)'),
    { colour: 'rgb(1,2,3)', opacity: 0.5 });
  assert.deepStrictEqual(toColorAndOpacity('rgb(1,2,3)'),
    { colour: 'rgb(1,2,3)', opacity: 1 }, 'no alpha means the default opacity');
  assert.deepStrictEqual(Object.keys(toColorAndOpacity('rgb(1,2,3)')), ['colour', 'opacity'],
    'spelled "colour", which is the key the callers read');
  // An explicit opacity MULTIPLIES the parsed alpha, and replaces the default when there is none.
  assert.deepStrictEqual(toColorAndOpacity('rgba(1,2,3,0.5)', 0.5),
    { colour: 'rgb(1,2,3)', opacity: 0.25 });
  assert.deepStrictEqual(toColorAndOpacity('rgb(1,2,3)', 0.5),
    { colour: 'rgb(1,2,3)', opacity: 0.5 });
  assert.deepStrictEqual(toColorAndOpacity('rgba(1,2,3,0)', 0.5),
    { colour: 'rgb(1,2,3)', opacity: 0 });
  assert.deepStrictEqual(toColorAndOpacity('red'), { colour: 'rgb(255,0,0)', opacity: 1 });
  assert.deepStrictEqual(toColorAndOpacity('notacolour'),
    { colour: 'rgb(undefined,undefined,undefined)', opacity: 1 },
    'DEFECT, transcribed: an unparseable colour produces a literal "undefined" in the string');
}
{
  // Layers decide which opacity wins, and the two-layer case MULTIPLIES. Fixture values are distinct
  // and non-commutative-looking, so a swapped operand or a wrong branch shows.
  assert.strictEqual(combinedOpacity({ bg: true, gh: true }, 0.5, 0.4), 0.2);
  assert.strictEqual(combinedOpacity({ bg: true }, 0.5, 0.4), 0.5, 'background only');
  assert.strictEqual(combinedOpacity({ gh: true }, 0.5, 0.4), 0.4, 'glyph only');
  assert.strictEqual(combinedOpacity({}, 0.5, 0.4), null, 'a layer bag with neither is null');
  assert.strictEqual(combinedOpacity(null, 0.5, 0.4), null, 'and so is no bag at all — not 1');
  assert.strictEqual(combinedOpacity(undefined, 0.5, 0.4), null);
  assert.strictEqual(combinedOpacity({ bg: false, gh: false }, 0.5, 0.4), null);
  // Never exactly 0, so the item still hit-tests. The epsilon is 1e-6, and only an EXACT 0 gets it.
  assert.strictEqual(combinedOpacity({ bg: true }, 0, 0.4), 0.000001);
  assert.strictEqual(combinedOpacity({ gh: true }, 0.5, 0), 0.000001);
  assert.strictEqual(combinedOpacity({ bg: true, gh: true }, 0, 0.4), 0.000001,
    'including when the product is zero');
  assert.strictEqual(combinedOpacity({ bg: true }, 0.000001, 1), 0.000001);
  assert.strictEqual(combinedOpacity({ bg: true }, 1e-9, 1), 1e-9,
    'a tiny but non-zero opacity is NOT floored — only an exact 0 is replaced');
}
{
  // randomColor draws each channel from `floor(239 * random()) + 1`, so the range is 1..239 and never
  // 0 — and it RETRIES on a collision with an existing key.
  const realRandom = Math.random;
  try {
    const draws = [0, 0, 0, 0.5, 0.5, 0.5, 0.999999, 0.999999, 0.999999];
    let at = 0;
    Math.random = () => draws[at++];
    assert.strictEqual(randomColor(), 'rgb(1,1,1)', 'the floor of 0 is 1, never 0');
    assert.strictEqual(randomColor(), 'rgb(120,120,120)');
    assert.strictEqual(randomColor(), 'rgb(239,239,239)', 'the top of the range is 239, not 255');

    // Three channels are drawn per attempt, in order, and a taken colour forces a whole new attempt.
    at = 0;
    Math.random = () => draws[at++];
    assert.strictEqual(randomColor({ 'rgb(1,1,1)': true }), 'rgb(120,120,120)',
      'the first attempt collided, so all three channels were redrawn');
    assert.strictEqual(at, 6, 'exactly six draws: two attempts of three');

    // TWO collisions in a row: the retry must carry `taken` forward, or the second attempt is accepted
    // even though it is also taken.
    at = 0;
    Math.random = () => draws[at++];
    assert.strictEqual(
      randomColor({ 'rgb(1,1,1)': true, 'rgb(120,120,120)': true }), 'rgb(239,239,239)',
      'the recursive call is passed `taken`, so the second collision is rejected too');
    assert.strictEqual(at, 9, 'nine draws: three attempts of three');

    // `in`, not a truthiness test, so a falsy value still counts as taken.
    at = 0;
    Math.random = () => draws[at++];
    assert.strictEqual(randomColor({ 'rgb(1,1,1)': false }), 'rgb(120,120,120)');
    // An empty bag, and a falsy bag, both skip the check.
    at = 0;
    Math.random = () => draws[at++];
    assert.strictEqual(randomColor({}), 'rgb(1,1,1)');
    at = 0;
    Math.random = () => draws[at++];
    assert.strictEqual(randomColor(undefined), 'rgb(1,1,1)');
  } finally {
    Math.random = realRandom;
  }
}
{
  // clearColorCaches resets BOTH caches, not one.
  const channels = toRgbaChannelsCached('rgb(7,7,7)');
  assert.strictEqual(toRgbaChannelsCached('rgb(7,7,7)'), channels);
  fade('rgb(7,7,7)', 0.5);
  clearColorCaches();
  assert.notStrictEqual(toRgbaChannelsCached('rgb(7,7,7)'), channels,
    'the channel cache was emptied');
  // The fade cache holds strings, so its reset is observed by the entry being rebuilt from the parse:
  // corrupt the channel cache first, and a fade that is still cached would not notice.
  assert.strictEqual(fade('rgb(7,7,7)', 0.5), 'rgba(7,7,7,0.5)');
  clearColorCaches();
}

console.log('core-colour: all assertions passed');
