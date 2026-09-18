/**
 * Persisted regression suite for the link-rendering, export-plumbing and WebGL modules.
 *
 * ### Why this exists
 * The per-module protocol was: write a smoke suite, mutation-test it, then **delete** the suite. That
 * was defensible while one agent owned the tree — the suite's value was in driving the port, and
 * `GAPS.md` recorded what it proved.
 *
 * It is not defensible now. A second session is writing to this workspace and editing shared
 * dependencies (`coreUtils.js`, `color.js`, `constants.js`, `primitiveFactory.js`), there is no git
 * here, and seven verified modules had **no** persisted test between them. `linkClipping.js` was
 * already modified by the other session; that change turned out to be comment-only, but nothing
 * would have caught it if it had not been.
 *
 * ### What is in here
 * Only assertions that **mutation testing proved load-bearing** — each one killed a mutant that
 * would otherwise have survived. This is not a rewrite of the deleted suites; it is the subset whose
 * failure means real breakage. Provably-equivalent behaviours are deliberately left out, and noted
 * in `GAPS.md` instead.
 *
 * `componentBuilder.js` is **not** covered: it needs a sizeable DOM stub, and doing it justice is a
 * task of its own rather than something to squeeze in here. That is a known gap.
 *
 * Run: node regression.mjs
 */
import assert from 'node:assert';
import {
  bandExitFraction, rayExitFraction, boxBandExitFraction, circleExitFraction,
  shapesExitFractionShrunkAndShifted, endpointClipFraction, endpointClipFractionShrunk,
} from '../src/links/linkClipping.js';
import {
  trimLinkEnds, backOffForArrowhead, uprightTextAngle, accumulateEditRegion, tightModeInset,
} from '../src/links/linkEndpoints.js';
import { emitHiddenLink, emitLinkLabel } from '../src/links/linkPrimitives.js';
import { INTERNAL_API_TOKEN, installInternalApiHandle, readInternalApi } from '../src/chart/apiHandle.js';
import { createWebglScene, buildDrawList } from '../src/webgl/webglSceneState.js';
import { createWebglCamera } from '../src/webgl/webglCamera.js';
import {
  COMPASS_ALIGNMENTS, alignOffset, positionLabel, stackLabelOffsets, marginOffset,
  labelId, indexedLabelId, labelSpecs, verticalLabelOffset, horizontalLabelOffset,
  resolveVertical, resolveHorizontal, resolveAlignment, stretchAxis,
} from '../src/text/labelAlignment.js';
import {
  growDirectionFor, circleEdgeOffset, rectEdgeOffset, compassGlyphOffset, glyphOffset,
} from '../src/text/glyphPlacement.js';
import { describeDonut } from '../src/render/donutRing.js';
import { throwChartDestroyed } from '../src/chart/chartRegistry.js';
import { buildBubbleDescriptor } from '../src/render/bubbleRendering.js';
import { createLabel } from '../src/text/labelObject.js';
import { effectiveScaleFactor, hasUsableDimensions } from '../src/layout-core/nodeShape.js';
import { measureText as measureTextForLabel } from '../src/chart/textMeasurement.js';
import { NAMED_COLORS } from '../src/core/color.js';
import {
  describeGlyphWidget, glyphOffsetsAndSelfLink, describeNodeGlyphs, describeBubbleGlyphs,
} from '../src/render/glyphWidgets.js';
import { glyphRadius } from '../src/text/glyphSizing.js';
import { LinkShape, ID_SUFFIX_SEPARATOR, STYLE, COMPASS_DIRECTIONS, PrimitiveType } from '../src/core/constants.js';
import { LABEL_BOX_DEFAULTS } from '../src/items/styleProperties.js';

let failures = 0;
function group(name) { console.log(name); }
function check(label, run) {
  try {
    run();
    console.log(`  ok    ${label}`);
  } catch (error) {
    failures++;
    console.log(`  FAIL  ${label}\n        ${error.message}`);
  }
}
const close = (a, b, m, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) < eps, `${m}: expected ~${b}, got ${a}`);

// ===========================================================================
group('linkClipping');

check('the clip band is HALF the thickness, not the thickness', () => {
  // Only a box clear of but near the centre line can tell these apart. Box near edge at 0.3
  // normalised: a half-band of 0.2 misses it, 0.4 catches it.
  const box = { x1: 0, y1: 3, x2: 2, y2: 5 };
  assert.strictEqual(boxBandExitFraction(4, 10, 0, 1, box, 0, 0), -Infinity, 'missed at t=4');
  close(boxBandExitFraction(8, 10, 0, 1, box, 0, 0), 0.2, 'caught at t=8');
});

check('crossings are filtered with >= 0, so an exact-zero crossing counts', () => {
  // Origin on a box corner yields THREE non-negative crossings, which matches neither the
  // one- nor two-crossing branch, so the function gives up.
  assert.strictEqual(
    rayExitFraction(10, 0, 1, { x1: 0, y1: 0, x2: 2, y2: 1 }, 0, 0), -Infinity,
    'origin on a corner has no usable answer');
});

check('the circle solves for the FAR root', () => {
  close(circleExitFraction(10, 0, 1, 1, 5, 0), 0.6, 'exits at x=6, not enters at x=4');
});

check('the shrunk-radius guard is not redundant: radius is squared', () => {
  // Without `boundingRadius > shrink`, a radius of 1 shrunk by 4 would clip as radius 3.
  assert.strictEqual(
    endpointClipFractionShrunk(10, 0, 1, 1, [{ r: 1, cx: 1, cy: 0 }], 0, 0, 0, 0, 4), -Infinity,
    'an over-shrunk radius must not clip via its absolute value');
});

check('shape shrink is strictly greater-than', () => {
  assert.strictEqual(
    shapesExitFractionShrunkAndShifted(10, 0, 1, [{ r: 2, cx: 4, cy: 0 }], 0, 0, 0, 0, 2),
    -Infinity, 'radius equal to shrink is skipped');
});

check('a band edge outside the band contributes nothing', () => {
  assert.strictEqual(bandExitFraction(0.1, 10, 0, 1, 0, 0, 0, 5, 10, 6), -Infinity, 'above');
  assert.strictEqual(bandExitFraction(0.1, 10, 0, 1, 0, 0, 0, -5, 10, -6), -Infinity, 'below');
});

check('endpointClipFraction returns 0, not -Infinity, when nothing clips', () => {
  assert.strictEqual(endpointClipFraction(0, 10, 0, 0, null, 0, 0), 0,
    'routing uses the result directly, so it must be a usable trim');
});

// ===========================================================================
group('linkEndpoints');

const bareNode = (x, y, radius) => ({ x, y, _sx: x, _sy: y, _c: radius, _cl: null });
const view = { unzoom: 1 };

check('the visibility floor is min(6px, 10%) -- the fraction RELAXES short links', () => {
  // 60px remaining on a 1000px link is only 6% but ten times the pixel floor, so it draws.
  // If the 10% were a requirement rather than a cap, this would skip.
  assert.strictEqual(
    trimLinkEnds(0, 0, 1000, 0, 1, 1, bareNode(0, 0, 470), bareNode(1000, 0, 470),
      false, false, 0, 0, view, {}).skip,
    false, '60px on a 1000px link draws');
  // Below 60px the cap takes over, so a link may draw with LESS than 6px showing.
  assert.strictEqual(
    trimLinkEnds(0, 0, 30, 0, 1, 1, bareNode(0, 0, 13), bareNode(30, 0, 13),
      false, false, 0, 0, view, {}).skip,
    false, '4px on a 30px link draws under the 10% cap');
});

check('two arrowheads demand strictly more clearance than one', () => {
  const args = [0, 0, 26, 0, 1, 1, bareNode(0, 0, 6), bareNode(26, 0, 6)];
  const opts = [0, 0, view, { arrows: 'normal' }];
  assert.strictEqual(trimLinkEnds(...args, true, false, ...opts).skip, false, 'one fits');
  assert.strictEqual(trimLinkEnds(...args, true, true, ...opts).skip, true, 'two do not');
});

check('the target end is measured along the REVERSED direction', () => {
  const near = { x: 200, y: 0, _sx: 200, _sy: 0, _c: 0, _cl: [{ r: 5, cx: -20, cy: 0 }] };
  const far = { x: 200, y: 0, _sx: 200, _sy: 0, _c: 0, _cl: [{ r: 5, cx: 20, cy: 0 }] };
  close(trimLinkEnds(0, 0, 200, 0, 0, 1, bareNode(0, 0, 0), near,
    false, false, 0, 0, view, {}).cx2, 175, 'approach-side shape clips');
  close(trimLinkEnds(0, 0, 200, 0, 0, 1, bareNode(0, 0, 0), far,
    false, false, 0, 0, view, {}).cx2, 200, 'shape beyond the node does not');
});

check('the dead fifteenth parameter still works, for the lost call site', () => {
  const node = { x: 0, y: 0, _sx: 0, _sy: 0, _c: 0, _cl: [{ x1: 0, y1: 12, x2: 20, y2: 30 }] };
  const target = bareNode(200, 0, 0);
  const opts = { tight: true };
  close(trimLinkEnds(0, 0, 200, 0, 60, 1, node, target, true, false, 0, 0, view, opts).cx1,
    20, 'full band catches the offset box');
  close(trimLinkEnds(0, 0, 200, 0, 60, 1, node, target, true, false, 0, 0, view, opts, 61).cx1,
    0, 'a differing thickness collapses the band to the centre line');
});

check('the arrowhead overlap CEILS the width divisor', () => {
  close(backOffForArrowhead(0, 0, 100, 0, 10, 9).x, 8, 'width 9 gives an overlap of 2, not 1');
});

check('the upright-angle bounds are asymmetric, so both verticals render alike', () => {
  close(uprightTextAngle(Math.PI / 2), Math.PI / 2, '+90 stays');
  close(uprightTextAngle(-Math.PI / 2), Math.PI / 2, '-90 flips to +90');
  assert.strictEqual(uprightTextAngle(Math.PI / 2), uprightTextAngle(-Math.PI / 2),
    'a link crossing vertical must not snap');
});

check('edit regions UNION rather than replace', () => {
  const item = {};
  accumulateEditRegion(item, { x1: 0, y1: 0, x2: 10, y2: 4 }, 12, true, {});
  accumulateEditRegion(item, { x1: 1, y1: 1, x2: 2, y2: 2 }, 12, true, {});
  assert.deepStrictEqual(item._edit,
    [{ fs: 12, x1: 0, y1: 0, x2: 10, y2: 4, hib: false }],
    'an interior box must not shrink the region');
});

check('the clip box pushed for label avoidance is a COPY', () => {
  const box = { x1: 0, y1: 0, x2: 2, y2: 2 };
  const item = { _cl: [] };
  accumulateEditRegion(item, box, 12, true, { avoidLabels: true });
  box.x1 = 999;
  assert.strictEqual(item._cl[0].x1, 0, 'mutating the source must not corrupt the clip list');
});

check('an undefined combo border width falls back to the default, but zero is honoured', () => {
  const combo = (bw) => ({ _combo: { open: true }, oc: bw === undefined ? {} : { bw } });
  assert.strictEqual(tightModeInset({ tight: true }, combo(undefined), false, false, 7), 1,
    'undefined means "not overridden"');
  assert.strictEqual(tightModeInset({ tight: true }, combo(0), false, false, 7), 0,
    'an explicit zero is respected');
});

// ===========================================================================
group('linkPrimitives — emitter argument ORDER');

function recorder() {
  const calls = [];
  const record = (name) => (...args) => calls.push([name, args]);
  return {
    of: (name) => calls.filter((c) => c[0] === name).map((c) => c[1]),
    line: record('line'),
    arc: record('arc'),
    bezier: record('bezier'),
    triangle: record('triangle'),
    text: record('text'),
    setAnchorPosition: record('setAnchorPosition'),
    setHiddenByGenerator: record('setHiddenByGenerator'),
  };
}
const node = (sx, sy) => ({ _sx: sx, _sy: sy });

// This group is the one that caught a real bug: `makeArcBuilder` had `strokeWidth` and `colour2`
// transposed and `id` at the end. Recording calls as argument ARRAYS is what made it visible; a
// shape-only mock could not have seen it.
check('arc argument order', () => {
  const e = recorder();
  emitHiddenLink(e, 'L', false, false, node(0, 0), node(0, 0),
    'red', 'blue', 3, 'arc', 'dashed', 7, 'FLOW', null);
  assert.deepStrictEqual(e.of('arc')[0],
    [0, 0, 0, 0, 0, 'red', 'blue', 3, 'L', 'dashed', false, 7, 'FLOW'],
    'x,y,r,start,end,colour,colour2,width,id,lineStyle,isDonut,offset,flow');
});

check('line argument order', () => {
  const e = recorder();
  emitHiddenLink(e, 'L', false, false, node(0, 0), node(0, 0),
    'red', 'blue', 3, 'straight', 'solid', 0, null, null);
  assert.deepStrictEqual(e.of('line')[0], [0, 0, 0, 0, 'red', 'blue', 3, 'L', 'solid', null],
    'x1,y1,x2,y2,colour,colour2,width,id,lineStyle,flow');
});

