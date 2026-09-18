/**
 * Persisted suite for `src/constants.js` — 39 importers, and no dedicated coverage before this file.
 *
 * The queue's alphabetical rule handed this module to `core-auto-fit-font-size.mjs`, which touches
 * exactly one of its members (`STYLE.textPaddingFactor`, because a line's height is `size * 1.08`) and
 * has nothing to say about the rest. Thirteen other files import it the same way, for one or two
 * values each. A partially asserted constant table is the most reliable survivor nest there is, so
 * this is a dedicated file rather than 90 lines bolted onto a suite about a font-size search.
 *
 * The whole module is data, which makes the test shape obvious and the *scope* the only real decision:
 * a constant can only be pinned by asserting its value, so every exported number, string, array and
 * table is snapshotted whole. `deepStrictEqual` against a literal, not a walk that checks types — a
 * `Number.isFinite` loop over a style table is exactly the assertion that has cost this project
 * survivors before.
 *
 * Three structural facts are pinned alongside the values:
 *
 *  - **the key names are a wire format.** `DEFAULT_OPEN_COMBO_STYLE` uses the same two-letter keys as
 *    a user-supplied style object (`b`, `bw`, `c`, `bs`, `re`), so a renamed key is a silent
 *    disconnection rather than an error. Asserted by key list, in order.
 *  - **the freezing, and where it stops.** `STYLE` is frozen and so are the two label boxes, but
 *    `DEFAULT_OPEN_COMBO_STYLE.g` and `.borderRadius` are ordinary mutable arrays reachable through a
 *    frozen object, and `STYLE.defaultOpenComboStyle` is the SAME object rather than a copy. Every
 *    caller therefore shares one array. Pinned by identity, which is the only thing that can see it.
 *  - **`borderRadiusFactor` is computed, not written.** `1 - Math.SQRT1_2`, so the assertion is the
 *    exact double rather than a rounded 0.29.
 *
 * Recorded, not repaired — two enum member names diverge from the artifact, and neither is observable.
 * `artifact:201` declares `t.rect = "rectangle"` where this port writes `rectangle: 'rectangle'`, and
 * `artifact:207` declares `t.smootharea = "smootharea"` where this port writes
 * `smoothArea: 'smootharea'`. Nothing anywhere reads the keys of either enum — `suite-rendering.mjs`
 * reads `Object.values(PrimitiveType)` and every other access is a static member access that the port
 * renamed consistently — so the two spellings are interchangeable at every reachable site. Renaming
 * them back would mean editing every consumer in `src/` to no effect. The port also drops the
 * artifact's `__proto__: null` on the frozen `STYLE` (`artifact:214`), which is observable only as
 * `STYLE.hasOwnProperty` being a function rather than undefined, and nothing looks.
 *
 * Run: node tests/core-constants.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  LinkShape, PrimitiveType, AreaType, PathCommand,
  DEFAULT_OPEN_COMBO_STYLE, STYLE, COMPASS_DIRECTIONS, ID_SUFFIX_SEPARATOR, FRAME_DURATION_MS,
} from '../src/core/constants.js';

/* ===================================================================== enums */
{
  // LinkShape is ordinal and the ordinals are compared numerically by the link renderers, so both the
  // names and the numbers are pinned, in order.
  assert.deepStrictEqual({ ...LinkShape }, { None: 0, Line: 1, Arc: 2, Bezier: 3 });
  assert.deepStrictEqual(Object.keys(LinkShape), ['None', 'Line', 'Arc', 'Bezier']);
  assert.strictEqual(LinkShape.None, 0, 'None is 0, so `if (shape)` means "has a shape"');
  assert.strictEqual(Object.isFrozen(LinkShape), true);

  // No reverse mapping. The artifact's enum has one (`m[0] === "None"`); this port's frozen object
  // does not, and nothing reads it — there is no `LinkShape[` anywhere in src/ or tests/.
  assert.strictEqual(LinkShape[0], undefined);
}
{
  // Every value is the string that reaches the renderer's switch, so all eight are pinned.
  assert.deepStrictEqual({ ...PrimitiveType }, {
    arc: 'arc', bezier: 'bezier', circle: 'circle', image: 'image',
    line: 'line', rectangle: 'rectangle', text: 'text', triangle: 'triangle',
  });
  assert.strictEqual(Object.isFrozen(PrimitiveType), true);
  // The values are what cross a module boundary, and `path` is deliberately not among them.
  assert.deepStrictEqual(Object.values(PrimitiveType).sort(),
    ['arc', 'bezier', 'circle', 'image', 'line', 'rectangle', 'text', 'triangle']);
  assert.strictEqual(Object.values(PrimitiveType).includes('path'), false);
  assert.strictEqual(Object.values(PrimitiveType).includes('rect'), false,
    'the VALUE is the long spelling, whatever the key is called');
}
{
  // AreaType has one member, and its value is lower-case with no separator — which is what the
  // timebar's area check compares against.
  assert.deepStrictEqual({ ...AreaType }, { smoothArea: 'smootharea' });
  assert.strictEqual(AreaType.smoothArea, 'smootharea', 'the value is all lower case');
  assert.strictEqual(Object.isFrozen(AreaType), true);

  assert.deepStrictEqual({ ...PathCommand }, { MoveTo: 0, LineTo: 1 });
  assert.strictEqual(PathCommand.MoveTo, 0, 'MoveTo is 0, so a bare falsy test means "move"');
  assert.strictEqual(Object.isFrozen(PathCommand), true);
  assert.strictEqual(PathCommand[0], undefined, 'again, no reverse mapping');
}

