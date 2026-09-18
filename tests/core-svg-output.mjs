/**
 * Persisted suite for the SVG export path: `src/svgPaths.js`, `src/svgElements.js`, `src/svgShapes.js`
 * and the `src/cursorAssets.js` data table.
 *
 * Grouped into one suite because they are one pipeline and share a fixture. `svgShapes.js` calls
 * `createSvgElement` on every branch, so a DOM double is required for all of it; building that double once
 * and driving the path builders through the same file is cheaper than four suites that each stub `document`.
 *
 * What is worth pinning here is **not** the arithmetic. These functions emit strings and attributes, and the
 * facts a tidy-up would plausibly destroy are conventions, not numbers:
 *
 *  - `roundedRectanglePath` takes `(left, right, top, bottom)` — **both x values, then both y values**, the
 *    same unusual order as `box.create` — and its corner array is CSS order, `[tl, tr, br, bl]`. The
 *    artifact destructured those as `[i, r, s, a]`, so the order is a recovered fact with nothing in the
 *    bundle to confirm it beyond where each value lands along the trace. Asserted corner by corner, because
 *    a fixture with four equal radii passes any permutation.
 *  - `arcPath`'s large-arc flag is derived from the **signed** sweep, not its absolute value, so a negative
 *    sweep is always the short way round however long it is. That falls out of the artifact's `<=` and is
 *    the one place the emitted path can be visibly wrong while every coordinate is right.
 *  - `pathFromPoints` degenerates an `'A'` with no radius into radius zero, which SVG draws as a line. A
 *    "fix" that threw instead would break a malformed-but-tolerated path.
 *  - `fillAttributes()` with no argument emits `fill: 'none'` **explicitly**, because SVG's default fill is
 *    black. Dropping the attribute as redundant would turn every unfilled shape solid.
 *  - `outlineAttributes` treats a zero-width stroke as no stroke at all, and `strokeAttributes` omits
 *    `stroke-opacity` on the gradient branch since a gradient carries its own stops.
 *  - `appendPath` spreads `{ type: 'solid', ...stroke }`, so `solid` is a **default** and a gradient stroke
 *    still takes the gradient branch. Reversing the spread order would silently disable gradient paths, and
 *    nothing else in the module would look different.
 *
 * One finding recorded rather than changed: `appendRectangle`'s doc comment says the rotation is applied to
 * the wrapping `<g>`, but the code puts `transform` on the **shape** and leaves the group attribute-free.
 * The assertion below pins the code as written and is labelled, so whichever is wrong is at least visible.
 *
 * Run: node core-svg-output.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createHash } from 'node:crypto';

/**
 * A DOM double installed before the modules are imported.
 *
 * `createSvgElement` only needs `document.createElementNS` and `setAttribute`; the shape emitters only need
 * `appendChild`. Recording the namespace on the element is what lets the namespace assertion below be about
 * the call rather than about the constant.
 */
const createElement = (namespaceURI, tagName) => ({
  namespaceURI,
  tagName,
  attributes: {},
  children: [],
  setAttribute(name, value) { this.attributes[name] = value; },
  appendChild(child) { this.children.push(child); return child; },
});

globalThis.document = { createElementNS: (ns, tag) => createElement(ns, tag) };
globalThis.window = { btoa: text => Buffer.from(text, 'binary').toString('base64') };

const { arcPath, roundedRectanglePath, pathFromPoints } = await import('../src/export/svgPaths.js');
const {
  SVG_NAMESPACE, WEB_SAFE_FONT_FAMILIES, SVG_FONT_FORMATS, arrayBufferToBase64, createSvgElement,
} = await import('../src/export/svgElements.js');
const {
  rotationTransform, strokeAttributes, fillAttributes, outlineAttributes,
  appendArc, appendLine, appendBezier, appendPath, appendCircle, appendRectangle,
} = await import('../src/export/svgShapes.js');
const { CURSOR_ASSETS, CURSOR_ASSET_NAMES } = await import('../src/export/cursorAssets.js');

/** A fresh parent for each emitter case. */
const parent = () => createElement(SVG_NAMESPACE, 'g');

/** Splits path data on whitespace, since `d` is whitespace-insensitive and the builders differ in it. */
const tokens = d => d.trim().split(/\s+/);