check('bezier argument order, and offset is NOT forwarded', () => {
  const e = recorder();
  emitHiddenLink(e, 'L', false, false, node(0, 0), node(0, 0),
    'red', 'blue', 3, 'bezier', 'solid', 99, null, null);
  const [, ...rest] = e.of('bezier')[0];
  assert.deepStrictEqual(rest, ['red', 'blue', 3, 'L', 'solid', null],
    'the 99 offset must not reach the bezier builder');
});

check('arrowheads are tagged with the BODY shape, for all three shapes', () => {
  for (const [shape, expected] of [
    ['straight', LinkShape.Line], ['arc', LinkShape.Arc], ['bezier', LinkShape.Bezier],
  ]) {
    const e = recorder();
    emitHiddenLink(e, 'L', true, true, node(0, 0), node(0, 0),
      'red', 'blue', 3, shape, 'solid', 0, null, null);
    assert.deepStrictEqual(e.of('triangle').map((t) => t[12]), [expected, expected], shape);
  }
});

check('the target arrowhead falls back to the first colour; the source needs no fallback', () => {
  const e = recorder();
  emitHiddenLink(e, 'L', true, true, node(0, 0), node(0, 0),
    'red', undefined, 3, 'straight', 'solid', 0, null, null);
  assert.deepStrictEqual(e.of('triangle').map((t) => t[6]), ['red', 'red'], 'both red');
});

check('anchors are parked OFF-SCREEN, three slots, and stay safe integers', () => {
  const e = recorder();
  emitHiddenLink(e, 'L', false, false, node(0, 0), node(0, 0),
    'red', 'blue', 1, 'straight', 'solid', 0, null, null);
  const anchors = e.of('setAnchorPosition');
  assert.strictEqual(anchors.length, 3, 'three slots');
  assert.deepStrictEqual(anchors.map((a) => a[4]), [0, 1, 2], 'slots 0,1,2');
  assert.ok(anchors[0][1] > 1e9, 'far outside any viewport, not zeroed');
  assert.ok(Number.isSafeInteger(anchors[0][1]), 'and still a safe integer');
});

check('a hidden link still reports its TRUE label midpoint, from screen coordinates', () => {
  const e = recorder();
  const labelItem = { pos: { t: {} } };
  emitHiddenLink(e, 'L', false, false,
    { x: 1000, y: 1000, _sx: 0, _sy: 0 }, { x: 2000, y: 2000, _sx: 100, _sy: 100 },
    'red', 'blue', 1, 'straight', 'solid', 0, null, labelItem);
  close(labelItem.pos.t.lx, 50, 'midpoint of _sx, not of x');
});

check('the shared degenerate curve is frozen (deliberate deviation)', () => {
  const e = recorder();
  emitHiddenLink(e, 'L', false, false, node(0, 0), node(0, 0),
    'red', 'blue', 1, 'bezier', 'solid', 0, null, null);
  assert.throws(() => { 'use strict'; e.of('bezier')[0][0].midpoint = 9; },
    'a shared mutable curve would be a cross-link corruption hazard');
});

check('an empty label emits nothing but still records an edit region', () => {
  const ctx = { font: '', measureText: (s) => ({ width: s.length * 1000 }) };
  const e = recorder();
  const item = {};
  const drawn = emitLinkLabel(ctx, e, [], 0, 0, 'L', true, 'black', 'white', false, item,
    false, false, 999, 0, false, 12, 'Arial', 't', 1, {}, 0);
  assert.strictEqual(drawn, false, 'not drawn');
  assert.strictEqual(e.of('text').length, 0, 'no primitive');
  assert.strictEqual(item._edit.length, 1, 'but clicking there still starts an edit');
});

check('a label box is ONE font size tall regardless of line count', () => {
  const ctx = { font: '', measureText: (s) => ({ width: s.length * 1000 }) };
  const e = recorder();
  emitLinkLabel(ctx, e, ['aa', 'bb', 'cc'], 0, 0, 'L', false, 'black', 'white', false, null,
    false, false, 999, 20, false, 10, 'Arial', 't', 1, {}, 0);
  const [, y1, , y2] = e.of('text')[0].slice(13, 17);
  close(y2 - y1, 10, 'the box describes the first line, not the block');
});

// ===========================================================================
group('apiHandle');

check('the token literal is a wire contract', () => {
  assert.strictEqual(INTERNAL_API_TOKEN, 'ggwp',
    'chartControl.js and external callers depend on this exact value');
});

check('the token comparison is strict', () => {
  const pub = {};
  const internal = { real: true };
  installInternalApiHandle(pub, internal);
  assert.strictEqual(pub.toString(INTERNAL_API_TOKEN), internal, 'the token unlocks');
  assert.strictEqual(pub.toString({ toString: () => 'ggwp' }), '[object Object]',
    'an object that stringifies to the token must NOT unlock the api');
  assert.strictEqual(pub.toString(new String('ggwp')), '[object Object]', 'nor a boxed String');
});

check('the accessor is locked and hidden', () => {
  const pub = { a: 1 };
  installInternalApiHandle(pub, {});
  const d = Object.getOwnPropertyDescriptor(pub, 'toString');
  assert.deepStrictEqual([d.enumerable, d.writable, d.configurable], [false, false, false],
    'nothing may swap the accessor out');
  assert.deepStrictEqual(Object.keys(pub), ['a'], 'hidden from enumeration');
});

check('the override is camouflaged: zero arity, native-looking source', () => {
  const pub = {};
  installInternalApiHandle(pub, {});
  assert.strictEqual(pub.toString.length, 0, 'a named parameter would be detectable');
  assert.ok(String(pub.toString).includes('[native code]'), 'prints as native');
});

check('readInternalApi returns undefined for an object without the accessor', () => {
  assert.strictEqual(readInternalApi({}), undefined,
    'a plain toString returns a string, which must not be mistaken for an api');
});

// ===========================================================================
group('webglSceneState');

const layer = (path, extra = {}) => ({
  path, bg: false, isOverviewImage: false, shadowType: 0,
  overview: false, useView: false, alwaysUpdate: false, ...extra,
});
function fakeStack(script, walkState = { bg: false }) {
  return {
    seen: [],
    forEach(onPrimitive, onLayer, mayReuse, alwaysFalse) {
      this.seen.push([mayReuse, alwaysFalse]);
      for (const [kind, value] of script) {
        if ('layer' === kind) onLayer(value, walkState);
        else onPrimitive(value);
      }
    },
  };
}
const OPTS = { backgroundAlpha: 0.5 };

check('a rebuild empties the scene list IN PLACE and returns a different array', () => {
  const scene = createWebglScene({}, null);
  const stale = scene.layersToDraw;
  stale.push({ id: 'old' });
  const list = buildDrawList(fakeStack([['layer', layer('a')]]), scene, 2, OPTS);
  assert.strictEqual(stale.length, 0, 'the old array is truncated');
  assert.notStrictEqual(list, scene.layersToDraw, 'the caller must store the result');
});

check('the incremental path reuses descriptors and resets only the counter', () => {
  const scene = createWebglScene({}, null);
  const d = { id: 'a', primitives: ['stale', 'stale', 'stale'], numOfPrimitives: 3 };
  scene.allLayers.set('a', d);
  scene.layersToDraw = [d];
  const stack = fakeStack([['layer', layer('a')], ['prim', 'n1']]);
  const list = buildDrawList(stack, scene, 1, OPTS);
  assert.strictEqual(list[0], d, 'descriptors are shared, not cloned');
  assert.strictEqual(d.numOfPrimitives, 1, 'counter reset then advanced');
  assert.strictEqual(d.primitives.length, 3, 'the stale tail survives behind the counter');
  assert.deepStrictEqual(stack.seen[0], [true, false], 'the walker is told it may reuse');
});

check('the framebuffer handoff lands on the LAST BACKGROUND layer', () => {
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([
    ['layer', layer('bg1', { bg: true })], ['layer', layer('bg2', { bg: true })],
    ['layer', layer('fg')], ['layer', layer('fg2')],
  ], { bg: true }), scene, 2, OPTS);
  assert.deepStrictEqual(list.map((l) => l.drawFramebuffer), ['bg', 'bg', '', ''],
    'background layers draw INTO bg');
  // Note the null: the handoff block runs for every non-background layer, so once the pending
  // slot is consumed each later layer writes null over its predecessor's empty string.
  assert.deepStrictEqual(list.map((l) => l.useFramebuffer), ['', 'bg', null, ''],
    'handoff on the last bg layer, and the documented null overwrite after it');
});

check('a trailing pending framebuffer lands on the last layer', () => {
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([
    ['layer', layer('bg1', { bg: true })], ['layer', layer('bg2', { bg: true })],
  ], { bg: true }), scene, 2, OPTS);
  assert.strictEqual(list[1].useFramebuffer, 'bg', 'all-background walk still composites');
});

check('a primitive arriving before any layer is silently discarded', () => {
  const scene = createWebglScene({}, null);
  const list = buildDrawList(fakeStack([
    ['prim', 'orphan'], ['layer', layer('a')], ['prim', 'kept'],
  ]), scene, 2, OPTS);
  assert.deepStrictEqual(list[0].primitives, ['kept'], 'the seed placeholder is never emitted');
});

// ===========================================================================
group('webglCamera');

const at = (m, row, col) => m[col * 4 + row];

check('the matrix is column-major: a pan writes indices 12 and 13', () => {
  const camera = createWebglCamera();
  camera.pan(6, 8);
  const m = camera.get();
  assert.deepStrictEqual([m[12], m[13], m[3], m[7]], [6, 8, 0, 0],
    'writing 3 and 7 instead would shear the whole scene');
});

check('pan pushes the offset through the current basis', () => {
  const camera = createWebglCamera();
  camera.zoom(2);
  camera.pan(10, 20);
  assert.deepStrictEqual([at(camera.get(), 0, 3), at(camera.get(), 1, 3)], [20, 40],
    'a drag must feel consistent at any zoom');
});

check('zoom is CUMULATIVE on the matrix but ABSOLUTE on the reported level', () => {
  const camera = createWebglCamera();
  camera.zoom(2);
  camera.zoom(2);
  assert.strictEqual(at(camera.get(), 0, 0), 4, 'matrix scale multiplies');
  assert.strictEqual(camera.getZoomLevel(), 2, 'the level is overwritten');
  // This inconsistency is why getZoomLevel must not be derived from the matrix.
});

check('get() hands out the LIVE array, not a copy', () => {
  const camera = createWebglCamera();
  const first = camera.get();
  camera.pan(3, 4);
  assert.strictEqual(camera.get(), first, 'copying 16 floats per shader per frame is a real cost');
});

check('the transform is a Float32Array', () => {
  assert.ok(createWebglCamera().get() instanceof Float32Array, 'uniformMatrix4fv requires it');
});

check('two cameras share no state', () => {
  const a = createWebglCamera();
  const b = createWebglCamera();
  a.zoom(5);
  a.pan(10, 20);
  assert.deepStrictEqual([...b.get()],
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 'the renderer builds one per frame setup');
});

// ===========================================================================
group('cross-module: the emitter contract');

check('arc, line and bezier share the colour/colour2/width/id prefix', () => {
  // The invariant that makes the builders readable, and whose violation was the
  // `makeArcBuilder` bug. Asserted structurally so a future edit to one builder that breaks
  // the family resemblance fails here.
  const e = recorder();
  emitHiddenLink(e, 'ID', false, false, node(0, 0), node(0, 0),
    'C1', 'C2', 7, 'arc', 'LS', 0, null, null);
  const arc = e.of('arc')[0];
  assert.deepStrictEqual(arc.slice(5, 10), ['C1', 'C2', 7, 'ID', 'LS'], 'arc prefix');
  const e2 = recorder();
  emitHiddenLink(e2, 'ID', false, false, node(0, 0), node(0, 0),
    'C1', 'C2', 7, 'straight', 'LS', 0, null, null);
  assert.deepStrictEqual(e2.of('line')[0].slice(4, 9), ['C1', 'C2', 7, 'ID', 'LS'], 'line prefix');
  const e3 = recorder();
  emitHiddenLink(e3, 'ID', false, false, node(0, 0), node(0, 0),
    'C1', 'C2', 7, 'bezier', 'LS', 0, null, null);
  assert.deepStrictEqual(e3.of('bezier')[0].slice(1, 6), ['C1', 'C2', 7, 'ID', 'LS'],
    'bezier prefix');
});

check('arrowhead ids join with the shared sub-id separator', () => {
  const e = recorder();
  emitHiddenLink(e, 'L', true, true, node(0, 0), node(0, 0),
    'red', 'blue', 1, 'straight', 'solid', 0, null, null);
  assert.deepStrictEqual(e.of('triangle').map((t) => t[10]),
    [`L${ID_SUFFIX_SEPARATOR}a1`, `L${ID_SUFFIX_SEPARATOR}a2`],
    'a link must keep its arrowhead identity across the hidden/visible boundary');
});

check('label padding comes from the shared style table', () => {
  const ctx = { font: '', measureText: (s) => ({ width: s.length * 1000 }) };
  const e = recorder();
  emitLinkLabel(ctx, e, ['x'], 0, 0, 'L', false, 'black', 'white', false, null,
    false, false, 999, 10, false, 10, 'Arial', 't', 3, {}, 0);
  assert.strictEqual(e.of('text')[0][18], STYLE.wmargin * 3, 'wmargin times the scale');
});

// ===========================================================================
group('labelAlignment');

const alignNode = { width: 100, height: 40 };