/* =============================================== the open-combo default style */
{
  // These two-letter keys are the SAME keys a caller's style object uses, so the list is a contract.
  assert.deepStrictEqual(Object.keys(DEFAULT_OPEN_COMBO_STYLE),
    ['b', 'bw', 'c', 'bs', 're', 'w', 'h', 't', 'g', 'borderRadius']);
  assert.deepStrictEqual({ ...DEFAULT_OPEN_COMBO_STYLE }, {
    b: 'grey',
    bw: 1,
    c: 'rgba(240,240,240,0.8)',
    bs: 'solid',
    re: false,
    w: 0,
    h: 0,
    t: '',
    g: [],
    borderRadius: [0, 0, 0, 0],
  });
  // `b: 'grey'` is a NAMED_COLORS key, not a css keyword, and `c` is the literal rgba string the
  // colour parser accepts — one space would make it unparseable, so it is asserted character for
  // character above rather than by shape.
  assert.strictEqual(DEFAULT_OPEN_COMBO_STYLE.re, false, 'rounded edges are OFF by default');
  assert.strictEqual(DEFAULT_OPEN_COMBO_STYLE.bs, STYLE.defaultBorderStyle,
    'and the border style agrees with the global default');
  assert.notStrictEqual(DEFAULT_OPEN_COMBO_STYLE.bw, STYLE.defaultBorderWidth,
    'while the border WIDTH deliberately does not: 1 here against 4 globally');
}
{
  // The freeze is shallow. `g` and `borderRadius` are ordinary mutable arrays reachable through a
  // frozen object, and STYLE holds the SAME style object rather than a copy — so every consumer
  // shares one array and one object. Identity is the only thing that can see this.
  assert.strictEqual(Object.isFrozen(DEFAULT_OPEN_COMBO_STYLE), true);
  assert.strictEqual(Object.isFrozen(DEFAULT_OPEN_COMBO_STYLE.g), false,
    'DEFECT, transcribed: the glyph array is shared and mutable behind a frozen object');
  assert.strictEqual(Object.isFrozen(DEFAULT_OPEN_COMBO_STYLE.borderRadius), false);
  assert.strictEqual(STYLE.defaultOpenComboStyle, DEFAULT_OPEN_COMBO_STYLE,
    'aliased into STYLE, not copied into it');
  assert.strictEqual(STYLE.defaultOpenComboStyle.g, DEFAULT_OPEN_COMBO_STYLE.g);
}