// --- arcPath: endpoints, and the large-arc flag ----------------------------------------------------
{
  // A quarter turn from angle 0, radius 10 about the origin. 0 is to the right and angles increase
  // clockwise in SVG's y-down space, so a quarter turn lands at (0, 10), not (0, -10).
  const parts = tokens(arcPath(0, 0, 10, 0, Math.PI / 2));
  assert.strictEqual(parts[0], 'M');
  assert.strictEqual(Number(parts[1]), 10, 'start x = centre + r*cos(0)');
  assert.ok(Math.abs(Number(parts[2])) < 1e-12, 'start y = centre + r*sin(0) = 0');
  assert.strictEqual(parts[3], 'A');
  assert.strictEqual(Number(parts[4]), 10, 'both SVG radii are the circle radius');
  assert.strictEqual(Number(parts[5]), 10);
  assert.strictEqual(parts[6], '0', 'x-axis rotation is meaningless for a circle');
  assert.ok(Math.abs(Number(parts[9])) < 1e-12, 'end x = r*cos(pi/2) = 0');
  assert.strictEqual(Number(parts[10]), 10, 'end y = r*sin(pi/2) = 10');
}
{
  // The centre offsets both endpoints and nothing else.
  const centred = tokens(arcPath(100, 200, 5, 0, Math.PI));
  assert.strictEqual(Number(centred[1]), 105);
  assert.strictEqual(Number(centred[2]), 200);
  assert.strictEqual(Number(centred[9]), 95, 'the far side of the circle');
  assert.ok(Math.abs(Number(centred[10]) - 200) < 1e-12);
}
{
  // THE FLAG. A sweep of at most half a turn is the short way (0); more than half a turn is the long
  // way (1). The boundary is inclusive, which is the artifact's `<=`.
  const flagOf = (from, to) => tokens(arcPath(0, 0, 1, from, to))[7];
  assert.strictEqual(flagOf(0, Math.PI / 2), '0', 'a quarter turn');
  assert.strictEqual(flagOf(0, Math.PI), '0', 'exactly half a turn is still the short way');
  assert.strictEqual(flagOf(0, Math.PI + 1e-9), '1', 'a hair over is the long way');
  assert.strictEqual(flagOf(0, 3 * Math.PI / 2), '1');
  assert.strictEqual(flagOf(1, 1 + Math.PI / 2), '0', 'it is the difference that matters, not the start');
  assert.strictEqual(flagOf(10, 10 + 4), '1');
  // SIGNED, not absolute: a backwards sweep is always the short way, however large. A "fix" using
  // Math.abs would flip this row and nothing else.
  assert.strictEqual(flagOf(0, -3 * Math.PI / 2), '0',
    'a negative sweep never sets the large-arc flag');
  assert.strictEqual(flagOf(Math.PI, 0), '0');
  // The sweep flag is fixed at 1 on every arc, so direction is chosen by swapping endpoints.
  for (const [from, to] of [[0, 1], [0, 6], [3, -3]]) {
    assert.strictEqual(tokens(arcPath(0, 0, 1, from, to))[8], '1', 'sweep flag is always positive');
  }
}

// --- roundedRectanglePath: argument order is the recovered fact ------------------------------------
{
  // (left, right, top, bottom) — BOTH X VALUES, THEN BOTH Y. Deliberately asymmetric numbers so a
  // transposed pair cannot pass.
  const d = roundedRectanglePath(10, 110, 20, 220, [0, 0, 0, 0]);
  const parts = tokens(d);
  assert.strictEqual(parts[0], 'M');
  assert.strictEqual(Number(parts[1]), 10, 'starts at left + topLeft');
  assert.strictEqual(Number(parts[2]), 20, 'and at top');
  assert.strictEqual(parts.at(-1), 'Z', 'always closed');
  // The trace visits the four sides in order: H right, V bottom, H left, V top.
  assert.ok(/H 110 /.test(d), 'the top edge runs to the right');
  assert.ok(/V 220 /.test(d), 'the right edge runs down to the bottom');
}
{
  // CORNER ORDER: [topLeft, topRight, bottomRight, bottomLeft], CSS order. One radius at a time, so each
  // is separated -- four equal radii would pass any permutation.
  const at = corners => roundedRectanglePath(0, 100, 0, 50, corners);

  // topLeft moves the start point along the top edge and closes the path back to it.
  const tl = at([7, 0, 0, 0]);
  assert.ok(tl.startsWith('M 7 0 '), 'topLeft offsets the start point rightwards');
  assert.ok(tl.includes('A 7 7 0 0 1 7 0'), 'and the closing arc uses the same radius');
  assert.ok(tl.includes('V 7 '), 'the left edge stops short of the top by topLeft');

  // topRight shortens the top edge and arcs down the right side.
  const tr = at([0, 7, 0, 0]);
  assert.ok(tr.includes('H 93 '), 'the top edge stops short of the right by topRight');
  assert.ok(tr.includes('A 7 7 0 0 1 100 7'), 'arcing to right, top + topRight');

  // bottomRight shortens the right edge and arcs back along the bottom.
  const br = at([0, 0, 7, 0]);
  assert.ok(br.includes('V 43 '), 'the right edge stops short of the bottom by bottomRight');
  assert.ok(br.includes('A 7 7 0 0 1 93 50'), 'arcing to right - bottomRight, bottom');

  // bottomLeft shortens the bottom edge and arcs up the left side.
  const bl = at([0, 0, 0, 7]);
  assert.ok(bl.includes('H 7 '), 'the bottom edge stops short of the left by bottomLeft');
  assert.ok(bl.includes('A 7 7 0 0 1 0 43'), 'arcing to left, bottom - bottomLeft');

  // Each corner appears exactly once, and every arc is a positive-sweep quarter circle.
  const arcs = at([1, 2, 3, 4]).match(/A \d+ \d+ 0 0 1/g);
  assert.strictEqual(arcs.length, 4, 'four corners, four arcs');
  assert.deepStrictEqual(arcs, ['A 2 2 0 0 1', 'A 3 3 0 0 1', 'A 4 4 0 0 1', 'A 1 1 0 0 1'],
    'traced clockwise from the top edge: tr, br, bl, then tl to close');
}