check('alignOffset is centre-relative, and the two edges mirror each other', () => {
  assert.strictEqual(alignOffset('centre', 100, 20, 5), 0, 'centre ignores the offset');
  assert.strictEqual(alignOffset('middle', 100, 20, 5), 0, 'both spellings');
  close(alignOffset('right', 100, 20, 0), 40, 'flush right');
  close(alignOffset('left', 100, 20, 0), -40, 'flush left');
  assert.strictEqual(alignOffset('right', 100, 20, 7), -alignOffset('left', 100, 20, 7),
    'a positive offset insets from whichever edge was chosen');
});

check('a numeric alignment is a nudge from the NEAR edge, and non-finite contributes nothing', () => {
  close(alignOffset(10, 100, 20, 0), -30, 'ten right of flush-left, not absolute');
  close(alignOffset(NaN, 100, 20, 0), -40, 'NaN behaves as plain left');
  close(alignOffset(Infinity, 100, 20, 0), -40, 'Infinity too');
});

check('the first label corrects for its own height; later labels ignore vertical alignment', () => {
  const tall = positionLabel({ horizontal: 'centre', vertical: 'middle' }, { y2: 0 }, true,
    { width: 20, height: 20 }, 12, alignNode);
  close(tall.y, 4, 'half of (height - lineHeight), so baselines line up');
  const later = positionLabel({ horizontal: 'right', vertical: 'top' }, { y2: 30 }, false,
    { width: 20, height: 10 }, 12, alignNode);
  close(later.y, 35, 'stacks below its predecessor regardless of the vertical');
  close(later.x, alignOffset('right', 100, 20, 0), 'but the horizontal still applies');
});

check('a lone label short-circuits UNLESS it is edge-aligned', () => {
  for (const a of [undefined, { horizontal: 'centre' }, { horizontal: 'outside-left' }]) {
    assert.deepStrictEqual(stackLabelOffsets(a, [20], 10, 12, alignNode), [{ dx: 0, dy: 0 }],
      `short-circuits for ${JSON.stringify(a)}`);
  }
  for (const a of [{ horizontal: 'left' }, { vertical: 'bottom' }]) {
    const [only] = stackLabelOffsets(a, [20], 10, 12, alignNode);
    assert.ok(0 !== only.dx || 0 !== only.dy, `still positioned for ${JSON.stringify(a)}`);
  }
});

check('the stack alignment defaults are only reachable with multiple labels', () => {
  // Without them an absent alignment would fall through to flush-left/flush-top and shift the
  // whole stack into the node's corner.
  const centred = stackLabelOffsets(undefined, [20, 30], 10, 10, alignNode);
  assert.deepStrictEqual(centred.map((o) => o.dx), [0, 0], 'horizontal defaults to centre');
  close(centred[0].dy, 0, 'vertical defaults to middle');
});

check('margins: near edges positive, far edges negative, otherwise split', () => {
  const m = { top: 4, right: 8, bottom: 12, left: 16 };
  assert.deepStrictEqual(marginOffset({ horizontal: 'left', vertical: 'top' }, m),
    { dx: 16, dy: 4 }, 'near');
  assert.deepStrictEqual(marginOffset({ horizontal: 'right', vertical: 'bottom' }, m),
    { dx: -8, dy: -12 }, 'far');
  assert.deepStrictEqual(marginOffset(undefined, m), { dx: 4, dy: -4 },
    'asymmetric margins still shift a centred label');
});

check('an indexed label id can never collide with the primary one', () => {
  const primary = labelId('n1');
  for (const index of [0, 1, 99, '', 'x']) {
    assert.notStrictEqual(indexedLabelId('n1', index), primary, `index ${JSON.stringify(index)}`);
  }
});

check('labelSpecs: empty string is no label; strings get defaults, objects do not', () => {
  assert.deepStrictEqual(labelSpecs({ t: '' }), [], 'empty string is "no label"');
  const fromString = labelSpecs({ t: 'hello' });
  assert.deepStrictEqual(fromString[0].margin, LABEL_BOX_DEFAULTS.margin, 'string is defaulted');
  assert.deepStrictEqual(labelSpecs({ t: { t: 'hello' } }), [{ t: 'hello' }],
    'an object spec is expected to be complete and is not defaulted');
  assert.deepStrictEqual(labelSpecs({ t: [{ t: 'a' }, null, { t: 'b' }] }),
    [{ t: 'a' }, { t: 'b' }], 'nullish entries dropped');
});

check('the outside keywords are the only place they become geometry', () => {
  close(verticalLabelOffset('outside-top', 20, 0, 40), -30, 'above');
  close(verticalLabelOffset('outside-bottom', 20, 0, 40), 30, 'below');
  assert.strictEqual(verticalLabelOffset('outside-top', 20, 99, 40), -30,
    'the offset does not apply to them');
  assert.strictEqual(verticalLabelOffset(NaN, 20, 0, 40), 0, 'a NaN vertical yields no offset');
  assert.strictEqual(verticalLabelOffset('next', 20, 0, 40), 0, 'nor does an unresolved next');
});

check('the continue-the-column case needs BOTH next AND verticalWasUndefined', () => {
  const box = { x1: 10, x2: 50 };
  const base = { horizontal: 'outside-left' };
  close(horizontalLabelOffset({ ...base, vertical: 'next', verticalWasUndefined: true },
    20, 0, 100, box), 30, 'centres on the box');
  close(horizontalLabelOffset({ ...base, vertical: 'next', verticalWasUndefined: false },
    20, 0, 100, box), -60, 'an explicit next keeps the ordinary outside placement');
  close(horizontalLabelOffset({ ...base, vertical: 'middle', verticalWasUndefined: true },
    20, 0, 100, box), -60, 'and a non-next vertical does too');
});

check('a NaN alignment counts as UNDEFINED, so it gets the inferred placement', () => {
  // An earlier transcription of mine had this arm inverted, and every non-NaN input agreed --
  // so nothing but NaN would have caught it.
  assert.strictEqual(resolveVertical({ vertical: NaN }, false, null).verticalWasUndefined, true,
    'NaN vertical');
  assert.strictEqual(resolveHorizontal({ horizontal: NaN }, 'middle', null)
    .horizontalWasUndefined, true, 'NaN horizontal');
  assert.strictEqual(resolveVertical({ vertical: 0 }, false, null).verticalWasUndefined, false,
    'but zero is a real value');
});

check('a compass point counts as DEFINED and carries no inference flags', () => {
  for (const dir of COMPASS_DIRECTIONS) {
    assert.strictEqual(resolveVertical(dir, false, null).verticalWasUndefined, false, dir);
  }
  const resolved = resolveAlignment('se', true, null);
  assert.deepStrictEqual(resolved, COMPASS_ALIGNMENTS.se, 'exactly the table entry');
  assert.strictEqual(resolved.verticalWasUndefined, undefined, 'nothing was inferred');
});

check('inherit collapses to initial only when there is nothing to inherit from', () => {
  assert.strictEqual(resolveVertical({ vertical: 'inherit' }, false, null).vertical, 'middle',
    'no previous label');
  const previous = { isOutside: () => false, getPosition: () => ({ vertical: 'middle' }) };
  assert.strictEqual(resolveVertical({ vertical: 'inherit' }, false, previous).vertical,
    'inherit', 'a previous label exists');
});

check('both axes saying next collapses to inherit', () => {
  assert.strictEqual(resolveHorizontal({}, 'next',
    { getPosition: () => ({ vertical: 'top' }) }).horizontal, 'inherit', 'next + next');
  assert.strictEqual(resolveHorizontal({ horizontal: 'next' }, 'middle', null).horizontal,
    'next', 'a next horizontal alone stays next');
});

check('a column is only continued when the previous label shares this vertical', () => {
  assert.strictEqual(resolveHorizontal({}, 'middle',
    { getPosition: () => ({ vertical: 'middle' }) }).horizontal, 'next', 'matching');
  assert.strictEqual(resolveHorizontal({}, 'middle',
    { getPosition: () => ({ vertical: 'top' }) }).horizontal, 'centre', 'mismatched');
});

check('stretchAxis precedence, and the inference flags changing the outcome', () => {
  assert.strictEqual(stretchAxis({ vertical: 'middle' }, 'stretch', 'middle', 'left', true),
    'none', 'suppressed wins');
  assert.strictEqual(stretchAxis(undefined, 'fit', 'middle', 'centre', false), 'vertical',
    'no alignment defaults to vertical');
  assert.strictEqual(stretchAxis({ vertical: 'outside-top', horizontal: 'centre' },
    'fit', 'middle', 'left', false), 'none', 'an outside axis leaves no box to fill');
  const inferred = { vertical: 'middle', horizontal: 'left', verticalWasUndefined: true,
    horizontalWasUndefined: false };
  const explicit = { ...inferred, verticalWasUndefined: false };
  assert.strictEqual(stretchAxis(inferred, 'fit', 'middle', 'centre', false), 'horizontal',
    'a named side placement with an inferred vertical spreads across');
  assert.notStrictEqual(stretchAxis(inferred, 'fit', 'middle', 'centre', false),
    stretchAxis(explicit, 'fit', 'middle', 'centre', false),
    'the flags decide between two otherwise identical alignments');
  assert.strictEqual(stretchAxis(explicit, 'fit', 'middle', 'left', false), 'horizontal',
    'middle + side is horizontal');
  assert.strictEqual(stretchAxis(explicit, 'fit', 'middle', 'centre', false), 'vertical',
    'middle + centre is vertical');
});

// ===========================================================================
group('glyphPlacement');

const CIRCLE_SHAPE = { isRect: false, isOpenCombo: false };
const RECT_SHAPE = { isRect: true, isOpenCombo: false };
const COMBO_SHAPE = { isRect: false, isOpenCombo: true };
const NO_ADJUST = { dx: 0, dy: 0 };

check('degrees are clockwise from north, and screen y is negated', () => {
  close(circleEdgeOffset(0, 10).gdy, -10, 'north is ABOVE centre');
  close(circleEdgeOffset(90, 10).gdx, 10, 'east is right, so degrees run clockwise');
  close(circleEdgeOffset(180, 10).gdy, 10, 'south is below');
  close(circleEdgeOffset(270, 10).gdx, -10, 'west is left');
});

check('every rectangle angle lands exactly ON the outline', () => {
  // The property that catches an axis swap, which mirrors results on any non-square box while
  // still looking plausible. I shipped that swap once; this is what would have caught it.
  const hw = 40;
  const hh = 20;
  for (const degrees of [0, 15, 45, 63.43494882292201, 90, 135, 180, 225, 270, 315, 350]) {
    const { gdx, gdy } = rectEdgeOffset(degrees, hw, hh, 0);
    const onEdge = Math.abs(Math.abs(gdx) - hw) < 1e-9 || Math.abs(Math.abs(gdy) - hh) < 1e-9;
    assert.ok(onEdge, `${degrees} deg on an edge, got (${gdx}, ${gdy})`);
    assert.ok(Math.abs(gdx) <= hw + 1e-9 && Math.abs(gdy) <= hh + 1e-9, `${degrees} deg inside`);
  }
});

check('aspect ratio decides which edge a diagonal ray leaves through', () => {
  close(rectEdgeOffset(45, 40, 20, 0).gdy, -20, 'a WIDE box sends 45 deg out of the top');
  close(rectEdgeOffset(45, 20, 40, 0).gdx, 20, 'a TALL box sends it out of the side');
  const square = rectEdgeOffset(45, 20, 20, 0);
  close(square.gdx, 20, 'a square sends it to the corner');
  close(square.gdy, -20, 'on both axes');
});

check('the vertical-ray guards give EXACTLY zero, and are about precision not overflow', () => {
  assert.strictEqual(rectEdgeOffset(90, 40, 20, 0).gdy, 0, 'due east exactly centred');
  assert.strictEqual(rectEdgeOffset(270, 40, 20, 0).gdy, 0, 'due west exactly centred');
  assert.ok(Number.isFinite(Math.tan(Math.PI / 2)),
    'Math.tan(PI/2) is finite, so the unguarded value is ~1e-15, not Infinity');
});

check('an inset moves the point radially outward by exactly that much', () => {
  const bare = rectEdgeOffset(30, 40, 20, 0);
  const inset = rectEdgeOffset(30, 40, 20, 5);
  close(Math.hypot(inset.gdx - bare.gdx, inset.gdy - bare.gdy), 5, 'by the inset');
  assert.ok(Math.hypot(inset.gdx, inset.gdy) > Math.hypot(bare.gdx, bare.gdy), 'outward');
});

check('grow direction: both poles are centre, the boundaries exclusive', () => {
  assert.strictEqual(growDirectionFor(0), 'centre', 'north has no side');
  assert.strictEqual(growDirectionFor(180), 'centre', 'nor south');
  assert.strictEqual(growDirectionFor(90), 'right', 'east');
  assert.strictEqual(growDirectionFor(270), 'left', 'west');
});

check('the sqrt2 diagonal correction makes all eight compass points equidistant', () => {
  const cardinal = compassGlyphOffset('n', 20, 20, NO_ADJUST, false, CIRCLE_SHAPE, 0);
  const corner = compassGlyphOffset('ne', 20, 20, NO_ADJUST, false, CIRCLE_SHAPE, 0);
  close(Math.hypot(cardinal.gdx, cardinal.gdy), Math.hypot(corner.gdx, corner.gdy),
    'cardinals are pushed out to the circle through the corners');
  close(Math.hypot(cardinal.gdx, cardinal.gdy), 20 * Math.SQRT2, 'which is sqrt2 * half-extent');
});