/* ===================================================================== STYLE */
{
  // The whole table, snapshotted. A style constant can only be pinned by its value, and a partially
  // asserted table is the reliable place for a changed-constant mutant to hide.
  assert.deepStrictEqual({ ...STYLE, defaultOpenComboStyle: 'ALIAS' }, {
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

    defaultOpenComboStyle: 'ALIAS',
    openComboFixedPadding: 5,
    openComboFractionalPaddingFactor: 0.05,

    borderRadiusFactor: 1 - Math.SQRT1_2,

    wmargin: 4,
    defaultLabelMargin: { top: 0, right: 0, bottom: 0, left: 0 },
    defaultLabelPadding: { top: 2, right: 2, bottom: 0, left: 2 },
    defaultLabelBorderWidth: 2,
    textPaddingFactor: 0.08,

    lineGap: 3,
    selfLinkOff: 34,
    epsilon: 1e-7,
  });
  // The declaration ORDER is part of the snapshot above only by value; asserted separately because a
  // reordering is otherwise invisible and this list is how a reader finds a member.
  assert.deepStrictEqual(Object.keys(STYLE), [
    'defaultBorderStyle', 'defaultBorderWidth',
    'baseRadius', 'glyphBaseRadius', 'glyphBorderWidth', 'glyphFontSizes', 'glyphLabelOverLap',
    'bubbleBorderWidth', 'bubbleBorderRadius', 'bubbleXMargin', 'bubbleYMargin', 'bubbleGlyphDx',
    'bubbleTriangleXOffset', 'bubbleTriangleHeight', 'bubbleTriangleWidth',
    'bubbleTriangleOutlineYOffset',
    'defaultOpenComboStyle', 'openComboFixedPadding', 'openComboFractionalPaddingFactor',
    'borderRadiusFactor',
    'wmargin', 'defaultLabelMargin', 'defaultLabelPadding', 'defaultLabelBorderWidth',
    'textPaddingFactor',
    'lineGap', 'selfLinkOff', 'epsilon',
  ]);
}
{
  // borderRadiusFactor is COMPUTED. 1 - cos(45deg), i.e. how far a rounded corner's control point sits
  // from the edge. Pinned as the exact double, so writing 0.29 in its place fails.
  assert.strictEqual(STYLE.borderRadiusFactor, 0.2928932188134524);
  assert.strictEqual(STYLE.borderRadiusFactor, 1 - Math.SQRT1_2);
  assert.strictEqual(STYLE.borderRadiusFactor, 1 - Math.cos(Math.PI / 4), 'i.e. 1 - cos(45deg)');
  assert.notStrictEqual(STYLE.borderRadiusFactor, Math.SQRT1_2 - 1, 'the subtraction is not reversed');
  assert.ok(STYLE.borderRadiusFactor > 0, 'and it is positive, so the control point moves inward');
}
{
  // glyphFontSizes is a per-ring table: the outer two rings share a size, which is what makes the
  // fourth entry a duplicate rather than a typo.
  assert.deepStrictEqual(STYLE.glyphFontSizes, [12, 9, 7, 7]);
  assert.strictEqual(STYLE.glyphFontSizes.length, 4);
  assert.strictEqual(STYLE.glyphFontSizes[2], STYLE.glyphFontSizes[3],
    'the last two agree deliberately');
  assert.strictEqual(Object.isFrozen(STYLE.glyphFontSizes), false,
    'DEFECT, transcribed: shallow freeze again -- the size table is mutable and shared');
  assert.strictEqual(Object.isFrozen(STYLE), true);
  assert.strictEqual(Object.isFrozen(STYLE.defaultLabelMargin), true, 'but the label boxes ARE frozen');
  assert.strictEqual(Object.isFrozen(STYLE.defaultLabelPadding), true);
}
{
  // The label boxes are not uniform, and the asymmetry is the point: padding has 2 on three sides and
  // 0 on the BOTTOM, because the text baseline already sits at the bottom of the measured box.
  assert.deepStrictEqual({ ...STYLE.defaultLabelPadding }, { top: 2, right: 2, bottom: 0, left: 2 });
  assert.strictEqual(STYLE.defaultLabelPadding.bottom, 0);
  assert.notStrictEqual(STYLE.defaultLabelPadding.bottom, STYLE.defaultLabelPadding.top);
  assert.deepStrictEqual(Object.keys(STYLE.defaultLabelPadding), ['top', 'right', 'bottom', 'left'],
    'clockwise from the top, matching the CSS shorthand order the callers assume');
  assert.deepStrictEqual(Object.keys(STYLE.defaultLabelMargin), ['top', 'right', 'bottom', 'left']);
  // The margin is all zeroes, so it is the padding that must carry the distinguishing values.
  assert.deepStrictEqual(Object.values(STYLE.defaultLabelMargin), [0, 0, 0, 0]);
  assert.notStrictEqual(STYLE.defaultLabelMargin, STYLE.defaultLabelPadding, 'two distinct objects');
}
{
  // The values that are easy to confuse with each other, pinned against each other rather than only
  // by value — a fixture where every number agrees cannot see a swap.
  assert.strictEqual(STYLE.bubbleTriangleWidth, 10);
  assert.strictEqual(STYLE.bubbleTriangleHeight, 13, 'taller than it is wide');
  assert.strictEqual(STYLE.bubbleTriangleXOffset, STYLE.bubbleTriangleWidth,
    'the x offset happens to equal the width, and both are 10 -- recorded so a swap stays invisible '
    + 'here and is caught by the two assertions above');
  assert.notStrictEqual(STYLE.bubbleXMargin, STYLE.bubbleYMargin, '14 against 7: x is double y');
  assert.strictEqual(STYLE.bubbleXMargin, 2 * STYLE.bubbleYMargin);
  assert.notStrictEqual(STYLE.baseRadius, STYLE.glyphBaseRadius, '27 against 9: a glyph is a third');
  assert.strictEqual(STYLE.baseRadius, 3 * STYLE.glyphBaseRadius);
  assert.notStrictEqual(STYLE.defaultBorderWidth, STYLE.glyphBorderWidth, '4 against 2');
  assert.notStrictEqual(STYLE.openComboFixedPadding, STYLE.openComboFractionalPaddingFactor,
    '5 pixels against a factor of 0.05 -- a pixel count and a ratio, not two spellings of one thing');
  assert.strictEqual(STYLE.epsilon, 1e-7, 'not 1e-6, and not Number.EPSILON');
  assert.ok(STYLE.epsilon < STYLE.openComboFractionalPaddingFactor);
  assert.strictEqual(STYLE.selfLinkOff, 34, 'the self-link bulge, larger than baseRadius');
  assert.ok(STYLE.selfLinkOff > STYLE.baseRadius, 'so a self link clears its own node');
  assert.strictEqual(STYLE.lineGap, 3);
  assert.strictEqual(STYLE.wmargin, 4);
  assert.strictEqual(STYLE.textPaddingFactor, 0.08, 'so a line of text occupies size * 1.08');
  assert.strictEqual(STYLE.glyphLabelOverLap, 4);
  assert.strictEqual(STYLE.defaultBorderStyle, 'solid');
  assert.strictEqual(STYLE.bubbleBorderRadius, 8);
  assert.strictEqual(STYLE.bubbleBorderWidth, 2);
  assert.strictEqual(STYLE.bubbleGlyphDx, 17);
  assert.strictEqual(STYLE.bubbleTriangleOutlineYOffset, 3);
  assert.strictEqual(STYLE.defaultLabelBorderWidth, 2);
}