// --- pathFromPoints -------------------------------------------------------------------------------
{
  // Each point carries its own command, so one call can mix moves, lines and arcs.
  assert.strictEqual(
    pathFromPoints([{ type: 'M', x: 0, y: 0 }, { type: 'L', x: 10, y: 10 }]),
    'M 0 0 L 10 10',
  );
  // `close` appends Z, and is falsy by default rather than defaulting to closed.
  assert.strictEqual(pathFromPoints([{ type: 'M', x: 1, y: 2 }], true), 'M 1 2 Z');
  assert.strictEqual(pathFromPoints([{ type: 'M', x: 1, y: 2 }]), 'M 1 2');
  assert.strictEqual(pathFromPoints([], true), 'Z', 'no points is still a valid, empty, closed path');
  assert.strictEqual(pathFromPoints([]), '');
  // Arcs are CIRCULAR ONLY: one radius written twice, flags fixed at `0 0 1`.
  // x and y are DISTINCT here: an arc target of (5, 5) would pass a transposed pair, and transposing
  // the endpoint is the one arc mutation the flags and radius assertions cannot see.
  assert.strictEqual(
    pathFromPoints([{ type: 'M', x: 0, y: 0 }, { type: 'A', x: 5, y: 9, radius: 3 }]),
    'M 0 0 A 3 3 0 0 1 5 9',
  );
  // A radius-less arc degenerates to radius 0, which SVG draws as a straight line -- so a malformed
  // arc quietly becomes a line instead of breaking the whole path.
  assert.strictEqual(
    pathFromPoints([{ type: 'A', x: 5, y: 9 }]),
    'A 0 0 0 0 1 5 9',
  );
  assert.strictEqual(
    pathFromPoints([{ type: 'A', x: 5, y: 9, radius: 0 }]),
    pathFromPoints([{ type: 'A', x: 5, y: 9 }]),
    'an explicit zero and an absent radius agree',
  );
  // An unrecognised type is passed through verbatim rather than dropped or rejected.
  assert.strictEqual(pathFromPoints([{ type: 'H', x: 9, y: 0 }]), 'H 9 0');
}

// --- svgElements ----------------------------------------------------------------------------------
{
  assert.strictEqual(SVG_NAMESPACE, 'http://www.w3.org/2000/svg');
  // The namespace is used on the CALL, not just exported -- an element created with the HTML namespace
  // would be an unknown element rather than an SVG one, and would render as nothing.
  const element = createSvgElement('circle', { cx: 1, cy: 2, r: 3 });
  assert.strictEqual(element.namespaceURI, SVG_NAMESPACE);
  assert.strictEqual(element.tagName, 'circle');
  // Attributes go through setAttribute, and the numeric values arrive as given.
  assert.deepStrictEqual(element.attributes, { cx: 1, cy: 2, r: 3 });
  // `forEachValue` yields (value, key), so an implementation that read the arguments the other way
  // round would set an attribute named after its own value. This is the assertion that catches it.
  const hyphenated = createSvgElement('path', { 'stroke-width': '2', 'fill-opacity': '0.5' });
  assert.deepStrictEqual(hyphenated.attributes, { 'stroke-width': '2', 'fill-opacity': '0.5' });
  // No attributes at all is legal, and so is a nullish bag -- `forEachValue` ignores non-objects.
  assert.deepStrictEqual(createSvgElement('g', {}).attributes, {});
  assert.deepStrictEqual(createSvgElement('g', undefined).attributes, {});
}
{
  // The web-safe table is a SET keyed by family name; membership is the only question asked of it.
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES.arial, true);
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES.serif, true, 'CSS generics are safe too');
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES.monospace, true);
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES['sans-serif'], true);
  // MULTI-WORD FAMILIES KEEP THEIR QUOTES, because they arrive from a parsed CSS font stack with the
  // quotes intact. Stripping them here -- which reads like a tidy-up -- makes the lookup never match.
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES["'times new roman'"], true);
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES["'courier new'"], true);
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES["'trebuchet ms'"], true);
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES['times new roman'], undefined,
    'and the unquoted spelling is NOT a member');
  // Anything not listed has to be embedded.
  assert.strictEqual(WEB_SAFE_FONT_FAMILIES.roboto, undefined);
  assert.strictEqual(Object.isFrozen(WEB_SAFE_FONT_FAMILIES), true);
  assert.strictEqual(Object.keys(WEB_SAFE_FONT_FAMILIES).length, 18);
  // Lower case throughout, since callers lower-case the family before looking it up.
  Object.keys(WEB_SAFE_FONT_FAMILIES).forEach(name => {
    assert.strictEqual(name, name.toLowerCase(), `${name} is lower case`);
  });
}
{
  // Only the two extensions whose `format()` name differs are mapped; `woff`/`woff2` are their own
  // format names, so the caller uses an unmapped extension as-is. An entry for either would be wrong
  // rather than redundant.
  assert.deepStrictEqual({ ...SVG_FONT_FORMATS }, { otf: 'opentype', ttf: 'truetype' });
  assert.strictEqual(SVG_FONT_FORMATS.woff, undefined);
  assert.strictEqual(SVG_FONT_FORMATS.woff2, undefined);
  assert.strictEqual(Object.isFrozen(SVG_FONT_FORMATS), true);
}
{
  // Byte-for-byte base64 of the buffer, via `window.btoa` on a latin-1 string.
  const bytes = new Uint8Array([104, 105]);           // 'hi'
  assert.strictEqual(arrayBufferToBase64(bytes.buffer), 'aGk=');
  assert.strictEqual(arrayBufferToBase64(new Uint8Array([]).buffer), '');
  // The whole point of the character-at-a-time loop is that it does not spread the array across an
  // argument list, so a font-sized buffer does not overflow the call stack. 200k bytes is past the
  // limit `String.fromCharCode(...bytes)` blows on.
  const large = new Uint8Array(200_000).fill(65);
  assert.strictEqual(arrayBufferToBase64(large.buffer).length, Math.ceil(200_000 / 3) * 4);
  // High bytes are preserved as latin-1, not mangled into UTF-8 -- a font is binary, not text.
  assert.strictEqual(arrayBufferToBase64(new Uint8Array([0xff, 0x00, 0x80]).buffer), '/wCA');
}