check('the diagonal correction is suppressed for rects, combos and the skip flag', () => {
  close(compassGlyphOffset('n', 20, 20, NO_ADJUST, false, RECT_SHAPE, 0).gdy, -20, 'rect');
  close(compassGlyphOffset('n', 20, 20, NO_ADJUST, false, COMBO_SHAPE, 0).gdy, -20, 'combo');
  close(compassGlyphOffset('n', 20, 20, NO_ADJUST, true, CIRCLE_SHAPE, 0).gdy, -20, 'skipped');
});

check('only a two-character compass position picks up the secondary adjustment', () => {
  const adjust = { dx: 3, dy: 7 };
  close(compassGlyphOffset('ne', 40, 20, adjust, false, RECT_SHAPE, 0).gdx, 43, 'corner adds dx');
  close(compassGlyphOffset('n', 40, 20, adjust, false, RECT_SHAPE, 0).gdy, -20,
    'a cardinal ignores it');
  close(compassGlyphOffset('sw', 40, 20, adjust, false, RECT_SHAPE, 0).gdy, 27,
    'the south/west mirroring happens after the adjustment');
});

check('glyphOffset dispatch: explicit radius, rect, min-extent, corner circle', () => {
  for (const shape of [CIRCLE_SHAPE, RECT_SHAPE, COMBO_SHAPE]) {
    const { gdx, gdy } = glyphOffset('e', 40, 20, 7, false, shape, 0);
    close(Math.hypot(gdx, gdy), 7, 'an explicit radius overrides the geometry');
  }
  close(glyphOffset('e', 40, 20, NaN, false, RECT_SHAPE, 0).gdx, 40,
    'a NaN radius falls through, because the test is isFinite');
  close(Math.hypot(...Object.values(glyphOffset('e', 40, 20, undefined, false, COMBO_SHAPE, 0))
    .filter((v) => 'number' == typeof v)), 20, 'an open combo uses the SMALLER half-extent');
  const plain = glyphOffset('n', 20, 20, undefined, false, CIRCLE_SHAPE, 0);
  close(Math.hypot(plain.gdx, plain.gdy), 20 * Math.SQRT2, 'otherwise the corner circle');
});

check('compass-to-degrees is REAL, not the catalogued signature-9 corruption', () => {
  // `audit:indexof` used to report this site as corrupt with "no legitimate use of this shape
  // exists", and advise unwrapping it. Unwrapping leaves a string where degrees belong and the
  // caller's `Math.cos((90 - value) * PI / 180)` yields NaN, so every compass-positioned glyph
  // would land at NaN. These assertions are the evidence the conversion is doing real work.
  const radius = 10;
  const expected = { n: [0, -radius], e: [radius, 0], s: [0, radius], w: [-radius, 0] };
  for (const [dir, [x, y]] of Object.entries(expected)) {
    const { gdx, gdy } = glyphOffset(dir, 5, 5, radius, false, CIRCLE_SHAPE, 0);
    close(gdx, x, `${dir} x`);
    close(gdy, y, `${dir} y`);
  }
  for (const dir of COMPASS_DIRECTIONS) {
    const { gdx, gdy } = glyphOffset(dir, 5, 5, radius, false, CIRCLE_SHAPE, 0);
    close(Math.hypot(gdx, gdy), radius, `${dir} is on the circle, not at NaN`);
  }
  assert.deepStrictEqual(glyphOffset(90, 5, 5, radius, false, CIRCLE_SHAPE, 0),
    glyphOffset('e', 5, 5, radius, false, CIRCLE_SHAPE, 0),
    '90 degrees and "e" are the same position');
});

// ===========================================================================
group('donutRing');

const donutShape = { halfWidth: 40, halfHeight: 20, bw: 4 };
const donutItem = (donut) => ({ id: 'n1', donut });
const RING_TOP = -Math.PI / 2;
const RING_SEAM = Math.PI / 256;

check('a lone positive value is a full CIRCLE, not an arc', () => {
  const [only] = describeDonut(donutItem({ w: 6, bw: 2, v: [5], c: ['red'] }), donutShape);
  assert.strictEqual(only.type, PrimitiveType.circle, 'one segment has no neighbour to clear');
  assert.strictEqual(only.startAngle, undefined, 'so it has no angles');
  close(only.r, 22, 'radius = min extent + node border - gap');
});

check('the lone segment takes the POSITIVE value\'s colour and index', () => {
  const [only] = describeDonut(
    donutItem({ w: 6, bw: 0, v: [0, 0, 7], c: ['red', 'green', 'blue'] }), donutShape,
  );
  assert.strictEqual(only.border.colour, 'blue', 'not index 0');
  assert.strictEqual(only.id, `n1${ID_SUFFIX_SEPARATOR}do2`, 'and its real index');
});

check('gaps are pixels converted against the ring MID-LINE, not the drawing radius', () => {
  const asymmetric = { halfWidth: 40, halfHeight: 20, bw: 10 };
  const arcs = describeDonut(donutItem({ w: 6, bw: 4, v: [1, 1], c: ['a', 'b'] }), asymmetric);
  close(arcs[0].r, 26, 'drawn at min extent + border - gap');
  close(arcs[1].startAngle - arcs[0].endAngle, 4 / 25,
    'but the gap is measured at min extent + border / 2');
});

check('the ring starts half a gap before top dead centre', () => {
  const gapAngle = 2 / 22;
  const arcs = describeDonut(donutItem({ w: 6, bw: 2, v: [1, 1], c: ['a', 'b'] }), donutShape);
  close(arcs[0].startAngle, RING_TOP + gapAngle / 2, 'so the ring looks symmetric');
});

check('gaps are reserved per POSITIVE value, so a zero consumes none', () => {
  const gapAngle = 2 / 22;
  const arcs = describeDonut(
    donutItem({ w: 4, bw: 2, v: [1, 0, 1], c: ['a', 'b', 'c'] }), donutShape,
  );
  assert.strictEqual(arcs.length, 2, 'the zero draws nothing');
  close(arcs[0].endAngle - arcs[0].startAngle, (2 * Math.PI - gapAngle * 2) / 2,
    'two gaps reserved, not three');
  const covered = arcs.reduce((sum, a) => sum + (a.endAngle - a.startAngle), 0);
  close(covered + gapAngle * 2, 2 * Math.PI, 'segments plus gaps close the circle');
});

check('a zero keeps the surrounding ids and colours on their ORIGINAL indices', () => {
  const arcs = describeDonut(
    donutItem({ w: 4, bw: 0, v: [1, 0, 1], c: ['a', 'b', 'c'] }), donutShape,
  );
  assert.deepStrictEqual(arcs.map((a) => a.id),
    [`n1${ID_SUFFIX_SEPARATOR}do0`, `n1${ID_SUFFIX_SEPARATOR}do2`], 'ids skip the zero');
  assert.deepStrictEqual(arcs.map((a) => a.fill), ['a', 'c'], 'and so do colours');
});

check('the seam overlap applies only when NO gap was asked for', () => {
  const seamed = describeDonut(donutItem({ w: 4, bw: 0, v: [1, 1, 1], c: ['a'] }), donutShape);
  close(seamed[0].startAngle, RING_TOP - RING_SEAM, 'the first segment reaches back');
  close(seamed[1].endAngle - seamed[1].startAngle, (2 * Math.PI) / 3 + RING_SEAM,
    'a middle segment reaches forward');
  const gapAngle = 1 / 22;
  const gapped = describeDonut(donutItem({ w: 4, bw: 1, v: [1, 1, 1], c: ['a'] }), donutShape);
  close(gapped[0].startAngle, RING_TOP + gapAngle / 2, 'with a gap, no overlap at all');
  close(gapped[1].endAngle - gapped[1].startAngle, (2 * Math.PI - gapAngle * 3) / 3, 'none');
});

check('DEFECT, pinned: the last-segment test compares an index against a positive COUNT', () => {
  // With a zero in the list the two disagree, so the overlap lands on the wrong segment and the
  // true last one overruns the ring's end, overlapping the first.
  const arcs = describeDonut(
    donutItem({ w: 4, bw: 0, v: [1, 0, 1], c: ['a', 'b', 'c'] }), donutShape,
  );
  close(arcs[arcs.length - 1].endAngle, RING_TOP + 2 * Math.PI + RING_SEAM,
    'the true last segment is extended, which it should not be');
  const clean = describeDonut(donutItem({ w: 4, bw: 0, v: [1, 1], c: ['a', 'b'] }), donutShape);
  close(clean[clean.length - 1].endAngle, RING_TOP + 2 * Math.PI,
    'without a zero it closes the ring exactly');
});

check('gaps larger than the circle emit nothing rather than inverted arcs', () => {
  assert.deepStrictEqual(
    describeDonut(donutItem({ w: 2, bw: 1000, v: [1, 1, 1], c: ['a'] }), donutShape), [],
    'the availableAngle > 0 guard');
});

check('absent or zero-thickness donuts return undefined, not an empty list', () => {
  assert.strictEqual(describeDonut({ id: 'n' }, donutShape), undefined, 'no donut');
  assert.strictEqual(describeDonut(donutItem({ w: 0, v: [1], c: ['a'] }), donutShape), undefined,
    'zero thickness');
  assert.deepStrictEqual(describeDonut(donutItem({ w: 4, bw: 0, v: [0, 0], c: ['a'] }),
    donutShape), [], 'but all-zero values give an empty list -- a different answer');
});

// ===========================================================================
group('glyphWidgets');

const gwShape = (over = {}) => ({
  isRect: false, isOpenCombo: false, halfWidth: 40, halfHeight: 20,
  hasContent: false, e: 1, ...over,
});
const gwOffsets = { xoff: 3, yoff: 3, secondaryCardinalAdjust: { dx: 0, dy: 0 } };
const gwGlyph = (over = {}) => ({ p: 'ne', c: 'red', ...over });
const gwCtx = { font: '', measureText: (s) => ({ width: s.length * 4 }) };

check('the dimension test means "both usable", NOT "auto-sized"', () => {
  // `('auto' === w || (typeof w === 'number' && !isNaN(w)))` is true for a FIXED size too. Reading
  // it as "is auto-sized" inverts the inset behaviour for every explicitly sized node. Both the
  // 'auto' and the fixed case must therefore skip the extra inset.
  const inset = (item, over) =>
    glyphOffsetsAndSelfLink(item, gwShape(over), false).glyphOffsetInfo.xoff;
  assert.strictEqual(inset({ w: 'auto', h: 'auto' }, { isRect: false }), 3, "'auto' is usable");
  assert.strictEqual(inset({ w: 100, h: 50 }, { isRect: false }), 3, 'a fixed size is usable too');
  assert.strictEqual(inset({ h: 50 }, { isRect: false }), 5, 'a missing width is not');
  assert.strictEqual(inset({ w: NaN, h: 50 }, { isRect: false }), 5, 'nor a NaN one');
  assert.strictEqual(inset({ w: 100 }, { isRect: false }), 5, 'both axes are required');
});

check('the extra inset needs a non-rectangle, and the content adjust needs content', () => {
  const info = (item, over) => glyphOffsetsAndSelfLink(item, gwShape(over), false).glyphOffsetInfo;
  assert.strictEqual(info({ h: 50 }, { isRect: true }).xoff, 3, 'a rectangle keeps the base inset');
  assert.deepStrictEqual(info({ h: 50 }, { isRect: false }).secondaryCardinalAdjust,
    { dx: 0, dy: 0 }, 'no content means no adjustment, even with the extra inset');
  assert.deepStrictEqual(
    info({ h: 50 }, { isRect: false, hasContent: true }).secondaryCardinalAdjust,
    { dx: 2, dy: -6 }, 'content lifts and takes the extra inset');
});

check('the legacy nudge needs the flag, usable dimensions, and not being a combo', () => {
  const nudge = (item, over, flag) =>
    glyphOffsetsAndSelfLink(item, gwShape(over), flag).glyphOffsetInfo.xoff;
  assert.strictEqual(nudge({ w: 100, h: 50 }, { isRect: true }, true), 4, 'all three present');
  assert.strictEqual(nudge({ w: 100, h: 50 }, { isRect: true }, false), 3, 'without the flag');
  assert.strictEqual(nudge({ h: 50 }, { isRect: true }, true), 3, 'without usable dimensions');
  assert.strictEqual(nudge({ w: 100, h: 50 }, { isRect: true, isOpenCombo: true }, true), 3,
    'not for an open combo');
});

check('the corner self-link anchor subtracts the secondary adjustment', () => {
  const { selfLinkInfo, glyphOffsetInfo } = glyphOffsetsAndSelfLink(
    { h: 50 }, gwShape({ isRect: false, hasContent: true }), false,
  );
  const { xoff, yoff, secondaryCardinalAdjust: adj } = glyphOffsetInfo;
  assert.notStrictEqual(adj.dx, 0, 'the fixture has a non-zero adjustment');
  close(selfLinkInfo.x, -40 + (xoff - adj.dx), 'subtracted on x');
  close(selfLinkInfo.y, -20 + (yoff - adj.dy), 'and on y');
});