/* ============================================================== loose exports */
{
  // Clockwise from north. Eight entries, and the ORDER is what an index into this array means, so a
  // reversal or a rotation has to fail.
  assert.deepStrictEqual([...COMPASS_DIRECTIONS], ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);
  assert.strictEqual(COMPASS_DIRECTIONS.length, 8);
  assert.strictEqual(COMPASS_DIRECTIONS[0], 'n', 'index 0 is north');
  assert.strictEqual(COMPASS_DIRECTIONS[2], 'e', 'and a quarter turn later is east, so it is clockwise');
  assert.strictEqual(COMPASS_DIRECTIONS[6], 'w');
  assert.strictEqual(COMPASS_DIRECTIONS.indexOf('nw'), 7, 'northwest is last, not second');
  assert.strictEqual(Object.isFrozen(COMPASS_DIRECTIONS), true);
  assert.strictEqual(new Set(COMPASS_DIRECTIONS).size, 8, 'no duplicates');
}
{
  // U+2704 WHITE SCISSORS. Every sub-id split in the library depends on this exact code point, and it
  // is chosen because it cannot occur in a user id — so the code point, not just the length, is pinned.
  assert.strictEqual(ID_SUFFIX_SEPARATOR, '\u2704');
  assert.strictEqual(ID_SUFFIX_SEPARATOR.length, 1, 'one UTF-16 unit, so lastIndexOf offsets by 1');
  assert.strictEqual(ID_SUFFIX_SEPARATOR.codePointAt(0), 0x2704);
  assert.strictEqual(ID_SUFFIX_SEPARATOR.charCodeAt(0), 9988);
}
{
  // ~60fps, and it is NOT an integer — the exact double matters because it is handed straight to
  // setTimeout as the requestAnimationFrame fallback.
  assert.strictEqual(FRAME_DURATION_MS, 1000 / 60);
  assert.strictEqual(FRAME_DURATION_MS, 16.666666666666668);
  assert.notStrictEqual(FRAME_DURATION_MS, 16, 'not truncated');
  assert.notStrictEqual(FRAME_DURATION_MS, 17, 'and not rounded');
  assert.strictEqual(Number.isInteger(FRAME_DURATION_MS), false);
}

console.log('core-constants: all assertions passed');