// --- svgShapes: the attribute helpers -------------------------------------------------------------
{
  // translate THEN rotate, so the rotation is about the primitive's own origin. The two are not
  // commutative, and swapping them would rotate every primitive about the document origin instead.
  assert.strictEqual(
    rotationTransform({ angle: Math.PI / 2, origin: { x: 10, y: 20 } }),
    'translate(10 20) rotate(90)',
  );
  assert.strictEqual(
    rotationTransform({ angle: 0, origin: { x: 0, y: 0 } }),
    'translate(0 0) rotate(0)',
  );
  // Radians in, degrees out -- SVG has no radian form, and the chart is radians throughout.
  assert.strictEqual(
    rotationTransform({ angle: Math.PI, origin: { x: 1, y: 2 } }),
    'translate(1 2) rotate(180)',
  );
  assert.strictEqual(
    rotationTransform({ angle: -Math.PI / 4, origin: { x: 0, y: 0 } }),
    'translate(0 0) rotate(-45)',
  );
}
{
  // The solid branch: colour and opacity as separate attributes, because SVG has no combined form.
  assert.deepStrictEqual(
    strokeAttributes({ colour: '#ff0000', opacity: 0.5 }, 2),
    { stroke: '#ff0000', 'stroke-opacity': '0.5', 'stroke-width': '2' },
  );
  // Every value is a STRING. Numbers would work in a real DOM, so this is a consistency claim rather
  // than a correctness one -- but it is what the exporter's own serialiser expects.
  const solid = strokeAttributes({ colour: 'red', opacity: 1 }, 3);
  Object.values(solid).forEach(value => assert.strictEqual(typeof value, 'string'));
  // With no dashing there is no dash attribute at all, rather than an empty one.
  assert.strictEqual('stroke-dasharray' in solid, false);
  assert.strictEqual('stroke-dashoffset' in solid, false);
  assert.strictEqual('stroke-linecap' in solid, false);
}
{
  // The gradient branch registers a gradient and references it by id, and emits NO stroke-opacity --
  // a gradient carries opacity in its own stops, so a flat attribute would fight them.
  const registered = [];
  const addGradient = style => { registered.push(style); return 'grad-7'; };
  const style = { type: 'gradient', colour: 'ignored', opacity: 0.25 };
  const attributes = strokeAttributes(style, 4, undefined, 0, addGradient);
  assert.strictEqual(attributes.stroke, 'url(#grad-7)');
  assert.strictEqual('stroke-opacity' in attributes, false, 'no flat opacity on a gradient');
  assert.strictEqual(attributes['stroke-width'], '4');
  assert.deepStrictEqual(registered, [style], 'the style itself is handed to the registrar');
}
{
  // Dashing emits the pattern, and the offset ADDS the primitive's own extra offset to the pattern's.
  // That sum is how a dashed link animates: the same pattern re-emitted with a growing offset.
  const dashed = strokeAttributes({ colour: 'k', opacity: 1 }, 2, { dash: 4, gap: 2, dashOffset: 10 }, 5);
  assert.strictEqual(dashed['stroke-dasharray'], '4 2');
  assert.strictEqual(dashed['stroke-dashoffset'], '15', 'pattern offset + extra offset');
  // A pattern with no offset of its own contributes 0 rather than NaN, and the extra offset defaults
  // to 0 rather than to undefined.
  assert.strictEqual(
    strokeAttributes({ colour: 'k', opacity: 1 }, 2, { dash: 4, gap: 2 }, 5)['stroke-dashoffset'], '5');
  assert.strictEqual(
    strokeAttributes({ colour: 'k', opacity: 1 }, 2, { dash: 4, gap: 2 })['stroke-dashoffset'], '0');
  // THE CAP THRESHOLD: a dash shorter than 1 gets rounded caps, so a dotted line reads as dots rather
  // than as invisible slivers. Strictly less than, so 1 itself does not.
  const cap = dash => strokeAttributes({ colour: 'k', opacity: 1 }, 2, { dash, gap: 2 })['stroke-linecap'];
  assert.strictEqual(cap(0.5), 'round');
  assert.strictEqual(cap(0.999), 'round');
  assert.strictEqual(cap(1), undefined, 'the threshold is exclusive');
  assert.strictEqual(cap(4), undefined);
  // And caps are only considered when there IS a pattern.
  assert.strictEqual('stroke-linecap' in strokeAttributes({ colour: 'k', opacity: 1 }, 2), false);
}
{
  // THE EXPLICIT `none`. SVG's default fill is black, so a shape emitted without this attribute comes
  // out solid. Dropping it as redundant is the single most plausible tidy-up in this module.
  assert.deepStrictEqual(fillAttributes(), { fill: 'none' });
  assert.deepStrictEqual(fillAttributes(undefined), { fill: 'none' });
  assert.deepStrictEqual(fillAttributes(null), { fill: 'none' });
  assert.deepStrictEqual(
    fillAttributes({ colour: '#0f0', opacity: 0.75 }),
    { fill: '#0f0', 'fill-opacity': '0.75' },
  );
  // Zero opacity is still a fill, not an absence of one.
  assert.deepStrictEqual(
    fillAttributes({ colour: '#0f0', opacity: 0 }),
    { fill: '#0f0', 'fill-opacity': '0' },
  );
}
{
  // A zero-width stroke is NO stroke: some renderers still draw a hairline for width 0, so it has to
  // be suppressed rather than emitted.
  assert.deepStrictEqual(outlineAttributes(), { stroke: 'none' });
  assert.deepStrictEqual(outlineAttributes({ colour: 'k', opacity: 1, width: 0 }), { stroke: 'none' });
  assert.deepStrictEqual(outlineAttributes({ colour: 'k', opacity: 1, width: -1 }), { stroke: 'none' });
  assert.deepStrictEqual(
    outlineAttributes({ colour: '#000', opacity: 0.5, width: 2 }),
    { stroke: '#000', 'stroke-opacity': '0.5', 'stroke-width': '2' },
  );
  // Dashing is optional here and carries no offset -- unlike `strokeAttributes`, since a shape
  // outline never animates.
  const dashed = outlineAttributes({ colour: '#000', opacity: 1, width: 2 }, { dash: 3, gap: 1 });
  assert.strictEqual(dashed['stroke-dasharray'], '3 1');
  assert.strictEqual('stroke-dashoffset' in dashed, false, 'no offset on a shape outline');
  assert.strictEqual('stroke-linecap' in dashed, false, 'and no cap rounding either');
  // A dashed but zero-width stroke is still nothing.
  assert.deepStrictEqual(
    outlineAttributes({ colour: 'k', opacity: 1, width: 0 }, { dash: 3, gap: 1 }), { stroke: 'none' });
}