check('a pill grows AWAY from the node, per grow direction', () => {
  const radius = glyphRadius(gwGlyph(), gwShape());
  const east = describeGlyphWidget(gwGlyph({ p: 'ne' }), gwOffsets, gwShape(), 30, 'g', true);
  const eastAnchor = describeGlyphWidget(gwGlyph({ p: 'ne' }), gwOffsets, gwShape(), undefined, 'g', true);
  close(east.x1, eastAnchor.x - radius, 'eastward starts a radius left of the anchor');
  const west = describeGlyphWidget(gwGlyph({ p: 'nw' }), gwOffsets, gwShape(), 30, 'g', true);
  const westAnchor = describeGlyphWidget(gwGlyph({ p: 'nw' }), gwOffsets, gwShape(), undefined, 'g', true);
  close(west.x2, westAnchor.x + radius, 'westward ends a radius right of it');
  close(east.x2 - east.x1, 30, 'both are exactly the requested width');
  close(east.y2 - east.y1, 2 * radius, 'and twice the radius tall');
});

check('a round open combo is placed by ANGLE, provable only at a corner', () => {
  // A cardinal cannot show this: the extents are squared up and `glyphOffset` takes their min, so
  // both paths agree for 'e'. At a corner they diverge by roughly sqrt2.
  const combo = gwShape({ isOpenCombo: true, isRect: false, openCombo: { comboScale: 0.5 } });
  const byCompass = describeGlyphWidget(gwGlyph({ p: 'ne' }), gwOffsets, combo, undefined, 'g', false);
  const byAngle = describeGlyphWidget(gwGlyph({ p: 45 }), gwOffsets, combo, undefined, 'g', false);
  close(byCompass.x, byAngle.x, 'compass corner equals the equivalent angle');
  close(byCompass.y, byAngle.y, 'on both axes');
});

check('comboScale has TWO effects, gated differently', () => {
  const at = (scale, sized) => describeGlyphWidget(gwGlyph({ p: 45 }), gwOffsets,
    gwShape({ isOpenCombo: true, isRect: true, openCombo: { comboScale: scale } }),
    undefined, 'g', sized);
  // The radial inset applies whatever the dimensions are...
  assert.ok(Math.abs(at(1, true).x - at(0, true).x) > 1e-9,
    'the inset tracks comboScale even with usable dimensions');
  // ...while the extent shrink is gated, so the two cases disagree.
  assert.ok(Math.abs(at(0, true).x - at(0, false).x) > 1e-9, 'the shrink is gated');
  const radius = glyphRadius(gwGlyph({ p: 45 }), gwShape());
  close(Math.hypot(at(1, true).x, at(1, true).y) - Math.hypot(at(0, true).x, at(0, true).y),
    radius / 2, 'the inset at full scale is half the glyph radius');
});

check('an open combo ignores a glyph\'s explicit radius; a plain node honours it', () => {
  const combo = gwShape({ isOpenCombo: true, isRect: false, openCombo: { comboScale: 0 } });
  close(describeGlyphWidget(gwGlyph({ p: 0, r: 5 }), gwOffsets, combo, undefined, 'g', false).y,
    describeGlyphWidget(gwGlyph({ p: 0 }), gwOffsets, combo, undefined, 'g', false).y,
    'the combo extent governs');
  const plain = gwShape({ isRect: false });
  assert.ok(Math.abs(
    describeGlyphWidget(gwGlyph({ p: 0, r: 5 }), gwOffsets, plain, undefined, 'g', false).y
    - describeGlyphWidget(gwGlyph({ p: 0 }), gwOffsets, plain, undefined, 'g', false).y,
  ) > 1e-9, 'but a plain node uses the radius');
});

check('node glyph ids come from the POSITION, with the radius appended when given', () => {
  const item = {
    id: 'n1', w: 'auto', h: 'auto',
    g: [gwGlyph({ p: 'ne', r: 12 }), gwGlyph({ p: 'ne', r: 20 })],
  };
  const ids = describeNodeGlyphs(item, gwShape(), gwCtx, {},
    { selfLinks: false, legacyShapeNodeBehaviour: false }).glyphWidgetDefs.map((w) => w.id);
  assert.deepStrictEqual(ids, [`n1${ID_SUFFIX_SEPARATOR}ne-12`, `n1${ID_SUFFIX_SEPARATOR}ne-20`],
    'so two glyphs at one point with different radii stay distinct');
});

check('only a TOP-LEFT glyph scales the self-link, and only derived radii grow the bounds', () => {
  const build = (g) => describeNodeGlyphs({ id: 'n', w: 'auto', h: 'auto', g: [g] },
    gwShape({ isRect: true }), gwCtx, {},
    { selfLinks: true, legacyShapeNodeBehaviour: false });
  close(build(gwGlyph({ p: 'nw', e: 3 })).selfLinkInfo.e, 3, 'a top-left glyph pushes the loop out');
  close(build(gwGlyph({ p: 'se', e: 3 })).selfLinkInfo.e, 1, 'one elsewhere does not');
  assert.ok(build(gwGlyph({ p: 's' })).glyphBounds.bottom > 0, 'a derived radius grows the bounds');
  assert.strictEqual(build(gwGlyph({ p: 's', r: 200 })).glyphBounds.bottom, 0,
    'an explicit radius does not, however far it reaches');
});

check('the self-link anchor is produced for self-links even with no glyphs', () => {
  const withLink = describeNodeGlyphs({ id: 'n', w: 'auto', h: 'auto' }, gwShape(), gwCtx, {},
    { selfLinks: true, legacyShapeNodeBehaviour: false });
  assert.ok(withLink.selfLinkInfo, 'the anchor exists');
  assert.strictEqual(withLink.glyphWidgetDefs, undefined, 'but no widgets');
  const neither = describeNodeGlyphs({ id: 'n', w: 'auto', h: 'auto' }, gwShape(), gwCtx, {},
    { selfLinks: false, legacyShapeNodeBehaviour: false });
  assert.deepStrictEqual(neither, { selfLinkInfo: undefined }, 'and neither without');
});

check('bubble glyphs come out left to right, with ids assigned right to left', () => {
  const item = { id: 'n1', t: 'x', g: [gwGlyph(), { p: 'n' }, gwGlyph()] };
  const { glyphWidgetDefs } = describeBubbleGlyphs(item, gwShape(), gwCtx, {});
  assert.strictEqual(glyphWidgetDefs.length, 2, 'the placeholder is skipped');
  assert.ok(glyphWidgetDefs[1].x > glyphWidgetDefs[0].x, 'increasing x');
  assert.deepStrictEqual(glyphWidgetDefs.map((w) => w.id),
    [`n1${ID_SUFFIX_SEPARATOR}1`, `n1${ID_SUFFIX_SEPARATOR}0`],
    'ids are sequential over drawable glyphs, assigned from the right');
});

check('an unlabelled bubble centres its glyph row; a labelled one is flush right', () => {
  const lastX = (item) => {
    const r = describeBubbleGlyphs(item, gwShape(), gwCtx, {});
    return r.glyphWidgetDefs[r.glyphWidgetDefs.length - 1].x;
  };
  assert.strictEqual(lastX({ id: 'n', t: 'label', g: [gwGlyph(), gwGlyph()] }), 0, 'flush right');
  assert.ok(lastX({ id: 'n', g: [gwGlyph(), gwGlyph()] }) > 0, 'centred');
  assert.strictEqual(lastX({ id: 'n', t: '', g: [gwGlyph(), gwGlyph()] }),
    lastX({ id: 'n', g: [gwGlyph(), gwGlyph()] }), 'an empty label counts as none');
});

check('a destroyed chart\'s methods throw a NAMED error, not a type error', () => {
  // The API object is not emptied on destroy -- its methods are swapped for this -- so a caller
  // holding a stale reference is told why it failed rather than getting
  // "undefined is not a function".
  assert.throws(() => throwChartDestroyed(), /Chart has been destroyed/, 'named error');
  assert.throws(() => throwChartDestroyed(1, 2, 3), /Chart has been destroyed/,
    'and it stands in for any signature');
});

// === buildBubbleDescriptor (artifact qM, 22557) =============================
// A bubble as a retained descriptor tree rather than immediate primitives. Every check below killed
// a mutant. Deliberately absent, because the mutants are provably equivalent: raw-vs-defaulted
// position (the default 'ne' is neither western nor southern), `lineWidths[index]` vs `[0]` and
// `Math.max` vs `Math.min` over them (the array-measurement defect makes every entry identical),
// and the `max(borderWidth / 2, 1)` floor (half of the constant 2 IS the floor).
// `measureText` probes line height through a detached span the first time it sees a font family, so
// a minimal `document` is required. Installed only if nothing else has already provided one.
if (!globalThis.document) {
  globalThis.document = {
    body: { appendChild() {}, removeChild() {} },
    createElement() {
      return {
        style: {},
        appendChild() {},
        removeChild() {},
        set innerHTML(_html) {},
        offsetHeight: 10,
        parentNode: null,
        parentElement: null,
      };
    },
  };
}

const bubCtx = {
  font: '',
  measureText(text) { return { width: String(text).length * 6 }; },
};
const bubUnicode = {
  unicodeAwareLength: t => [...String(t)].length,
  unicodeAwareTruncate: (t, n) => [...String(t)].slice(0, n).join(''),
};
const BUB_FAMILIES = { text: 'Arial', icon: 'Icons' };
const bubble = (style, o = {}) => buildBubbleDescriptor(
  style, o.id ?? 'n1', o.x ?? 0, o.y ?? 0, bubCtx, bubUnicode,
  o.truncate ?? false, o.families ?? BUB_FAMILIES,
);

check('a bubble box is placed from the anchor by quadrant', () => {
  const east = bubble({ t: 'abcd', p: 'ne' }, { x: 100, y: 200 });
  const width = east.x2 - east.x1;
  const height = east.y2 - east.y1;
  // The half-pixel nudge is on every edge; the tail's height is the whole clearance from the anchor.
  assert.strictEqual(east.x1, 100.5, 'east: the left edge sits at the anchor');
  assert.strictEqual(east.y2, 0.5 + (200 - 13), 'north: the bottom edge is a tail above the anchor');
  const west = bubble({ t: 'abcd', p: 'nw' }, { x: 100, y: 200 });
  assert.strictEqual(west.x1, -(100 + width) + 0.5, 'west: the RIGHT edge meets the anchor');
  assert.strictEqual(west.y1, east.y1, 'and the vertical placement is untouched');
  const south = bubble({ t: 'abcd', p: 'se' }, { x: 0, y: 200 });
  assert.strictEqual(south.y1, 0.5 - (200 - 13), 'south: the TOP edge is a tail below the anchor');
  assert.strictEqual(south.y2 - south.y1, height, 'the box is the same size in every quadrant');
});

check('a bubble box is the text block plus its margins, plus a glyph gutter', () => {
  const plain = bubble({ t: 'abcd' }, { x: 0, y: 200 });
  const lineWidth = plain.textContent[0].content.width;
  assert.strictEqual(plain.x2 - plain.x1, 2 * 14 + lineWidth, 'two x-margins');
  assert.strictEqual(plain.y2 - plain.y1, (14 + 3) + 2 * 7, 'pitch is fontSize + lineGap');
  const glyphed = bubble({ t: 'abcd', g: { c: 'blue', t: 'A' } }, { x: 0, y: 200 });
  assert.strictEqual(glyphed.x2 - glyphed.x1, (plain.x2 - plain.x1) + 17,
    'a glyph widens the box by exactly the gutter');
  assert.strictEqual(glyphed.textContent[0].x1, glyphed.x1 + 14 + 17 - 0.5,
    'and pushes the text right by it');
});

check('the bubble tail reverses independently in x and y', () => {
  const ne = bubble({ t: 'abcd', p: 'ne' }, { x: 0, y: 200 });
  assert.strictEqual(ne.triangle.x1, ne.x1 + 10, 'east: the tail leaves the left edge');
  assert.strictEqual(ne.triangle.x2, ne.triangle.x1 + 10, 'base runs rightward');
  assert.strictEqual(ne.triangle.y1, ne.y2 - 1, 'north: off the bottom edge, inset by half a border');
  assert.strictEqual(ne.triangle.y3, ne.triangle.y1 + 13, 'and the tip points DOWN');
  assert.strictEqual(ne.triangle.x3, ne.triangle.x1, 'the tail is right-angled at x1');
  assert.deepStrictEqual(ne.outline, { dx: 1, dy: -3 }, 'cover displacement');

  const nw = bubble({ t: 'abcd', p: 'nw' }, { x: 0, y: 200 });
  assert.strictEqual(nw.triangle.x1, nw.x2 - 10, 'west: the tail leaves the RIGHT edge');
  assert.strictEqual(nw.triangle.x2, nw.triangle.x1 - 10, 'base runs leftward');
  assert.deepStrictEqual(nw.outline, { dx: -1, dy: -3 }, 'only dx reverses');

  const se = bubble({ t: 'abcd', p: 'se' }, { x: 0, y: 200 });
  assert.strictEqual(se.triangle.y1, se.y1 + 1, 'south: off the TOP edge');
  assert.strictEqual(se.triangle.y3, se.triangle.y1 - 13, 'and the tip points UP');
  assert.deepStrictEqual(se.outline, { dx: 1, dy: 3 }, 'only dy reverses');
});

check('each bubble line gets its own rect, running to the box edges', () => {
  const d = bubble({ t: 'ab\ncd', fc: 'red', fs: 20, fb: true }, { x: 0, y: 200, id: 'bub' });
  assert.strictEqual(d.textContent.length, 2, 'a newline splits the text');
  assert.strictEqual(d.textContent[0].content.text, 'ab', 'each rect carries its own line');
  assert.strictEqual(d.textContent[1].content.text, 'cd');
  assert.strictEqual(d.textContent[1].y1 - d.textContent[0].y1, 20 + 3, 'advance by the pitch');
  // Absolute, not just the advance: the running y is a line CENTRE, and the rect's top is half a
  // font size above it. The y-margin is inside the box, above the first line.
  assert.strictEqual(d.textContent[0].y1, d.y1 - 0.5 + 7 + (20 + 3) / 2 - 20 / 2,
    'first line: box top, less the nudge, plus the y-margin, plus half a pitch, centred');
  for (const line of d.textContent) {
    assert.strictEqual(line.id, 'bub', 'lines carry the bubble id, not a sub-id');
    assert.strictEqual(line.x2, d.x2, 'the rect is a backing region, so it reaches the box right');
    assert.strictEqual(line.y2, d.y2, 'and the box bottom');
    assert.strictEqual(line.content.colour, 'red');
    assert.strictEqual(line.content.bold, true, 'the RENDERED line is bold');
    assert.strictEqual(line.content.fontFamily, 'Arial', 'family from fontFamilies.text');
  }
  assert.strictEqual(d.content, undefined, 'the box itself carries no content');
  assert.deepStrictEqual(d.cornerRadii, [8, 8, 8, 8], 'and is rounded');
});

check('DEFECT preserved: a bubble measures the line ARRAY, and loses bold doing it', () => {
  // Two separate faults in one expression, both transcribed and both documented in the module.
  // First: the array is measured, so a two-line bubble is sized from the comma-joined string.
  const seen = [];
  const spyCtx = {
    font: '',
    measureText(text) { seen.push(String(text)); return { width: String(text).length * 6 }; },
  };
  const d = buildBubbleDescriptor(
    { t: 'qq\nrr' }, 'n1', 0, 0, spyCtx, bubUnicode, false, { text: 'Spy1', icon: 'Spy1' },
  );
  assert.ok(seen.includes('qq,rr'), 'the comma-joined array is what got measured');
  assert.ok(!seen.includes('qq') && !seen.includes('rr'), 'neither line is measured on its own');
  assert.strictEqual(d.textContent[0].content.width, d.textContent[1].content.width,
    'so both lines are credited with the same width');

  // Second: the callback's parameter shadows the style, so `fb` is invisible to the measurement.
  // The stub reports a tenfold width for bold, making the choice visible in the result.
  const fonts = [];
  const boldCtx = {
    font: '',
    measureText() { fonts.push(this.font); return { width: /bold/.test(this.font) ? 260 : 26 }; },
  };
  const b = buildBubbleDescriptor(
    { t: 'zqxwv', fb: true }, 'n1', 0, 0, boldCtx, bubUnicode, false,
    { text: 'Spy2', icon: 'Spy2' },
  );
  assert.ok(fonts.length > 0 && fonts.every(f => !/bold/.test(f)), 'measured non-bold');
  assert.strictEqual(b.textContent[0].content.width, 14, 'so the width is the non-bold one');
  assert.strictEqual(b.textContent[0].content.bold, true, 'while the line still renders bold');
});

check('a bubble glyph is unscaled, round, and has its scale DELETED from the caller', () => {
  const glyph = { c: 'blue', t: 'A', e: 4 };
  const d = bubble({ t: 'abcd', g: glyph }, { x: 0, y: 200, id: 'bub' });
  assert.ok(!('e' in glyph), 'the property is removed from the caller\'s object, not overridden');
  assert.strictEqual(d.glyphContent.id, 'bub', 'the glyph shares the bubble id');
  assert.strictEqual(d.glyphContent.y, (d.y1 + d.y2) / 2, 'vertically centred in the box');
  assert.strictEqual(d.glyphContent.x, d.x1 - 0.5 + (14 + 17) / 2, 'and half a gutter in');
  // Absolute, because `glyphRadius` is called with NO context: the open-combo growth ramp cannot
  // reach a bubble's glyph, and a relative check would scale both sides equally.
  assert.strictEqual(d.glyphContent.r, 9 + 2 / 2, 'base radius plus half a glyph border');
  assert.strictEqual(d.glyphContent.fill, 'blue', 'the glyph fill is its `c`, not its border');
  assert.strictEqual(d.glyphContent.border.colour, NAMED_COLORS.graphviz,
    'and an absent `b` takes the brand colour, so the glyph is bordered by default');
  assert.strictEqual(bubble({ t: 'a', g: { c: 'b', t: 'A', b: null } }).glyphContent.r, 9,
    'and exactly the base radius when the border is explicitly off');
  // `allowWide` is hard-wired false, so the wide branch is unreachable from a bubble.
  const wide = bubble({ t: 'abcd', g: { c: 'blue', t: 'ABCDEFGH', w: true } });
  assert.strictEqual(wide.glyphContent.content.text, 'ABCD', 'clipped to the ROUND limit of four');
  assert.strictEqual(bubble({ t: 'abcd' }).glyphContent, undefined, 'no glyph, no descriptor');
});

check('a bubble truncates by option and can never be exempted', () => {
  const d = bubble({ t: 'abcdefghij', type: 'node', id: 'z' }, { truncate: 6 });
  assert.strictEqual(d.textContent[0].content.text, 'abc...', 'truncateLabel is honoured');
  // The exempt id is a literal `null` here, unlike `emitBubble`, which forwards `showFullLabel`.
  assert.strictEqual(
    bubble({ t: 'abcdefghij', type: 'node', id: 'z' }, { truncate: 6 }).textContent[0].content.text,
    'abc...', 'and nothing exempts a bubble from it',
  );
  assert.strictEqual(
    bubble({ t: 'abcdefghij', type: 'node', id: 'z' }).textContent[0].content.text, 'abcdefghij',
    'a falsy truncateLabel leaves the text alone',
  );
});

check('bubble style defaults are the brand colours, and fs:0 is not zero', () => {
  const d = bubble({ t: 'abcd' });
  assert.strictEqual(d.border.colour, NAMED_COLORS.graphviz, 'brand border');
  assert.strictEqual(d.fill, NAMED_COLORS.white, 'white fill');
  assert.strictEqual(d.border.width, 2);
  const styled = bubble({ t: 'abcd', b: 'green', c: 'yellow', fc: 'pink', ff: 'Courier' });
  assert.strictEqual(styled.border.colour, 'green');
  assert.strictEqual(styled.fill, 'yellow');
  assert.strictEqual(styled.textContent[0].content.colour, 'pink');
  assert.strictEqual(styled.textContent[0].content.fontFamily, 'Courier', 'own family wins');
  // `||`, not `??`: a zero font size is replaced by the default rather than honoured.
  assert.strictEqual(bubble({ t: 'abcd', fs: 0 }).textContent[0].content.size, 14);
});
// === hasUsableDimensions / effectiveScaleFactor (artifact 9011) ==============
// DEFECT FIXED, and this is the only thing pinning it. The predicate was `'auto' || NaN`, the inverse
// of the artifact's `'auto' || !NaN` for every explicitly sized node, and `effectiveScaleFactor`'s
// DEFAULT parameter used it. `nodeWidgetBuilder.js` passes the value explicitly, so its own suite
// cannot see the default -- but `interactionController.js` relies on it.
check('a usable dimension is auto OR a real number, not auto OR NaN', () => {
  assert.strictEqual(hasUsableDimensions('auto'), true);
  assert.strictEqual(hasUsableDimensions(100), true, 'a FIXED size is usable -- this was inverted');
  assert.strictEqual(hasUsableDimensions(0), true, 'including zero');
  assert.strictEqual(hasUsableDimensions(Number.NaN), false, 'a NaN is not');
  assert.strictEqual(hasUsableDimensions(undefined), false);
  assert.strictEqual(hasUsableDimensions('120'), false, 'nor a numeric string');
});
check('effectiveScaleFactor forces 1 whenever a size is already resolved', () => {
  // Explicit third argument: what `nodeWidgetBuilder` passes.
  assert.strictEqual(effectiveScaleFactor({ e: 3 }, false, true), 1);
  assert.strictEqual(effectiveScaleFactor({ e: 3 }, false, false), 3);
  assert.strictEqual(effectiveScaleFactor({ e: 3 }, true, false), 1, 'an open combo too');
  assert.strictEqual(effectiveScaleFactor({}, false, false), 1, 'and a missing `e` reads as 1');
  // Defaulted, which is the path that was wrong: a sized node must not be scaled again.
  assert.strictEqual(effectiveScaleFactor({ e: 3, w: 100, h: 100 }), 1,
    'a node with fixed dimensions is not scaled again');
  assert.strictEqual(effectiveScaleFactor({ e: 3, w: 'auto', h: 'auto' }), 1, 'nor an auto one');
  assert.strictEqual(effectiveScaleFactor({ e: 3 }), 3,
    'only a node with no usable dimensions applies its own scale');
  assert.strictEqual(effectiveScaleFactor({ e: 3, w: 100 }), 3,
    'and one usable dimension is not enough');
});
// === createLabel (artifact II, 22706) ==============================
// The label object: one item + one label style, able to measure itself, resolve its own position and
// emit a drawable definition. Every check below killed a mutant out of 91. Deliberately absent, all
// proved equivalent: `stretchFillsBox`'s outside-* guard (`stretchAxis` already returns 'none' at
// higher precedence), its `stretchHeight && stretchWidth` term (subsumed by the single-axis terms),
// `isDisjoint`'s clause-1 compass guard (a compass position is a string, so `.horizontal` is never
// finite), `minWidth ?? 0` vs `|| 0`, and the per-line width memo (performance only -- `measureText`
// has its own).
const labelCtx = { font: '', measureText: text => ({ width: String(text).length * 6 }) };
const labelUnicode = {
  unicodeAwareLength: t => [...String(t)].length,
  unicodeAwareTruncate: (t, n) => [...String(t)].slice(0, n).join(''),
  unicodeAwareCharacters: t => [...String(t)],
};
const LABEL_OPTIONS = { fontFamily: 'Arial', iconFontFamily: 'Icons' };
const label = (style, o = {}) => createLabel(
  o.item ?? { id: 'n1' }, style, o.inside ?? false, o.truncate ?? false,
  labelCtx, o.options ?? LABEL_OPTIONS, labelUnicode, o.previous,
);
const textWidth = (text, size = 14, bold = false, family = 'Arial') =>
  measureTextForLabel(labelCtx, text, size, bold, family).width;
// Default padding is {top: 2, right: 2, bottom: 0, left: 2}; the text padding factor is 0.08.
const L_PAD = { top: 2, right: 2, bottom: 0, left: 2 };
const L_TEXT_PAD = 0.08;

check('a label sizes itself from its content plus padding', () => {
  const plain = label({ t: 'abcd' });
  assert.deepStrictEqual(plain.getSize(), {
    width: textWidth('abcd') + L_PAD.left + L_PAD.right,
    height: 14 * (1 + L_TEXT_PAD) + L_PAD.top + L_PAD.bottom,
  }, 'content plus padding, no minimums');
  // A visible border GROWS the padding rather than replacing it, so text never sits under the stroke.
  assert.strictEqual(label({ t: 'abcd', b: 'black' }).getSize().width,
    plain.getSize().width + 2 * 4, 'a border adds its width to each side');
  assert.strictEqual(label({ t: 'abcd', b: 'black' }).getBorderWidth(), 4);
  assert.strictEqual(plain.getBorderWidth(), 0, 'no colour, no border');
  assert.strictEqual(label({ t: 'a', b: 'black', bw: 0 }).getBorderWidth(), 0, 'nor a zero width');
  // The widest line sets the box, not the narrowest.
  const twoLines = label({ t: 'a\nbbbb', fs: 20 });
  assert.strictEqual(twoLines.getSize().width,
    textWidth('bbbb', 20) + L_PAD.left + L_PAD.right, 'sized from the widest line');
});