// --- svgShapes: the emitters ----------------------------------------------------------------------
const noGradient = () => 'unused';

{
  // ONE PATH PER SEGMENT, because an arc may change colour along its length -- an aggregated link, for
  // instance. Each segment carries its own stroke and its own dash offset so the pattern continues
  // across the join rather than restarting.
  const target = parent();
  appendArc(target, {
    x: 10, y: 20, r: 5,
    strokeWidth: 2,
    dashing: { dash: 4, gap: 2 },
    segments: [
      { startAngle: 0, endAngle: 1, strokeStyle: { colour: 'red', opacity: 1 }, offset: 0 },
      { startAngle: 1, endAngle: 2, strokeStyle: { colour: 'blue', opacity: 1 }, offset: 6 },
    ],
  }, noGradient);
  assert.strictEqual(target.children.length, 2, 'two segments, two paths');
  target.children.forEach(child => {
    assert.strictEqual(child.tagName, 'path');
    assert.strictEqual(child.attributes.fill, 'none', 'an arc is stroked, never filled');
    assert.strictEqual(child.attributes['stroke-width'], '2', 'the width is the primitive\'s, not the segment\'s');
  });
  assert.strictEqual(target.children[0].attributes.stroke, 'red');
  assert.strictEqual(target.children[1].attributes.stroke, 'blue');
  assert.strictEqual(target.children[0].attributes['stroke-dashoffset'], '0');
  assert.strictEqual(target.children[1].attributes['stroke-dashoffset'], '6',
    'the segment offset carries the pattern across the join');
  // The geometry is the shared arc builder's, with the segment's own angles.
  assert.strictEqual(target.children[0].attributes.d, arcPath(10, 20, 5, 0, 1));
  assert.strictEqual(target.children[1].attributes.d, arcPath(10, 20, 5, 1, 2));
  // No segments appends nothing rather than an empty path.
  const empty = parent();
  appendArc(empty, { x: 0, y: 0, r: 1, strokeWidth: 1, segments: [] }, noGradient);
  assert.strictEqual(empty.children.length, 0);
}
{
  // A line is a two-command PATH, not a `<line>`, so dashing, gradients and offsets go through exactly
  // the same code as every other stroked primitive.
  const target = parent();
  appendLine(target, {
    start: { x: 0, y: 1 }, end: { x: 10, y: 11 },
    strokeStyle: { colour: 'green', opacity: 0.5 }, strokeWidth: 3,
    dashing: { dash: 2, gap: 2 }, offset: 4,
  }, noGradient);
  assert.strictEqual(target.children.length, 1);
  const [line] = target.children;
  assert.strictEqual(line.tagName, 'path', 'a path, not a <line>');
  assert.strictEqual(line.attributes.d, 'M 0 1 L 10 11');
  assert.strictEqual(line.attributes.fill, 'none');
  assert.strictEqual(line.attributes.stroke, 'green');
  assert.strictEqual(line.attributes['stroke-dashoffset'], '4');
}
{
  // A bezier segment carries four x and four y values: start, two controls, end.
  const target = parent();
  const style = { colour: 'black', opacity: 1 };
  appendBezier(target, {
    strokeWidth: 1,
    segments: [{ xs: [0, 1, 2, 3], ys: [10, 11, 12, 13], strokeStyle: style, offset: 0 }],
  }, noGradient);
  assert.strictEqual(target.children[0].attributes.d, 'M 0 10 C 1 11 2 12 3 13');
  assert.strictEqual(target.children[0].attributes.fill, 'none');
}
{
  // THE RECONSTRUCTED FALLBACK. A segment with no style of its own inherits the FIRST segment's, which
  // is what the artifact's corrupted `"combo".strokeStyle` was reaching for. Without it the segment
  // would emit `stroke: undefined` and vanish.
  const target = parent();
  const first = { colour: 'first', opacity: 1 };
  appendBezier(target, {
    strokeWidth: 1,
    segments: [
      { xs: [0, 0, 0, 0], ys: [0, 0, 0, 0], strokeStyle: first },
      { xs: [1, 1, 1, 1], ys: [1, 1, 1, 1] },
    ],
  }, noGradient);
  assert.strictEqual(target.children.length, 2);
  assert.strictEqual(target.children[1].attributes.stroke, 'first',
    'the styleless segment inherits the leading style');
  assert.notStrictEqual(target.children[1].attributes.stroke, undefined);
}
{
  // `appendPath` supplies `solid` as a DEFAULT: the spread comes second, so a stroke naming its own
  // type still wins. Reversing the two would silently disable gradient-stroked paths and look
  // identical in every other respect, which is why both branches are asserted here.
  const solid = parent();
  appendPath(solid, {
    segments: [{ type: 'M', x: 0, y: 0 }, { type: 'L', x: 5, y: 5 }],
    isClosed: true,
    stroke: { colour: 'navy', opacity: 1, width: 2 },
  }, noGradient);
  assert.strictEqual(solid.children[0].attributes.d, 'M 0 0 L 5 5 Z', 'isClosed appends Z');
  assert.strictEqual(solid.children[0].attributes.stroke, 'navy');
  assert.strictEqual(solid.children[0].attributes['stroke-width'], '2',
    'the width comes from the stroke, not from a separate field');

  const gradient = parent();
  appendPath(gradient, {
    segments: [{ type: 'M', x: 0, y: 0 }],
    stroke: { type: 'gradient', width: 1 },
  }, () => 'g1');
  assert.strictEqual(gradient.children[0].attributes.stroke, 'url(#g1)',
    'a gradient stroke still takes the gradient branch');
}
{
  // A circle is the one primitive that is both filled and outlined, and it is a real `<circle>` since
  // nothing about it needs a path.
  const target = parent();
  appendCircle(target, {
    x: 1, y: 2, r: 3,
    fill: { colour: 'yellow', opacity: 0.5 },
    stroke: { colour: 'black', opacity: 1, width: 1 },
    dashing: { dash: 2, gap: 2 },
  });
  const [circle] = target.children;
  assert.strictEqual(circle.tagName, 'circle');
  assert.deepStrictEqual(circle.attributes, {
    cx: '1', cy: '2', r: '3',
    fill: 'yellow', 'fill-opacity': '0.5',
    stroke: 'black', 'stroke-opacity': '1', 'stroke-width': '1', 'stroke-dasharray': '2 2',
  });
  // An unfilled, unstroked circle still says so explicitly on both counts.
  const bare = parent();
  appendCircle(bare, { x: 0, y: 0, r: 1 });
  assert.strictEqual(bare.children[0].attributes.fill, 'none');
  assert.strictEqual(bare.children[0].attributes.stroke, 'none');
}
{
  // SQUARE CORNERS EMIT `<rect>`. Note the derived size: width and height are spans, not corners.
  const target = parent();
  appendRectangle(target, { x1: 10, y1: 20, x2: 40, y2: 70, cornerRadii: [0, 0, 0, 0] }, noGradient);
  // Wrapped in a `<g>` -- redundant for a plain rectangle, but it means a later transform composes
  // with the shape rather than replacing its own attributes.
  assert.strictEqual(target.children.length, 1);
  const [group] = target.children;
  assert.strictEqual(group.tagName, 'g');
  assert.strictEqual(group.children.length, 1);
  const [rect] = group.children;
  assert.strictEqual(rect.tagName, 'rect');
  assert.strictEqual(rect.attributes.x, '10');
  assert.strictEqual(rect.attributes.y, '20');
  assert.strictEqual(rect.attributes.width, '30', 'x2 - x1');
  assert.strictEqual(rect.attributes.height, '50', 'y2 - y1');
  assert.strictEqual('d' in rect.attributes, false);
}
{
  // ANY non-zero corner switches the whole shape to a `<path>`, because `<rect>`'s rx/ry round all four
  // corners equally and the chart rounds them independently.
  for (const corners of [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]) {
    const target = parent();
    appendRectangle(target, { x1: 0, y1: 0, x2: 10, y2: 10, cornerRadii: corners }, noGradient);
    const shape = target.children[0].children[0];
    assert.strictEqual(shape.tagName, 'path', `corners ${corners} force a path`);
    assert.strictEqual(shape.attributes.d, roundedRectanglePath(0, 10, 0, 10, corners));
    assert.strictEqual('width' in shape.attributes, false, 'and no rect geometry');
  }
  // Absent radii, and an all-zero array, are both the square case.
  for (const cornerRadii of [undefined, [0, 0, 0, 0]]) {
    const target = parent();
    appendRectangle(target, { x1: 0, y1: 0, x2: 1, y2: 1, cornerRadii }, noGradient);
    assert.strictEqual(target.children[0].children[0].tagName, 'rect');
  }
}
{
  // A gradient FILL is registered and referenced, and emits no fill-opacity -- same reasoning as the
  // gradient stroke. A plain colour goes through `fillAttributes`.
  const registered = [];
  const target = parent();
  const fill = { type: 'gradient' };
  appendRectangle(target, { x1: 0, y1: 0, x2: 1, y2: 1, fill }, style => {
    registered.push(style);
    return 'grad-r';
  });
  const shape = target.children[0].children[0];
  assert.strictEqual(shape.attributes.fill, 'url(#grad-r)');
  assert.strictEqual('fill-opacity' in shape.attributes, false);
  assert.deepStrictEqual(registered, [fill]);
}
{
  // ROTATION IS ON THE SHAPE, NOT ON THE GROUP.
  //
  // The module's own doc comment says the transform is applied to the wrapping `<g>`; the code spreads
  // it into the shape's attributes and leaves the group empty. Pinned as the code behaves, and
  // labelled, so that if the comment turns out to describe the artifact correctly this assertion is
  // where the discrepancy surfaces rather than it being silently "cleaned up" either way.
  const target = parent();
  appendRectangle(target, {
    x1: 0, y1: 0, x2: 1, y2: 1,
    rotation: { angle: Math.PI / 2, origin: { x: 3, y: 4 } },
  }, noGradient);
  const [group] = target.children;
  assert.deepStrictEqual(group.attributes, {}, 'the group carries no attributes');
  assert.strictEqual(group.children[0].attributes.transform, 'translate(3 4) rotate(90)');
  // With no rotation there is no transform attribute at all.
  const unrotated = parent();
  appendRectangle(unrotated, { x1: 0, y1: 0, x2: 1, y2: 1 }, noGradient);
  assert.strictEqual('transform' in unrotated.children[0].children[0].attributes, false);
}

// --- cursorAssets: a data table, so the assertions are about its shape ----------------------------
{
  // Verbatim artifact data, so there is nothing to verify arithmetically. What a suite can protect is
  // the table's SHAPE: the names callers ask for, and the dark-mode pairing that lets a caller derive
  // one variant from the other by appending `DM`.
  assert.strictEqual(Object.isFrozen(CURSOR_ASSETS), true);
  assert.strictEqual(Object.isFrozen(CURSOR_ASSET_NAMES), true);
  assert.deepStrictEqual(CURSOR_ASSET_NAMES, Object.keys(CURSOR_ASSETS),
    'the name list is the table\'s own key order, not a re-sort');
  assert.strictEqual(CURSOR_ASSET_NAMES.length, Object.keys(CURSOR_ASSETS).length);
  assert.ok(CURSOR_ASSET_NAMES.length > 0);

  // EVERY light-mode asset has a `DM` twin, and no `DM` name is orphaned -- with EXACTLY ONE
  // EXCEPTION, `openhand.png`. That is the same asset the module documents as an `.ico` rather than a
  // PNG, and the two facts corroborate each other: it is the browser cursor image, not a chart
  // graphic, so it has no dark-mode styling to vary. Asserted as a named exception rather than
  // skipped, so the pairing invariant stays a real claim about the other 36.
  const UNPAIRED = 'openhand.png';
  const names = new Set(CURSOR_ASSET_NAMES);
  const darkNames = CURSOR_ASSET_NAMES.filter(name => name.endsWith('DM.png'));
  assert.ok(darkNames.length > 0);
  for (const dark of darkNames) {
    const light = dark.replace(/DM\.png$/, '.png');
    assert.ok(names.has(light), `${dark} has a light-mode counterpart ${light}`);
  }
  for (const name of CURSOR_ASSET_NAMES) {
    if (name.endsWith('DM.png') || name === UNPAIRED) continue;
    assert.ok(names.has(name.replace(/\.png$/, 'DM.png')), `${name} has a dark-mode counterpart`);
  }
  assert.ok(names.has(UNPAIRED), 'the unpaired asset is present');
  assert.strictEqual(names.has('openhandDM.png'), false, 'and genuinely has no twin');
  assert.strictEqual(darkNames.length * 2 + 1, CURSOR_ASSET_NAMES.length,
    '37 assets: 18 pairs plus the lone cursor');
  assert.strictEqual(CURSOR_ASSET_NAMES.length, 37);
}
{
  // Every payload is a decodable PNG data URI, and non-empty. A truncated or re-wrapped base64 blob is
  // the realistic corruption for a 47KB single line, and it would otherwise fail only at render time.
  for (const [name, uri] of Object.entries(CURSOR_ASSETS)) {
    assert.strictEqual(typeof uri, 'string', name);
    assert.ok(uri.startsWith('data:image/png;base64,'), `${name} is a base64 PNG data URI`);
    const payload = uri.slice('data:image/png;base64,'.length);
    assert.ok(payload.length > 0, `${name} has a payload`);
    assert.ok(/^[A-Za-z0-9+/]+={0,2}$/.test(payload), `${name} is well-formed base64`);
    assert.strictEqual(payload.length % 4, 0, `${name} base64 length is a multiple of 4`);
    // The decoded bytes carry the PNG signature -- except `openhand.png`, which is documented as an
    // `.ico` despite its name. Asserted as an exception rather than skipped, so the note stays true.
    const bytes = Buffer.from(payload, 'base64');
    const isPng = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (name.toLowerCase().startsWith('openhand')) {
      assert.strictEqual(isPng, false, `${name} is an .ico despite the extension`);
    } else {
      assert.strictEqual(isPng, true, `${name} decodes to a real PNG`);
    }
  }
}