check('a stretching label takes the space it is given, and collapses when empty', () => {
  const stretchy = label({ t: 'a', minWidth: 'stretch', minHeight: 'stretch' });
  assert.strictEqual(stretchy.hasStretchWidth(), true);
  assert.strictEqual(stretchy.hasStretchHeight(), true);
  // Each flag reads its OWN axis, so a single-axis fixture is needed for both directions.
  const wideOnly = label({ t: 'a', minWidth: 'stretch' });
  assert.strictEqual(wideOnly.hasStretchWidth(), true);
  assert.strictEqual(wideOnly.hasStretchHeight(), false);
  const tallOnly = label({ t: 'a', minHeight: 'stretch' });
  assert.strictEqual(tallOnly.hasStretchWidth(), false);
  assert.strictEqual(tallOnly.hasStretchHeight(), true);

  // Unbounded: there is nothing to fill, so the natural content size stands. The two `isFinite`
  // guards are the whole stretch mechanism; without them an unconstrained label reports Infinity.
  const unbounded = label({ t: 'abcd', minWidth: 'stretch', minHeight: 'stretch' });
  assert.ok(Number.isFinite(unbounded.getSize().width), 'an unbounded stretch is finite');
  assert.ok(unbounded.getSize().width < 1000, 'and is the natural content size');

  stretchy.setAvailableSize({ width: 300, height: 100 });
  assert.deepStrictEqual(stretchy.getSize(), { width: 300, height: 100 }, 'fills it exactly');

  // An empty label still draws its box but must claim no LAYOUT space, or a blank label pushes its
  // neighbours around.
  const blank = label({ t: '   ', minWidth: 'stretch', minHeight: 'stretch' });
  blank.setAvailableSize({ width: 300, height: 120 });
  assert.strictEqual(blank.getSize().width, 300, 'the box still fills the space');
  assert.deepStrictEqual(blank.getLayoutSize(), { width: 0, height: 0 }, 'the layout size does not');
  const filled = label({ t: 'abcd', minWidth: 'stretch', minHeight: 'stretch' });
  filled.setAvailableSize({ width: 300, height: 120 });
  assert.strictEqual(filled.getLayoutSize().width, 300, 'a label with text does claim it');
  assert.ok(label({ t: '' }).getLayoutSize().width > 0,
    'and a non-stretching empty label keeps its padding');
  // Numeric minimums are a different mechanism: they win over content and are scaled.
  assert.strictEqual(label({ t: 'a', minWidth: 200 }).getSize().width,
    200 + L_PAD.left + L_PAD.right, 'a numeric minimum is padded');
  // And is multiplied by the scale, which is the only route by which a scale reaches a fixed-size
  // label -- its content is too narrow to matter.
  const fixed = label({ t: 'a', minWidth: 100 });
  fixed.applyScaleFactor(2);
  fixed.setAvailableSize({ width: 1, height: 1 });
  fixed.setAvailableSize({ width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY });
  assert.strictEqual(fixed.getSize().width, 100 * 2 + 2 * (L_PAD.left + L_PAD.right),
    'the numeric minimum is scaled');
});

check('the available size invalidates the caches on either axis, and only on a real change', () => {
  // `measureText` has its own memo, so canvas calls cannot see recomputation.
  // `truncateAndSplitLines` runs before the wrap cache, so counting its unicode calls can.
  let truncations = 0;
  const counting = {
    unicodeAwareLength(text) { truncations += 1; return [...String(text)].length; },
    unicodeAwareTruncate: (t, n) => [...String(t)].slice(0, n).join(''),
    unicodeAwareCharacters: t => [...String(t)],
  };
  const counted = createLabel(
    { id: 'z', type: 'node' }, { t: 'wxyz1 wxyz2 wxyz3' }, false, 12,
    labelCtx, LABEL_OPTIONS, counting, undefined,
  );
  counted.setAvailableSize({ width: 100, height: 50 });
  counted.getSize();
  const first = truncations;
  assert.ok(first > 0, 'the first resolution does the work');
  counted.getSize();
  assert.strictEqual(truncations, first, 'the resolved size is cached');
  // Equal but not identical: callers rebuild the size object every frame, so an identity test would
  // invalidate on every call and the cache would never earn anything.
  counted.setAvailableSize({ width: 100, height: 50 });
  counted.getSize();
  assert.strictEqual(truncations, first, 'an equal-valued size does not invalidate');
  counted.setAvailableSize({ width: 100, height: 400 });
  counted.getSize();
  assert.ok(truncations > first, 'a height-only change does');

  // And the invalidation reaches the reported size, not just the work.
  const stretchy = label({ t: 'a', minWidth: 'stretch', minHeight: 'stretch' });
  stretchy.setAvailableSize({ width: 300, height: 100 });
  stretchy.getSize();
  stretchy.setAvailableSize({ width: 300, height: 220 });
  assert.deepStrictEqual(stretchy.getSize(), { width: 300, height: 220 }, 'height only');
  stretchy.setAvailableSize({ width: 480, height: 220 });
  assert.deepStrictEqual(stretchy.getSize(), { width: 480, height: 220 }, 'width only');
});

check('applyScaleFactor multiplies the base scale rather than compounding', () => {
  const scaled = label({ t: 'abcdef', fs: 20 });
  assert.strictEqual(scaled.applyScaleFactor(3), 3, 'the resolved scale is returned');
  scaled.setAvailableSize({ width: 1, height: 1 });
  scaled.setAvailableSize({ width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY });
  const once = scaled.getSize();
  assert.strictEqual(once.width - 3 * (L_PAD.left + L_PAD.right), textWidth('abcdef', 60),
    'the text is measured at the SCALED font size, and the padding scales too');
  assert.strictEqual(scaled.toLabelDefinition({}).content[0].size, 60, 'the run reports it');
  scaled.applyScaleFactor(3);
  scaled.setAvailableSize({ width: 2, height: 2 });
  scaled.setAvailableSize({ width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY });
  assert.deepStrictEqual(scaled.getSize(), once, 'the same factor again does not compound');

  // The item's own scale is the base -- but only when laid out against the body.
  const item = { id: 'n1', e: 3 };
  assert.strictEqual(label({ t: 'a' }, { item, inside: true }).applyScaleFactor(1), 3);
  assert.strictEqual(label({ t: 'a' }, { item, inside: false }).applyScaleFactor(1), 1,
    'outside the body the item scale is ignored');
});

check('label font resolves label, then item, then chart, then fallback', () => {
  const item = { id: 'n1', fb: true, fc: 'itemColour', ff: 'ItemFont' };
  const inherited = label({ t: 'a' }, { item }).toLabelDefinition({}).content[0];
  assert.strictEqual(inherited.bold, true);
  assert.strictEqual(inherited.colour, 'itemColour');
  assert.strictEqual(inherited.fontFamily, 'ItemFont');
  const own = label({ t: 'a', fb: false, fc: 'own', ff: 'OwnFont' }, { item })
    .toLabelDefinition({}).content[0];
  assert.strictEqual(own.bold, false, '`??` on bold: an explicit false beats a bold item');
  assert.strictEqual(own.colour, 'own');
  assert.strictEqual(label({ t: 'a' }).toLabelDefinition({}).content[0].fontFamily, 'Arial',
    'then the chart font');
  assert.strictEqual(
    label({ t: 'a' }, { options: {} }).toLabelDefinition({}).content[0].fontFamily, 'sans-serif',
    'then the fallback',
  );
  // `||` on colour, so an empty string counts as absent. Transcribed as found.
  assert.strictEqual(
    label({ t: 'a', fc: '' }, { item }).toLabelDefinition({}).content[0].colour, 'itemColour',
    'an empty colour falls through',
  );
  // `??` on the item font size, so an explicit zero survives -- unlike the bubble path, which uses `||`.
  assert.strictEqual(
    label({ t: 'a' }, { item: { id: 'n', fs: 0 } }).toLabelDefinition({}).content[0].size, 0,
    'item.fs of 0 is a real request',
  );
});

check('a font icon draws one grapheme, in the ICON family, fitted to its diagonal', () => {
  const icon = label({ t: 'ignored', fi: { t: '\u2605abc', c: 'iconColour' } })
    .toLabelDefinition({}).content[0];
  assert.strictEqual(icon.isFontIcon, true);
  assert.strictEqual(icon.text, '\u2605', 'only the first grapheme');
  assert.strictEqual(icon.colour, 'iconColour', 'fi.c wins');
  assert.strictEqual(icon.fontFamily, 'Icons', 'the chart ICON family, not its text family');
  assert.strictEqual(
    label({ t: 'x', fi: { t: 'A' }, ff: 'OwnFont' }).toLabelDefinition({}).content[0].fontFamily,
    'OwnFont', "the label's own ff still beats the icon default",
  );
  assert.strictEqual(
    label({ t: 'x', fi: { t: 'A', ff: 'FiFont' }, ff: 'OwnFont' })
      .toLabelDefinition({}).content[0].fontFamily,
    'FiFont', 'and fi.ff beats both',
  );
  // `!= null`, so an empty-string `t` still counts as an icon.
  assert.strictEqual(label({ t: 'a', fi: {} }).toLabelDefinition({}).content[0].isFontIcon, false);
  assert.strictEqual(
    label({ t: 'a', fi: { t: '' } }).toLabelDefinition({}).content[0].isFontIcon, true,
  );
  // An icon is re-fitted to the glyph's diagonal so it sits inside a circular badge; text is not.
  assert.strictEqual(label({ t: 'A', fs: 100 }).toLabelDefinition({}).content[0].size, 100);
  const wideCtx = { font: '', measureText: t => ({ width: String(t).length * 60 }) };
  const wide = createLabel(
    { id: 'n' }, { t: 'x', fi: { t: 'W' }, fs: 100 }, false, false,
    wideCtx, { fontFamily: 'WideFont', iconFontFamily: 'WideFont' }, labelUnicode, undefined,
  ).toLabelDefinition({}).content[0];
  assert.ok(wide.size < 100, 'a glyph wider than its font size is shrunk to fit the badge');
});

check("'auto' font size fits only when an axis is bounded, and takes padding from that axis", () => {
  const unbounded = label({ t: 'abcd', fs: 'auto' }, { item: { id: 'n', fs: 30 } });
  assert.strictEqual(unbounded.toLabelDefinition({}).content[0].size, 30,
    'nothing to fit against, so no fitting: the item size stands');
  const widthOnly = label({ t: 'abcd', fs: 'auto', maxWidth: 40 }, { item: { id: 'n', fs: 30 } });
  widthOnly.setAvailableSize({ width: 40, height: Number.POSITIVE_INFINITY });
  assert.notStrictEqual(widthOnly.toLabelDefinition({}).content[0].size, 30,
    'ONE bounded axis is enough');

  // Vertical padding reduces the HEIGHT budget. With no left/right padding the two readings differ by
  // the whole 60px, and only the auto fit reports it.
  const tall = label({ t: 'abcd', fs: 'auto', padding: { top: 30, right: 0, bottom: 30, left: 0 } });
  tall.setAvailableSize({ width: Number.POSITIVE_INFINITY, height: 100 });
  const bare = label({ t: 'abcd', fs: 'auto', padding: { top: 0, right: 0, bottom: 0, left: 0 } });
  bare.setAvailableSize({ width: Number.POSITIVE_INFINITY, height: 40 });
  assert.strictEqual(tall.toLabelDefinition({}).content[0].size,
    bare.toLabelDefinition({}).content[0].size,
    '30/30 inside 100px leaves the same budget as a bare 40px');

  // Padding wider than the space available clamps the budget at 0, not below it: a negative width
  // makes the fitter return exactly 0 and the label vanishes.
  const swamped = label({ t: 'abcd', fs: 'auto', padding: { top: 0, right: 500, bottom: 0, left: 500 } });
  swamped.setAvailableSize({ width: 10, height: 40 });
  assert.ok(swamped.toLabelDefinition({}).content[0].size > 0, 'the budget clamps at zero');

  // Horizontal padding reduces the WIDTH budget, so it can force a wrap that the raw available width
  // would not.
  const fits = label({ t: 'aaaa bbbb', padding: { top: 0, right: 5, bottom: 0, left: 5 }, textWrap: 'normal' });
  fits.setAvailableSize({ width: 10 + textWidth('aaaa bbbb'), height: 1000 });
  assert.strictEqual(fits.toLabelDefinition({}).content.length, 1, 'a small padding still fits');
  const wraps = label({ t: 'aaaa bbbb', padding: { top: 0, right: 40, bottom: 0, left: 40 }, textWrap: 'normal' });
  wraps.setAvailableSize({ width: 10 + textWidth('aaaa bbbb'), height: 1000 });
  assert.ok(wraps.toLabelDefinition({}).content.length > 1, 'a wide one forces a wrap');
});

check('label text runs carry their own line, width, and padding-derived offset', () => {
  const twoLines = label({ t: 'ab\ncd', fs: 20 });
  const runs = twoLines.toLabelDefinition({}).content;
  assert.strictEqual(runs.length, 2, 'one run per line');
  assert.strictEqual(runs[0].text, 'ab', 'each run its own line');
  assert.strictEqual(runs[1].text, 'cd');
  assert.strictEqual(runs[1].dy - runs[0].dy, 20 * (1 + L_TEXT_PAD),
    'runs advance by the PADDED line height');
  // Bold reaches the measurement: a bold label measured non-bold comes out too narrow for its text.
  const fonts = [];
  const spyCtx = {
    font: '',
    measureText(text) { fonts.push(this.font); return { width: String(text).length * 6 }; },
  };
  createLabel(
    { id: 'n' }, { t: 'qwerty', fb: true }, false, false,
    spyCtx, { fontFamily: 'BoldSpy', iconFontFamily: 'BoldSpy' }, labelUnicode, undefined,
  ).getSize();
  assert.ok(fonts.length > 0 && fonts.some(f => /bold/.test(f)), 'a bold label is measured bold');

  const uneven = label({ t: 'a\nbbbb', fs: 20 }).toLabelDefinition({}).content;
  assert.strictEqual(uneven[0].width, textWidth('a', 20), 'each run its own measured width');
  assert.strictEqual(uneven[1].width, textWidth('bbbb', 20));

  // One line and no textAlignment, so the stack offset is {0,0} and only what this module adds
  // remains: the padding-derived shift, less HALF the line padding to centre the line in its slot.
  const pad = { top: 8, right: 0, bottom: 2, left: 10 };
  const single = label({ t: 'abcd', fs: 50, padding: pad }).toLabelDefinition({}).content[0];
  assert.strictEqual(single.dx, (pad.left - pad.right) / 2);
  assert.strictEqual(single.dy, (pad.top - pad.bottom) / 2 - (L_TEXT_PAD * 50) / 2);
});