{
  // WHICH PAYLOAD BELONGS TO WHICH NAME.
  //
  // Everything above is about the table's shape: every value is a well-formed base64 PNG, and the names
  // pair up. None of it can see two payloads swapped between their names, or one asset's payload
  // duplicated onto another -- both leave every structural assertion true while shipping the wrong image
  // under the right name. The table is verbatim artifact data, so the only honest oracle is the artifact:
  // the expected `[name, uriLength, sha256(uri).slice(0, 16)]` triples below were computed from
  // `test.js` line 14457 (the single 47KB line that holds the whole table) and are written here as
  // literals. They are NOT derived from `src/cursorAssets.js`, so the module cannot vouch for itself.
  const EXPECTED_ASSETS = [
  ['Arrow-ne.png', 402, 'c5b9f65948bd3211'],
  ['Arrow-neDM.png', 566, '89c94f2e67a47d19'],
  ['Arrow-nw.png', 390, '81927533599c3379'],
  ['Arrow-nwDM.png', 462, 'ed797cb37f3dbd0a'],
  ['Arrow-se.png', 398, '3296343f5a22ebef'],
  ['Arrow-seDM.png', 502, 'b932bd86237e45f5'],
  ['Arrow-sw.png', 402, '34d68ce8b7987d3d'],
  ['Arrow-swDM.png', 578, '0a94cf8b77eaecf8'],
  ['Arrow.png', 650, '6971bdc25c80900d'],
  ['ArrowDM.png', 1114, 'b91d65c1259a80b9'],
  ['Hand.png', 850, '865804bbf23f20dd'],
  ['HandDM.png', 1298, '09b4064cdac47206'],
  ['Nav-Control-Head.png', 2742, '4084dca29bcda0d0'],
  ['Nav-Control-HeadDM.png', 6518, '0f758867b78acd80'],
  ['Nav-Control-Short-Zoom.png', 1890, '9c7698f17b7a6aeb'],
  ['Nav-Control-Short-ZoomDM.png', 3810, 'bc1e6f8eb872f3b0'],
  ['Nav-Control-Zoom.png', 2314, 'f5a8c52c8891935e'],
  ['Nav-Control-ZoomDM.png', 6074, '6c7e23352358b385'],
  ['Slider.png', 254, '3e436954610f5cc7'],
  ['SliderDM.png', 350, '297728800f2f132f'],
  ['TBFit.png', 738, 'd38ec1fb062fb2a6'],
  ['TBFitDM.png', 1086, '77e1da769309d752'],
  ['TBNext.png', 758, 'e7e5d4678b1b4917'],
  ['TBNextDM.png', 1078, 'cc8f2b1c5c6ee9f3'],
  ['TBPause.png', 662, 'da1b8c27016767bc'],
  ['TBPauseDM.png', 926, 'a3fa4e4554a4fb8f'],
  ['TBPlay.png', 734, 'fb32d753082116e4'],
  ['TBPlayDM.png', 1118, '64145f23fe2a4cb8'],
  ['TBPlayExtend.png', 746, 'ba5e738000f7e0a3'],
  ['TBPlayExtendDM.png', 1042, '931fa8e598f004ee'],
  ['TBPrev.png', 754, 'eddb161e9947ec64'],
  ['TBPrevDM.png', 1078, '412eba7fdefc3719'],
  ['TBZoomIn.png', 902, 'd1ce8346ac77fc4a'],
  ['TBZoomInDM.png', 926, '6187c8eee100dc5a'],
  ['TBZoomOut.png', 882, '6ecaacd680239086'],
  ['TBZoomOutDM.png', 914, '8a0ef148fd3dcf26'],
  ['openhand.png', 458, '8c0c76cf7cf5c2cd'],
  ];
  assert.strictEqual(EXPECTED_ASSETS.length, 37);
  assert.deepStrictEqual(CURSOR_ASSET_NAMES, EXPECTED_ASSETS.map(([name]) => name),
    'names and their declaration order, as the artifact has them');
  for (const [name, uriLength, digest] of EXPECTED_ASSETS) {
    const uri = CURSOR_ASSETS[name];
    assert.strictEqual(typeof uri, 'string', `${name} is present`);
    assert.strictEqual(uri.length, uriLength, `${name} data URI length`);
    assert.strictEqual(
      createHash('sha256').update(uri).digest('hex').slice(0, 16), digest,
      `${name} carries the artifact's own payload`,
    );
  }
}

console.log('MODULE: all assertions passed');