check('a label definition merges caller placement UNDER its own extent', () => {
  const styled = label({ t: 'abcd', fbc: 'fill', borderRadius: [1, 2, 3, 4], b: 'black' });
  const def = styled.toLabelDefinition({ x: 5, y: 6, width: 999 });
  assert.strictEqual(def.x, 5, 'caller placement kept');
  assert.strictEqual(def.width, styled.getSize().width,
    "the label's own size overrides anything the caller put there");
  assert.strictEqual(def.fill, 'fill');
  assert.deepStrictEqual(def.cornerRadii, [1, 2, 3, 4]);
  assert.strictEqual(def.border.colour, 'black');
  assert.strictEqual(def.disjoint, false);
  assert.strictEqual(
    label({ t: 'a' }, { item: { id: 'n', fbc: 'itemFill' } }).toLabelDefinition({}).fill,
    'itemFill', 'the fill falls through to the item',
  );
  // Margin is outside the box, unlike padding, and scales with it.
  const margin = { top: 4, right: 6, bottom: 8, left: 10 };
  const withMargin = label({ t: 'abcd', margin });
  assert.deepStrictEqual(withMargin.getSizeWithMargin(), {
    width: withMargin.getSize().width + margin.left + margin.right,
    height: withMargin.getSize().height + margin.top + margin.bottom,
  });
  withMargin.applyScaleFactor(2);
  withMargin.setAvailableSize({ width: 1, height: 1 });
  withMargin.setAvailableSize({ width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY });
  assert.deepStrictEqual(withMargin.getMargin(), { top: 8, right: 12, bottom: 16, left: 20 },
    'the margin scales');
  // A non-empty label's layout size IS its size-with-margin; the collapse is the only difference.
  const roomy = label({ t: 'abcd', margin });
  assert.deepStrictEqual(roomy.getLayoutSize(), roomy.getSizeWithMargin(),
    'the layout size includes the margin');
});

check('a label is disjoint when positioned by number, or when it continues a disjoint one', () => {
  assert.strictEqual(label({ t: 'a' }).getDisjoint(), false, 'no position, no previous: attached');
  const detached = label({ t: 'a', position: { horizontal: 20, vertical: 'top' } });
  assert.strictEqual(detached.getDisjoint(), true, 'a finite coordinate detaches it');
  assert.strictEqual(label({ t: 'a', position: { vertical: 20, horizontal: 'left' } }).getDisjoint(),
    true, 'on either axis');
  assert.strictEqual(label({ t: 'a', position: 'ne' }).getDisjoint(), false,
    'a compass point is a position but not a coordinate');
  assert.strictEqual(
    label({ t: 'a', position: { horizontal: 'left', vertical: 'top' } }).getDisjoint(), false,
    'named edges do not detach',
  );

  // Inheritance. The three arms of "was a value supplied" all matter here, and only here: absent,
  // explicitly null, and a NaN number must all read as unspecified so the label continues the block.
  assert.strictEqual(label({ t: 'b' }, { previous: detached }).getDisjoint(), true,
    'an unpositioned label inherits detachment');
  assert.strictEqual(
    label({ t: 'b', position: { horizontal: Number.NaN, vertical: 'top' } },
      { previous: detached }).getDisjoint(),
    true, 'a NaN coordinate leaves the axis unspecified',
  );
  assert.strictEqual(
    label({ t: 'b', position: { horizontal: null, vertical: 'top' } },
      { previous: detached }).getDisjoint(),
    true, 'and so does an explicit null',
  );
  assert.strictEqual(label({ t: 'b', position: null }, { previous: detached }).getDisjoint(), true,
    'a null position is absent, not an object to read axes off');
  assert.strictEqual(
    label({ t: 'b', position: { vertical: 'inherit', horizontal: 'left' } },
      { previous: detached }).getDisjoint(),
    true, 'an inherited vertical continues the block',
  );
  // Fully pinned down on both axes: does NOT continue it.
  assert.strictEqual(
    label({ t: 'b', position: { vertical: 'top', horizontal: 'left' } },
      { previous: detached }).getDisjoint(),
    false, 'a fully specified named position does not inherit',
  );
  assert.strictEqual(label({ t: 'b', position: 'ne' }, { previous: detached }).getDisjoint(), false,
    'nor does a compass point');
  assert.strictEqual(label({ t: 'b' }, { previous: label({ t: 'a' }) }).getDisjoint(), false,
    'and nothing is inherited from an attached label');
});

check('the three position walks differ, and the difference is how they treat next', () => {
  const first = label({ t: 'a', position: { vertical: 'bottom', horizontal: 'right' } });
  const second = label({ t: 'b', position: { vertical: 'next', horizontal: 'inherit' } },
    { previous: first });
  assert.strictEqual(second.getPreviousLabel(), first, 'the chain the walks depend on');
  assert.strictEqual(first.getPreviousLabel(), undefined);

  assert.strictEqual(second.getLastDefinedHorizontal(), 'right', "'inherit' is chased");
  assert.strictEqual(second.getLastDefinedVertical(), 'bottom', "and so is 'next'");
  assert.strictEqual(second.getLastNonInheritedVertical(), 'next',
    "but getLastNonInheritedVertical STOPS at 'next' -- that one value is why both exist");
  assert.strictEqual(
    label({ t: 'b', position: { vertical: 'top', horizontal: 'next' } }, { previous: first })
      .getLastDefinedHorizontal(),
    'right', "'next' is chased on the horizontal too",
  );

  // Two hops, to prove each walk is a loop rather than a single step.
  const inheritOnce = label({ t: 'b', position: { vertical: 'inherit', horizontal: 'inherit' } },
    { previous: first });
  const inheritTwice = label({ t: 'c', position: { vertical: 'inherit', horizontal: 'inherit' } },
    { previous: inheritOnce });
  assert.strictEqual(inheritTwice.getLastDefinedHorizontal(), 'right');
  assert.strictEqual(inheritTwice.getLastDefinedVertical(), 'bottom');
  assert.strictEqual(inheritTwice.getLastNonInheritedVertical(), 'bottom');

  // The artifact walks the STYLE parameter and reassigns it; the label must survive its own walk.
  assert.strictEqual(second.getLastDefinedHorizontal(), 'right', 'repeatable');
  assert.strictEqual(second.toLabelDefinition({}).content[0].text, 'b', 'and the style is intact');
});

check('isOutside reads the resolved axes, and inherits through next', () => {
  assert.strictEqual(
    label({ t: 'a', position: { vertical: 'outside-top', horizontal: 'centre' } }).isOutside(),
    true, 'an outside vertical',
  );
  assert.strictEqual(
    label({ t: 'a', position: { vertical: 'middle', horizontal: 'outside-left' } }).isOutside(),
    true, 'an outside horizontal -- both axes are tested',
  );
  assert.strictEqual(
    label({ t: 'a', position: { vertical: 'top', horizontal: 'left' } }).isOutside(), false,
  );
  assert.strictEqual(
    label({ t: 'a', position: { vertical: 30, horizontal: 40 } }).isOutside(), false,
    'coordinates are guarded by the typeof tests',
  );
  // A label that names its own vertical keeps it, even under an outside label: 'next' and only 'next'
  // is resolved against the previous.
  const outsideAbove = label({ t: 'a', position: { vertical: 'outside-top', horizontal: 'centre' } });
  assert.strictEqual(
    label({ t: 'b', position: { vertical: 'top', horizontal: 'centre' } },
      { previous: outsideAbove }).isOutside(),
    false, 'not dragged outside by the label above it',
  );
  // Outside by the previous label's HORIZONTAL, so the resolved vertical looks ordinary and only
  // `previousLabel.isOutside()` can see it.
  const sideAbove = label({ t: 'a', position: { vertical: 'middle', horizontal: 'outside-left' } });
  assert.strictEqual(
    label({ t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
      { previous: sideAbove }).isOutside(),
    true, "a 'next' label inherits outsideness even when its own axes look inside",
  );
  assert.strictEqual(
    label({ t: 'b', position: { vertical: 'middle', horizontal: 'next' } },
      { previous: sideAbove }).isOutside(),
    true, "'next' on the horizontal resolves against the previous label too",
  );
  // Stacking below a bottom-aligned label puts you past the edge.
  const bottomAbove = label({ t: 'a', position: { vertical: 'bottom', horizontal: 'centre' } });
  assert.strictEqual(
    label({ t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
      { previous: bottomAbove }).isOutside(),
    true,
  );
  const topAbove = label({ t: 'a', position: { vertical: 'top', horizontal: 'centre' } });
  assert.strictEqual(
    label({ t: 'b', position: { vertical: 'next', horizontal: 'centre' } },
      { previous: topAbove }).isOutside(),
    false, 'but stacking below a top-aligned one does not',
  );
  // DEFECT IN THE ORIGINAL, pinned rather than fixed: 'next' with nothing to be next to resolves to
  // undefined and `.includes` is called on it immediately.
  assert.throws(
    () => label({ t: 'a', position: { vertical: 'next', horizontal: 'centre' } }).isOutside(),
    TypeError, "a FIRST label positioned 'next' throws",
  );
});

check('getPushContent reports the axis a label pushes, and stretch can suppress it', () => {
  assert.strictEqual(label({ t: 'a' }).getPushContent(), 'vertical', 'no position: the default axis');
  assert.strictEqual(
    label({ t: 'a', position: { vertical: 'outside-top', horizontal: 'centre' } })
      .getPushContent(),
    'none', 'a label clear of the node pushes nothing',
  );
  assert.strictEqual(
    label({ t: 'a', position: { vertical: 'middle', horizontal: 'left' } }).getPushContent(),
    'horizontal', 'middle and pinned to a side',
  );
  assert.strictEqual(
    label({ t: 'a', position: { vertical: 'top', horizontal: 'left' } }).getPushContent(),
    'vertical', 'anything else',
  );
  // The fit mode is minHEIGHT. Both axes are named here, so only the fit mode can produce
  // 'horizontal'; reading minWidth instead would invert which labels spread across their node.
  assert.strictEqual(
    label({ t: 'a', minHeight: 'stretch', position: { vertical: 'top', horizontal: 'left' } })
      .getPushContent(),
    'horizontal', "a 'stretch' minHeight sets the fit mode",
  );
  assert.strictEqual(
    label({ t: 'a', minWidth: 'stretch', position: { vertical: 'top', horizontal: 'left' } })
      .getPushContent(),
    'vertical', 'a stretch minWidth is not the fit mode',
  );
  // Filling the box suppresses the push entirely -- but only against the node's body.
  const centred = { t: 'a', position: { vertical: 'middle', horizontal: 'centre' } };
  assert.strictEqual(label(centred, { inside: true }).getPushContent(), 'none',
    'a dead-centre label fills the box on its own');
  assert.strictEqual(label(centred, { inside: false }).getPushContent(), 'vertical',
    'and outside the body the suppression is gated off');
  assert.strictEqual(
    label({ t: 'a', minWidth: 'stretch', position: { vertical: 'top', horizontal: 'left' } },
      { inside: true }).getPushContent(),
    'none', 'stretching the width with a non-middle vertical also fills it',
  );
  assert.ok(
    label({ t: 'a', minWidth: 'stretch', position: { vertical: 'middle', horizontal: 'left' } },
      { inside: true }).getPushContent() !== 'none',
    'but a middle, side-pinned, width-stretching label still pushes',
  );
  // Symmetrically for the height term: a stretching height with a non-centre horizontal fills it.
  assert.strictEqual(
    label({ t: 'a', minHeight: 'stretch', position: { vertical: 'middle', horizontal: 'left' } },
      { inside: true }).getPushContent(),
    'none', 'stretching the height with a non-centre horizontal fills the box',
  );
  assert.ok(
    label({ t: 'a', minHeight: 'stretch', position: { vertical: 'top', horizontal: 'centre' } },
      { inside: true }).getPushContent() !== 'none',
    'but not when the horizontal IS centre',
  );
});

check('a compass position short-circuits, and insideNodeBody decides where an unplaced label goes', () => {
  const compass = label({ t: 'a', position: 'ne' });
  assert.strictEqual(compass.isAtCompassPoint(), true);
  assert.strictEqual(compass.getPosition().verticalWasUndefined, undefined,
    'a compass point sets no *WasUndefined flags: nothing was inferred');
  assert.strictEqual(label({ t: 'a' }).isAtCompassPoint(), false);
  assert.strictEqual(label({ t: 'a', position: { vertical: 'top' } }).isAtCompassPoint(), false);
  // The third parameter is `placeBelowWhenUnpositioned` where it reaches `resolveAlignment`.
  assert.strictEqual(label({ t: 'a' }, { inside: false }).getPosition().vertical, 'middle',
    'not against the body: centred on it');
  assert.strictEqual(label({ t: 'a' }, { inside: true }).getPosition().vertical, 'outside-bottom',
    'against the body: clear of its bottom edge');
  // getPosition returns the RESOLVED alignment, not the next-resolved one: the walks and isOutside
  // both read the raw value and would loop or mis-resolve otherwise.
  const first = label({ t: 'a', position: { vertical: 'bottom', horizontal: 'right' } });
  assert.strictEqual(
    label({ t: 'b', position: { vertical: 'next', horizontal: 'centre' } }, { previous: first })
      .getPosition().vertical,
    'next', "'next' is reported as itself",
  );
});
// ===========================================================================
console.log(`\n${failures} failure(s)`);
if (0 === failures) console.log('MODULE: all assertions passed');
else process.exitCode = 1;
