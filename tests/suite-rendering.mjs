/**
 * Persisted suite for the canvas rendering stack.
 *
 * Fourteen modules, one pipeline. A primitive is *built* (`primitiveFactory`), *placed* in a layer
 * (`primitiveLayers`, `itemLayerScope`), *walked* (`drawLoop`, gated by `drawScheduler`), *converted*
 * into a draw command (`shapeRendering`, `rectRendering`, `arcRendering`, `bezierRendering`,
 * `glyphRendering`, `primitiveRenderers`) and finally *replayed* onto a 2D context
 * (`canvasRenderer`, `canvas2dBackend`, `backgroundPaint`).
 *
 * The load-bearing property of the last stage is not any single coordinate — it is the **order** of the
 * calls. Canvas is a state machine: a `fill` before its `fillStyle` paints the previous colour, a
 * missing `restore` leaks a rotation into every later shape, a `stroke` before `closePath` leaves a
 * shape open. None of that shows up as a wrong number anywhere. So the backend is driven through a
 * recording `CanvasRenderingContext2D` double that captures every method call *and* every state
 * assignment in one ordered list, and the assertions are made on that sequence: save/restore balance,
 * transform-before-clear, path-command order, fill before stroke.
 *
 * What is asserted structurally rather than numerically, and why:
 *
 *  - **Layer ordering and z-order.** `primitiveLayers` never sorts anything. Render order *is* linked
 *    list order, and a layer is a pair of sentinels in that list, so inserting into an earlier layer
 *    after a later one still draws first. That is the whole design, and it is invisible unless the walk
 *    order is asserted directly.
 *  - **The scheduler coalescing requests.** Three `redraw()` calls before a frame produce one repaint,
 *    and an idle scheduler produces no repaint at all. Both halves matter: coalescing without the idle
 *    check paints continuously.
 *  - **The primitive factory's call shape.** Every builder is `(…fields, id, …) -> allocate(id, type)`
 *    then `emit(primitive)`, exactly once. The recycling design in `primitiveLayers` depends on it, and
 *    a builder that allocated twice or emitted zero times would still draw correctly on the first frame.
 *  - **Degenerate geometry does not throw.** Zero radius, zero-size rect, coincident bezier control
 *    points. These arise from real charts at extreme zoom, and a throw inside a draw loop kills the
 *    whole frame rather than one shape.
 *
 * Defects are pinned as found and never corrected in `src/`; each is marked DEFECT PINNED below.
 *
 * Partial coverage, declared up front:
 *  - `glyphRendering.emitGlyph`'s *text* branch calls `emitLinkLabel` (`linkPrimitives.js`), which pulls
 *    in the whole label layout stack. The other three dispatch branches are covered; the text branch is
 *    exercised only for its `emitter.circle` call shape via the row walk. Noted at the site.
 *  - `canvas2dBackend.drawImage` is driven with an inline element (`src.type !== 'url'`) and with a
 *    URL against an image-store double. Real `HTMLImageElement` decoding is out of reach here.
 *  - `primitiveLayers.drawShadowCanvas` is exercised end to end, but `createOffscreenContext` needs a
 *    `document`, so a minimal DOM double is installed for it.
 *
 * Run: node tests/suite-rendering.mjs
 */
import assert from 'node:assert';

/* -------------------------------------------------------------------- DOM doubles */

/**
 * A minimal `document` + `window`, installed before anything that measures text or creates an
 * offscreen canvas. `textMeasurement.probeLineHeight` lays a span out in the DOM, and
 * `canvasRenderer.createOffscreenContext` calls `document.createElement('canvas')`.
 */
const installDom = () => {
  const created = [];
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') {
        const canvas = { tagName: 'CANVAS', width: 0, height: 0, style: {} };
        // THE DOUBLE WAS THE BLIND SPOT. `getContext` ignored its argument entirely and the context read
        // `canvas.width` lazily, so `createOffscreenContext` asking for a `webgl` context, or sizing the
        // canvas AFTER `getContext` instead of before, both went unnoticed. Recorded here: the type
        // requested, and the size AT THE MOMENT the context was taken.
        canvas.getContext = (type) => {
          canvas.requestedContextType = type;
          canvas.sizeWhenContextTaken = { width: canvas.width, height: canvas.height };
          return recordingContext({ canvas });
        };
        created.push(canvas);
        return canvas;
      }
      // The measurement probe span. `offsetHeight` is what `probeLineHeight` reads.
      return { tagName: tag.toUpperCase(), style: {}, innerText: '', className: '', offsetHeight: 30 };
    },
    body: { appendChild() {}, removeChild() {} },
    getElementById: () => null,
  };
  globalThis.window = { getComputedStyle: () => ({ getPropertyValue: () => '"x"' }) };
  return created;
};

/* ------------------------------------------------------- the recording 2D context */

/** Context properties whose assignment is part of the observable draw sequence. */
const RECORDED_STATE = new Set([
  'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'lineDashOffset',
  'globalAlpha', 'font', 'textAlign', 'textBaseline', 'imageSmoothingQuality',
  'globalCompositeOperation',
]);

/** Methods recorded by name and arguments. */
const RECORDED_METHODS = [
  'save', 'restore', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo',
  'arc', 'arcTo', 'rect', 'stroke', 'fill', 'fillRect', 'strokeRect', 'clearRect', 'clip',
  'setTransform', 'transform', 'translate', 'rotate', 'scale', 'setLineDash', 'drawImage', 'fillText',
];

/**
 * A `CanvasRenderingContext2D` double that records every call and every state assignment into one
 * ordered list.
 *
 * State assignments are recorded through a `Proxy` set trap rather than per-property setters, so a
 * property the source starts writing that this suite did not anticipate shows up as a plain value read
 * back correctly, and the recorded set is explicit (`RECORDED_STATE`).
 */
function recordingContext({ canvas = { width: 200, height: 100 } } = {}) {
  const calls = [];
  const gradients = [];

  const target = {
    canvas,
    calls,
    gradients,
    /** Just the ordered names, which is what most sequence assertions want. */
    names: () => calls.map(call => call.name),
    /** Ordered names filtered to a subset, for asserting relative order only. */
    orderOf: wanted => calls.map(call => call.name).filter(name => wanted.includes(name)),
    /** Every recorded call of one name. */
    callsTo: name => calls.filter(call => call.name === name),
    /** First recorded value assigned to a state property. */
    firstSet: prop => (calls.find(call => call.name === `set:${prop}`) || {}).args,
    /** Every value assigned to a state property, in order. */
    setsOf: prop => calls.filter(call => call.name === `set:${prop}`).map(call => call.args[0]),
    indexOf: name => calls.map(call => call.name).indexOf(name),
    lastIndexOf: name => calls.map(call => call.name).lastIndexOf(name),
    measureText: text => ({ width: `${text}`.length * 6 }),
    createLinearGradient(x0, y0, x1, y1) {
      calls.push({ name: 'createLinearGradient', args: [x0, y0, x1, y1] });
      const gradient = {
        isGradient: true,
        from: { x: x0, y: y0 },
        to: { x: x1, y: y1 },
        stops: [],
        addColorStop(offset, colour) {
          gradient.stops.push({ offset, colour });
        },
      };
      gradients.push(gradient);
      return gradient;
    },
  };

  for (const name of RECORDED_METHODS) {
    target[name] = (...args) => {
      calls.push({ name, args });
    };
  }

  return new Proxy(target, {
    set(object, prop, value) {
      if (RECORDED_STATE.has(prop)) calls.push({ name: `set:${prop}`, args: [value] });
      object[prop] = value;
      return true;
    },
  });
}

/**
 * Asserts that a recorded sequence is save/restore balanced and never dips below zero.
 *
 * An unbalanced context is the single most damaging rendering defect there is: the leak is silent on
 * the shape that caused it and corrupts every shape drawn afterwards.
 */
const assertBalanced = (context, why) => {
  let depth = 0;
  for (const call of context.calls) {
    if (call.name === 'save') depth++;
    if (call.name === 'restore') {
      depth--;
      assert.ok(depth >= 0, `${why}: restore without a matching save`);
    }
  }
  assert.strictEqual(depth, 0, `${why}: ${depth} unbalanced save(s)`);
};

installDom();

/* ------------------------------------------------------------------- the imports */

import {
  addGradientStop, applyDash, createGradient, drawCircle, drawImage, drawRect, drawRoundedRect,
  drawText, drawTriangle, resetDash, resolveStyle, strokeArc, strokeBezier, strokeLine, strokePath,
} from '../src/render/canvas2dBackend.js';
import {
  CANVAS_2D_HANDLERS, clearCanvas, compositeCanvas, createOffscreenContext, drawToCanvas,
} from '../src/render/canvasRenderer.js';
import { drawLayers, setPrimitiveRenderer } from '../src/render/drawLoop.js';
import { createDrawScheduler, DEFAULT_REDRAW_QUALITY } from '../src/render/drawScheduler.js';
import {
  applyCssGradient, paintBackgroundColour, paintBackgroundGradient,
} from '../src/render/backgroundPaint.js';
import { createPrimitiveLayers, EXTRAS_LIST_ID } from '../src/render/primitiveLayers.js';
import {
  makeArcBuilder, makeBezierBuilder, makeCircleBuilder, makeImageBuilder, makeLineBuilder,
  makeRectBuilder, makeTextBuilder, makeTriangleBuilder,
} from '../src/render/primitiveFactory.js';
import {
  createUnboundedViewport, PRIMITIVE_RENDERERS, renderPrimitive, renderText, renderTriangle,
} from '../src/render/primitiveRenderers.js';
import {
  buildRoundedRectPath, renderCircle, resolveBorderWidth, resolveFillAndStroke,
} from '../src/render/shapeRendering.js';
import { rectBounds, renderCustomShape, renderImage, renderLine, renderRect } from '../src/render/rectRendering.js';
import {
  arcGradient, buildArcSegments, interpolateColourRamp, pointOnCircle, renderArc,
} from '../src/render/arcRendering.js';
import {
  buildBezierGradients, buildTangentGradient, projectOntoRay, renderBezier,
} from '../src/render/bezierRendering.js';
import { emitFontIcon, emitGlyph, emitGlyphRow, ICON_BOX_FACTOR } from '../src/render/glyphRendering.js';
import { withItemLayer } from '../src/render/itemLayerScope.js';
import { measureText } from '../src/chart/textMeasurement.js';
import { PrimitiveType, AreaType, STYLE } from '../src/core/constants.js';
import { NAMED_COLORS } from '../src/core/color.js';
import { LAYER } from '../src/render/layerStack.js';

/* ------------------------------------------------------------- shared fixtures */

/** A shape list double: what every renderer reads off `itemPrimitives`. */
const itemOf = (over = {}) => ({
  bg: false, gh: false, isHitTested: true, hiddenByGenerator: false,
  positionIndex: [-1, -1, -1], ...over,
});

/** Collects emitted draw commands. */
const collector = () => {
  const commands = [];
  const emit = command => commands.push(command);
  emit.commands = commands;
  emit.types = () => commands.map(command => command.type);
  return emit;
};

/** The unbounded viewport, which is what every offscreen and export path uses. */
const view = createUnboundedViewport(1);

// =========================================================== canvas2dBackend: dashing
{
  // A dash longer than a pixel gets BUTT caps, so the dash length is exactly what was solved for.
  const context = recordingContext();
  applyDash(context, { dash: 6, gap: 3 });
  assert.strictEqual(context.setsOf('lineCap')[0], 'butt');
  assert.deepStrictEqual(context.callsTo('setLineDash')[0].args[0], [6, 3]);
}
{
  // A dot -- 1px or less -- gets ROUND caps, so it renders as a circle rather than a tiny square.
  // The boundary is `> 1`, so exactly 1 is a dot.
  const context = recordingContext();
  applyDash(context, { dash: 1, gap: 2 });
  assert.strictEqual(context.setsOf('lineCap')[0], 'round');
  const smaller = recordingContext();
  applyDash(smaller, { dash: 0.5, gap: 2 });
  assert.strictEqual(smaller.setsOf('lineCap')[0], 'round');
}
{
  // The dash pattern array is MODULE-LEVEL and reused, so `setLineDash` receives the same array
  // object every time. Pinned because it means a caller must not retain it.
  const context = recordingContext();
  applyDash(context, { dash: 4, gap: 2 });
  applyDash(context, { dash: 8, gap: 4 });
  const [first, second] = context.callsTo('setLineDash');
  assert.strictEqual(first.args[0], second.args[0], 'one shared array');
  assert.deepStrictEqual(second.args[0], [8, 4], 'holding the latest pattern');
}
{
  // DEFECT PINNED (GAPS.md §2): `resetDash` is a complete, obviously-correct dash reset wrapped in a
  // constant-folded `if (0)`. It does NOTHING. Consequence: a dashed draw leaks its pattern and its
  // round lineCap onto whatever is drawn next. Asserted as a total absence of calls, so flipping
  // `DASH_RESET_ENABLED` fails here and forces the change to be deliberate.
  const context = recordingContext();
  resetDash(context);
  assert.deepStrictEqual(context.calls, [], 'resetDash is dead');
}

// ================================================= canvas2dBackend: styles and gradients
{
  // A gradient style becomes a real `createLinearGradient` with its stops added in order, faded by
  // each stop's own opacity.
  const context = recordingContext();
  // The four axis coordinates are all DIFFERENT, and none is the negation or the mirror of another, so
  // `createLinearGradient(x0, y0, x1, y1)` cannot be satisfied by any permutation of them. A start at
  // the origin -- the obvious fixture -- leaves start.x and start.y interchangeable.
  const gradient = createGradient(context, {
    direction: { start: { x: 3, y: 7 }, end: { x: 10, y: 20 } },
    stops: [{ offset: 0, colour: 'rgb(255,0,0)', opacity: 1 }, { offset: 1, colour: 'rgb(0,0,255)', opacity: 0.5 }],
  });
  assert.deepStrictEqual(context.callsTo('createLinearGradient')[0].args, [3, 7, 10, 20]);
  assert.strictEqual(gradient.stops.length, 2);
  assert.strictEqual(gradient.stops[0].offset, 0);
  assert.strictEqual(gradient.stops[0].colour, 'rgb(255,0,0)', 'opacity 1 leaves the colour alone');
  assert.strictEqual(gradient.stops[1].colour, 'rgba(0,0,255,0.5)', 'and 0.5 folds into the alpha');
}
{
  // `addGradientStop` on its own, since it is exported and used directly.
  const stops = [];
  addGradientStop({ addColorStop: (offset, colour) => stops.push([offset, colour]) },
    { offset: 0.25, colour: 'rgb(0,255,0)', opacity: 0.5 });
  assert.deepStrictEqual(stops, [[0.25, 'rgba(0,255,0,0.5)']]);
}
{
  // `resolveStyle` dispatches on `type`: a gradient object for 'gradient', a faded colour STRING
  // otherwise. The context only accepts those two, so a third shape would fail at paint time.
  const context = recordingContext();
  const solid = resolveStyle(context, { type: 'solid', colour: 'rgb(1,2,3)', opacity: 0.5 });
  assert.strictEqual(solid, 'rgba(1,2,3,0.5)');
  const gradient = resolveStyle(context, {
    type: 'gradient', direction: { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
    stops: [{ offset: 0, colour: 'rgb(0,0,0)', opacity: 1 }],
  });
  assert.strictEqual(gradient.isGradient, true);
}

// ============================================================ canvas2dBackend: strokes
{
  // ONE SUB-PATH PER ARC SEGMENT, in the order beginPath -> strokeStyle -> arc -> stroke. Sharing a
  // path across segments would stroke the earlier ones again with the later one's style.
  const context = recordingContext();
  strokeArc(context, {
    strokeWidth: 3, x: 10, y: 20, r: 5,
    segments: [
      { offset: 0, startAngle: 0, endAngle: 1, strokeStyle: { type: 'solid', colour: 'rgb(1,0,0)', opacity: 1 } },
      { offset: 5, startAngle: 1, endAngle: 2, strokeStyle: { type: 'solid', colour: 'rgb(0,1,0)', opacity: 1 } },
    ],
  });
  assert.deepStrictEqual(context.orderOf(['beginPath', 'set:strokeStyle', 'arc', 'stroke']),
    ['beginPath', 'set:strokeStyle', 'arc', 'stroke', 'beginPath', 'set:strokeStyle', 'arc', 'stroke']);
  assert.strictEqual(context.setsOf('lineWidth')[0], 3);
  // The arc's own centre and radius are shared; only the angles vary per segment.
  assert.deepStrictEqual(context.callsTo('arc')[0].args, [10, 20, 5, 0, 1, false]);
  assert.deepStrictEqual(context.callsTo('arc')[1].args, [10, 20, 5, 1, 2, false]);
  assertBalanced(context, 'strokeArc');
}
{
  // DASH CONTINUITY ACROSS SEGMENTS: the per-segment `lineDashOffset` is `segment.offset` plus the
  // command's base offset, which is what keeps one pattern running across sub-arcs of a two-colour
  // arc rather than restarting at each join.
  const context = recordingContext();
  strokeArc(context, {
    dashing: { dash: 4, gap: 2, dashOffset: 100 }, strokeWidth: 2, x: 0, y: 0, r: 10,
    segments: [
      { offset: 0, startAngle: 0, endAngle: 1, strokeStyle: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 } },
      { offset: 7, startAngle: 1, endAngle: 2, strokeStyle: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 } },
    ],
  });
  assert.deepStrictEqual(context.setsOf('lineDashOffset'), [100, 107]);
  // And the dash is applied BEFORE the first beginPath, so no segment is stroked undashed.
  // The count assertion is what makes the ordering one load-bearing: `indexOf` returns -1 for a call
  // that never happened, and -1 is less than every real index, so dropping the `applyDash` call
  // ENTIRELY satisfied the comparison below. Mutation found that; the ordering test alone was vacuous
  // against the very mutant it was written for.
  assert.strictEqual(context.callsTo('setLineDash').length, 1, 'the dash is actually applied');
  assert.ok(context.indexOf('setLineDash') < context.indexOf('beginPath'));
}
{
  // ZERO RADIUS does not throw and is passed through rather than skipped -- the backend draws what it
  // is given, and culling is the renderers' job.
  const context = recordingContext();
  assert.doesNotThrow(() => strokeArc(context, {
    strokeWidth: 1, x: 0, y: 0, r: 0,
    segments: [{ offset: 0, startAngle: 0, endAngle: 0, strokeStyle: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 } }],
  }));
  assert.strictEqual(context.callsTo('arc')[0].args[2], 0);
}
{
  // A BEZIER WITH ONE STYLE SPANNING BOTH HALVES is one continuous stroke: a single beginPath, a
  // single moveTo, two bezierCurveTo, one stroke. The second segment carries no `strokeStyle`, which
  // is the signal to continue the current path rather than open a new one.
  // Every one of the sixteen coordinates is DISTINCT, and xs never equals ys at the same index. With
  // `xs: [0,1,2,3], ys: [0,1,2,3]` -- the obvious fixture -- `moveTo(xs[0], ys[0])` is indistinguishable
  // from `moveTo(ys[0], xs[0])`, and a wrong control-point index lands on a plausible value.
  const context = recordingContext();
  strokeBezier(context, {
    strokeWidth: 2,
    segments: [
      { strokeStyle: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 }, offset: 0, xs: [2, 11, 23, 37], ys: [5, 13, 29, 41] },
      { offset: 10, xs: [37, 47, 53, 61], ys: [41, 59, 67, 71] },
    ],
  });
  assert.deepStrictEqual(context.orderOf(['beginPath', 'moveTo', 'bezierCurveTo', 'stroke', 'closePath']),
    ['beginPath', 'moveTo', 'bezierCurveTo', 'bezierCurveTo', 'stroke', 'closePath']);
  // The sub-path starts at the segment's FIRST point, x then y -- not at a control point.
  assert.deepStrictEqual(context.callsTo('moveTo')[0].args, [2, 5]);
  // `bezierCurveTo` takes control points 1..3; index 0 is the current point from `moveTo`.
  assert.deepStrictEqual(context.callsTo('bezierCurveTo')[0].args, [11, 13, 23, 29, 37, 41]);
  // The continuing segment adds its own curve from the current point, so index 0 is skipped there too.
  assert.deepStrictEqual(context.callsTo('bezierCurveTo')[1].args, [47, 59, 53, 67, 61, 71]);
  assertBalanced(context, 'strokeBezier one style');
}
{
  // TWO STYLES become two strokes, and the previous one is CLOSED OFF FIRST:
  // stroke -> closePath -> beginPath -> strokeStyle -> moveTo. Switching `strokeStyle` without that
  // would restroke the first half in the second half's colour.
  const context = recordingContext();
  strokeBezier(context, {
    dashing: { dash: 4, gap: 2, dashOffset: 100 }, strokeWidth: 2,
    segments: [
      { strokeStyle: { type: 'solid', colour: 'rgb(1,0,0)', opacity: 1 }, offset: 0, xs: [0, 1, 2, 3], ys: [7, 8, 9, 10] },
      { strokeStyle: { type: 'solid', colour: 'rgb(0,0,1)', opacity: 1 }, offset: 9, xs: [3, 4, 5, 6], ys: [10, 11, 12, 13] },
    ],
  });
  assert.deepStrictEqual(
    context.orderOf(['beginPath', 'set:strokeStyle', 'moveTo', 'bezierCurveTo', 'stroke', 'closePath']),
    ['beginPath', 'set:strokeStyle', 'moveTo', 'bezierCurveTo',
      'stroke', 'closePath', 'beginPath', 'set:strokeStyle', 'moveTo', 'bezierCurveTo',
      'stroke', 'closePath']);
  // The second style's dash phase is its own offset PLUS the command's base offset, so the pattern
  // continues across the join. A base offset of 0 -- the earlier fixture -- made the `+ baseOffset`
  // term invisible, so dropping it entirely still passed.
  assert.deepStrictEqual(context.setsOf('lineDashOffset'), [100, 109]);
}
{
  // COINCIDENT CONTROL POINTS -- a degenerate curve collapsed to a point -- do not throw, and the
  // command is still issued. Real charts produce these for zero-length self-links at low zoom.
  const context = recordingContext();
  assert.doesNotThrow(() => strokeBezier(context, {
    strokeWidth: 1,
    segments: [{ strokeStyle: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 }, offset: 0, xs: [5, 5, 5, 5], ys: [5, 5, 5, 5] }],
  }));
  assert.deepStrictEqual(context.callsTo('bezierCurveTo')[0].args, [5, 5, 5, 5, 5, 5]);
  assertBalanced(context, 'degenerate bezier');
}
{
  // A straight line: beginPath -> strokeStyle -> moveTo -> lineTo -> stroke -> closePath.
  const context = recordingContext();
  strokeLine(context, {
    strokeWidth: 4, strokeStyle: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 },
    start: { x: 1, y: 2 }, end: { x: 3, y: 4 },
  });
  assert.deepStrictEqual(context.names(),
    ['set:lineWidth', 'beginPath', 'set:strokeStyle', 'moveTo', 'lineTo', 'stroke', 'closePath']);
  assert.deepStrictEqual(context.callsTo('moveTo')[0].args, [1, 2]);
  assert.deepStrictEqual(context.callsTo('lineTo')[0].args, [3, 4]);
}
{
  // A ZERO-LENGTH LINE is emitted unchanged. Canvas draws nothing for it, which is the desired
  // outcome, but it must not throw or be special-cased into a dot.
  const context = recordingContext();
  assert.doesNotThrow(() => strokeLine(context, {
    strokeWidth: 1, strokeStyle: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 },
    start: { x: 7, y: 7 }, end: { x: 7, y: 7 },
  }));
  assert.deepStrictEqual(context.callsTo('lineTo')[0].args, [7, 7]);
}
{
  // `strokePath` maps its three segment types onto exactly three context calls, and an 'A' becomes
  // `arcTo(tangentX, tangentY, x, y, radius)` -- corner point first, which is the form the rounded-rect
  // path builder emits. Getting that argument order wrong bends every dashed border inside out.
  // Every coordinate here is distinct and non-zero, and no point has x === y. A path starting at the
  // origin with a horizontal edge -- the obvious fixture -- leaves `moveTo(x, y)` and `moveTo(y, x)`
  // indistinguishable, and satisfies a count-and-type assertion even when 'M' and 'L' are confused.
  const context = recordingContext();
  strokePath(context, {
    stroke: { width: 2, colour: 'rgb(0,0,0)', opacity: 0.4 },
    isClosed: true,
    segments: [
      { type: 'M', x: 3, y: 7 },
      { type: 'L', x: 11, y: 19 },
      { type: 'A', x: 23, y: 29, radius: 5, initialTangentTo: { x: 31, y: 37 } },
    ],
  });
  assert.deepStrictEqual(context.callsTo('arcTo')[0].args, [31, 37, 23, 29, 5]);
  // The whole sequence, with arguments: this is what pins 'M' to `moveTo` and 'L' to `lineTo`. A
  // per-name count cannot, because swapping the two branches leaves both counts at one.
  assert.deepStrictEqual(context.calls.map(call => [call.name, ...call.args]), [
    ['set:lineWidth', 2],
    ['set:strokeStyle', 'rgba(0,0,0,0.4)'],
    ['beginPath'],
    ['moveTo', 3, 7],
    ['lineTo', 11, 19],
    ['arcTo', 31, 37, 23, 29, 5],
    ['closePath'],
    ['stroke'],
  ]);
  // `closePath` before `stroke`, so the outline is shut before it is painted.
  assert.ok(context.indexOf('closePath') < context.indexOf('stroke'));
}
{
  // An OPEN path does not close, and a missing radius on an 'A' defaults to 0 rather than passing
  // `undefined` into `arcTo` (which would throw in a real context).
  const context = recordingContext();
  strokePath(context, {
    stroke: { width: 1, colour: 'rgb(0,0,0)', opacity: 1 },
    isClosed: false,
    segments: [{ type: 'M', x: 0, y: 0 }, { type: 'A', x: 1, y: 1, initialTangentTo: { x: 1, y: 0 } }],
  });
  assert.strictEqual(context.callsTo('closePath').length, 0);
  assert.strictEqual(context.callsTo('arcTo')[0].args[4], 0);
}

// ============================================================ canvas2dBackend: shapes
{
  // FILL BEFORE STROKE, with the path closed before either. Stroking first then filling would paint
  // the fill over the inner half of the stroke and halve every border's apparent width.
  const context = recordingContext();
  drawCircle(context, {
    fill: { colour: 'rgb(255,0,0)', opacity: 1 },
    stroke: { width: 2, colour: 'rgb(0,0,0)', opacity: 1 },
    x: 5, y: 9, r: 10,
  });
  assert.deepStrictEqual(context.orderOf(['beginPath', 'arc', 'closePath', 'fill', 'stroke']),
    ['beginPath', 'arc', 'closePath', 'fill', 'stroke']);
  // Full circle, anticlockwise flag false. Centre x and y DIFFER, so a swap of the two is caught; every
  // other drawCircle fixture in this suite sits at the origin, where they are interchangeable.
  const [centreX, centreY, radius, from, to, anticlockwise] = context.callsTo('arc')[0].args;
  assert.strictEqual(centreX, 5);
  assert.strictEqual(centreY, 9);
  assert.strictEqual(radius, 10);
  assert.strictEqual(from, 0);
  assert.ok(Math.abs(to - 2 * Math.PI) < 1e-12);
  assert.strictEqual(anticlockwise, false);
}
{
  // `fillStyle` IS SET EVEN WITH NO FILL, to transparent, so a stale style from a previous shape
  // cannot leak in. And with no fill, `fill()` is not called.
  const context = recordingContext();
  drawCircle(context, { stroke: { width: 1, colour: 'rgb(0,0,0)', opacity: 1 }, x: 0, y: 0, r: 3 });
  assert.strictEqual(context.setsOf('fillStyle')[0], NAMED_COLORS.transparent);
  assert.strictEqual(context.callsTo('fill').length, 0);
  assert.strictEqual(context.callsTo('stroke').length, 1);
}
{
  // A zero-width stroke is NOT stroked -- the guard is `stroke.width > 0` -- and a zero radius does
  // not throw. Both arise at extreme zoom-out.
  const context = recordingContext();
  drawCircle(context, { fill: { colour: 'rgb(0,0,0)', opacity: 1 }, stroke: { width: 0, colour: 'rgb(0,0,0)', opacity: 1 }, x: 0, y: 0, r: 0 });
  assert.strictEqual(context.callsTo('stroke').length, 0, 'zero-width stroke skipped');
  assert.strictEqual(context.callsTo('fill').length, 1, 'but the fill still happens');
  assert.strictEqual(context.callsTo('arc')[0].args[2], 0);
}
{
  // An UNROTATED rect: fillRect then strokeRect, both with width/height derived from the corners.
  // No save/restore, because there is no transform to undo.
  const context = recordingContext();
  drawRect(context, {
    x1: 10, y1: 20, x2: 40, y2: 60,
    fill: { type: 'solid', colour: 'rgb(255,0,0)', opacity: 1 },
    stroke: { width: 2, colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.deepStrictEqual(context.callsTo('fillRect')[0].args, [10, 20, 30, 40]);
  assert.deepStrictEqual(context.callsTo('strokeRect')[0].args, [10, 20, 30, 40]);
  assert.ok(context.indexOf('fillRect') < context.indexOf('strokeRect'), 'fill before stroke');
  assert.strictEqual(context.callsTo('save').length, 0);
}
{
  // BOUNDARY, and an observed asymmetry with `drawCircle`: the rect's stroke guard is `width >= 0`, so a
  // ZERO-width border is still stroked, where `drawCircle`'s `> 0` skips it. Both branches of the same
  // boundary are pinned -- a rect fixture with a positive border alone leaves `>= 0` and `> 0`
  // indistinguishable.
  const zero = recordingContext();
  drawRect(zero, {
    x1: 1, y1: 2, x2: 11, y2: 22,
    stroke: { width: 0, colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.strictEqual(zero.callsTo('strokeRect').length, 1, 'width 0 still strokes');
  assert.strictEqual(zero.setsOf('lineWidth')[0], 0, 'and is NOT floored, unlike the rounded path');
  // A negative width -- which the inset arithmetic upstream can produce -- is skipped.
  const negative = recordingContext();
  drawRect(negative, { x1: 1, y1: 2, x2: 11, y2: 22, stroke: { width: -1, colour: 'rgb(0,0,0)', opacity: 1 } });
  assert.strictEqual(negative.callsTo('strokeRect').length, 0);
}
{
  // A ZERO-SIZE RECT is emitted with zero width and height rather than being skipped or inverted.
  const context = recordingContext();
  assert.doesNotThrow(() => drawRect(context, {
    x1: 5, y1: 5, x2: 5, y2: 5, fill: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 },
  }));
  assert.deepStrictEqual(context.callsTo('fillRect')[0].args, [5, 5, 0, 0]);
}
{
  // ROTATION: save -> translate(origin) -> rotate(angle) ... -> restore. Translate before rotate, so
  // the shape turns about its anchor rather than about the canvas origin.
  const context = recordingContext();
  drawRect(context, {
    x1: -5, y1: -5, x2: 5, y2: 5,
    rotation: { origin: { x: 100, y: 50 }, angle: 0.5 },
    fill: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.deepStrictEqual(context.orderOf(['save', 'translate', 'rotate', 'fillRect', 'restore']),
    ['save', 'translate', 'rotate', 'fillRect', 'restore']);
  assert.deepStrictEqual(context.callsTo('translate')[0].args, [100, 50]);
  assert.deepStrictEqual(context.callsTo('rotate')[0].args, [0.5]);
  assertBalanced(context, 'rotated rect');
}
{
  // CORRUPTION FIX PINNED (GAPS.md §2): the artifact's `cornerRadii.some(t => e > 0)` compared the
  // command object to zero, so NO rect was ever drawn rounded and `drawRoundedRect` was unreachable.
  // A positive radius must route to the rounded path -- four `arcTo` calls and no `fillRect`.
  const context = recordingContext();
  drawRect(context, {
    x1: 0, y1: 0, x2: 20, y2: 10, cornerRadii: [4, 4, 4, 4],
    fill: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 },
    stroke: { width: 1, colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.strictEqual(context.callsTo('arcTo').length, 4, 'routed to the rounded path');
  assert.strictEqual(context.callsTo('fillRect').length, 0, 'and not to the square one');
}
{
  // ALL-ZERO radii stay square: `some(r => r > 0)` is false, so the cheap path is used. A version that
  // merely tested for the array's presence would send every rect through `arcTo`.
  const context = recordingContext();
  drawRect(context, {
    x1: 0, y1: 0, x2: 20, y2: 10, cornerRadii: [0, 0, 0, 0],
    fill: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.strictEqual(context.callsTo('arcTo').length, 0);
  assert.strictEqual(context.callsTo('fillRect').length, 1);
  // And ONE positive corner is enough to round the whole rect.
  const mixed = recordingContext();
  drawRect(mixed, {
    x1: 0, y1: 0, x2: 20, y2: 10, cornerRadii: [0, 0, 3, 0],
    fill: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.strictEqual(mixed.callsTo('arcTo').length, 4);
}
{
  // A ROTATED ROUNDED rect restores exactly once -- `drawRect` returns early into `drawRoundedRect`,
  // which owns the restore on that path. This is the exact shape of bug the early `return` invites:
  // two restores, or none.
  const context = recordingContext();
  drawRect(context, {
    x1: -5, y1: -5, x2: 5, y2: 5, cornerRadii: [2, 2, 2, 2],
    rotation: { origin: { x: 0, y: 0 }, angle: 1 },
    fill: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.strictEqual(context.callsTo('save').length, 1);
  assert.strictEqual(context.callsTo('restore').length, 1);
  assertBalanced(context, 'rotated rounded rect');
}
{
  // The rounded path runs CLOCKWISE FROM THE TOP-LEFT, with radii ordered TL, TR, BR, BL. The start
  // point is `x1 + radii[0]` along the top edge, and the four `arcTo` corner points are the rect's
  // corners in that order. Reordering the radii array silently rounds the wrong corners.
  const context = recordingContext();
  drawRoundedRect(context, { cornerRadii: [1, 2, 3, 4], stroke: { width: 0.2, colour: 'rgb(0,0,0)', opacity: 1 } },
    'rgb(255,0,0)', { x1: 0, y1: 0, x2: 100, y2: 50 });
  assert.deepStrictEqual(context.callsTo('moveTo')[0].args, [1, 0]);
  assert.deepStrictEqual(context.callsTo('arcTo').map(call => call.args), [
    [100, 0, 100, 2, 2],
    [100, 50, 97, 50, 3],
    [0, 50, 0, 46, 4],
    [0, 0, 1, 0, 1],
  ]);
  assert.deepStrictEqual(context.orderOf(['beginPath', 'closePath', 'fill', 'stroke']),
    ['beginPath', 'closePath', 'fill', 'stroke']);
  // A sub-pixel stroke on a curve antialiases away to nothing, so the width is floored at 1.
  assert.strictEqual(context.setsOf('lineWidth')[0], 1);
}
{
  // No fill style means no `fill()`, but the stroke still happens -- an outline-only rounded rect.
  const context = recordingContext();
  drawRoundedRect(context, { cornerRadii: [2, 2, 2, 2], stroke: { width: 3, colour: 'rgb(0,0,0)', opacity: 1 } },
    undefined, { x1: 0, y1: 0, x2: 10, y2: 10 });
  assert.strictEqual(context.callsTo('fill').length, 0);
  assert.strictEqual(context.callsTo('stroke').length, 1);
  assert.strictEqual(context.setsOf('lineWidth')[0], 3, 'a width above 1 is not floored');
}
{
  // Text: the font is applied, then the colour and alignment, and the baseline is forced to 'middle'
  // LAST -- `applyFont` itself sets 'bottom', so the order is what makes a label centre on its anchor.
  const context = recordingContext();
  drawText(context, {
    x: 10, y: 20, size: 12, isBold: true, fontFamily: 'Arial',
    colour: { colour: 'rgb(0,0,0)', opacity: 0.5 }, textAlign: 'center', text: 'hello',
  });
  assert.deepStrictEqual(context.setsOf('textBaseline'), ['bottom', 'middle']);
  assert.ok(context.indexOf('set:font') < context.lastIndexOf('set:textBaseline'));
  // And the override lands BEFORE the text is painted. The pair of values above is identical whether
  // 'middle' is assigned before or after `fillText`, and only the former actually moves the glyphs.
  assert.ok(context.lastIndexOf('set:textBaseline') < context.indexOf('fillText'),
    "the 'middle' baseline must be in effect when fillText runs");
  assert.strictEqual(context.setsOf('textAlign')[0], 'center');
  assert.strictEqual(context.setsOf('fillStyle')[0], 'rgba(0,0,0,0.5)');
  assert.deepStrictEqual(context.callsTo('fillText')[0].args, ['hello', 10, 20]);
  assert.match(context.setsOf('font')[0], /bold 12px/);
}
{
  // Rotated text is balanced, and the rotation is applied BEFORE `fillText` -- text drawn then rotated
  // would not move at all.
  const context = recordingContext();
  drawText(context, {
    x: 0, y: 0, size: 10, isBold: false, fontFamily: 'Arial', colour: { colour: 'rgb(0,0,0)', opacity: 1 },
    textAlign: 'left', text: 'x', rotation: { origin: { x: 5, y: 6 }, angle: 0.25 },
  });
  assert.ok(context.indexOf('rotate') < context.indexOf('fillText'));
  assertBalanced(context, 'rotated text');
}
{
  // A triangle traces moveTo -> lineTo -> lineTo -> lineTo(back to start) -> closePath, then fills
  // before stroking. The explicit fourth point is not redundant: it mitres the join at the first
  // vertex like the other two, which `closePath` alone does not do for a stroked path.
  // All six coordinates DIFFER and no vertex has x === y. The earlier fixture put the first vertex at the
  // origin and the second on the x axis, which made `moveTo(x1, y1)` symmetric and let the second and
  // third vertices be swapped without changing the recorded call count or types.
  const context = recordingContext();
  drawTriangle(context, {
    x1: 3, y1: 7, x2: 23, y2: 11, x3: 13, y3: 31,
    fill: { colour: 'rgb(255,0,0)', opacity: 1 },
    stroke: { width: 0.5, colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.deepStrictEqual(context.orderOf(['beginPath', 'moveTo', 'lineTo', 'closePath', 'fill', 'stroke']),
    ['beginPath', 'moveTo', 'lineTo', 'lineTo', 'lineTo', 'closePath', 'fill', 'stroke']);
  // The traversal order, pinned by value: 1 -> 2 -> 3 -> 1.
  assert.deepStrictEqual(context.callsTo('moveTo')[0].args, [3, 7]);
  assert.deepStrictEqual(context.callsTo('lineTo').map(call => call.args), [[23, 11], [13, 31], [3, 7]]);
  assert.strictEqual(context.setsOf('lineWidth')[0], 1, 'floored at 1 like the rounded rect');
}
{
  // The extent BOUNDARY is strict: a first edge measuring exactly MIN_TRIANGLE_EXTENT (1) in both
  // directions is NOT big enough. The earlier fixtures used 0.5 and 2, which straddle the boundary
  // without touching it, so `>` and `>=` were indistinguishable.
  const exact = recordingContext();
  drawTriangle(exact, { x1: 0, y1: 0, x2: 1, y2: 1, x3: 0.5, y3: 0.9, fill: { colour: 'rgb(0,0,0)', opacity: 1 } });
  assert.deepStrictEqual(exact.calls, [], 'exactly 1 is not > 1');
  // And the test is on the ABSOLUTE extent, so a triangle whose second vertex lies up and to the LEFT
  // of the first is drawn. Every other fixture here has x2 > x1 and y2 >= y1, which is what let the
  // `Math.abs` be dropped unnoticed.
  const leftwards = recordingContext();
  drawTriangle(leftwards, { x1: 0, y1: 0, x2: -4, y2: -3, x3: -2, y3: 1, fill: { colour: 'rgb(0,0,0)', opacity: 1 } });
  assert.strictEqual(leftwards.callsTo('fill').length, 1, 'a negative extent is still an extent');
}
{
  // A ZERO-width triangle stroke with a colour IS stroked -- the guard is `width >= 0`, matching
  // `drawRect` -- and the width is then floored at 1. Both halves matter: the fixtures above all use a
  // positive width, where `>= 0` and `> 0` agree.
  const context = recordingContext();
  drawTriangle(context, {
    x1: 3, y1: 7, x2: 23, y2: 11, x3: 13, y3: 31,
    stroke: { width: 0, colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.strictEqual(context.callsTo('stroke').length, 1, 'width 0 with a colour still strokes');
  assert.strictEqual(context.setsOf('lineWidth')[0], 1, 'floored to a visible hairline');
  // A negative width is skipped.
  const negative = recordingContext();
  drawTriangle(negative, {
    x1: 3, y1: 7, x2: 23, y2: 11, x3: 13, y3: 31,
    stroke: { width: -1, colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.strictEqual(negative.callsTo('stroke').length, 0);
}
{
  // SUB-PIXEL TRIANGLES ARE SKIPPED. The test is on the first edge only, and it is a disjunction, so a
  // triangle wide enough OR tall enough is drawn. There are a great many arrowheads and a sub-pixel one
  // renders as a smudge, so skipping is both cheaper and cleaner.
  const tiny = recordingContext();
  drawTriangle(tiny, { x1: 0, y1: 0, x2: 0.5, y2: 0.5, x3: 0.2, y3: 0.9, fill: { colour: 'rgb(0,0,0)', opacity: 1 } });
  assert.deepStrictEqual(tiny.calls, [], 'nothing drawn at all');

  const wide = recordingContext();
  drawTriangle(wide, { x1: 0, y1: 0, x2: 2, y2: 0, x3: 1, y3: 0.5, fill: { colour: 'rgb(0,0,0)', opacity: 1 } });
  assert.strictEqual(wide.callsTo('fill').length, 1, 'wide enough is enough');

  const tall = recordingContext();
  drawTriangle(tall, { x1: 0, y1: 0, x2: 0, y2: 2, x3: 0.5, y3: 1, fill: { colour: 'rgb(0,0,0)', opacity: 1 } });
  assert.strictEqual(tall.callsTo('fill').length, 1, 'and so is tall enough');
}
{
  // A SKIPPED triangle still balances its save/restore when rotated -- the early exit is inside the
  // rotation block, not around it. Getting this wrong leaks a rotation into the rest of the frame,
  // which is the worst possible failure for the most numerous primitive in the chart.
  const context = recordingContext();
  drawTriangle(context, {
    x1: 0, y1: 0, x2: 0.1, y2: 0.1, x3: 0.2, y3: 0.2,
    rotation: { origin: { x: 3, y: 4 }, angle: 1 }, fill: { colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.strictEqual(context.callsTo('save').length, 1);
  assert.strictEqual(context.callsTo('restore').length, 1);
  assertBalanced(context, 'skipped rotated triangle');
}
{
  // A triangle's stroke needs a COLOUR as well as a width -- `stroke.colour &&` -- unlike the rect,
  // which checks only the width. Recorded as observed asymmetry.
  const context = recordingContext();
  drawTriangle(context, {
    x1: 0, y1: 0, x2: 10, y2: 0, x3: 5, y3: 5,
    fill: { colour: 'rgb(0,0,0)', opacity: 1 }, stroke: { width: 2 },
  });
  assert.strictEqual(context.callsTo('stroke').length, 0);
}

// ============================================================= canvas2dBackend: images
{
  // `globalAlpha` is SAVED AND RESTORED rather than reset to 1, because the caller may already have
  // set an alpha for the whole layer. Asserted as the pair of assignments, in order.
  const context = recordingContext();
  context.globalAlpha = 0.25;
  // The origin is OFF the canvas origin and x1 !== y1, and the width and height differ. At (0,0) the
  // sizes `x2 - x1, y2 - y1` are numerically equal to the corners `x2, y2`, so passing corners where
  // sizes belong -- a real and common canvas bug -- was invisible.
  drawImage(context, { src: { type: 'el', el: 'IMG' }, x1: 3, y1: 7, x2: 13, y2: 27, alpha: 0.5 });
  assert.deepStrictEqual(context.setsOf('globalAlpha'), [0.25, 0.5, 0.25], 'restored, not reset to 1');
  // `drawImage(el, x, y, width, height)` -- the last two are sizes, not corners.
  assert.deepStrictEqual(context.callsTo('drawImage')[0].args, ['IMG', 3, 7, 10, 20]);
  assert.strictEqual(context.setsOf('imageSmoothingQuality')[0], 'high');
}
{
  // A URL source is resolved through the image store, with the specifier passed along. An image that
  // has NOT LOADED yet draws nothing and, crucially, does not touch `globalAlpha` either -- a later
  // frame will draw it.
  const asked = [];
  const store = { getHTMLElement: (url, specifier) => { asked.push([url, specifier]); return null; } };
  const context = recordingContext();
  drawImage(context, { src: { type: 'url', url: 'a.png' }, specifier: '2x', x1: 0, y1: 0, x2: 1, y2: 1, alpha: 1 }, store);
  assert.deepStrictEqual(asked, [['a.png', '2x']]);
  assert.deepStrictEqual(context.calls, [], 'nothing drawn, no state touched');
}
{
  // A rotated image is balanced, and the alpha restore happens AFTER the transform restore, so the
  // saved alpha is not itself part of the saved transform state.
  const context = recordingContext();
  drawImage(context, {
    src: { type: 'el', el: 'IMG' }, x1: 0, y1: 0, x2: 4, y2: 4, alpha: 1,
    rotation: { origin: { x: 2, y: 6 }, angle: 0.5 },
  });
  assert.deepStrictEqual(context.orderOf(['save', 'translate', 'rotate', 'drawImage', 'restore']),
    ['save', 'translate', 'rotate', 'drawImage', 'restore']);
  // The origin's x and y DIFFER, so a swapped translate is caught. A square rotation origin makes the
  // two arguments interchangeable and this assertion vacuous.
  assert.deepStrictEqual(context.callsTo('translate')[0].args, [2, 6]);
  assert.ok(context.lastIndexOf('set:globalAlpha') > context.indexOf('restore'));
  assertBalanced(context, 'rotated image');
}

/* ------------------------------------ canvas2dBackend: gaps found by mutation (wave 8) --------- */

{
  // THE CAP THRESHOLD'S CONSTANT, not just its strictness. The fixtures above use dashes of 6, 4, 8, 1
  // and 0.5, which pin `> 1` against `>= 1` but leave the CONSTANT free: `dash > 2` classifies all five
  // identically. A dash of exactly 2 is the smallest case that separates the two, and it is a real one --
  // dash solving produces small integer patterns at low zoom.
  const context = recordingContext();
  applyDash(context, { dash: 2, gap: 1 });
  assert.strictEqual(context.setsOf('lineCap')[0], 'butt', '2 is a dash, not a dot');
}
{
  // A DASHED ARC WITH NO EXPLICIT `dashOffset`. Every dashed fixture above supplied one (100), so the
  // `|| 0` default was unreachable and `baseOffset` could default to anything. Here the segment's own
  // offset must arrive unmodified, which is what pins the default to zero rather than merely to a
  // constant. `resolveStrokePattern` always fills in an offset, so only a direct backend call reaches
  // this branch.
  const context = recordingContext();
  strokeArc(context, {
    dashing: { dash: 4, gap: 2 }, strokeWidth: 2, x: 0, y: 0, r: 10,
    segments: [{ offset: 9, startAngle: 0, endAngle: 1, strokeStyle: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 } }],
  });
  assert.deepStrictEqual(context.setsOf('lineDashOffset'), [9], 'a missing base offset contributes 0');
  // And the pattern and cap really are applied on this path -- see the note on the vacuous ordering
  // assertion above.
  assert.deepStrictEqual(context.callsTo('setLineDash')[0].args[0], [4, 2]);
  assert.deepStrictEqual(context.setsOf('lineCap'), ['butt']);
}
{
  // The same missing-`dashOffset` case for `strokeBezier`, which has TWO reads of it -- one into
  // `baseOffset` and one straight onto the context -- so a wrong default in either is separately
  // observable only when the field is absent. Expected: 0 up front, then the second style's own offset.
  const context = recordingContext();
  strokeBezier(context, {
    dashing: { dash: 4, gap: 2 }, strokeWidth: 7,
    segments: [
      { strokeStyle: { type: 'solid', colour: 'rgb(1,0,0)', opacity: 1 }, offset: 0, xs: [2, 11, 23, 37], ys: [5, 13, 29, 41] },
      { strokeStyle: { type: 'solid', colour: 'rgb(0,0,1)', opacity: 1 }, offset: 9, xs: [37, 47, 53, 61], ys: [41, 59, 67, 71] },
    ],
  });
  assert.deepStrictEqual(context.setsOf('lineDashOffset'), [0, 9]);
  // `strokeBezier`'s lineWidth was never asserted at all, so dropping the assignment survived.
  assert.deepStrictEqual(context.setsOf('lineWidth'), [7], 'set exactly once, from the command');
}
{
  // A DASHED LINE. `strokeLine` had no dashed fixture whatsoever, so its `applyDash` call and its
  // `dashOffset` default were both unreached, and its `lineWidth` was asserted only by NAME (the
  // sequence assertion lists `set:lineWidth` without its value), so an off-by-one on the width survived.
  const context = recordingContext();
  strokeLine(context, {
    dashing: { dash: 6, gap: 3 }, strokeWidth: 5,
    strokeStyle: { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 },
    start: { x: 1, y: 2 }, end: { x: 3, y: 4 },
  });
  assert.deepStrictEqual(context.callsTo('setLineDash')[0].args[0], [6, 3]);
  assert.deepStrictEqual(context.setsOf('lineCap'), ['butt']);
  assert.deepStrictEqual(context.setsOf('lineDashOffset'), [0], 'no offset supplied means phase 0');
  assert.deepStrictEqual(context.setsOf('lineWidth'), [5], "the command's width, unmodified");
}
{
  // A circle's FILL OPACITY reaches `fillStyle`, and its stroke width is NOT floored. Every circle
  // fixture above used opacity 1 -- where `fade` is the identity -- and widths of 1, 2 and 0, so
  // dropping the opacity and adding `Math.max(1, …)` were both invisible. The floor is the documented
  // asymmetry with `drawRoundedRect`, which does floor; asserting a sub-pixel width passing through
  // is what keeps the two apart.
  const context = recordingContext();
  drawCircle(context, {
    fill: { colour: 'rgb(10,20,30)', opacity: 0.25 },
    stroke: { width: 0.4, colour: 'rgb(40,50,60)', opacity: 0.75 },
    x: 5, y: 9, r: 10,
  });
  assert.strictEqual(context.setsOf('fillStyle')[0], 'rgba(10,20,30,0.25)');
  assert.strictEqual(context.setsOf('strokeStyle')[0], 'rgba(40,50,60,0.75)');
  assert.strictEqual(context.setsOf('lineWidth')[0], 0.4, 'NOT floored, unlike the rounded rect');
}
{
  // `imageSmoothingQuality` must be in effect WHEN the image is drawn. Setting it afterwards changes
  // nothing about the current draw and everything about the next one, and the existing assertion read
  // only the value, not its position.
  const context = recordingContext();
  drawImage(context, { src: { type: 'el', el: 'IMG' }, x1: 3, y1: 7, x2: 13, y2: 27, alpha: 1 });
  assert.ok(context.indexOf('set:imageSmoothingQuality') < context.indexOf('drawImage'),
    'smoothing set before the draw it applies to');
}
{
  // THE ROUNDED PATH REACHED THROUGH `drawRect`, pinned by value. The rounded fixtures above assert only
  // that four `arcTo` calls happen, which cannot see the BOUNDS being transposed on the way in or the
  // resolved `fillStyle` being dropped -- both survived. `drawRoundedRect` is asserted directly
  // elsewhere, but only `drawRect` builds the bounds object, and that construction was untested.
  //
  // Bounds and radii are all distinct, and the box is not square, so no pair of the six numbers can be
  // swapped and still match.
  const context = recordingContext();
  drawRect(context, {
    x1: 3, y1: 7, x2: 63, y2: 47, cornerRadii: [1, 2, 3, 4],
    fill: { type: 'solid', colour: 'rgb(9,8,7)', opacity: 0.5 },
    stroke: { width: 2, colour: 'rgb(0,0,0)', opacity: 1 },
  });
  assert.deepStrictEqual(context.callsTo('moveTo')[0].args, [4, 7], 'x1 + radii[0], y1');
  assert.deepStrictEqual(context.callsTo('arcTo').map(call => call.args), [
    [63, 7, 63, 9, 2],
    [63, 47, 60, 47, 3],
    [3, 47, 3, 43, 4],
    [3, 7, 4, 7, 1],
  ]);
  // The fill style resolved by `drawRect` is the one the rounded path paints with. Forwarding
  // `undefined` instead skips `fill()` entirely and leaves the shape hollow.
  assert.strictEqual(context.setsOf('fillStyle')[0], 'rgba(9,8,7,0.5)');
  assert.strictEqual(context.callsTo('fill').length, 1);
}
{
  // THE SQUARE PATH AS A WHOLE SEQUENCE, values included. The fixtures above assert `fillRect` and
  // `strokeRect` arguments and their relative order, but not the STATE assignments between them, so
  // `fillStyle` set *after* `fillRect` (which paints with the previous colour) and a stroke opacity
  // dropped on the floor both survived. Fill and stroke carry different colours AND different
  // opacities, neither of them 1, so no one value can stand in for another.
  const context = recordingContext();
  drawRect(context, {
    x1: 10, y1: 20, x2: 40, y2: 60,
    fill: { type: 'solid', colour: 'rgb(1,2,3)', opacity: 0.25 },
    stroke: { width: 2, colour: 'rgb(4,5,6)', opacity: 0.4 },
  });
  assert.deepStrictEqual(context.calls.map(call => [call.name, ...call.args]), [
    ['set:fillStyle', 'rgba(1,2,3,0.25)'],
    ['fillRect', 10, 20, 30, 40],
    ['set:lineWidth', 2],
    ['set:strokeStyle', 'rgba(4,5,6,0.4)'],
    ['strokeRect', 10, 20, 30, 40],
  ]);
}
{
  // A SQUARE RECT WITH NO FILL touches `fillStyle` NOT AT ALL -- the opposite of `drawCircle`, which
  // assigns transparent defensively. Both the guard around the assignment and the guard around
  // `resolveStyle` depend on it, and neither was asserted, so resolving a fill unconditionally (which
  // would paint a solid box over every outline-only rect) survived.
  const context = recordingContext();
  drawRect(context, { x1: 1, y1: 2, x2: 11, y2: 22, stroke: { width: 3, colour: 'rgb(0,0,0)', opacity: 1 } });
  assert.deepStrictEqual(context.setsOf('fillStyle'), [], 'no fill, no fillStyle -- unlike drawCircle');
  assert.strictEqual(context.callsTo('fillRect').length, 0);
  assert.strictEqual(context.callsTo('strokeRect').length, 1, 'and the outline is still drawn');
}
{
  // The rounded path's `moveTo` belongs INSIDE the path, after `beginPath`. The order assertion above
  // omitted it, and `beginPath` after `moveTo` discards the start point -- the path then begins at the
  // first `arcTo` and the top edge is never traced.
  const context = recordingContext();
  drawRoundedRect(context, { cornerRadii: [1, 2, 3, 4], stroke: { width: 2, colour: 'rgb(0,0,0)', opacity: 1 } },
    'rgb(255,0,0)', { x1: 0, y1: 0, x2: 100, y2: 50 });
  assert.deepStrictEqual(context.orderOf(['beginPath', 'moveTo', 'arcTo', 'closePath', 'fill', 'stroke']),
    ['beginPath', 'moveTo', 'arcTo', 'arcTo', 'arcTo', 'arcTo', 'closePath', 'fill', 'stroke']);
}
{
  // The ROUNDED path's stroke guard is `>= 0` too, so a ZERO-width border still strokes -- and is then
  // floored to 1. The rounded fixtures above used widths of 0.2 and 3, which cannot separate `>= 0`
  // from `> 0`, and the floor was only ever observed on 0.2.
  const context = recordingContext();
  drawRoundedRect(context, { cornerRadii: [2, 2, 2, 2], stroke: { width: 0, colour: 'rgb(0,0,0)', opacity: 1 } },
    undefined, { x1: 0, y1: 0, x2: 10, y2: 10 });
  assert.strictEqual(context.callsTo('stroke').length, 1, 'width 0 still strokes, matching drawRect');
  assert.strictEqual(context.setsOf('lineWidth')[0], 1, 'and is floored to a visible hairline');
  // A negative width is skipped here as well.
  const negative = recordingContext();
  drawRoundedRect(negative, { cornerRadii: [2, 2, 2, 2], stroke: { width: -1, colour: 'rgb(0,0,0)', opacity: 1 } },
    undefined, { x1: 0, y1: 0, x2: 10, y2: 10 });
  assert.strictEqual(negative.callsTo('stroke').length, 0);
}

// ================================================================= canvasRenderer
{
  // The handler table is the whole dispatch surface of the 2D backend: nine types, one function each.
  // Pinned by name, because a missing entry means that primitive silently never draws.
  assert.deepStrictEqual(Object.keys(CANVAS_2D_HANDLERS).sort(),
    ['arc', 'bezier', 'circle', 'image', 'line', 'path', 'rectangle', 'text', 'triangle']);
  assert.strictEqual(CANVAS_2D_HANDLERS[PrimitiveType.arc], strokeArc);
  assert.strictEqual(CANVAS_2D_HANDLERS[PrimitiveType.circle], drawCircle);
  assert.strictEqual(CANVAS_2D_HANDLERS[PrimitiveType.rectangle], drawRect);
  assert.strictEqual(CANVAS_2D_HANDLERS[PrimitiveType.bezier], strokeBezier);
  assert.strictEqual(CANVAS_2D_HANDLERS.path, strokePath);
  // The remaining four were checked only for PRESENCE by the key list above, which cannot tell a text
  // primitive routed to `drawTriangle` from one routed to `drawText`.
  assert.strictEqual(CANVAS_2D_HANDLERS[PrimitiveType.text], drawText);
  assert.strictEqual(CANVAS_2D_HANDLERS[PrimitiveType.line], strokeLine);
  assert.strictEqual(CANVAS_2D_HANDLERS[PrimitiveType.triangle], drawTriangle);
  assert.strictEqual(CANVAS_2D_HANDLERS[PrimitiveType.image], drawImage);
  // 'path' is NOT in `PrimitiveType` -- it is produced only when a dashed border is decomposed into
  // runs, so it exists in the handler table but not in the primitive enum.
  assert.strictEqual(Object.values(PrimitiveType).includes('path'), false);
}
{
  // CLEARING RESETS THE TRANSFORM FIRST. `clearRect` is transformed like any other drawing operation,
  // so under a pan or zoom, clearing "the whole canvas" in user space would miss part of it. The order
  // save -> setTransform(identity) -> clearRect -> restore is the entire content of the function.
  const context = recordingContext({ canvas: { width: 640, height: 480 } });
  clearCanvas(context);
  assert.deepStrictEqual(context.names(), ['save', 'setTransform', 'clearRect', 'restore']);
  assert.deepStrictEqual(context.callsTo('setTransform')[0].args, [1, 0, 0, 1, 0, 0]);
  // Device pixels, from the canvas's own width/height -- not from any viewport.
  assert.deepStrictEqual(context.callsTo('clearRect')[0].args, [0, 0, 640, 480]);
  assertBalanced(context, 'clearCanvas');
}
{
  // Compositing sets the alpha, draws the whole source canvas at 1:1, then returns alpha to 1 -- so a
  // partially transparent background does not dim the foreground drawn after it.
  const context = recordingContext();
  compositeCanvas(context, { width: 300, height: 150 }, 0.4);
  assert.deepStrictEqual(context.setsOf('globalAlpha'), [0.4, 1]);
  assert.deepStrictEqual(context.callsTo('drawImage')[0].args.slice(1), [0, 0, 300, 150]);
  assert.ok(context.indexOf('drawImage') > context.indexOf('set:globalAlpha'));
}
{
  // The offscreen accumulator is sized BEFORE `getContext`, which matters: setting width or height on a
  // canvas resets its context state, so sizing afterwards would discard whatever was configured.
  const context = createOffscreenContext(123, 45);
  assert.strictEqual(context.canvas.width, 123);
  assert.strictEqual(context.canvas.height, 45);
  // The two assertions above hold whenever the canvas ends up the right size, whatever order it happened
  // in -- the double read `canvas.width` lazily, so the comment's claim was untested. This reads the size
  // AS IT WAS when `getContext` ran, which is the only thing that distinguishes the two orders.
  assert.deepStrictEqual(context.canvas.sizeWhenContextTaken, { width: 123, height: 45 },
    'sized before the context was taken');
  // And it is a 2D context that is asked for, not a WebGL one. The double ignored the argument.
  assert.strictEqual(context.canvas.requestedContextType, '2d');
}

/**
 * A primitive source: `forEach(onPrimitive, onLayerChange)` is the shape the draw loop drives.
 * `flags` is passed through verbatim, which is what distinguishes "this layer is background" from
 * "background-ness changed here".
 */
const sourceOf = groups => ({
  forEach(onPrimitive, onLayerChange) {
    for (const { layer, flags, primitives } of groups) {
      onLayerChange(layer, flags);
      for (const primitive of primitives) onPrimitive(primitive);
    }
  },
});

/** Installs a renderer stub for the duration of `body`, then restores the real one. */
const withStubRenderer = (stub, body) => {
  setPrimitiveRenderer(stub);
  try {
    return body();
  } finally {
    setPrimitiveRenderer();
  }
};

/** A renderer stub that forwards each primitive straight to the canvas API as a draw command. */
const forwardingRenderer = (primitive, viewport, isShadow, layer, bgOpacity, ghOpacity, drawPrimitive) => {
  drawPrimitive(primitive.command);
};

{
  // `drawToCanvas` CLEARS THE ACCUMULATOR UP FRONT but not the main context -- the caller may want to
  // keep the previous frame for an incremental draw. Two different lifetimes, one function.
  const main = recordingContext();
  const background = recordingContext();
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(sourceOf([]), main, background, undefined, {}, false, false, undefined, false, 1, 1, undefined);
  });
  assert.strictEqual(background.callsTo('clearRect').length, 1, 'accumulator cleared');
  assert.strictEqual(main.callsTo('clearRect').length, 0, 'main context untouched');
}
{
  // BACKGROUND LAYERS GO TO THE ACCUMULATOR, and crossing into a foreground layer commits it: the
  // composite lands on the main context and the accumulator is cleared again so the next run of
  // background layers starts from empty rather than compositing what is already committed twice.
  const main = recordingContext();
  const background = recordingContext();
  const circle = { command: { type: 'circle', x: 1, y: 2, r: 3, fill: { colour: 'rgb(0,0,0)', opacity: 1 } } };
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([
        { layer: { bg: true }, flags: { bg: true }, primitives: [circle] },
        { layer: { bg: false }, flags: { bg: true }, primitives: [circle] },
      ]),
      main, background, undefined, {}, false, false, undefined, false, 0.5, 1, undefined,
    );
  });
  // The background circle went to the accumulator, the foreground one to the main context.
  assert.strictEqual(background.callsTo('arc').length, 1);
  assert.strictEqual(main.callsTo('arc').length, 1);
  // The composite happened at the boundary, at the background opacity, BEFORE the foreground arc.
  assert.strictEqual(main.setsOf('globalAlpha')[0], 0.5);
  assert.ok(main.indexOf('drawImage') < main.indexOf('arc'), 'committed before drawing over it');
  // And the accumulator was cleared a second time after committing.
  assert.strictEqual(background.callsTo('clearRect').length, 2);
}
{
  // A run that ENDS on a background layer still commits, from the trailing commit after the walk. This
  // is the easy behaviour to drop, and it only shows up for sources whose last layer is background.
  const main = recordingContext();
  const background = recordingContext();
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([{ layer: { bg: true }, flags: { bg: true }, primitives: [{ command: { type: 'circle', x: 0, y: 0, r: 1, fill: { colour: 'rgb(0,0,0)', opacity: 1 } } }] }]),
      main, background, undefined, {}, false, false, undefined, false, 1, 1, undefined,
    );
  });
  assert.strictEqual(main.callsTo('drawImage').length, 1, 'the trailing commit happened');
}
{
  // With ONE context for both roles -- the shadow pass, which has nothing to composite -- the commit is
  // a no-op. Without that guard the context would `drawImage` itself once per background boundary.
  const single = recordingContext();
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([
        { layer: { bg: true }, flags: { bg: true }, primitives: [{ command: { type: 'circle', x: 0, y: 0, r: 1, fill: { colour: 'rgb(0,0,0)', opacity: 1 } } }] },
        { layer: { bg: false }, flags: { bg: true }, primitives: [] },
      ]),
      single, single, undefined, {}, true, false, undefined, false, 1, 1, undefined,
    );
  });
  assert.strictEqual(single.callsTo('drawImage').length, 0, 'no self-composite');
}
{
  // CUSTOM HANDLERS REPLACE the built-in for their type entirely, and receive `(target, command)` --
  // the current target, so an intercepting caller still sees which canvas a primitive belonged to.
  // This is the hit-test and export path: it observes commands rather than painting them.
  const main = recordingContext();
  const seen = [];
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([{ layer: { bg: false }, flags: {}, primitives: [{ command: { type: 'circle', x: 9, y: 9, r: 1 } }] }]),
      main, undefined, undefined, {}, false, false, undefined, false, 1, 1, undefined, undefined,
      { circle: (target, command) => seen.push({ target, command }) },
    );
  });
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].target, main);
  assert.strictEqual(seen[0].command.x, 9);
  assert.strictEqual(main.callsTo('arc').length, 0, 'the built-in handler did not also run');
}
{
  // An UNKNOWN primitive type is dropped silently rather than throwing. A throw inside the draw loop
  // would kill the whole frame, not one shape.
  const main = recordingContext();
  assert.doesNotThrow(() => withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([{ layer: { bg: false }, flags: {}, primitives: [{ command: { type: 'no-such-type' } }] }]),
      main, undefined, undefined, {}, false, false, undefined, false, 1, 1, undefined,
    );
  }));
  assert.deepStrictEqual(main.calls, []);
}
{
  // CORRUPTION FIX PINNED (GAPS.md §2): the artifact's overview hook called the `isShadow` boolean, so
  // taking an overview snapshot threw `r is not a function`. The hook must be called with the MAIN
  // context -- a snapshot of the accumulator would contain only the background.
  const main = recordingContext();
  const background = recordingContext();
  const snapshots = [];
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([{ layer: { isOverviewImage: true, bg: false }, flags: {}, primitives: [] }]),
      main, background, undefined, {}, false, false, context => snapshots.push(context),
      false, 1, 1, undefined,
    );
  });
  assert.deepStrictEqual(snapshots, [main]);
}
{
  // With NO capture function the hook is `undefined`, so the draw loop's `canvasApi.overview` guard
  // skips it -- an overview-image layer in an ordinary render costs nothing.
  const main = recordingContext();
  assert.doesNotThrow(() => withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([{ layer: { isOverviewImage: true, bg: false }, flags: {}, primitives: [] }]),
      main, undefined, undefined, {}, false, false, undefined, false, 1, 1, undefined,
    );
  }));
}
{
  // The image lookup is built ONCE PER RENDER, not per primitive: resolving image URLs is cached for
  // the whole pass, and the lookup is handed to each handler as its third argument.
  let lookupsCreated = 0;
  const lookup = { getHTMLElement: () => 'IMG' };
  const store = { createImageLookup: () => { lookupsCreated++; return lookup; } };
  const main = recordingContext();
  const image = { command: { type: 'image', src: { type: 'url', url: 'a.png' }, x1: 0, y1: 0, x2: 2, y2: 2, alpha: 1 } };
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([{ layer: { bg: false }, flags: {}, primitives: [image, image, image] }]),
      main, undefined, undefined, {}, false, false, undefined, false, 1, 1, undefined, store,
    );
  });
  assert.strictEqual(lookupsCreated, 1, 'one lookup for three images');
  assert.strictEqual(main.callsTo('drawImage').length, 3);
}
{
  // A CUSTOM HANDLER ON A BACKGROUND LAYER receives the ACCUMULATOR, not the main context. The existing
  // custom-handler case uses a foreground layer only, where the two are the same object -- so a handler
  // handed `mainContext` unconditionally survived it. An intercepting caller has to see which canvas a
  // primitive belonged to, or a hit test cannot tell background chrome from graph content.
  const main = recordingContext();
  const background = recordingContext();
  const seen = [];
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([
        { layer: { bg: true }, flags: { bg: true }, primitives: [{ command: { type: 'circle', x: 1, y: 1, r: 1 } }] },
        { layer: { bg: false }, flags: { bg: true }, primitives: [{ command: { type: 'circle', x: 2, y: 2, r: 1 } }] },
      ]),
      main, background, undefined, {}, false, false, undefined, false, 1, 1, undefined, undefined,
      { circle: (target, command) => seen.push([target, command.x]) },
    );
  });
  assert.deepStrictEqual(seen.map(entry => entry[1]), [1, 2]);
  assert.strictEqual(seen[0][0], background, 'the background primitive saw the accumulator');
  assert.strictEqual(seen[1][0], main, 'the foreground primitive saw the main context');
  assert.notStrictEqual(background, main, 'the two contexts are distinct, so the check is live');
}
{
  // WITH NO ACCUMULATOR, a background layer still draws -- onto the main context. `drawToBackground` is
  // guarded on the accumulator existing; without the guard `target` becomes `undefined` and the layer's
  // primitives are handed a missing context. The shadow and hit-test passes both run this way.
  const main = recordingContext();
  const drawn = [];
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([{ layer: { bg: true }, flags: { bg: true }, primitives: [{ command: { type: 'circle', x: 4, y: 4, r: 2, fill: { colour: 'rgb(0,0,0)', opacity: 1 } } }] }]),
      main, undefined, undefined, {}, false, false, undefined, false, 1, 1, undefined, undefined,
      { circle: target => drawn.push(target) },
    );
  });
  assert.deepStrictEqual(drawn, [main], 'target fell back to the main context, not to undefined');
}
{
  // THE COMMIT READS THE ACCUMULATOR BEFORE CLEARING IT. Both operations happen, so neither context's own
  // recorded sequence can tell the two orders apart -- the composite touches `main`, the clear touches
  // `background`. This probe closes that: the accumulator's `width`, which `compositeCanvas` reads while
  // building its `drawImage`, records how many times the accumulator had been cleared at that moment. One
  // (the up-front clear) if the composite came first, two if the clear was moved ahead of it.
  const main = recordingContext();
  let backgroundContext;
  const clearsAtCompositeTime = [];
  const backgroundCanvas = {
    height: 100,
    get width() {
      clearsAtCompositeTime.push(backgroundContext.callsTo('clearRect').length);
      return 200;
    },
  };
  backgroundContext = recordingContext({ canvas: backgroundCanvas });
  withStubRenderer(forwardingRenderer, () => {
    drawToCanvas(
      sourceOf([
        { layer: { bg: true }, flags: { bg: true }, primitives: [{ command: { type: 'circle', x: 0, y: 0, r: 1, fill: { colour: 'rgb(0,0,0)', opacity: 1 } } }] },
        { layer: { bg: false }, flags: { bg: true }, primitives: [] },
      ]),
      main, backgroundContext, undefined, {}, false, false, undefined, false, 1, 1, undefined,
    );
  });
  // Three reads of `width` in total: the up-front `clearCanvas` (0 clears so far), the composite, and the
  // post-commit `clearCanvas`. In the correct order the composite is the SECOND read and sees 1 clear;
  // clearing first would make it the third and it would see 2.
  assert.deepStrictEqual(clearsAtCompositeTime, [0, 1, 1],
    'the composite read the accumulator after one clear, not two');
  assert.strictEqual(backgroundContext.callsTo('clearRect').length, 2, 'and it was cleared again after');
}
/** A renderer stub that records the opacities and layer it was handed, then draws nothing. */
const recordingRenderer = commands => (primitive, viewport, isShadow, layer, bgOpacity, ghOpacity) => {
  commands.push({ id: primitive.id, isShadow, layer, bgOpacity, ghOpacity });
};
{
  // THE TWO OPACITIES REACH THE RENDERER IN THE RIGHT ORDER. `drawToCanvas` forwards nine arguments to
  // `drawLayers`, and nothing observed the pair beyond the background opacity used for the composite --
  // which comes from `drawToCanvas`'s own closure, not from `drawLayers`. So swapping them there survived.
  // 0.25 and 0.75 are distinct and neither is 1, the value every other fixture uses.
  const seen = [];
  const main = recordingContext();
  withStubRenderer(recordingRenderer(seen), () => {
    drawToCanvas(
      sourceOf([{ layer: { bg: false }, flags: {}, primitives: [{ id: 'p1' }] }]),
      main, undefined, undefined, {}, false, false, undefined, false, 0.25, 0.75, undefined,
    );
  });
  assert.deepStrictEqual(seen.map(entry => [entry.bgOpacity, entry.ghOpacity]), [[0.25, 0.75]]);
  assert.strictEqual(seen[0].isShadow, false, 'and isShadow is not the overviewOnly flag');
}
{
  // `isExport` REACHES `drawLayers` AS `isExport`, not as `viewSpacePass`. The two sit next to each other
  // in the argument list and every existing case passes `false` and `undefined`, which swap harmlessly.
  // A layer marked `hideFromExport` is the observable: on an export it must not draw at all.
  const seen = [];
  const main = recordingContext();
  withStubRenderer(recordingRenderer(seen), () => {
    drawToCanvas(
      sourceOf([
        { layer: { bg: false, hideFromExport: true }, flags: {}, primitives: [{ id: 'chrome' }] },
        { layer: { bg: false }, flags: {}, primitives: [{ id: 'content' }] },
      ]),
      main, undefined, undefined, {}, false, false, undefined, true, 1, 1, undefined,
    );
  });
  assert.deepStrictEqual(seen.map(entry => entry.id), ['content'],
    'the hideFromExport layer was skipped, so isExport arrived as true');
}

// ============================================================== drawLoop: layer ordering
{
  // LAYER ORDER IS SOURCE ORDER, and the loop preserves it exactly -- it sorts nothing. The renderer is
  // called once per primitive in the order the source announces them, so z-order is positional.
  const drawn = [];
  const canvasApi = {
    drawPrimitive: 'fn',
    commitBackground: () => drawn.push('commit'),
    drawToBackground: () => drawn.push('->bg'),
    drawToForeground: () => drawn.push('->fg'),
  };
  withStubRenderer(primitive => drawn.push(primitive.id), () => {
    drawLayers(
      sourceOf([
        { layer: { bg: true }, flags: { bg: true }, primitives: [{ id: 'shadow' }] },
        { layer: { bg: false }, flags: { bg: true }, primitives: [{ id: 'link' }, { id: 'node' }] },
        { layer: { bg: false }, flags: {}, primitives: [{ id: 'label' }] },
      ]),
      undefined, {}, false, false, 1, 1, false, undefined, canvasApi,
    );
  });
  assert.deepStrictEqual(drawn,
    ['->bg', 'shadow', 'commit', '->fg', 'link', 'node', 'label']);
}
{
  // A BACKGROUND LAYER THAT DREW NOTHING MUST NOT COMMIT -- an empty background composited over a good
  // one would erase it. The flag is set by drawing a primitive, not by entering the layer.
  const events = [];
  const canvasApi = {
    drawPrimitive: 'fn',
    commitBackground: () => events.push('commit'),
    drawToBackground: () => events.push('->bg'),
    drawToForeground: () => events.push('->fg'),
  };
  withStubRenderer(() => {}, () => {
    drawLayers(
      sourceOf([
        { layer: { bg: true }, flags: { bg: true }, primitives: [] },
        { layer: { bg: false }, flags: { bg: true }, primitives: [{ id: 'a' }] },
      ]),
      undefined, {}, false, false, 1, 1, false, undefined, canvasApi,
    );
  });
  assert.deepStrictEqual(events, ['->bg', '->fg'], 'no commit for an empty background');
}
{
  // `hideFromExport` layers are skipped ON EXPORT ONLY, and the decision is per layer rather than per
  // primitive -- so the same source draws different things depending on the render's flags.
  const run = isExport => {
    const drawn = [];
    withStubRenderer(primitive => drawn.push(primitive.id), () => {
      drawLayers(
        sourceOf([
          { layer: { hideFromExport: true }, flags: {}, primitives: [{ id: 'chrome' }] },
          { layer: {}, flags: {}, primitives: [{ id: 'node' }] },
        ]),
        undefined, {}, false, false, 1, 1, isExport, undefined,
        { drawPrimitive: 'fn', commitBackground() {}, drawToBackground() {}, drawToForeground() {} },
      );
    });
    return drawn;
  };
  assert.deepStrictEqual(run(false), ['chrome', 'node']);
  assert.deepStrictEqual(run(true), ['node'], 'chrome excluded from the export');
}
{
  // The seam is restorable: `setPrimitiveRenderer()` with no argument puts the real renderer back. The
  // suite depends on this, and so does every other suite run in the same process.
  const drawn = [];
  setPrimitiveRenderer(primitive => drawn.push(primitive));
  setPrimitiveRenderer();
  drawLayers(
    sourceOf([{ layer: {}, flags: {}, primitives: [{ type: 'no-such-type', itemPrimitives: itemOf() }] }]),
    undefined, {}, false, false, 1, 1, false, undefined,
    { drawPrimitive: 'fn', commitBackground() {}, drawToBackground() {}, drawToForeground() {} },
  );
  assert.deepStrictEqual(drawn, [], 'the stub is gone, and the real renderer dropped the unknown type');
}

// ========================================================= drawScheduler: coalescing
{
  // MULTIPLE REQUESTS COALESCE INTO ONE FRAME. Three `redraw()` calls between frames produce exactly
  // one repaint -- the flag is a boolean, not a counter -- and the highest quality asked for survives.
  const renders = [];
  const scheduler = createDrawScheduler(
    (isRedraw, force, quality) => renders.push({ isRedraw, quality }),
    () => false,
    () => ({ webgl: false, canvas: { clientWidth: 800, clientHeight: 600 } }),
  );
  scheduler.redraw(1);
  scheduler.redraw(3);
  scheduler.redraw(2);
  assert.strictEqual(renders.length, 0, 'nothing happens until a frame arrives');
  scheduler.update(1000);
  assert.strictEqual(renders.length, 1, 'three requests, one repaint');
  assert.strictEqual(renders[0].isRedraw, true);
  assert.strictEqual(renders[0].quality, 3, 'at the highest quality requested');
}
{
  // AN IDLE SCHEDULER SCHEDULES NO REPAINT. The renderer is still called -- that is how it does
  // incremental work between frames -- but `isRedraw` is false every time, so no pixels are touched.
  // Coalescing without this check would paint continuously.
  const renders = [];
  const scheduler = createDrawScheduler(
    isRedraw => renders.push(isRedraw), () => false,
    () => ({ webgl: false, canvas: { clientWidth: 10, clientHeight: 10 } }),
  );
  scheduler.update(1000);
  scheduler.update(1016);
  scheduler.update(1032);
  assert.deepStrictEqual(renders, [false, false, false]);
}
{
  // A served request is CONSUMED: the frame after a repaint is idle again. Together with the block
  // above this is the whole gate -- one repaint per request, no more and no fewer.
  const renders = [];
  const scheduler = createDrawScheduler(
    isRedraw => renders.push(isRedraw), () => false,
    () => ({ webgl: false, canvas: { clientWidth: 10, clientHeight: 10 } }),
  );
  scheduler.redraw();
  scheduler.update(1000);
  scheduler.update(2000);
  assert.deepStrictEqual(renders, [true, false]);
  assert.strictEqual(DEFAULT_REDRAW_QUALITY, 2);
}
{
  // Requests made across several frames each get their own frame -- coalescing is per frame, not
  // global. Two requests separated by a frame produce two repaints.
  const renders = [];
  const scheduler = createDrawScheduler(
    isRedraw => renders.push(isRedraw), () => false,
    () => ({ webgl: false, canvas: { clientWidth: 10, clientHeight: 10 } }),
  );
  scheduler.redraw();
  scheduler.update(1000);
  scheduler.redraw();
  scheduler.update(2000);
  assert.deepStrictEqual(renders, [true, true]);
}

// ============================================================== backgroundPaint
{
  // The canvas route is a flat fill of the whole size, with the opacity folded into the colour once.
  const context = recordingContext();
  paintBackgroundColour(context, 'rgb(10,20,30)', 0.5, 400, 300, true);
  assert.strictEqual(context.setsOf('fillStyle')[0], 'rgba(10,20,30,0.5)');
  assert.deepStrictEqual(context.callsTo('fillRect')[0].args, [0, 0, 400, 300]);
}
{
  // DEFECT PINNED (GAPS.md §5): on the CSS route `paintBackgroundColour` applies the opacity TWICE --
  // once into the colour, then again inside `applyCssGradient`. A background at 50% renders at 25%.
  // Asserted as the doubled value, so correcting it in src/ fails here deliberately.
  const element = { style: {} };
  paintBackgroundColour({ webgl: false, canvas: element }, 'rgb(10,20,30)', 0.5, 100, 100, false);
  assert.strictEqual(element.style.background,
    'linear-gradient(rgba(10,20,30,0.25) 0%,rgba(10,20,30,0.25) 100%)');
  // A solid colour has no CSS flat-fill form, so it is expressed as a two-stop gradient at 0% and 100%.
  assert.strictEqual((element.style.background.match(/rgba/g) || []).length, 2);
}
{
  // ...and its sibling `paintBackgroundGradient` does it CORRECTLY, passing stops through untouched so
  // `applyCssGradient` applies the opacity once. The two disagree; both are preserved.
  const element = { style: {} };
  paintBackgroundGradient({ webgl: false, canvas: element },
    [{ r: 0, c: 'rgb(0,0,0)' }, { r: 1, c: 'rgb(255,255,255)' }], 0.5, 100, 100, false);
  assert.strictEqual(element.style.background,
    'linear-gradient(rgba(0,0,0,0.5) 0%,rgba(255,255,255,0.5) 100%)');
}
{
  // The CSS background goes on the WEBGL canvas when there is one -- the 2D canvas is not the element
  // on screen in that case, so styling it would have no effect.
  const canvas = { style: {} };
  const webglCanvas = { style: {} };
  paintBackgroundGradient({ webgl: true, canvas, webglCanvas }, [{ r: 0, c: 'rgb(1,2,3)' }], 1, 10, 10, false);
  assert.strictEqual(canvas.style.background, undefined);
  assert.match(webglCanvas.style.background, /rgb\(1,2,3\) 0%/);
}
{
  // The canvas gradient route runs TOP TO BOTTOM at constant x, matching the CSS `linear-gradient`
  // default. A horizontal axis here would make the two routes disagree visibly.
  const context = recordingContext();
  paintBackgroundGradient(context, [{ r: 0, c: 'rgb(0,0,0)' }, { r: 1, c: 'rgb(255,255,255)' }], 1, 400, 300, true);
  assert.deepStrictEqual(context.callsTo('createLinearGradient')[0].args, [0, 0, 0, 300]);
  assert.deepStrictEqual(context.gradients[0].stops,
    [{ offset: 0, colour: 'rgb(0,0,0)' }, { offset: 1, colour: 'rgb(255,255,255)' }]);
  assert.deepStrictEqual(context.callsTo('fillRect')[0].args, [0, 0, 400, 300]);
}
{
  // THE SAME ROUTE AT A NON-UNIT OPACITY, and reading back what was actually assigned to `fillStyle`.
  // The case above uses opacity 1 -- the layer opacity every fixture in this file used to carry -- under
  // which `applyOpacity(c, 1)` returns the colour unchanged, so a route that ignored the opacity entirely
  // was indistinguishable. And nothing asserted that the created gradient is the object that gets painted
  // with, so a `fillStyle` set to a flat colour instead survived too.
  const context = recordingContext();
  paintBackgroundGradient(context,
    [{ r: 0, c: 'rgb(0,0,0)' }, { r: 0.25, c: 'rgb(10,20,30)' }, { r: 1, c: 'rgb(255,255,255)' }],
    0.6, 400, 300, true);
  assert.deepStrictEqual(context.gradients[0].stops, [
    { offset: 0, colour: 'rgba(0,0,0,0.6)' },
    { offset: 0.25, colour: 'rgba(10,20,30,0.6)' },
    { offset: 1, colour: 'rgba(255,255,255,0.6)' },
  ], 'every stop faded once, at its own ratio');
  // The gradient OBJECT is what is painted with -- identity, not just "something truthy".
  assert.strictEqual(context.setsOf('fillStyle')[0], context.gradients[0]);
  // A middle stop that is neither 0 nor 1 means the ratios cannot be confused with the loop index.
  assert.strictEqual(context.gradients.length, 1, 'one gradient, not one per stop');
}
{
  // MISSING STOPS PAINT NOTHING AT ALL, leaving whatever is already there -- not a black fill, and not
  // a throw. An empty array, by contrast, is truthy and does paint: an empty gradient.
  const context = recordingContext();
  paintBackgroundGradient(context, undefined, 1, 100, 100, true);
  assert.deepStrictEqual(context.calls, []);
  const empty = recordingContext();
  paintBackgroundGradient(empty, [], 1, 100, 100, true);
  assert.strictEqual(empty.callsTo('fillRect').length, 1, 'an empty array still fills');
  assert.deepStrictEqual(empty.gradients[0].stops, []);
}
{
  // `applyCssGradient` directly: ratios become percentages and stops are comma-separated with no
  // trailing comma. A trailing comma makes the whole declaration invalid and the background vanishes.
  const element = { style: {} };
  applyCssGradient(element, [{ r: 0, c: 'rgb(1,1,1)' }, { r: 0.25, c: 'rgb(2,2,2)' }, { r: 1, c: 'rgb(3,3,3)' }], 1);
  assert.strictEqual(element.style.background,
    'linear-gradient(rgb(1,1,1) 0%,rgb(2,2,2) 25%,rgb(3,3,3) 100%)');
}

// ============================================================== primitiveFactory
/**
 * The documented call shape: `allocate(id, type)` produces the object, the builder fills it in, and
 * `emit(primitive)` hands it on. Both are recorded so the *shape* can be asserted, not just the fields.
 */
const factoryHarness = () => {
  const allocations = [];
  const emitted = [];
  const allocate = (id, type) => {
    const primitive = { id, type };
    allocations.push({ id, type, primitive });
    return primitive;
  };
  const emit = primitive => emitted.push(primitive);
  return { allocate, emit, allocations, emitted };
};

/** Asserts the invariant every builder shares: one allocate, one emit, and the same object. */
const assertBuilderShape = (harness, id, type, why) => {
  assert.strictEqual(harness.allocations.length, 1, `${why}: allocated exactly once`);
  assert.strictEqual(harness.emitted.length, 1, `${why}: emitted exactly once`);
  assert.deepStrictEqual([harness.allocations[0].id, harness.allocations[0].type], [id, type],
    `${why}: allocated with (id, type)`);
  assert.strictEqual(harness.emitted[0], harness.allocations[0].primitive,
    `${why}: the allocated object is the one emitted`);
  return harness.emitted[0];
};

{
  // The arc builder's PARAMETER ORDER is the load-bearing fact (GAPS.md): `colour, colour2,
  // strokeWidth, id, lineStyle, isDonut, offset, flow`. The order was corrected during the port, and
  // the mistaken one would have silently passed a stroke width in as a colour -- which produces a
  // valid-looking but wrong primitive rather than an error.
  const harness = factoryHarness();
  makeArcBuilder(harness.emit, harness.allocate)(
    10, 20, 30, 0, Math.PI, 'rgb(1,0,0)', 'rgb(0,0,1)', 4, 'link1', 'dashed', false, -7, undefined,
  );
  const arc = assertBuilderShape(harness, 'link1', PrimitiveType.arc, 'arc');
  assert.strictEqual(arc.r, 30, 'the third argument is the radius');
  assert.strictEqual(arc.width, 4, 'the stroke width landed on `width`, not on a colour');
  assert.strictEqual(arc.colour, 'rgb(1,0,0)');
  assert.strictEqual(arc.colour2, 'rgb(0,0,1)');
  assert.strictEqual(arc.lineStyle, 'dashed');
  assert.strictEqual(arc.offset, -7);
  // Colours are stored TWICE -- CSS string plus pre-converted WebGL channels -- so the per-frame cost
  // is paid only when a colour actually changes.
  assert.deepStrictEqual(Array.from(arc.webglColour).slice(0, 3), [1, 0, 0]);
  // ...and colour2 is converted from COLOUR2. Only `webglColour` was checked, so a second conversion
  // reading the first colour -- the easiest copy-paste slip in a builder that stores four colour fields --
  // went unseen. The two colours are chosen so no channel is shared.
  assert.deepStrictEqual(Array.from(arc.webglColour2).slice(0, 3), [0, 0, 1]);
  // The GEOMETRY was entirely unasserted here: x, y, and the two angles. `x = y` and swapped angles both
  // survived. x 10 / y 20 and 0 / PI are pairwise distinct, so neither confusion can hide.
  assert.strictEqual(arc.x, 10);
  assert.strictEqual(arc.y, 20);
  assert.strictEqual(arc.startAngle, 0);
  assert.strictEqual(arc.endAngle, Math.PI);
}
{
  // A LINK arc is positioned absolutely and takes no anchor (-1); a DONUT segment rotates with its
  // node and takes slot 0. Getting this backwards makes every donut ring ignore its node's rotation.
  const link = factoryHarness();
  makeArcBuilder(link.emit, link.allocate)(0, 0, 5, 0, 1, 'rgb(0,0,0)', undefined, 1, 'l', 'solid', false, 0);
  assert.strictEqual(link.emitted[0].anchorIndex, -1);
  const donut = factoryHarness();
  makeArcBuilder(donut.emit, donut.allocate)(0, 0, 5, 0, 1, 'rgb(0,0,0)', undefined, 1, 'n', 'solid', true, 0);
  assert.strictEqual(donut.emitted[0].anchorIndex, 0);
  assert.strictEqual(donut.emitted[0].isDonut, true);
}
{
  // A FLOW DESCRIPTOR OVERRIDES the requested style -- "flow" *is* the style -- and its velocity is
  // only meaningful in that case. Shared by arc, bezier and line through `resolveFlow`.
  const harness = factoryHarness();
  makeLineBuilder(harness.emit, harness.allocate)(0, 0, 1, 1, 'rgb(0,0,0)', undefined, 2, 'l', 'dotted', { velocity: 5 });
  assert.strictEqual(harness.emitted[0].lineStyle, 'flow', 'flow beat the requested `dotted`');
  assert.strictEqual(harness.emitted[0].flowVelocity, 5);
  // With no flow the style is kept and the velocity is 0, not undefined -- the renderer multiplies by it.
  const plain = factoryHarness();
  makeLineBuilder(plain.emit, plain.allocate)(0, 0, 1, 1, 'rgb(0,0,0)', undefined, 2, 'l', 'dotted');
  assert.strictEqual(plain.emitted[0].lineStyle, 'dotted');
  assert.strictEqual(plain.emitted[0].flowVelocity, 0);
  // And an absent style defaults to solid rather than to undefined.
  const bare = factoryHarness();
  makeLineBuilder(bare.emit, bare.allocate)(0, 0, 1, 1, 'rgb(0,0,0)', undefined, 2, 'l');
  assert.strictEqual(bare.emitted[0].lineStyle, 'solid');
}
{
  // The bezier builder stores its curve BY REFERENCE, which is what lets the geometry be recomputed in
  // place between frames without rebuilding the primitive.
  const harness = factoryHarness();
  const curve = { xs: [0, 1, 2, 3], ys: [0, 1, 2, 3], midpoint: 0.5 };
  // Two DISTINCT colours, where this previously passed `undefined` for colour2. With colour2 undefined a
  // swapped pair of colour assignments and a `width` taking colour2 instead of the stroke width both
  // survived: `undefined` is indistinguishable from an unset field.
  makeBezierBuilder(harness.emit, harness.allocate)(
    curve, 'rgb(9,0,0)', 'rgb(0,0,9)', 3, 'link2', 'solid',
  );
  const bezier = assertBuilderShape(harness, 'link2', PrimitiveType.bezier, 'bezier');
  assert.strictEqual(bezier.bezier, curve);
  assert.strictEqual(bezier.anchorIndex, -1, 'a curve is positioned absolutely');
  assert.strictEqual(bezier.width, 3, 'the stroke width, not a colour');
  assert.strictEqual(bezier.colour, 'rgb(9,0,0)');
  assert.strictEqual(bezier.colour2, 'rgb(0,0,9)');
  assert.deepStrictEqual(Array.from(bezier.webglColour).slice(0, 3), [9, 0, 0]);
  assert.deepStrictEqual(Array.from(bezier.webglColour2).slice(0, 3), [0, 0, 9]);
}
{
  // The circle builder, including `noMinBorderWidth` -- set for handles and other fixed-size chrome,
  // which must not be thinned under zoom by `resolveBorderWidth`.
  const harness = factoryHarness();
  makeCircleBuilder(harness.emit, harness.allocate)(
    1, 2, 3, 'rgb(0,0,0)', 2, 'rgb(255,0,0)', true, 'node1', 0, 'dotted', true,
  );
  const circle = assertBuilderShape(harness, 'node1', PrimitiveType.circle, 'circle');
  assert.deepStrictEqual([circle.x, circle.y, circle.r], [1, 2, 3]);
  assert.strictEqual(circle.borderStyle, 'dotted');
  assert.strictEqual(circle.noMinBorderWidth, true);
  // `isFilled`, `anchorIndex`, `borderWidth` and the two WebGL colour fields were all unasserted, and
  // three mutants exploited that: `isFilled` taking the anchor index, `anchorIndex` taking the border
  // width, and the fill's channels converted from the BORDER colour. The values are pairwise distinct --
  // anchor 0, border width 2, isFilled true -- so no substitution among them holds.
  assert.strictEqual(circle.isFilled, true);
  assert.strictEqual(circle.anchorIndex, 0);
  assert.strictEqual(circle.borderWidth, 2);
  assert.deepStrictEqual(Array.from(circle.webglBorderColour).slice(0, 3), [0, 0, 0]);
  assert.deepStrictEqual(Array.from(circle.webglFillColour).slice(0, 3), [255, 0, 0]);
  // The border style defaults to solid when omitted.
  const plain = factoryHarness();
  makeCircleBuilder(plain.emit, plain.allocate)(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n', 0);
  assert.strictEqual(plain.emitted[0].borderStyle, 'solid');
}
{
  // The image builder carries no colours at all, so nothing is converted for WebGL -- an image's pixels
  // are its own.
  const harness = factoryHarness();
  makeImageBuilder(harness.emit, harness.allocate)(0, 0, 10, 10, 'icon.png', 'node2', 1, '2x', 0.5, true);
  const image = assertBuilderShape(harness, 'node2', PrimitiveType.image, 'image');
  assert.strictEqual(image.url, 'icon.png');
  assert.strictEqual(image.specifier, '2x');
  assert.strictEqual(image.imageInflate, 0.5);
  assert.strictEqual(image.useHighRes, true);
  assert.strictEqual('webglFillColour' in image, false);
}
{
  // The rect builder's long tail -- `selectionMargin`, `isSelectionBorder`, `isLabelBacking`,
  // `textHeight` -- exists so the renderer can fade a label backing on the legibility of its TEXT
  // rather than on the size of its box.
  const harness = factoryHarness();
  makeRectBuilder(harness.emit, harness.allocate)(
    0, 0, 100, 20, 'rgb(0,0,0)', 1, 'rgb(255,255,255)', true, 'label1', 2, [1, 2, 3, 4], 'dashed',
    3, true, true, 11,
  );
  const rect = assertBuilderShape(harness, 'label1', PrimitiveType.rectangle, 'rect');
  assert.deepStrictEqual(rect.cornerRadii, [1, 2, 3, 4]);
  assert.strictEqual(rect.selectionMargin, 3);
  assert.strictEqual(rect.isSelectionBorder, true);
  assert.strictEqual(rect.isLabelBacking, true);
  assert.strictEqual(rect.textHeight, 11);
  // The three booleans default to false rather than undefined, so a renderer's `=== false` still holds.
  const plain = factoryHarness();
  makeRectBuilder(plain.emit, plain.allocate)(0, 0, 1, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'r', 0);
  assert.strictEqual(plain.emitted[0].isSelectionBorder, false);
  assert.strictEqual(plain.emitted[0].isLabelBacking, false);
  assert.strictEqual(plain.emitted[0].borderStyle, 'solid');
}
{
  // Text: `yOffset` is TRUNCATED TO AN INTEGER, because a fractional vertical offset blurs the glyphs.
  // It is the only positional value that is nudged rather than computed, which is why it alone is
  // rounded here rather than in the renderer.
  const harness = factoryHarness();
  makeTextBuilder(harness.emit, harness.allocate)(
    5, 6, 'Label', 'rgb(0,0,0)', 12, false, 'node3', 0, 'Arial', true, 40, false, true,
    -20, -10, 20, 10, 'rgb(255,255,255)', 4, 3.9,
  );
  const text = assertBuilderShape(harness, 'node3', PrimitiveType.text, 'text');
  assert.strictEqual(text.yOffset, 3, '3.9 truncated toward zero');
  assert.strictEqual(text.back, true);
  assert.strictEqual(text.backColour, 'rgb(255,255,255)');
  assert.strictEqual(text.paddingFactor, STYLE.textPaddingFactor);
  assert.strictEqual(text.wmargin, 4);
  // A negative offset truncates toward zero as well, which `Math.floor` would not do.
  const negative = factoryHarness();
  makeTextBuilder(negative.emit, negative.allocate)(0, 0, 't', 'rgb(0,0,0)', 10, false, 'n', 0,
    undefined, false, 1, false, false, 0, 0, 0, 0, undefined, 0, -3.9);
  assert.strictEqual(negative.emitted[0].yOffset, -3);
  // With no backing the colour is left UNDEFINED rather than stored-and-ignored, so a stale colour
  // cannot be picked up if `back` is later flipped on.
  assert.strictEqual(negative.emitted[0].backColour, undefined);
  assert.strictEqual(negative.emitted[0].webglBackColour, undefined);
  // An absent family falls back rather than being left undefined for the context to guess at.
  assert.strictEqual(negative.emitted[0].fontFamily, 'sans-serif');
}
{
  // Triangles are NEVER dashed -- an arrowhead is too small to carry a pattern -- so the builder pins
  // the style rather than accepting one.
  const harness = factoryHarness();
  makeTriangleBuilder(harness.emit, harness.allocate)(
    0, 0, 10, 0, 5, 8, 'rgb(0,0,0)', 1, 'rgb(255,0,0)', true, 'link3', -1, { kind: 'meta' },
  );
  const triangle = assertBuilderShape(harness, 'link3', PrimitiveType.triangle, 'triangle');
  assert.strictEqual(triangle.borderStyle, 'solid');
  assert.deepStrictEqual([triangle.x3, triangle.y3], [5, 8]);
  assert.deepStrictEqual(triangle.arrowhead, { kind: 'meta' });
  // DEFECT PINNED (GAPS.md §5): `hiddenByGenerator` is set on the primitive, but every consumer reads
  // it off `itemPrimitives`. So this argument has no effect. Kept because it is part of the signature.
  assert.strictEqual(triangle.hiddenByGenerator, false);
  const hidden = factoryHarness();
  makeTriangleBuilder(hidden.emit, hidden.allocate)(0, 0, 10, 0, 5, 8, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'l', -1, undefined, true);
  assert.strictEqual(hidden.emitted[0].hiddenByGenerator, true, 'stored, and ignored downstream');
  // The two colours were passed but never READ BACK, so a builder storing the fill as the border and vice
  // versa survived. Distinct channels in each.
  assert.strictEqual(triangle.borderColour, 'rgb(0,0,0)');
  assert.strictEqual(triangle.fillColour, 'rgb(255,0,0)');
  assert.deepStrictEqual(Array.from(triangle.webglFillColour).slice(0, 3), [255, 0, 0]);
}
/**
 * SYSTEMIC FIXTURE WEAKNESS. The builder cases above assert each builder's DISTINCTIVE fields -- the ones
 * the port's notes single out -- and leave the bulk coordinate and colour copying unread. Twenty-four
 * mutants lived in that gap: swapped endpoints in `line`, `image`, `rect` and `text`; a rectangle's
 * border and fill colours exchanged; a line's stroke width taking a colour; an anchor index forced to
 * -1. The fixtures compounded it by being symmetric -- `(0, 0, 10, 10)`, `(0, 0, 1, 1)`, a text backing
 * box of `(-20, -10, 20, 10)` -- under which swapping a pair of coordinates changes nothing.
 *
 * These four cases use PAIRWISE DISTINCT coordinates (11, 22, 33, 44 and 60, 70, 80, 90), an anchor index
 * that is neither 0 nor -1, and colours sharing no channel, and read every stored field back.
 */
{
  // Images: four corners, an anchor, and no colours at all.
  const harness = factoryHarness();
  makeImageBuilder(harness.emit, harness.allocate)(11, 22, 33, 44, 'pic.png', 'img9', 5, '3x', 0.25, false);
  const image = harness.emitted[0];
  assert.deepStrictEqual([image.x1, image.y1, image.x2, image.y2], [11, 22, 33, 44]);
  // 5 is neither the unanchored -1 nor the donut slot 0, so a builder substituting either is caught.
  assert.strictEqual(image.anchorIndex, 5);
}
{
  // Lines: endpoints, the unanchored marker, the stroke width, and both colours in both representations.
  const harness = factoryHarness();
  makeLineBuilder(harness.emit, harness.allocate)(
    11, 22, 33, 44, 'rgb(7,0,0)', 'rgb(0,0,7)', 6, 'line9', 'dashed',
  );
  const line = assertBuilderShape(harness, 'line9', PrimitiveType.line, 'line');
  assert.deepStrictEqual([line.x1, line.y1, line.x2, line.y2], [11, 22, 33, 44]);
  assert.strictEqual(line.anchorIndex, -1, 'a line is positioned absolutely, not anchored to slot 0');
  assert.strictEqual(line.width, 6, 'the stroke width, not a colour');
  assert.strictEqual(line.colour, 'rgb(7,0,0)');
  assert.strictEqual(line.colour2, 'rgb(0,0,7)');
  assert.deepStrictEqual(Array.from(line.webglColour).slice(0, 3), [7, 0, 0]);
  assert.deepStrictEqual(Array.from(line.webglColour2).slice(0, 3), [0, 0, 7]);
}
{
  // Rectangles: corners, anchor, both colours, and the border width -- distinct from the anchor and from
  // the selection margin, which two mutants tried to substitute for one another.
  const harness = factoryHarness();
  makeRectBuilder(harness.emit, harness.allocate)(
    11, 22, 33, 44, 'rgb(7,0,0)', 6, 'rgb(0,0,7)', true, 'rect9', 5, [1, 2, 3, 4], 'dashed', 9, false, true, 13,
  );
  const rect = harness.emitted[0];
  assert.deepStrictEqual([rect.x1, rect.y1, rect.x2, rect.y2], [11, 22, 33, 44]);
  assert.strictEqual(rect.anchorIndex, 5, 'the anchor, not the selection margin of 9');
  assert.strictEqual(rect.selectionMargin, 9);
  assert.strictEqual(rect.borderWidth, 6);
  assert.strictEqual(rect.borderColour, 'rgb(7,0,0)');
  assert.strictEqual(rect.fillColour, 'rgb(0,0,7)');
  assert.deepStrictEqual(Array.from(rect.webglBorderColour).slice(0, 3), [7, 0, 0]);
  assert.deepStrictEqual(Array.from(rect.webglFillColour).slice(0, 3), [0, 0, 7]);
  // `isFilled` is true while `isSelectionBorder` is FALSE, so a builder reading the wrong one is visible.
  // Both true -- the obvious fixture -- makes the substitution invisible.
  assert.strictEqual(rect.isFilled, true);
  assert.strictEqual(rect.isSelectionBorder, false);
}
{
  // Text: the glyph origin, the backing box, and the four booleans, every one distinct from its neighbour.
  const harness = factoryHarness();
  makeTextBuilder(harness.emit, harness.allocate)(
    11, 22, 'Label', 'rgb(7,0,0)', 12, false, 'text9', 5, 'Arial', true, 40, false, true,
    60, 70, 80, 90, 'rgb(0,0,7)', 4, 3.9,
  );
  const label = harness.emitted[0];
  assert.deepStrictEqual([label.x, label.y], [11, 22]);
  // The backing box is asymmetric, unlike the (-20, -10, 20, 10) used above, so swapping its corners shows.
  assert.deepStrictEqual([label.x1, label.y1, label.x2, label.y2], [60, 70, 80, 90]);
  assert.strictEqual(label.fontSize, 12, 'the font size, not the 40px text width');
  assert.strictEqual(label.textWidth, 40);
  // isBold FALSE while isCentred TRUE, and isFontIcon FALSE while hasBacking TRUE: each pair disagrees, so
  // neither can be read in the other's place.
  assert.strictEqual(label.isBold, false);
  assert.strictEqual(label.isCentred, true);
  assert.strictEqual(label.isFontIcon, false);
  assert.strictEqual(label.back, true);
  assert.strictEqual(label.anchorIndex, 5);
  assert.deepStrictEqual(Array.from(label.webglFontColour).slice(0, 3), [7, 0, 0]);
  assert.deepStrictEqual(Array.from(label.webglBackColour).slice(0, 3), [0, 0, 7]);
}
{
  // The two text fallbacks that only fire on an ABSENT argument, which no case above supplies: `wmargin`
  // defaults to 0 rather than being left undefined, because the renderer adds it to a width.
  const harness = factoryHarness();
  makeTextBuilder(harness.emit, harness.allocate)(
    0, 0, 't', 'rgb(0,0,0)', 10, false, 'text8', 0, 'Arial', false, 1, false, false,
    0, 0, 0, 0, 'rgb(9,9,9)',
  );
  const label = harness.emitted[0];
  assert.strictEqual(label.wmargin, 0, 'defaulted, not undefined');
  // And with NO BACKING the supplied colour is DISCARDED in both representations. The earlier case passed
  // `undefined` for the colour, so it could not tell "not stored" from "stored an undefined". Here a real
  // colour is passed and must still be dropped -- otherwise flipping `back` on later picks up a stale one.
  assert.strictEqual('backColour' in label, true, 'the key exists, so absence is not what is being read');
  assert.strictEqual(label.backColour, undefined, 'rgb(9,9,9) was discarded');
  assert.strictEqual(label.webglBackColour, undefined);
}
{
  // `yOffset` is `(yOffset || 0) | 0`. The `|| 0` is REDUNDANT -- `| 0` is ToInt32, which already maps
  // every falsy value to 0 -- so dropping it is an equivalent mutation rather than a defect. Rather than
  // claim that, it is swept: the entire JavaScript falsy set, which is what the two forms could possibly
  // disagree on, must all give integer 0. Anything truthy is returned unchanged by `||`, so the two forms
  // are then textually the same expression.
  const falsy = [undefined, null, false, 0, -0, NaN, '', 0n];
  for (const value of falsy) {
    const harness = factoryHarness();
    makeTextBuilder(harness.emit, harness.allocate)(0, 0, 't', 'rgb(0,0,0)', 10, false, 'y', 0,
      undefined, false, 1, false, false, 0, 0, 0, 0, undefined, 0, value);
    assert.strictEqual(harness.emitted[0].yOffset, 0, `falsy yOffset ${String(value)} becomes 0`);
    // Not merely `== 0`: an integer, and not -0, since a negative zero would print as "-0" downstream.
    assert.ok(Object.is(harness.emitted[0].yOffset, 0), `${String(value)} is +0`);
  }
  assert.strictEqual(falsy.length, 8, 'the whole falsy set, so the sweep is exhaustive');
}

// =============================================================== primitiveLayers
/** The flag set a chart's layer stack uses, reduced to what these cases exercise. */
const LAYER_DEFAULTS = {
  isContentLayer: false, alwaysUpdate: false, bg: false, gh: false, overview: true,
  hideFromExport: false, useView: false, perItemAlpha: false,
};

/** A layer builder with `back` (a background content layer) and `front`, in that render order. */
const layersHarness = (definitions = {
  back: { bg: true, isContentLayer: true },
  front: { isContentLayer: true },
}) => {
  const layers = createPrimitiveLayers(definitions, LAYER_DEFAULTS);
  layers.createLayer('back');
  layers.createLayer('front');
  return layers;
};

/** Walks the render order and returns `id:type` for each primitive, in draw order. */
const walkOrder = layers => {
  const order = [];
  layers.forEach(primitive => order.push(`${primitive.id}:${primitive.type}`), () => {});
  return order;
};

{
  // Z-ORDER IS LAYER ORDER, NOT EMISSION ORDER. `front` is drawn into first, yet `back`'s primitives
  // still come out first, because a layer is a pair of sentinels in one flat list and inserting into an
  // earlier layer inserts before the later layer's sentinels. Nothing sorts.
  const layers = layersHarness();
  layers.setLayer('front');
  layers.useItem('n2', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(255,0,0)', true, 'n2', -1);
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.rect(0, 0, 10, 10, 'rgb(0,0,0)', 1, 'rgb(0,255,0)', true, 'n1', -1);
  assert.deepStrictEqual(walkOrder(layers), ['n1:rectangle', 'n2:circle']);
}
{
  // WITHIN a layer, order IS emission order -- each primitive is appended before the layer's end
  // marker, so z-order inside a layer is positional.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.rect(0, 0, 1, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  layers.text(0, 0, 'x', 'rgb(0,0,0)', 10, false, 'n1', -1);
  assert.deepStrictEqual(walkOrder(layers), ['n1:rectangle', 'n1:circle', 'n1:text']);
}
{
  // A NESTED layer inherits its parent's flags, and its `path` is built as it is created rather than
  // derived later -- so a layer always knows its own full dotted name.
  const layers = createPrimitiveLayers({ outer: { bg: true, isContentLayer: true }, inner: {} }, LAYER_DEFAULTS);
  const outer = layers.createLayer('outer');
  const inner = layers.createLayer('inner', outer);
  assert.strictEqual(outer.getValue().data.path, 'outer');
  assert.strictEqual(inner.getValue().data.path, 'outer.inner');
  assert.strictEqual(inner.getValue().data.bg, true, 'inherited from the parent');
  assert.strictEqual(inner.getValue().data.isContentLayer, true);
  // And the defaults fill in whatever neither the definition nor the parent set.
  assert.strictEqual(inner.getValue().data.overview, true);
}
{
  // `bg` IS CLEARED for a per-item-alpha layer. Background layers are composited once as a unit, which
  // cannot express a different alpha per item -- so the two flags are mutually exclusive by
  // construction rather than by convention.
  const layers = createPrimitiveLayers({ fade: { bg: true, perItemAlpha: true } }, LAYER_DEFAULTS);
  const layer = layers.createLayer('fade');
  assert.strictEqual(layer.getValue().data.bg, false);
  assert.strictEqual(layer.getValue().data.perItemAlpha, true);
}
{
  // Layer selection is by name, relative to the current path, and an unknown name THROWS with the path
  // in the message -- a silently-null current layer would drop every primitive after it.
  const layers = layersHarness();
  // From the tree ROOT an unknown name escapes as the group tree's own error, before the module's
  // message is reached -- so the two failure modes report differently. Recorded as observed.
  assert.throws(() => layers.setLayer('nope'), /Path not found: nope/);
  // Relative to a path it is the module's own message, which names the path it looked under.
  layers.setLayerPath(['back']);
  assert.throws(() => layers.setLayer('nope'), /Layer: nope at back not found/);
  layers.setLayerPath(null);
  layers.setLayer('back');
  assert.strictEqual(layers.getLayer(), 'back');
  layers.setLayer(null);
  assert.strictEqual(layers.getLayer(), null, 'falsy clears rather than throwing');
}
{
  // RECONSTRUCTED METHODS (GAPS.md §3): six public methods named identifiers that existed nowhere in
  // the factory and resolved to module-level style constants -- `getLayerPath` returned the number 4,
  // `hasLayerPathAt` returned 27, `getLayerAt` returned 9. Pinned as the group-tree operations they
  // are, so a regression to a number is caught.
  const layers = createPrimitiveLayers({ outer: {}, inner: {} }, LAYER_DEFAULTS);
  const outer = layers.createLayer('outer');
  layers.createLayer('inner', outer);
  assert.strictEqual(layers.hasLayerPathAt(['outer', 'inner']), true);
  assert.strictEqual(layers.hasLayerPathAt(['outer', 'missing']), false);
  assert.strictEqual(layers.getLayerAt(['outer', 'inner']).getValue().data.path, 'outer.inner');
  assert.strictEqual(layers.getLayerPath(), null, 'no path set yet');
  layers.setLayerPath(['outer']);
  assert.deepStrictEqual(layers.getLayerPath(), ['outer']);
  // With a path set, `setLayer` resolves RELATIVE to it.
  layers.setLayer('inner');
  assert.strictEqual(layers.getLayer(), 'inner');
}
{
  // RECYCLING: on redraw the item's list is rewound rather than emptied, so `allocate` hands back last
  // frame's object to be overwritten. That is the whole reason the builders take an allocator instead
  // of using object literals -- thousands of primitives per frame would otherwise be reallocated.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(255,0,0)', true, 'n1', -1);
  const first = [];
  layers.forEach(primitive => first.push(primitive), () => {});

  layers.useItem('n1', true);
  layers.circle(9, 9, 7, 'rgb(0,0,0)', 1, 'rgb(0,0,255)', true, 'n1', -1);
  const second = [];
  layers.forEach(primitive => second.push(primitive), () => {});

  assert.strictEqual(second.length, 1, 'no second primitive was added to the walk');
  assert.strictEqual(second[0], first[0], 'the SAME object, overwritten in place');
  assert.strictEqual(second[0].r, 7);
  assert.strictEqual(second[0].fillColour, 'rgb(0,0,255)');
  // The identity fields survive, because they do not change per frame and are not re-derived.
  assert.strictEqual(second[0].id, 'n1');
}
{
  // WITHOUT recycling the list is cleared and the primitives are unlinked from the render order, so a
  // regenerated item does not draw twice.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(255,0,0)', true, 'n1', -1);
  layers.useItem('n1', false);
  layers.circle(1, 1, 6, 'rgb(0,0,0)', 1, 'rgb(255,0,0)', true, 'n1', -1);
  assert.deepStrictEqual(walkOrder(layers), ['n1:circle'], 'one circle, not two');
}
{
  // The shadow colour map is consulted ONCE PER PRIMITIVE at allocation, and both forms are stored:
  // the CSS string for the 2D shadow pass and the channel array for WebGL.
  const layers = layersHarness();
  layers.setShadowColourMap({ getColour: id => ({ rgb: `rgb(${id.length},0,0)`, webgl: [id.length, 0, 0, 1] }) });
  layers.setLayer('back');
  layers.useItem('abc', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(255,0,0)', true, 'abc', -1);
  assert.deepStrictEqual(walkOrder(layers), ['abc:circle']);
  const shapes = [];
  layers.getItem('abc').forEach(shape => shapes.push(shape));
  assert.strictEqual(shapes[0].shadowColour, 'rgb(3,0,0)');
  assert.deepStrictEqual(shapes[0].webglShadowColour, [3, 0, 0, 1]);
}
{
  // With NO shadow colour map, a transparent-black fallback is used rather than `undefined` -- the
  // renderers' visibility test is `shape.shadowColour &&`, so undefined would silently drop the item
  // from hit testing instead of drawing an invisible shadow.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(255,0,0)', true, 'n1', -1);
  const shapes = [];
  layers.getItem('n1').forEach(shape => shapes.push(shape));
  assert.strictEqual(shapes[0].shadowColour, 'rgb(0,0,0)');
  assert.deepStrictEqual(shapes[0].webglShadowColour, [0, 0, 0, 0]);
}
{
  // The layer-change callback fires ONLY for content layers, and only when a flag actually differs. A
  // run of non-content layers accumulates its differences and collapses into ONE notification at the
  // next content layer -- so the renderer is not told about layers it cannot draw into.
  const layers = createPrimitiveLayers(
    { plumbing: { bg: true }, content: { isContentLayer: true, bg: true } }, LAYER_DEFAULTS,
  );
  layers.createLayer('plumbing');
  layers.createLayer('content');
  layers.setLayer('content');
  layers.useItem('n1', false);
  layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);

  const notifications = [];
  layers.forEach(() => {}, (data, changed) => notifications.push({ path: data.path, bg: changed.bg }));
  assert.strictEqual(notifications.length, 1, 'only the content layer notified');
  assert.strictEqual(notifications[0].path, 'content');
  assert.strictEqual(notifications[0].bg, true, 'carrying the flag that changed');
}
{
  // `layerCallbackControlsDescent` calls `onLayer` at EVERY layer start -- content layer or not, changed
  // or not -- and uses its return value as the walk's jump target.
  //
  // SUSPICIOUS, recorded not fixed: the documented way to skip a group is to return its
  // `endMarker._prev`, but in this mode the callback is handed `node.data` (the layer's flags) rather
  // than the node, and `data` carries no `endMarker`. The non-descent branch reads `node.endMarker`
  // directly, so the marker is available at the call site but not to the caller. The skip the docstring
  // describes is therefore not expressible from the callback's argument alone. Pinned as observed:
  // every layer is reported, and returning a falsy value descends normally.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  layers.setLayer('front');
  layers.useItem('n2', false);
  layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n2', -1);

  const seen = [];
  const paths = [];
  const arguments0 = [];
  layers.forEach(primitive => seen.push(primitive.id), data => {
    paths.push(data.path);
    arguments0.push(data);
    return false;
  }, false, true);
  assert.deepStrictEqual(paths, ['back', 'front'], 'every layer start is reported in this mode');
  assert.deepStrictEqual(seen, ['n1', 'n2'], 'and every primitive still drawn');
  assert.strictEqual('endMarker' in arguments0[0], false, 'the callback cannot reach the jump target');
  // Non-content layers are reported too, unlike the default mode.
  const quiet = createPrimitiveLayers({ plumbing: {} }, LAYER_DEFAULTS);
  quiet.createLayer('plumbing');
  const reported = [];
  quiet.forEach(() => {}, data => { reported.push(data.path); return false; }, false, true);
  assert.deepStrictEqual(reported, ['plumbing']);
}
{
  // `skipUnchanged` jumps over any layer not marked `alwaysUpdate`, and there the walk DOES have the
  // marker, so the skip works: the layer's primitives are not reported at all.
  const layers = createPrimitiveLayers(
    { stale: { isContentLayer: true }, live: { isContentLayer: true, alwaysUpdate: true } }, LAYER_DEFAULTS,
  );
  layers.createLayer('stale');
  layers.createLayer('live');
  layers.setLayer('stale');
  layers.useItem('n1', false);
  layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  layers.setLayer('live');
  layers.useItem('n2', false);
  layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n2', -1);

  const seen = [];
  layers.forEach(primitive => seen.push(primitive.id), () => {}, true);
  assert.deepStrictEqual(seen, ['n2'], 'only the always-update layer was walked');
}
{
  // `itemExtents` is the union of every item's visible primitives, and the EXTRAS list -- selection
  // chrome and handles -- is excluded, so selecting a node does not grow the chart's bounds.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.rect(0, 0, 10, 20, undefined, 0, 'rgb(0,0,0)', true, 'n1', -1);
  layers.startGeneratingForExtras();
  layers.rect(1000, 1000, 1100, 1100, undefined, 0, 'rgb(0,0,0)', true, EXTRAS_LIST_ID, -1);
  const extents = layers.itemExtents();
  assert.strictEqual(extents.x2 <= 10, true, 'the extras did not stretch the extents');
  assert.strictEqual(EXTRAS_LIST_ID, '_extras');
}
{
  // `hiddenByGenerator` on the ITEM removes it from the extents entirely -- which is the flag every
  // consumer reads, as opposed to the per-primitive one the triangle builder sets and nobody reads.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.rect(0, 0, 10, 20, undefined, 0, 'rgb(0,0,0)', true, 'n1', -1);
  layers.setHiddenByGenerator();
  assert.strictEqual(layers.itemExtents(), null);
}
{
  // `createDummyShapePrimitive` is INVISIBLE BY CONSTRUCTION -- unfilled, zero border -- and centred on
  // its anchor, so its bounds are symmetric about the origin. A circular item is squared off to the
  // SMALLER half-extent, so the stand-in never exceeds the shape it represents.
  const layers = layersHarness();
  layers.useItem('n1', false);
  const box = layers.createDummyShapePrimitive('n1', 30, 10, 'box');
  assert.deepStrictEqual([box.x1, box.y1, box.x2, box.y2], [-30, -10, 30, 10]);
  assert.strictEqual(box.isFilled, false);
  assert.strictEqual(box.borderWidth, 0);
  assert.strictEqual(box.type, PrimitiveType.rectangle);
  const circle = layers.createDummyShapePrimitive('n1', 30, 10, 'circle');
  assert.deepStrictEqual([circle.x1, circle.y1, circle.x2, circle.y2], [-10, -10, 10, 10]);
  // It is NOT emitted -- the caller places it -- so the render order is untouched.
  assert.deepStrictEqual(walkOrder(layers), []);
}
{
  // `copyPrimitive` re-emits a primitive as a copy, so the same shape can appear in two layers. Both
  // copies are in the walk, and they are distinct objects -- otherwise moving one would move both.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(1, 2, 3, 'rgb(0,0,0)', 1, 'rgb(255,0,0)', true, 'n1', -1);
  const originals = [];
  layers.forEach(primitive => originals.push(primitive), () => {});
  layers.setLayer('front');
  layers.copyPrimitive(originals[0]);
  const both = [];
  layers.forEach(primitive => both.push(primitive), () => {});
  assert.strictEqual(both.length, 2);
  assert.notStrictEqual(both[0], both[1], 'a copy, not the same object');
  assert.strictEqual(both[1].r, 3, 'with the same geometry');
}
{
  // Anchors round-trip through the shared buffer, which is the `setAnchorPosition` /
  // `getAnchorPosition` pair GAPS.md §3 records as having returned the number 7.
  const layers = layersHarness();
  layers.useItem('n1', false);
  layers.setAnchorPosition('n1', 12, 34, 0.5, 0);
  assert.deepStrictEqual(layers.getAnchorPosition('n1', 0), { x: 12, y: 34 });
  assert.strictEqual(layers.getAnchorBuffer().getData().length > 0, true);
}
{
  // `removeItem` unlinks the item's primitives AND forgets its list, so a deleted node leaves nothing
  // behind in either the render order or the extents.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  layers.removeItem('n1');
  assert.deepStrictEqual(walkOrder(layers), []);
  assert.strictEqual(layers.getItem('n1'), undefined);
  assert.strictEqual(layers.itemExtents(), null);
}
{
  // The SHADOW PASS runs the real renderers end to end, into one context serving as both main and
  // background -- a shadow pass has nothing to composite, so separating them would only cost a copy.
  // The shape is drawn in the shadow colour, not its own.
  const layers = layersHarness();
  layers.setShadowColourMap({ getColour: () => ({ rgb: 'rgb(7,8,9)', webgl: [7, 8, 9, 1] }) });
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 20, 'rgb(0,0,0)', 2, 'rgb(255,0,0)', true, 'n1', -1);

  const context = recordingContext();
  layers.drawShadowCanvas(context, { settings: () => ({ zoom: 1 }) });
  assert.strictEqual(context.callsTo('arc').length, 1, 'the circle was drawn');
  assert.strictEqual(context.setsOf('fillStyle').includes('rgb(7,8,9)'), true, 'in the shadow colour');
  // "Cleared FIRST" has to be asserted positionally. `drawToCanvas` issues its own `clearRect` calls,
  // so a count of one or more was satisfied even with `drawShadowCanvas`'s own clear removed -- the
  // stale frame simply stayed underneath. The clear must be the very first recorded call.
  // "Cleared first" has to be asserted by COUNT as well as order. `drawToCanvas` issues a clear of its
  // own, so `>= 1` was satisfied even with `drawShadowCanvas`'s own `clearCanvas` removed -- the stale
  // frame simply stayed underneath. There are exactly TWO clears here, both ahead of any path work.
  assert.strictEqual(context.callsTo('clearRect').length, 2, 'the shadow pass clears, then drawToCanvas does');
  assert.ok(context.lastIndexOf('clearRect') < context.indexOf('beginPath'), 'both before any drawing');
  assert.deepStrictEqual(context.orderOf(['clearRect', 'beginPath', 'arc', 'fill', 'stroke']),
    ['clearRect', 'clearRect', 'beginPath', 'arc', 'fill', 'stroke'], 'fill before stroke, as always');
  assertBalanced(context, 'shadow canvas');
}
{
  // `destroy` is a HARD TEARDOWN: the API object's own members are deleted as well as the closure
  // state, so anything still holding the returned object fails loudly rather than half-working.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  layers.destroy();
  assert.deepStrictEqual(Object.keys(layers), [], 'every method deleted');
  assert.throws(() => layers.setLayer('back'), TypeError);
}
{
  // MUTATION EVIDENCE. `BASE_LAYER_FLAGS` is the floor under a caller's flag set, and every case above
  // passed a `LAYER_DEFAULTS` that already declared `isContentLayer` and `alwaysUpdate` -- so flipping
  // either base value, and swapping the two arguments to `applyDefaults`, changed nothing observable.
  // A defaults object that declares NEITHER is what exercises the floor: a layer must default to
  // non-content and non-always-update, or every layer notifies and nothing can be skipped.
  const layers = createPrimitiveLayers({ bare: {} }, { bg: false });
  const layer = layers.createLayer('bare');
  assert.strictEqual(layer.getValue().data.isContentLayer, false);
  assert.strictEqual(layer.getValue().data.alwaysUpdate, false);
  // Which is observable through the walk: a non-content layer notifies nobody, and `skipUnchanged`
  // jumps over it.
  layers.setLayer('bare');
  layers.useItem('n1', false);
  layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  const notified = [];
  const seen = [];
  layers.forEach(primitive => seen.push(primitive.id), data => notified.push(data.path));
  assert.deepStrictEqual(notified, [], 'not a content layer by default');
  assert.deepStrictEqual(seen, ['n1']);
  const skipped = [];
  layers.forEach(primitive => skipped.push(primitive.id), () => {}, true);
  assert.deepStrictEqual(skipped, [], 'not always-update by default either');
  // And a caller's own value still wins over the floor, which is the direction `applyDefaults` is
  // called in -- swapping its arguments makes the floor win instead.
  const overridden = createPrimitiveLayers({ bare: {} }, { isContentLayer: true });
  assert.strictEqual(overridden.createLayer('bare').getValue().data.isContentLayer, true);
}
{
  // NO DEFINITIONS AT ALL is legal -- the argument defaults to an empty map, and dropping that fallback
  // makes the first `createLayer` throw on a property read of undefined. Every case above passed a
  // definitions object, so the fallback was never exercised.
  const layers = createPrimitiveLayers(undefined, LAYER_DEFAULTS);
  assert.doesNotThrow(() => layers.createLayer('plain'));
  assert.strictEqual(layers.getLayerAt(['plain']).getValue().data.path, 'plain');
}
{
  // SURPRISING, recorded as observed: the computed `path` is the SEED of the layer's data object and a
  // definition is assigned OVER it, so a definition carrying its own `path` wins and the layer lies
  // about where it sits in the tree. Building the object the other way round -- `Object.assign({},
  // definition, { path })` -- would make the computed path authoritative, and survived unnoticed.
  const layers = createPrimitiveLayers({ liar: { path: 'somewhere.else' } }, LAYER_DEFAULTS);
  assert.strictEqual(layers.createLayer('liar').getValue().data.path, 'somewhere.else');
}
{
  // RECYCLING REFRESHES THE TYPE. A recycled object is last frame's, and only its `type` is reset before
  // the builder overwrites the rest -- so the same slot can hold a circle one frame and a rect the next.
  // Every recycling case above re-emitted the SAME primitive type, so dropping the refresh survived.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(255,0,0)', true, 'n1', -1);
  layers.useItem('n1', true);
  layers.rect(0, 0, 10, 10, 'rgb(0,0,0)', 1, 'rgb(0,255,0)', true, 'n1', -1);
  assert.deepStrictEqual(walkOrder(layers), ['n1:rectangle'], 'the slot changed type in place');
}
{
  // The dummy stand-in is anchored at SLOT 0 and its border style is `solid`. Neither was asserted, so
  // an anchorIndex of -1 -- which means "no anchor" elsewhere in this codebase and would leave the
  // stand-in unpositioned -- and a dashed border on an invisible shape both survived.
  const layers = layersHarness();
  layers.useItem('n1', false);
  const box = layers.createDummyShapePrimitive('n1', 30, 10, 'box');
  assert.strictEqual(box.anchorIndex, 0);
  assert.strictEqual(box.borderStyle, 'solid');
  assert.strictEqual(box.fillColour, undefined);
  assert.strictEqual(box.webglFillColour, undefined);
}
{
  // WITHOUT RECYCLING the item's list is REWOUND as well as unlinked, so the list itself holds one
  // primitive rather than growing every frame. The render order was asserted; the list was not, and
  // dropping the `reset()` left a list that accumulated forever while still drawing correctly.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  layers.useItem('n1', false);
  layers.circle(1, 1, 6, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  const held = [];
  layers.getItem('n1').forEach(shape => held.push(shape));
  assert.strictEqual(held.length, 1, 'the list was rewound, not appended to');
  assert.strictEqual(held[0].r, 6);
}
{
  // `startGeneratingForExtras` ALSO LEAVES RECYCLING, and it has to: the extras list is not the list the
  // recycling cursor was walking, so allocating from it while still in recycling mode reads off the end
  // of an empty list. Reached here by switching to extras mid-recycle, which nothing above did.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 5, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  layers.useItem('n1', true);
  layers.startGeneratingForExtras();
  layers.rect(1000, 1000, 1100, 1100, undefined, 0, 'rgb(0,0,0)', true, EXTRAS_LIST_ID, -1);
  assert.deepStrictEqual(walkOrder(layers), ['n1:circle', '_extras:rectangle']);
}
{
  // `resetExtras` SWITCHES LIST as well as clearing it, and the switch is what matters: called while an
  // item is current, without it every subsequent extras primitive would land in that ITEM's list and
  // stretch the chart's extents by the size of the selection chrome. Reaching that needs an item
  // current at the call, which no case above had.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.rect(0, 0, 10, 20, undefined, 0, 'rgb(0,0,0)', true, 'n1', -1);
  layers.resetExtras();
  layers.rect(1000, 1000, 1100, 1100, undefined, 0, 'rgb(0,0,0)', true, EXTRAS_LIST_ID, -1);
  const extras = [];
  layers.getItem(EXTRAS_LIST_ID).forEach(shape => extras.push(shape));
  assert.strictEqual(extras.length, 1, 'the chrome went to the extras list');
  assert.strictEqual(layers.itemExtents().x2, 10, 'so the item extents are untouched');
}
{
  // `useItem` RETURNS the shape list, which is what lets a caller hold it rather than looking it up
  // again. Returning undefined survived, since nothing above read the result.
  const layers = layersHarness();
  const list = layers.useItem('n1', false);
  assert.strictEqual(list, layers.getItem('n1'));
  assert.strictEqual(layers.useItem('n1', true), list, 'the same list on a recycle pass');
}
{
  // THE CHANGED-FLAG SET, exactly. Only `changed.bg` was read before, so a whole family of mutants
  // survived: seeding the running flag state empty (which reports every flag as changed on the first
  // layer), never writing back to it (which reports every layer as changed), returning `true`
  // unconditionally from `copyIfChanged`, and starting the flag loop at index 1 (which drops
  // `isContentLayer` from the diff entirely).
  //
  // THE OBJECT IS REUSED between notifications, so it must be snapshotted. Note the shape that follows
  // from that: cleared flags are set to `false` rather than deleted, so the second notification carries
  // every key -- most of them false.
  const layers = createPrimitiveLayers({
    back: { bg: true, isContentLayer: true },
    front: { isContentLayer: true },
    front2: { isContentLayer: true },
  }, LAYER_DEFAULTS);
  layers.createLayer('back');
  layers.createLayer('front');
  layers.createLayer('front2');
  for (const [layer, id] of [['back', 'n1'], ['front', 'n2'], ['front2', 'n3']]) {
    layers.setLayer(layer);
    layers.useItem(id, false);
    layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, id, -1);
  }
  const notifications = [];
  layers.forEach(() => {}, (data, changed) => notifications.push({ path: data.path, changed: { ...changed } }));
  // `front2` has flags identical to `front`, so NOTHING changed at it and it is not reported. That is
  // what pins `anyChanged` being reset after a notification -- leaving it latched reports every
  // subsequent content layer whether or not anything differs.
  assert.deepStrictEqual(notifications.map(entry => entry.path), ['back', 'front']);
  // `back` differs from the defaults in exactly two flags.
  assert.deepStrictEqual(notifications[0].changed, { isContentLayer: true, bg: true });
  // `front` differs from `back` in exactly one -- `bg` -- and the rest are the previous set cleared to
  // false. Setting them to `true` on clear, or not clearing at all, both survived the old assertion.
  assert.deepStrictEqual(notifications[1].changed, {
    isContentLayer: false, bg: true, alwaysUpdate: false, gh: false, overview: false,
    hideFromExport: false, useView: false, perItemAlpha: false,
  });
}
{
  // IN DESCENT MODE ANY TRUTHY RETURN ENDS THE WALK. The linked list assigns the returned value to its
  // cursor and then reads `_next` off it, so a callback returning `true` -- not a node -- terminates
  // silently rather than skipping a group. That is the sharp edge behind the note above about the skip
  // being unexpressible from the callback's argument, and it is also the only way the return value is
  // observable at all: ignoring it survived every earlier case, which returned `false`.
  const layers = layersHarness();
  layers.setLayer('back');
  layers.useItem('n1', false);
  layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n1', -1);
  layers.setLayer('front');
  layers.useItem('n2', false);
  layers.circle(0, 0, 1, 'rgb(0,0,0)', 1, 'rgb(0,0,0)', true, 'n2', -1);

  const seen = [];
  const paths = [];
  layers.forEach(primitive => seen.push(primitive.id), data => {
    paths.push(data.path);
    return true;
  }, false, true);
  assert.deepStrictEqual(paths, ['back'], 'the walk stopped at the first layer');
  assert.deepStrictEqual(seen, [], 'and drew nothing at all');
}
{
  // `registerExtraBuilders` is called with `(emit, allocate)`, IN THAT ORDER. A caller builds its own
  // primitive types from the pair, so swapping them breaks every custom primitive -- and survived,
  // because nothing above registered any. Pinned by arity, which distinguishes them unambiguously, and
  // then by using the pair to build and place a primitive.
  let captured;
  const layers = createPrimitiveLayers({ back: { isContentLayer: true } }, LAYER_DEFAULTS,
    (emit, allocate) => { captured = { emit, allocate }; });
  assert.strictEqual(captured.emit.length, 1, 'emit takes the finished primitive');
  assert.strictEqual(captured.allocate.length, 2, 'allocate takes (id, type)');
  layers.createLayer('back');
  layers.setLayer('back');
  layers.useItem('custom', false);
  captured.emit(captured.allocate('custom', 'custom-shape'));
  assert.deepStrictEqual(walkOrder(layers), ['custom:custom-shape']);
}

// ================================================================ itemLayerScope
/** A layer-builder double recording every path and layer selection, in order. */
const scopeHarness = (path, existing = []) => {
  const events = [];
  let currentPath = path;
  let currentLayer = 'DEFAULT';
  const known = new Set(existing.map(entry => entry.join('.')));
  return {
    events,
    layers: {
      getLayerPath: () => currentPath,
      getLayer: () => currentLayer,
      hasPath: candidate => known.has(candidate.join('.')),
      createItemLayersAt: candidate => {
        known.add(candidate.join('.'));
        events.push(['create', candidate.slice()]);
      },
      setLayerPath: candidate => {
        currentPath = candidate;
        events.push(['path', Array.isArray(candidate) ? candidate.slice() : candidate]);
      },
      setLayer: name => {
        currentLayer = name;
        events.push(['layer', name]);
      },
    },
  };
};

{
  // WITH NO LAYER NAME the whole redirection is skipped and `generate` simply runs -- the common case
  // for an ordinary node, and the reason this is cheap enough to wrap every item in.
  const harness = scopeHarness([LAYER.MAIN]);
  let ran = 0;
  withItemLayer(harness.layers, undefined, {}, () => { ran++; });
  assert.strictEqual(ran, 1);
  assert.deepStrictEqual(harness.events, [], 'nothing touched');
}
{
  // A REVEALED item drops the first path element, moving out of whatever container the generator was
  // in. And the path is RESTORED afterwards, which is the point of the wrapper: callers never have to
  // remember to put it back.
  const harness = scopeHarness(['combo1', LAYER.MAIN], [[LAYER.MAIN]]);
  withItemLayer(harness.layers, 'nodes', { isRevealed: true }, () => {});
  assert.deepStrictEqual(harness.events, [
    ['path', [LAYER.MAIN]],
    ['layer', 'nodes'],
    ['path', ['combo1', LAYER.MAIN]],
    ['layer', 'DEFAULT'],
  ]);
}
{
  // A revealed child of a REVEALED PARENT is already in the right place, so no path change is made --
  // only the layer is selected. Moving twice would hoist it out of the chart's layer stack entirely.
  const harness = scopeHarness(['combo1', LAYER.MAIN], [[LAYER.MAIN]]);
  withItemLayer(harness.layers, 'nodes', { isRevealed: true, isParentRevealed: true }, () => {});
  assert.deepStrictEqual(harness.events, [['layer', 'nodes'], ['path', ['combo1', LAYER.MAIN]], ['layer', 'DEFAULT']]);
}
{
  // A revealed item under a TRANSIENT parent additionally goes under TRANSIENT, prepended to the
  // already-shortened path.
  const harness = scopeHarness(['combo1', LAYER.MAIN], [[LAYER.TRANSIENT, LAYER.MAIN]]);
  withItemLayer(harness.layers, 'nodes', { isRevealed: true, isParentTransient: true }, () => {});
  assert.deepStrictEqual(harness.events[0], ['path', [LAYER.TRANSIENT, LAYER.MAIN]]);
}
{
  // A TRANSIENT item drops the first element too -- except inside a combo whose parent is already
  // transient, where the move has already happened. Both halves asserted together, since separately
  // either looks arbitrary.
  const moved = scopeHarness(['combo1', LAYER.MAIN], [[LAYER.MAIN]]);
  withItemLayer(moved.layers, 'nodes', { isTransient: true }, () => {});
  assert.deepStrictEqual(moved.events[0], ['path', [LAYER.MAIN]]);

  const notMoved = scopeHarness(['combo1', LAYER.MAIN], [[LAYER.MAIN]]);
  withItemLayer(notMoved.layers, 'nodes', { isTransient: true, isInCombo: true, isParentTransient: true }, () => {});
  assert.deepStrictEqual(notMoved.events, [['layer', 'nodes'], ['path', ['combo1', LAYER.MAIN]], ['layer', 'DEFAULT']]);
}
{
  // AN OPEN COMBO drops its own layer from the tail, then -- because what is now the tail is COMBOS,
  // meaning the combo sat in the collapsed-combo layer -- swaps that for MAIN, and finally appends a
  // BG or FG half. An open combo's contents are drawn as a segment, not as a single item.
  const background = scopeHarness([LAYER.COMBOS, 'combo1'], []);
  withItemLayer(background.layers, 'nodes', { isOpenCombo: true, isInBackground: true }, () => {});
  assert.deepStrictEqual(background.events[0], ['create', [LAYER.MAIN, LAYER.BG]]);
  assert.deepStrictEqual(background.events[1], ['path', [LAYER.MAIN, LAYER.BG]]);

  const foreground = scopeHarness([LAYER.COMBOS, 'combo1'], []);
  withItemLayer(foreground.layers, 'nodes', { isOpenCombo: true }, () => {});
  assert.deepStrictEqual(foreground.events[1], ['path', [LAYER.MAIN, LAYER.FG]]);
}
{
  // The COMBOS test applies to the element BEFORE the one just removed, so a combo that was NOT in the
  // collapsed-combo layer keeps its container.
  const harness = scopeHarness([LAYER.MAIN, 'combo1'], [[LAYER.MAIN, LAYER.FG]]);
  withItemLayer(harness.layers, 'nodes', { isOpenCombo: true }, () => {});
  assert.deepStrictEqual(harness.events[0], ['path', [LAYER.MAIN, LAYER.FG]], 'no create needed');
}
{
  // A path that does not exist yet is CREATED, so a newly opened combo needs no separate setup -- and
  // an existing one is not recreated, which would discard whatever is already in it.
  const fresh = scopeHarness(['combo1', LAYER.MAIN], []);
  withItemLayer(fresh.layers, 'nodes', { isTransient: true }, () => {});
  assert.deepStrictEqual(fresh.events[0], ['create', [LAYER.MAIN]]);

  const existing = scopeHarness(['combo1', LAYER.MAIN], [[LAYER.MAIN]]);
  withItemLayer(existing.layers, 'nodes', { isTransient: true }, () => {});
  assert.strictEqual(existing.events.some(event => event[0] === 'create'), false);
}
{
  // The ORIGINAL path array is not mutated -- `slice` throughout -- so the caller's own state survives
  // a redirection. A mutating version would corrupt the generator's path on the way out.
  const original = ['combo1', LAYER.MAIN];
  const harness = scopeHarness(original, [[LAYER.MAIN]]);
  withItemLayer(harness.layers, 'nodes', { isRevealed: true }, () => {});
  assert.deepStrictEqual(original, ['combo1', LAYER.MAIN]);
}
{
  // SUSPICIOUS, recorded not fixed: `withItemLayer` calls `layers.hasPath` and
  // `layers.createItemLayersAt`, but `createPrimitiveLayers` exposes neither -- it has
  // `hasLayerPathAt` and no layer-creating equivalent. So the object passed here is a WRAPPER around
  // the primitive-layer builder, not the builder itself. Pinned as the required surface, since a
  // caller handing the bare builder in would throw at the first redirected item.
  const layers = createPrimitiveLayers({ a: {} }, LAYER_DEFAULTS);
  assert.strictEqual(typeof layers.hasLayerPathAt, 'function');
  assert.strictEqual(layers.hasPath, undefined);
  assert.strictEqual(layers.createItemLayersAt, undefined);
  // The three names `withItemLayer` needs beyond those, which the builder does have.
  for (const name of ['getLayerPath', 'getLayer', 'setLayerPath', 'setLayer']) {
    assert.strictEqual(typeof layers[name], 'function', name);
  }
}

// ============================================================= shapeRendering
{
  // A NORMAL rounded rect -- every radius at or above half the stroke width -- is ONE CLOSED RUN.
  // Nothing broke, so the outline is a single loop and the dash pattern is fitted to its whole length.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, emit, 4, [10, 10, 10, 10]);
  assert.strictEqual(emit.commands.length, 1);
  assert.strictEqual(emit.commands[0].isClosed, true);
  assert.ok(emit.commands[0].dashing, 'and it is dashable');
  // Four arcs and four edges, plus the opening move.
  const types = emit.commands[0].segments.map(segment => segment.type);
  assert.strictEqual(types[0], 'M');
  assert.strictEqual(types.filter(type => type === 'A').length, 4);
  assert.strictEqual(types.filter(type => type === 'L').length, 4);
}
{
  // SQUARE CORNERS (radius 0) break the run at each corner but need NO separate piece: the adjoining
  // edges are extended past the corner by half the stroke width, which mitres it. Four corners, four
  // runs -- and the trailing run is spliced into the first, so the count stays four rather than five.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, emit, 4, [0, 0, 0, 0]);
  assert.strictEqual(emit.commands.length, 4);
  assert.strictEqual(emit.commands.every(run => run.isClosed === false), true);
  assert.strictEqual(emit.commands.every(run => !!run.dashing), true, 'all four are dashable');
  // The mitre: the run's opening move sits OUTSIDE the rect by half the stroke width.
  const first = emit.commands[0].segments[0];
  assert.strictEqual(first.type, 'M');
  const outside = first.x < 0 || first.x > 100 || first.y < 0 || first.y > 50;
  assert.strictEqual(outside, true, 'the run starts outside the rect, mitring the corner');
}
{
  // A TIGHT corner -- radius positive but under half the stroke width -- is emitted as its OWN SOLID
  // sub-path, distinguished by the ABSENCE of `dashing` rather than by a flag. A dash placed on an arc
  // shorter than the stroke is wide reads as a blob, which is the whole reason for the decomposition.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, emit, 8, [1, 1, 1, 1]);
  const solid = emit.commands.filter(run => run.dashing === undefined);
  const dashed = emit.commands.filter(run => run.dashing !== undefined);
  assert.strictEqual(solid.length, 4, 'one solid piece per tight corner');
  assert.strictEqual(dashed.length, 4, 'and four dashable stretches between them');
  // Each solid piece is an explicit move-line-arc-line, overshooting the corner on both sides.
  assert.deepStrictEqual(solid[0].segments.map(segment => segment.type), ['M', 'L', 'A', 'L']);
}
{
  // A run STARTING ON A GAP is offset by a whole dash, so the pattern reads continuously across the
  // solid corner piece rather than restarting with a dash butted against it.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 200, y2: 100 }, emit, 8, [1, 1, 1, 1]);
  const dashed = emit.commands.filter(run => run.dashing !== undefined);
  assert.strictEqual(dashed.every(run => run.dashing.dashOffset === run.dashing.dash), true);
}
{
  // MIXED radii: one tight corner and three normal ones break the outline into exactly one solid piece
  // and one dashable run -- the runs either side of the break are contiguous across the start point and
  // are rejoined, rather than being left as two that happen to abut.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, emit, 8, [1, 10, 10, 10]);
  assert.strictEqual(emit.commands.length, 2);
  assert.strictEqual(emit.commands.filter(run => run.dashing === undefined).length, 1);
}
{
  // A ZERO-SIZE rect does not throw, whatever the corner radii. This arises at extreme zoom-out for
  // every label backing in the chart at once.
  assert.doesNotThrow(() => buildRoundedRectPath({ x1: 5, y1: 5, x2: 5, y2: 5 }, collector(), 2, [0, 0, 0, 0]));
  assert.doesNotThrow(() => buildRoundedRectPath({ x1: 5, y1: 5, x2: 5, y2: 5 }, collector(), 2, [3, 3, 3, 3]));
  assert.doesNotThrow(() => buildRoundedRectPath({ x1: 0, y1: 0, x2: 10, y2: 10 }, collector(), 0, [0, 0, 0, 0]));
  // With no radii argument at all the default is four zeros, i.e. a square-cornered rect.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, emit, 4);
  assert.strictEqual(emit.commands.length, 4);
}
{
  // Border width for a circle: -1 means "no border", which is the sentinel the whole renderer uses.
  assert.strictEqual(resolveBorderWidth(20, 0, false), -1);
  assert.strictEqual(resolveBorderWidth(20, -5, false), -1);
  // Plenty of fill remaining: the width is passed through, floored at 1 so it cannot antialias away.
  assert.strictEqual(resolveBorderWidth(20, 4, false), 4);
  assert.strictEqual(resolveBorderWidth(20, 0.3, false), 1);
}
{
  // A border thick enough to leave less than 4px of fill is THINNED in proportion to the fill
  // remaining, so a heavily-bordered node shrinks gracefully under zoom instead of turning into a disc.
  // At radius 10 / width 8 there are 2px of fill left, so the width is halved.
  assert.strictEqual(resolveBorderWidth(10, 8, false), 4);
  // Past the point where the border would swallow the shape entirely it bottoms out at 0.2 rather than
  // going to zero or negative -- a hairline still reads as an edge.
  assert.strictEqual(resolveBorderWidth(10, 10, false), 0.2);
  assert.strictEqual(resolveBorderWidth(10, 20, false), 0.2);
}
{
  // A SHADOW skips the correction entirely -- it is drawn behind the shape, so there is no fill for the
  // border to swallow -- but still floors at 1 and still honours the -1 sentinel.
  assert.strictEqual(resolveBorderWidth(10, 20, true), 20);
  assert.strictEqual(resolveBorderWidth(10, 0.1, true), 1);
  assert.strictEqual(resolveBorderWidth(10, -1, true), -1);
  assert.strictEqual(resolveBorderWidth(10, 0, true), 1, 'zero is a border on the shadow path');
}
{
  // Nothing to draw returns NULL rather than an object with two undefined halves, so the callers'
  // `if (!style) return` is a single test.
  assert.strictEqual(resolveFillAndStroke({ isFilled: false, borderColour: undefined }, 0, false, 1, 1), null);
  assert.strictEqual(resolveFillAndStroke({ isFilled: true, fillColour: undefined }, 0, false, 1, 1), null);
  // A border colour with a zero width is not a border either.
  assert.strictEqual(resolveFillAndStroke({ isFilled: false, borderColour: 'rgb(0,0,0)' }, 0, false, 1, 1), null);
}
{
  // The normal path splits each colour into an opaque colour plus an opacity, and the stroke carries its
  // resolved width. The backend needs them separate because `fade` is cached per colour+opacity pair.
  const style = resolveFillAndStroke(
    { isFilled: true, fillColour: 'rgb(255,0,0)', borderColour: 'rgba(0,0,255,0.5)', itemPrimitives: itemOf() },
    3, false, 1, 1,
  );
  assert.deepStrictEqual(style.fill, { colour: 'rgb(255,0,0)', opacity: 1 });
  assert.deepStrictEqual(style.stroke, { colour: 'rgb(0,0,255)', opacity: 0.5, width: 3 });
}
{
  // LAYER OPACITY multiplies through, and only for the layers the item actually belongs to: a
  // background item is dimmed by the background opacity, a glyph by the glyph opacity, one in both by
  // the product.
  const of = (over, bg, gh) => resolveFillAndStroke(
    { isFilled: true, fillColour: 'rgb(255,0,0)', itemPrimitives: itemOf(over) }, 0, false, bg, gh,
  ).fill.opacity;
  assert.strictEqual(of({}, 0.5, 0.25), 1, 'neither layer: untouched');
  assert.strictEqual(of({ bg: true }, 0.5, 0.25), 0.5);
  assert.strictEqual(of({ gh: true }, 0.5, 0.25), 0.25);
  assert.strictEqual(of({ bg: true, gh: true }, 0.5, 0.25), 0.125);
}
{
  // `opacityScale` of EXACTLY 0 means nothing is drawn at all -- that is how the tiny-shape fade
  // terminates, rather than emitting a fully transparent command the backend would still pay for.
  const shape = { isFilled: true, fillColour: 'rgb(255,0,0)', itemPrimitives: itemOf() };
  assert.strictEqual(resolveFillAndStroke(shape, 0, false, 1, 1, 0), null);
  assert.strictEqual(resolveFillAndStroke(shape, 0, false, 1, 1, 0.5).fill.opacity, 0.5);
}
{
  // On the SHADOW path both halves take the shadow colour, and no shadow colour means no shadow --
  // checked before anything else, since a shadow in the item's own colour would be visible.
  const shape = { isFilled: true, fillColour: 'rgb(255,0,0)', borderColour: 'rgb(0,0,0)', shadowColour: 'rgb(1,2,3)' };
  const style = resolveFillAndStroke(shape, 2, true, 1, 1);
  assert.strictEqual(style.fill.colour, 'rgb(1,2,3)');
  assert.strictEqual(style.stroke.colour, 'rgb(1,2,3)');
  assert.strictEqual(style.stroke.width, 2);
  assert.strictEqual(resolveFillAndStroke({ ...shape, shadowColour: undefined }, 2, true, 1, 1), null);
}

{
  // MUTATION EVIDENCE. Every geometric assertion above was structural -- segment *counts* and types --
  // so a dozen mutants that moved the geometry survived: swapping the corner start/end directions,
  // flipping any single component of `CORNER_DIRECTIONS`, building a corner at the wrong `x`, reading
  // `radii[2]` for the top-right corner, and setting the normal-corner `leg` to `radius / 2` all
  // produced four arcs and four edges in one closed run, exactly as asserted. So the whole outline is
  // pinned coordinate by coordinate here, with FOUR DISTINCT RADII -- equal radii let the
  // wrong-index mutants through, since `radii[1] === radii[2]`.
  //
  // The traversal is top-left, top-right, bottom-right, bottom-left; at each corner the path arrives
  // along one edge and leaves along the next, and `initialTangentTo` is the corner point itself, which
  // is what lets the backend derive the arc without being given a sweep.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, emit, 4, [10, 8, 6, 4]);
  assert.strictEqual(emit.commands.length, 1);
  assert.deepStrictEqual(emit.commands[0].segments, [
    { type: 'M', x: 0, y: 10 },
    { type: 'A', x: 10, y: 0, radius: 10, initialTangentTo: { x: 0, y: 0 } },
    { type: 'L', x: 92, y: 0 },
    { type: 'A', x: 100, y: 8, radius: 8, initialTangentTo: { x: 100, y: 0 } },
    { type: 'L', x: 100, y: 44 },
    { type: 'A', x: 94, y: 50, radius: 6, initialTangentTo: { x: 100, y: 50 } },
    { type: 'L', x: 4, y: 50 },
    { type: 'A', x: 0, y: 46, radius: 4, initialTangentTo: { x: 0, y: 50 } },
    { type: 'L', x: 0, y: 10 },
  ]);
  // The solved pattern is the only observable of the accumulated `length`, so it is pinned exactly.
  // Mutants that mis-accumulate -- dropping the edge distance, negating the y term inside `distance`,
  // taking the arc contribution as `radius * PI` rather than half it, leaving the cursor on the
  // corner's start instead of its end, or SUBTRACTING the trailing run's length when rejoining -- all
  // survived a bare `assert.ok(dashing)`.
  assert.strictEqual(emit.commands[0].dashing.dash, 8);
  assert.ok(Math.abs(emit.commands[0].dashing.gap - 3.9992623812607135) < 1e-12);
  assert.strictEqual(emit.commands[0].dashing.dashOffset, 0);
}
{
  // A radius EXACTLY equal to half the stroke width is NORMAL, not tight: the test is `radius <
  // tightThreshold` in both `buildCorner` and `addCorner`, and relaxing either to `<=` turned this
  // one closed run into four solid pieces plus four dashed stretches. Neither boundary was pinned.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, emit, 8, [4, 4, 4, 4]);
  assert.strictEqual(emit.commands.length, 1, 'radius == strokeWidth / 2 is dashable');
  assert.strictEqual(emit.commands[0].isClosed, true);
  // The two `<` tests are in DIFFERENT functions and must agree. Relaxing only `buildCorner`'s leaves
  // `addCorner` on the normal path, so the corner's move-line-arc-line gets APPENDED to the run instead
  // of becoming its own piece -- still one closed run, still four arcs, but twelve extra segments. So
  // the boundary case is pinned segment by segment too, not just by run count.
  assert.deepStrictEqual(emit.commands[0].segments, [
    { type: 'M', x: 0, y: 4 },
    { type: 'A', x: 4, y: 0, radius: 4, initialTangentTo: { x: 0, y: 0 } },
    { type: 'L', x: 96, y: 0 },
    { type: 'A', x: 100, y: 4, radius: 4, initialTangentTo: { x: 100, y: 0 } },
    { type: 'L', x: 100, y: 46 },
    { type: 'A', x: 96, y: 50, radius: 4, initialTangentTo: { x: 100, y: 50 } },
    { type: 'L', x: 4, y: 50 },
    { type: 'A', x: 0, y: 46, radius: 4, initialTangentTo: { x: 0, y: 50 } },
    { type: 'L', x: 0, y: 4 },
  ]);
  // And the threshold really is HALF the stroke width, not a quarter: at radius 3 with the same stroke
  // the corners are tight and the outline breaks into eight pieces. `strokeWidth / 4` left the
  // count-only assertions above untouched, because every radius tested was well clear of both.
  const tight = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, tight, 8, [3, 3, 3, 3]);
  assert.strictEqual(tight.commands.length, 8);
}
{
  // THE SQUARE-CORNER RUNS, coordinate by coordinate. Each is a single edge extended half a stroke
  // width PAST the corner at both ends -- that is the mitre -- and the run that wraps the start point
  // carries the trailing segments SPLICED OVER its opening move, so it has two segments, not three.
  // `splice(0, 0, ...)` instead of `splice(0, 1, ...)` leaves the stray `M` behind and survived every
  // count-based assertion.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, emit, 4, [0, 0, 0, 0]);
  assert.deepStrictEqual(emit.commands.map(run => run.segments), [
    [{ type: 'M', x: 0, y: 52 }, { type: 'L', x: 0, y: -2 }],
    [{ type: 'M', x: -2, y: 0 }, { type: 'L', x: 102, y: 0 }],
    [{ type: 'M', x: 100, y: -2 }, { type: 'L', x: 100, y: 52 }],
    [{ type: 'M', x: 102, y: 50 }, { type: 'L', x: -2, y: 50 }],
  ]);
  // A square corner sets NEITHER end flag, so no run is offset and the two short runs and two long
  // runs solve to different gaps. `endOnGap = radius >= 0` -- true for a square corner -- changed the
  // end-dash count and so every gap here, and survived unasserted.
  assert.deepStrictEqual(emit.commands.map(run => run.dashing.gap), [3.5, 4, 3.5, 4]);
  assert.deepStrictEqual(emit.commands.map(run => run.dashing.dashOffset), [0, 0, 0, 0]);
  assert.deepStrictEqual(emit.commands.map(run => run.dashing.dash), [8, 8, 8, 8]);
}
{
  // THE TIGHT-CORNER DECOMPOSITION, coordinate by coordinate. The solid piece overshoots the corner by
  // `3 * strokeWidth / 2` on BOTH adjoining edges -- 12 at stroke 8 -- so it certainly covers the
  // stroke either side; dropping that to `strokeWidth / 2` still produced a move-line-arc-line and
  // survived. The line lands on `radius` from the corner along the ARRIVAL direction, so `inX * radius`
  // negated survived too.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 100, y2: 50 }, emit, 8, [1, 1, 1, 1]);
  assert.strictEqual(emit.commands.length, 8);
  assert.deepStrictEqual(emit.commands[1].segments, [
    { type: 'M', x: 0, y: 12 },
    { type: 'L', x: 0, y: 1 },
    { type: 'A', x: 1, y: 0, radius: 1, initialTangentTo: { x: 0, y: 0 } },
    { type: 'L', x: 12, y: 0 },
  ]);
  assert.strictEqual(emit.commands[1].dashing, undefined, 'and it is the solid piece');
  // The top-left corner arrives straight UP, so its `inX` is zero and `inX * radius` negated there is
  // invisible. The TOP-RIGHT corner arrives leftward along the top edge, where `inX` is -1, so its line
  // lands at 99 rather than 101. A second corner with a non-zero arrival x is what catches the sign.
  assert.deepStrictEqual(emit.commands[3].segments, [
    { type: 'M', x: 88, y: 0 },
    { type: 'L', x: 99, y: 0 },
    { type: 'A', x: 100, y: 1, radius: 1, initialTangentTo: { x: 100, y: 0 } },
    { type: 'L', x: 100, y: 12 },
  ]);
  // Runs adjoin a solid corner piece at BOTH ends here, so each is offset by a whole dash and each
  // asks `solveDashPattern` to skip both end dashes. `run.isClosed && run.endOnGap` instead of `||`
  // changes that count on the closed case; the four gaps here pin the open case exactly.
  const dashed = emit.commands.filter(run => run.dashing);
  assert.deepStrictEqual(dashed.map(run => run.dashing.gap), [5, 7, 5, 7]);
  assert.deepStrictEqual(dashed.map(run => run.dashing.dashOffset), [16, 16, 16, 16]);
}
{
  // WHEN NO PATTERN FITS the run falls back to ONE DASH THE LENGTH OF THE RUN and a zero gap, which
  // draws it solid. A 10x10 rect at stroke 10 makes every run exactly two dashes long, so
  // `solveDashPattern` rounds to zero repeats and declines. `dash = 0` as the fallback would emit an
  // invisible stroke instead, and survived -- the fallback was never reached by any earlier case.
  const emit = collector();
  buildRoundedRectPath({ x1: 0, y1: 0, x2: 10, y2: 10 }, emit, 10, [0, 0, 0, 0]);
  assert.strictEqual(emit.commands.length, 4);
  assert.deepStrictEqual(emit.commands.map(run => run.dashing), [
    { dash: 20, gap: 0, dashOffset: 0 },
    { dash: 20, gap: 0, dashOffset: 0 },
    { dash: 20, gap: 0, dashOffset: 0 },
    { dash: 20, gap: 0, dashOffset: 0 },
  ]);
}
{
  // The fade threshold is `fillRemaining < 4`, STRICTLY -- and the boundary is only observable when the
  // requested width is under 1, since at 4px of fill remaining the fade is a no-op multiply by 1 and
  // the two branches agree on anything the `Math.max(1, ...)` floor would not raise. Radius 4.5 at
  // width 0.5 leaves exactly 4px: the pass-through floors it to 1, the fade would leave it at 0.5.
  assert.strictEqual(resolveBorderWidth(4.5, 0.5, false), 1);
  // Just inside the margin it is the fade that applies, floor and all.
  assert.strictEqual(resolveBorderWidth(4.4, 0.5, false), 0.5 * ((4.4 - 0.5) / 4));
}

/** A circle primitive, as the factory would have built it. */
const circleShape = (over = {}) => ({
  type: PrimitiveType.circle, x: 0, y: 0, r: 20, anchorIndex: -1,
  borderWidth: 2, borderColour: 'rgb(0,0,0)', borderStyle: 'solid',
  isFilled: true, fillColour: 'rgb(255,0,0)', itemPrimitives: itemOf(), ...over,
});

{
  // The circle renderer's output command: centre and radius in VIEW space, plus resolved fill and
  // stroke. The type is carried through from the primitive rather than restated, so one renderer can
  // serve several primitive types.
  const emit = collector();
  renderCircle(circleShape(), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 1);
  const [command] = emit.commands;
  assert.deepStrictEqual([command.x, command.y, command.r], [0, 0, 20]);
  assert.strictEqual(command.type, PrimitiveType.circle);
  assert.deepStrictEqual(command.fill, { colour: 'rgb(255,0,0)', opacity: 1 });
  assert.strictEqual(command.stroke.width, 2);
  assert.strictEqual(command.dashing, undefined, 'a solid border needs no pattern');
}
{
  // A PATTERNED border gets a dash pattern fitted to the CIRCUMFERENCE, and a circle closes on itself
  // so it needs no dash at the seam. Fitting to the radius or the diameter would leave a visible join.
  const emit = collector();
  renderCircle(circleShape({ borderStyle: 'dashed' }), view, false, 1, 1, emit, {});
  const { dashing } = emit.commands[0];
  assert.ok(dashing, 'a pattern was solved');
  // The solved pattern tiles the circumference exactly, which is the property `solveDashPattern` exists
  // to guarantee: (repeats + 1) dashes and `repeats` gaps span the whole length.
  // A closed circle skips the end dash, so the pattern is a whole number of dash+gap repeats.
  const circumference = 2 * Math.PI * 20;
  const repeats = Math.round(circumference / (dashing.dash + dashing.gap));
  assert.ok(Math.abs(repeats * (dashing.dash + dashing.gap) - circumference) < 1e-9);
}
{
  // 'flow' is NOT a dash pattern here -- it is excluded alongside 'solid', because a flowing border is
  // animated by the arc renderer rather than solved once.
  const emit = collector();
  renderCircle(circleShape({ borderStyle: 'flow' }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].dashing, undefined);
}
{
  // ZERO RADIUS does not throw. With adaptive styling off it is still emitted, so the backend decides
  // -- which is what keeps the culling policy in one place.
  const emit = collector();
  assert.doesNotThrow(() => renderCircle(circleShape({ r: 0 }), view, false, 1, 1, emit, {}));
  assert.strictEqual(emit.commands[0].r, 0);
}
{
  // With ADAPTIVE STYLING on, a circle at or below 2.5px is faded, and by 1.5px the fade reaches zero
  // and `resolveFillAndStroke` declines it entirely. Below a pixel a circle covers less than a pixel and
  // drawing it solid makes dense graphs look like noise.
  const options = { zoom: { adaptiveStyling: true } };
  const faded = collector();
  renderCircle(circleShape({ r: 2 }), view, false, 1, 1, faded, options);
  assert.strictEqual(faded.commands.length, 1);
  assert.strictEqual(faded.commands[0].fill.opacity, 0.25, '(2 - 1.5) / 2');

  const gone = collector();
  renderCircle(circleShape({ r: 1.5 }), view, false, 1, 1, gone, options);
  assert.strictEqual(gone.commands.length, 0, 'declined entirely');

  // `skipAdaptive` bypasses the fade -- used by the export path, which must not thin what it draws.
  const kept = collector();
  renderCircle(circleShape({ r: 1.5 }), view, false, 1, 1, kept, options, 1, 0, true);
  assert.strictEqual(kept.commands.length, 1);
  assert.strictEqual(kept.commands[0].fill.opacity, 1);
}
{
  // `noMinBorderWidth` bypasses the border THINNING, flooring at 1 instead -- set for handles and other
  // fixed-size chrome, which must keep their outline at any zoom.
  const thinned = collector();
  renderCircle(circleShape({ r: 5, borderWidth: 4 }), view, false, 1, 1, thinned, {});
  assert.strictEqual(thinned.commands[0].stroke.width, 1, 'thinned: only 1px of fill left');
  const chrome = collector();
  renderCircle(circleShape({ r: 5, borderWidth: 4, noMinBorderWidth: true }), view, false, 1, 1, chrome, {});
  assert.strictEqual(chrome.commands[0].stroke.width, 4, 'kept at full width');
}
{
  // CULLING is opt-in through `_rendering.canvasSkipItemsOutOfView`, and it is a *view* test: the
  // unbounded viewport reports Infinity for its size, so nothing is ever culled from an export.
  const emit = collector();
  renderCircle(circleShape({ x: -1e6 }), view, false, 1, 1, emit, { _rendering: { canvasSkipItemsOutOfView: true } });
  assert.strictEqual(emit.commands.length, 0, 'far off to the left, so culled');
  const onScreen = collector();
  renderCircle(circleShape(), view, false, 1, 1, onScreen, { _rendering: { canvasSkipItemsOutOfView: true } });
  assert.strictEqual(onScreen.commands.length, 1);
}

/**
 * MUTATION EVIDENCE. The unbounded viewport is the identity on every axis and reports Infinity for its
 * size, which makes it blind to a whole class of defect: `x` and `y` are interchangeable, `sw` and `w`
 * are interchangeable, and no culling comparison can ever fire. Mutants that swapped the anchor's x and
 * y, read `circleScratch[0]` for the centre's y, swapped the two emitted coordinates, or swapped the
 * shadow and normal border scalers all survived against it.
 *
 * This viewport distinguishes all four axes: a different translation on x and y, a different multiplier
 * for `sw` and `w`, and a FINITE 200x100 extent so the two right/bottom culling comparisons are live.
 */
const skewView = {
  getZoomScale: () => 1,
  width: () => 200,
  height: () => 100,
  scale: value => value,
  sw: value => value * 3,
  w: value => value * 2,
  x: value => value + 5,
  y: value => value + 7,
  worldToViewDistance: value => value,
  viewToWorldDistance: value => value,
};

{
  // x and y are mapped through DIFFERENT viewport functions and land in the matching field of the
  // command. With x=1, y=2 the four possible confusions -- anchor swap, scratch index, emit swap -- all
  // give different answers, and only one is right.
  const emit = collector();
  renderCircle(circleShape({ x: 1, y: 2, r: 20 }), skewView, false, 1, 1, emit, {});
  assert.deepStrictEqual([emit.commands[0].x, emit.commands[0].y], [6, 9]);
  // `w` scales a normal border, `sw` a shadow's. They are distinct functions and the choice is not
  // symmetric, so swapping them is a real defect the identity viewport cannot see.
  assert.strictEqual(emit.commands[0].stroke.width, 4, 'w: 2 * 2');
  const shadow = collector();
  renderCircle(circleShape({ x: 1, y: 2, r: 20, shadowColour: 'rgb(1,2,3)' }), skewView, true, 1, 1, shadow, {});
  assert.strictEqual(shadow.commands[0].stroke.width, 6, 'sw: 2 * 3');
}
{
  // CULLING is a four-sided test against the viewport's own extent, and each side compares the NEAR
  // edge of the circle: `centre + radius < 0` on the left and top, `centre - radius > extent` on the
  // right and bottom. Both far-side mutants -- `centreX + radius > width()` and reading `width()` where
  // the bottom test needs `height()` -- survived, because the unbounded viewport never reaches either.
  const cull = { _rendering: { canvasSkipItemsOutOfView: true } };
  // Straddling the right edge: 195 - 10 is inside 200, so it is KEPT. The `+ radius` form culls it.
  const straddling = collector();
  renderCircle(circleShape({ x: 190, y: 2, r: 10 }), skewView, false, 1, 1, straddling, cull);
  assert.strictEqual(straddling.commands.length, 1, 'still partly on screen');
  // Clear of the right edge: culled.
  const beyond = collector();
  renderCircle(circleShape({ x: 250, y: 2, r: 10 }), skewView, false, 1, 1, beyond, cull);
  assert.strictEqual(beyond.commands.length, 0);
  // Below the BOTTOM, which is `height()` at 100 and not `width()` at 200: y=143 puts the centre at
  // 150, so 140 clears 100 but not 200.
  const below = collector();
  renderCircle(circleShape({ x: 0, y: 143, r: 10 }), skewView, false, 1, 1, below, cull);
  assert.strictEqual(below.commands.length, 0, 'culled against the height, not the width');
  // And culling is OPT-IN: the same off-screen circle is emitted when the flag is absent, which is what
  // keeps the policy in one place rather than baked into the renderer.
  const uncalled = collector();
  renderCircle(circleShape({ x: 250, y: 2, r: 10 }), skewView, false, 1, 1, uncalled, {});
  assert.strictEqual(uncalled.commands.length, 1);
}
{
  // The small-circle fade boundary is INCLUSIVE at 2.5 and the constant is 2.5, not larger: at exactly
  // 2.5 the fade applies, at 3 it does not. Neither boundary was pinned, so both `radius <
  // TINY_CIRCLE_RADIUS` and a raised constant survived.
  const options = { zoom: { adaptiveStyling: true } };
  const atBoundary = collector();
  renderCircle(circleShape({ r: 2.5 }), view, false, 1, 1, atBoundary, options);
  assert.strictEqual(atBoundary.commands[0].fill.opacity, 0.5, '(2.5 - 1.5) / 2, so the bound is <=');
  const above = collector();
  renderCircle(circleShape({ r: 3 }), view, false, 1, 1, above, options);
  assert.strictEqual(above.commands[0].fill.opacity, 1, 'above 2.5 nothing is faded');
}
{
  // `noMinBorderWidth` floors at 1, not 0. A zero floor would leave a sub-pixel width, and since
  // `resolveFillAndStroke` tests `borderWidth > 0` a floor of 0 at a zero requested width drops the
  // stroke entirely -- which is exactly what the mutant did, unnoticed.
  const emit = collector();
  renderCircle(circleShape({ r: 40, borderWidth: 0.5, noMinBorderWidth: true }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].stroke.width, 1);
}
{
  // A SHADOW never gets a dash pattern, whatever its border style -- the shadow pass is a solid
  // silhouette, and dashing it would let the shape show through its own shadow. The gate is
  // `!isShadow &&`, and dropping it survived because no shadow was ever rendered with a patterned
  // border.
  const emit = collector();
  renderCircle(circleShape({ borderStyle: 'dashed', shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 1);
  assert.strictEqual(emit.commands[0].dashing, undefined);
}
{
  // The dash pattern is fitted to the FULL CIRCUMFERENCE. The earlier assertion checked only that the
  // solved pattern tiles the circumference exactly, which is a scale-free property: halving `TWO_PI` to
  // a bare `Math.PI` solved against half the length and still tiled. So the solved pair is pinned
  // outright.
  const emit = collector();
  renderCircle(circleShape({ borderStyle: 'dashed' }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].dashing.dash, 4, '2 * the stroke width');
  assert.ok(Math.abs(emit.commands[0].dashing.gap - 1.983986006837701) < 1e-12);
}
{
  // The emitted `type` is CARRIED THROUGH from the primitive rather than restated as 'circle', which is
  // what lets one renderer serve several primitive types. Hardcoding it survived, because every circle
  // tested was of type circle.
  const emit = collector();
  renderCircle(circleShape({ type: PrimitiveType.arc }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].type, PrimitiveType.arc);
}

// ============================================================== rectRendering
/** A rect primitive, as the factory would have built it. */
const rectShape = (over = {}) => ({
  type: PrimitiveType.rectangle, x1: -10, y1: -5, x2: 10, y2: 5, anchorIndex: -1,
  borderWidth: 2, borderColour: 'rgb(0,0,0)', borderStyle: 'solid',
  isFilled: true, fillColour: 'rgb(255,0,0)', cornerRadii: [0, 0, 0, 0],
  itemPrimitives: itemOf(), ...over,
});

/**
 * A viewport whose every transform is DIFFERENT from every other.
 *
 * `createUnboundedViewport(1)` -- the `view` used everywhere above -- returns the identity for `x`, `y`,
 * `w`, `sw`, `scale` and `worldToViewDistance` alike, and `Infinity` for the canvas size. Under it a
 * renderer that reads a y through `viewport.x`, or a shadow width through `viewport.w`, or a distance
 * through `viewport.x` (picking up its translation), is indistinguishable from a correct one, and no
 * culling test can ever fire. Every multiplier and offset here is distinct and none is 1 or 0:
 *
 *   x   2v + 30      y   5v + 5      w   3v      sw   9v
 *   scale  v / 2     width 400 -> right edge 200      height 300 -> bottom edge 150
 *
 * `worldToViewDistance` differs between the two variants on purpose: `rectView` scales by 11, which is
 * what catches a distance read through the wrong transform or not scaled at all; `rectCullView` leaves it
 * alone, which is what makes the culling boundaries land on exact integers below.
 */
const rectViewport = (worldToViewDistance) => ({
  getZoomScale: () => 4,
  width: () => 400,
  height: () => 300,
  scale: v => v / 2,
  x: v => 2 * v + 30,
  y: v => 5 * v + 5,
  w: v => 3 * v,
  sw: v => 9 * v,
  worldToViewDistance,
  viewToWorldDistance: v => v,
});
const rectView = rectViewport(v => 11 * v);
const rectCullView = rectViewport(v => v);
/** Turns culling on. Off by default, which is why every fixture above escaped it. */
const cullingOn = { _rendering: { canvasSkipItemsOutOfView: true } };

/**
 * An `itemPrimitives` double carrying ONE anchor at slot 0: position `(x, y)` and rotation `angle`.
 *
 * Every rect fixture in this suite used `anchorIndex: -1`, so the whole rotated half of `rectBounds` --
 * a different coordinate REPRESENTATION, not just different numbers -- was never entered.
 */
const anchoredItem = (x, y, angle) => ({
  ...itemOf({ positionIndex: [0, -1, -1] }),
  anchorBuffer: { getData: () => [x, y, angle] },
});

{
  // UNROTATED bounds are ordinary view coordinates and `rotation` is undefined -- the representation the
  // backend can pass straight to `fillRect`.
  const bounds = rectBounds(rectShape(), view, 0, {});
  assert.deepStrictEqual([bounds.x1, bounds.y1, bounds.x2, bounds.y2], [-10, -5, 10, 5]);
  assert.strictEqual(bounds.rotation, undefined);
  // The inset shrinks all four sides, which is how a stroke is kept inside the declared extent.
  const inset = rectBounds(rectShape(), view, 2, {});
  assert.deepStrictEqual([inset.x1, inset.y1, inset.x2, inset.y2], [-8, -3, 8, 3]);
}
{
  // The same unrotated path under the skewed viewport, which pins WHICH transform each coordinate goes
  // through. x is `2v + 30` and y is `5v + 5`, so no coordinate can be read through the other's
  // transform and still match: x1 = 2(-10 + 1) + 30 = 12, y1 = 5(-5 + 1) + 5 = -15, and so on.
  const bounds = rectBounds(rectShape(), rectView, 1, {});
  assert.deepStrictEqual([bounds.x1, bounds.y1, bounds.x2, bounds.y2], [12, -15, 48, 25]);
}
{
  // THE ROTATED REPRESENTATION. With an anchor carrying a non-zero angle, `x1..y2` become distances in
  // LOCAL space -- so they go through `worldToViewDistance`, not `x`/`y` -- and the anchor's view
  // position and angle come back in `rotation`. Culling has to add the origin back, which is the whole
  // reason for the split.
  const shape = rectShape({ x1: -10, y1: 0, x2: 20, y2: 4, anchorIndex: 0, itemPrimitives: anchoredItem(10, 6, 0.5) });
  const bounds = rectBounds(shape, rectView, 1, {});
  // 11 * (-10 + 1), 11 * (0 + 1), 11 * (20 - 1), 11 * (4 - 1). All four values differ, and none is the
  // negation of another, so no pair of them can be swapped unnoticed.
  assert.deepStrictEqual([bounds.x1, bounds.y1, bounds.x2, bounds.y2], [-99, 11, 209, 33]);
  // The origin goes through `x` and `y` -- it is a position, not a distance: 2*10 + 30, 5*6 + 5.
  assert.deepStrictEqual(bounds.rotation, { origin: { x: 50, y: 35 }, angle: 0.5 });
}
{
  // An anchor with a ZERO angle takes the UNROTATED path, even though `anchorIndex` is set: the branch
  // is on the angle, not on the presence of an anchor. `transformSegmentByAnchor` then translates the
  // corners by the anchor position, so x1 = 2(-10 + 10) + 30 = 30.
  const shape = rectShape({ x1: -10, y1: 0, x2: 20, y2: 4, anchorIndex: 0, itemPrimitives: anchoredItem(10, 6, 0) });
  const bounds = rectBounds(shape, rectView, 0, {});
  assert.strictEqual(bounds.rotation, undefined, 'no angle, no rotated representation');
  assert.deepStrictEqual([bounds.x1, bounds.y1, bounds.x2, bounds.y2], [30, 35, 90, 55]);
}
{
  // CULLING, UNROTATED. Every fixture above ran with culling off (`options._rendering` absent), so the
  // whole off-screen test was dead. Under `rectCullView` the right edge is at 200 and the bottom at 150, and
  // they DIFFER -- with a square viewport a vertical test reading `width()` would pass.
  const at = (x1, y1, x2, y2) => rectShape({ x1, y1, x2, y2, borderWidth: 0 });
  // On screen: view x 10..50, y 5..15.
  assert.ok(rectBounds(at(-10, 0, 10, 2), rectCullView, 0, cullingOn), 'visible');
  // Off the right: x1 = 2*100 + 30 = 230 > 200.
  assert.strictEqual(rectBounds(at(100, 0, 120, 2), rectCullView, 0, cullingOn), undefined);
  // EXACTLY on the right edge: x1 = 200. The test is strict `>`, so this is still drawn -- a rect whose
  // left edge touches the last column has one visible pixel.
  assert.ok(rectBounds(at(85, 0, 100, 2), rectCullView, 0, cullingOn), 'x1 == right is not off screen');
  // Off the left: x2 = 2*(-20) + 30 = -10 < 0.
  assert.strictEqual(rectBounds(at(-30, 0, -20, 2), rectCullView, 0, cullingOn), undefined);
  // EXACTLY on the left edge: x2 = 0, strict `<`, still drawn.
  assert.ok(rectBounds(at(-30, 0, -15, 2), rectCullView, 0, cullingOn), 'x2 == 0 is not off screen');
  // Off the bottom: y1 = 5*35 + 5 = 180 > 150. Chosen BELOW the right edge of 200, so a vertical test
  // that reads `width()` instead of `height()` fails to cull and is caught.
  assert.strictEqual(rectBounds(at(-10, 35, 10, 40), rectCullView, 0, cullingOn), undefined);
  // EXACTLY on the bottom edge: y1 = 150.
  assert.ok(rectBounds(at(-10, 29, 10, 40), rectCullView, 0, cullingOn), 'y1 == bottom is not off screen');
  // Off the top: y2 = 5*(-10) + 5 = -45 < 0. This is the term a `y2 < 0` clause is easiest to drop.
  assert.strictEqual(rectBounds(at(-10, -20, 10, -10), rectCullView, 0, cullingOn), undefined);
  // EXACTLY on the top edge: y2 = 0.
  assert.ok(rectBounds(at(-10, -20, 10, -1), rectCullView, 0, cullingOn), 'y2 == 0 is not off screen');
  // With culling OFF the same off-screen rect is returned. Both directions matter: a renderer that culls
  // unconditionally drops shapes from every export path, which uses an unbounded viewport.
  assert.ok(rectBounds(at(100, 0, 120, 2), rectCullView, 0, {}), 'culling is opt-in');
  // And the FLAG is read, not merely the presence of `_rendering`. `renderLine` and `renderArc` each
  // assert this; `rectBounds` did not, so replacing the conjunction with `_rendering !== undefined`
  // survived here while being caught in the two renderers that consume it.
  assert.ok(rectBounds(at(100, 0, 120, 2), rectCullView, 0, { _rendering: { canvasSkipItemsOutOfView: false } }),
    'the flag is read, not the container');
}
{
  // CULLING, ROTATED. The local offsets are relative to the anchor, so the origin has to be ADDED BACK
  // before testing -- the bug this branch invites is testing the local offsets alone. The anchor sits at
  // view (50, 35), and each case below is chosen so the local coordinate ON ITS OWN would give the
  // opposite verdict, which is what makes the `+ origin` load-bearing.
  const rotated = (x1, y1, x2, y2) => rectShape({
    x1, y1, x2, y2, borderWidth: 0, anchorIndex: 0, itemPrimitives: anchoredItem(10, 6, 0.5),
  });
  assert.ok(rectBounds(rotated(-10, 0, 20, 4), rectCullView, 0, cullingOn), 'visible');
  // 200 + 50 > 200 culls, but 200 alone is NOT > 200.
  assert.strictEqual(rectBounds(rotated(200, 0, 220, 4), rectCullView, 0, cullingOn), undefined);
  // 150 + 50 == 200 exactly: strict `>`, so still drawn.
  assert.ok(rectBounds(rotated(150, 0, 220, 4), rectCullView, 0, cullingOn), 'x1 + origin == right is drawn');
  // -60 + 50 < 0 culls; -60 alone would too, but -50 + 50 == 0 does not, which pins the boundary.
  assert.strictEqual(rectBounds(rotated(-100, 0, -60, 4), rectCullView, 0, cullingOn), undefined);
  assert.ok(rectBounds(rotated(-100, 0, -50, 4), rectCullView, 0, cullingOn), 'x2 + origin == 0 is drawn');
  // 130 + 35 = 165 > 150 culls, and is below the right edge of 200, so a width/height mix-up is caught.
  assert.strictEqual(rectBounds(rotated(-10, 130, 20, 140), rectCullView, 0, cullingOn), undefined);
  assert.ok(rectBounds(rotated(-10, 115, 20, 140), rectCullView, 0, cullingOn), 'y1 + origin == bottom is drawn');
  // -40 + 35 = -5 < 0 culls. x2 + origin is 70 here, so a clause that tests x2 instead of y2 misses it.
  assert.strictEqual(rectBounds(rotated(-10, -60, 20, -40), rectCullView, 0, cullingOn), undefined);
  // EXACTLY on the top edge: y2 = -35, and originY = 35, so `y2 + originY === 0`. The previous fixture
  // here used y2 = -7, which gives 28 -- comfortably inside the viewport and nowhere near the boundary
  // its comment claimed. Mutation found it: `< 0` and `<= 0` were indistinguishable, because no case
  // actually landed on zero. Corrected rather than removed, since the boundary is the point.
  assert.ok(rectBounds(rotated(-10, -60, 20, -35), rectCullView, 0, cullingOn), 'y2 + origin == 0 is drawn');
  assert.strictEqual(rectBounds(rotated(-10, -60, 20, -36), rectCullView, 0, cullingOn), undefined,
    'and one pixel further up culls');
  // THE RIGHT-HAND CULL ADDS `originX`, NOT `originY`. The two origin components differ (50 and 35) but
  // every case above straddles the boundary by more than their difference, so substituting one for the
  // other changed no verdict. x1 = 160 is the discriminating band: 160 + 50 = 210 culls, 160 + 35 = 195
  // does not.
  assert.strictEqual(rectBounds(rotated(160, 0, 220, 4), rectCullView, 0, cullingOn), undefined,
    'x1 + originX exceeds the right edge even though x1 + originY would not');
  assert.ok(rectBounds(rotated(200, 0, 220, 4), rectCullView, 0, {}), 'culling is opt-in here too');
}
{
  // The rect command insets by HALF THE BORDER WIDTH plus any selection margin, so the stroke sits
  // inside the shape's declared extent rather than straddling it.
  const emit = collector();
  renderRect(rectShape(), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 1);
  const [command] = emit.commands;
  assert.deepStrictEqual([command.x1, command.y1, command.x2, command.y2], [-9, -4, 9, 4]);
  assert.deepStrictEqual(command.fill, { type: 'solid', colour: 'rgb(255,0,0)', opacity: 1 });
  assert.strictEqual(command.stroke.width, 2);
  // A selection margin insets further still, so a selection border sits outside the node it marks.
  const margin = collector();
  renderRect(rectShape({ selectionMargin: 3 }), view, false, 1, 1, margin, {});
  assert.strictEqual(margin.commands[0].x1, -6);
}
{
  // A GRADIENT fill runs top to bottom at constant x, and takes precedence over the solid fill -- the
  // stops come straight from the primitive.
  const emit = collector();
  const stops = [{ offset: 0, colour: 'rgb(0,0,0)', opacity: 1 }];
  renderRect(rectShape({ gradientStops: stops }), view, false, 1, 1, emit, {});
  const { fill } = emit.commands[0];
  assert.strictEqual(fill.type, 'gradient');
  assert.strictEqual(fill.direction.start.x, fill.direction.end.x, 'vertical');
  // TOP TO BOTTOM, pinned by value. `start.x === end.x` alone is satisfied by a gradient running upwards,
  // which reverses every gradient fill in the chart.
  assert.deepStrictEqual(fill.direction, { start: { x: -9, y: -4 }, end: { x: -9, y: 4 } });
  assert.strictEqual(fill.stops, stops);
}
{
  // A PATTERNED BORDER is emitted as a fill command followed by `path` commands -- the dash pattern has
  // to be fitted per edge around the corners, which cannot be done in the same call as the fill. The
  // fill command carries NO stroke, so the border is not drawn twice.
  const emit = collector();
  renderRect(rectShape({ borderStyle: 'dashed' }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].type, PrimitiveType.rectangle);
  assert.strictEqual(emit.commands[0].stroke, undefined, 'the border is not stroked here');
  const paths = emit.commands.slice(1);
  assert.ok(paths.length > 0);
  assert.strictEqual(paths.every(command => command.type === 'path'), true);
  assert.strictEqual(paths.every(command => command.stroke.width === 2), true);
  assert.strictEqual(paths.every(command => command.stroke.colour === 'rgb(0,0,0)'), true);
}
{
  // With a patterned border and NO FILL the empty fill command is skipped entirely -- only the paths are
  // emitted. That is the case a naive implementation gets wrong by emitting a fill of `undefined`.
  const emit = collector();
  renderRect(rectShape({ borderStyle: 'dashed', isFilled: false }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.every(command => command.type === 'path'), true);
}
{
  // CORNER RADII SHRINK WITH THE INSET so they stay concentric with the stroked outline, and `mapNonZero`
  // leaves exact zeros alone -- a square corner stays square rather than becoming a tiny curve.
  const emit = collector();
  renderRect(rectShape({ cornerRadii: [6, 0, 6, 0] }), view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.commands[0].cornerRadii, [5, 0, 5, 0], 'inset by 1, zeros untouched');
  // Radii never go negative, which would invert the corner.
  const tiny = collector();
  renderRect(rectShape({ cornerRadii: [0.5, 0.5, 0.5, 0.5] }), view, false, 1, 1, tiny, {});
  assert.deepStrictEqual(tiny.commands[0].cornerRadii, [0, 0, 0, 0]);
  // And absent radii stay absent rather than becoming an array of zeros.
  const none = collector();
  renderRect(rectShape({ cornerRadii: undefined }), view, false, 1, 1, none, {});
  assert.strictEqual(none.commands[0].cornerRadii, undefined);
}
{
  // A ZERO-SIZE rect is emitted, not skipped, and does not throw.
  const emit = collector();
  assert.doesNotThrow(() => renderRect(rectShape({ x1: 0, y1: 0, x2: 0, y2: 0, borderWidth: 0 }), view, false, 1, 1, emit, {}));
  assert.deepStrictEqual([emit.commands[0].x1, emit.commands[0].x2], [0, 0]);
}
{
  // Under the skewed viewport: a normal border is scaled by `w` and a SHADOW's by `sw`. They are
  // different functions and the choice is not symmetric, so the identity viewport made the two
  // interchangeable -- and made an unscaled border width look correct as well.
  const emit = collector();
  renderRect(rectShape({ borderWidth: 2 }), rectView, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].stroke.width, 6, 'w: 3 * 2');
  const shadow = collector();
  renderRect(rectShape({ borderWidth: 2, shadowColour: 'rgb(1,2,3)' }), rectView, true, 1, 1, shadow, {});
  assert.strictEqual(shadow.commands[0].stroke.width, 18, 'sw: 9 * 2');
  // The corner radii are a DISTANCE, so they go through `worldToViewDistance` (11x here) AFTER the inset
  // is subtracted in world units: 11 * (6 - 1).
  const radii = collector();
  renderRect(rectShape({ borderWidth: 2, cornerRadii: [6, 0, 0, 0] }), rectView, false, 1, 1, radii, {});
  assert.deepStrictEqual(radii.commands[0].cornerRadii, [55, 0, 0, 0]);
  // And `textHeight` is a distance too. 0.7 world units is 7.7 view pixels, which is ABOVE the 5px fade
  // threshold, so nothing fades; unscaled it would read as 0.7 and fade the rect out of existence.
  const text = collector();
  renderRect(rectShape({ isLabelBacking: true, textHeight: 0.7, borderWidth: 0 }), rectView, false, 1, 1, text,
    { zoom: { adaptiveStyling: true } });
  assert.strictEqual(text.commands.length, 1);
  assert.strictEqual(text.commands[0].fill.opacity, 1, 'scaled to 7.7px, well clear of the fade');
}
{
  // A DASHED border under the skewed viewport: the path commands carry the SCALED border width, not the
  // shape's own. With the identity viewport those two numbers are equal, so the assertion above on
  // `stroke.width === 2` held either way.
  const emit = collector();
  renderRect(rectShape({ borderStyle: 'dashed', borderWidth: 2 }), rectView, false, 1, 1, emit, {});
  const paths = emit.commands.filter(command => command.type === 'path');
  assert.ok(paths.length > 0);
  assert.strictEqual(paths.every(command => command.stroke.width === 6), true, 'w: 3 * 2, not 2');
}
{
  // The RADII REACH `buildRoundedRectPath`, in traversal order. Four DISTINCT radii, all comfortably
  // above the tight-corner threshold of `strokeWidth / 2`, so each becomes one arc segment: the arc radii
  // read TL, TR, BR, BL. Equal radii -- the usual fixture -- leave the four indices interchangeable, and
  // a count of path commands cannot tell a rounded run from a square one at all.
  const emit = collector();
  renderRect(rectShape({ borderStyle: 'dashed', borderWidth: 2, cornerRadii: [11, 21, 31, 41] }),
    view, false, 1, 1, emit, {});
  const arcs = emit.commands
    .filter(command => command.type === 'path')
    .flatMap(command => command.segments)
    .filter(segment => segment.type === 'A');
  assert.deepStrictEqual(arcs.map(segment => segment.radius), [10, 20, 30, 40],
    'each radius inset by 1 and kept in corner order');
}
{
  // A rect with NOTHING TO DRAW emits nothing: no fill, no border colour, no gradient. This is the guard
  // that keeps empty label backings out of the command stream, and no fixture reached it.
  const nothing = collector();
  renderRect(rectShape({ isFilled: false, borderColour: undefined, borderWidth: 0 }), view, false, 1, 1, nothing, {});
  assert.strictEqual(nothing.commands.length, 0);
  // An EMPTY gradient stop list counts as NO gradient -- the test is on the length, not the array's
  // presence -- so this is still nothing to draw. Treating `[]` as a gradient would emit a command with
  // an empty stop list, which paints a transparent hole rather than nothing.
  const empty = collector();
  renderRect(rectShape({ isFilled: false, borderColour: undefined, borderWidth: 0, gradientStops: [] }),
    view, false, 1, 1, empty, {});
  assert.strictEqual(empty.commands.length, 0);
}
{
  // A SHADOW never takes the patterned-border path: the shadow is one solid silhouette, so a dashed
  // border must not be decomposed into `path` runs on that pass. `!isShadow` is the first conjunct and
  // no shadow fixture had a dashed border, so dropping it was invisible.
  const emit = collector();
  renderRect(rectShape({ borderStyle: 'dashed', shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 1, 'one rectangle, no paths');
  assert.strictEqual(emit.commands[0].type, PrimitiveType.rectangle);
  assert.ok(emit.commands[0].stroke, 'and the border is stroked normally');
}
{
  // 'flow' joins 'solid' as a border style that is NOT drawn as paths -- a flowing border is animated by
  // the dash offset on a single stroke, so breaking it into runs would restart the animation per edge.
  // Only 'solid' was covered, so the second `!== 'flow'` conjunct was dead.
  const emit = collector();
  renderRect(rectShape({ borderStyle: 'flow' }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 1);
  assert.strictEqual(emit.commands[0].type, PrimitiveType.rectangle);
  assert.ok(emit.commands[0].stroke, 'stroked in one call, not as runs');
}
{
  // THE FADE TEST TAKES THE SMALLER OF THE TWO EXTENTS, and the boundary is INCLUSIVE at 5. Every fade
  // fixture so far was driven by the height with a wide box, so `Math.min(height, width)` could be
  // replaced by `height` alone, and 5 was never touched.
  const options = { zoom: { adaptiveStyling: true } };
  // Width 4 (a TALL, NARROW rect: height 38), so the fade is decided by the WIDTH.
  const narrow = collector();
  renderRect(rectShape({ x1: -3, x2: 3, y1: -20, y2: 20, borderWidth: 2 }), view, false, 1, 1, narrow, options);
  // Note the ramp is computed from the HEIGHT even when the width triggered it: (38 - 3) / 2. Pinned as
  // found -- it is why a tall thin rect fades to an opacity far above 1 rather than out.
  assert.strictEqual(narrow.commands[0].fill.opacity, 17.5, 'triggered by width, scaled by height');
  // EXACTLY 5 fades; 7 does not. This pins both the `<=` and the constant.
  const atFive = collector();
  renderRect(rectShape({ x1: -3.5, x2: 3.5, y1: -20, y2: 20, borderWidth: 2 }), view, false, 1, 1, atFive, options);
  assert.strictEqual(atFive.commands[0].fill.opacity, 17.5, 'width exactly 5 still fades');
  const above = collector();
  renderRect(rectShape({ x1: -4.5, x2: 4.5, y1: -20, y2: 20, borderWidth: 2 }), view, false, 1, 1, above, options);
  assert.strictEqual(above.commands[0].fill.opacity, 1, 'width 7 does not');
}
{
  // A rect at or below the VANISHING extent is dropped entirely: the ramp is FLOORED AT ZERO, and
  // `resolveFillAndStroke` treats an opacity scale of exactly 0 as nothing to draw. Without the floor the
  // scale goes negative and the rect is emitted with a nonsense opacity instead of being skipped.
  const emit = collector();
  renderRect(rectShape({ isLabelBacking: true, borderWidth: 0, y1: -1, y2: 1 }), view, false, 1, 1, emit,
    { zoom: { adaptiveStyling: true } });
  assert.strictEqual(emit.commands.length, 0, 'height 2 is below the vanishing extent of 3');
}
{
  // THE FADE NEEDS A REASON: it applies to a label backing OR to a rect with a positive border. A tiny
  // FILLED rect with NO border is drawn at full strength -- the fade exists because a hairline border or
  // illegible label reads as noise, not because small fills are unwanted.
  const options = { zoom: { adaptiveStyling: true } };
  const borderless = collector();
  renderRect(rectShape({ y1: -2, y2: 2, borderWidth: 0 }), view, false, 1, 1, borderless, options);
  assert.strictEqual(borderless.commands[0].fill.opacity, 1, 'height 4, but nothing to fade for');
  // `skipAdaptive` bypasses the fade even when every other condition holds. Used by the export paths,
  // which must not silently drop small shapes.
  const skipped = collector();
  renderRect(rectShape({ isLabelBacking: true, textHeight: 4, borderWidth: 0 }), view, false, 1, 1, skipped,
    options, 1, 0, true);
  assert.strictEqual(skipped.commands[0].fill.opacity, 1, 'skipAdaptive wins');
  // A NEGATIVE `textHeight` is not trusted: the guard is `textHeight && textHeight > 0`, so the box
  // height is used instead. Read as a disjunction it would pass -4 through as the height and fade the
  // rect out of existence.
  const negative = collector();
  renderRect(rectShape({ isLabelBacking: true, textHeight: -4, borderWidth: 0 }), view, false, 1, 1, negative, options);
  assert.strictEqual(negative.commands.length, 1);
  assert.strictEqual(negative.commands[0].fill.opacity, 1, 'box height 10 is used');
}
{
  // A LABEL BACKING fades on the legibility of its TEXT, not on the size of its box: `textHeight`
  // replaces the box height in the fade test, so a wide backing behind 4px text still fades.
  const options = { zoom: { adaptiveStyling: true } };
  const byText = collector();
  renderRect(rectShape({ isLabelBacking: true, textHeight: 4, borderWidth: 0 }), view, false, 1, 1, byText, options);
  assert.strictEqual(byText.commands[0].fill.opacity, 0.5, '(4 - 3) / 2');
  // Without `textHeight` the box height is used, and this box is 10 tall, so nothing fades.
  const byBox = collector();
  renderRect(rectShape({ isLabelBacking: true, borderWidth: 0 }), view, false, 1, 1, byBox, options);
  assert.strictEqual(byBox.commands[0].fill.opacity, 1);
}
{
  // The image command carries the URL as a `src` DESCRIPTOR rather than a bare string, which is what
  // lets an inline element be passed the same way by other callers.
  const emit = collector();
  renderImage({
    type: PrimitiveType.image, x1: -8, y1: -8, x2: 8, y2: 8, anchorIndex: -1,
    url: 'icon.png', specifier: '2x', itemPrimitives: itemOf(),
  }, view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.commands[0].src, { type: 'url', url: 'icon.png' });
  assert.strictEqual(emit.commands[0].specifier, '2x');
  assert.strictEqual(emit.commands[0].alpha, 1, 'no layer opacity applies');
}
{
  // `imageInflate` grows the bounds to hide the seam where adjacent images meet, CAPPED AT ONE PIXEL --
  // beyond that the overlap becomes visible as a doubled edge rather than hiding a gap. The applied
  // amount is half the inflate, so the cap bites at an inflate of 2.
  const emit = collector();
  renderImage({
    type: PrimitiveType.image, x1: -8, y1: -8, x2: 8, y2: 8, anchorIndex: -1,
    url: 'a.png', imageInflate: 100, itemPrimitives: itemOf(),
  }, view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].x1, -9, 'capped at 1px, not 50');
  assert.strictEqual(emit.commands[0].x2, 9);
}
{
  // The inflate is a WORLD distance scaled by `w`, then HALVED, then capped. Under the identity viewport
  // at an inflate of 100 all three steps are hidden behind the cap, so scaling it by `sw`, not scaling it
  // at all, or forgetting the halving were all indistinguishable. Here: w(0.5) = 1.5, halved is 0.75,
  // which is under the 1px cap -- and 0.5/2, 1.5 and sw(0.5)/2 = 2.25 all give something else.
  const emit = collector();
  renderImage({
    type: PrimitiveType.image, x1: -8, y1: -8, x2: 8, y2: 8, anchorIndex: -1,
    url: 'a.png', imageInflate: 0.5, itemPrimitives: itemOf(),
  }, rectView, false, 1, 1, emit, {});
  // All FOUR sides move, and the two axes have different base coordinates under this viewport, so a
  // missing `y1 -=` or `x2 +=` cannot hide behind a symmetric box.
  const [command] = emit.commands;
  assert.deepStrictEqual([command.x1, command.y1, command.x2, command.y2], [13.25, -35.75, 46.75, 45.75]);
  // The guard is on TRUTHINESS, not on presence, so a non-numeric inflate is ignored rather than
  // propagated. `Math.min(NaN / 2, 1)` is NaN, and a NaN bound makes the whole image vanish silently at
  // paint time -- the one falsy value for which `!== undefined` is not an equivalent guard.
  const broken = collector();
  renderImage({
    type: PrimitiveType.image, x1: -8, y1: -8, x2: 8, y2: 8, anchorIndex: -1,
    url: 'a.png', imageInflate: NaN, itemPrimitives: itemOf(),
  }, rectView, false, 1, 1, broken, {});
  assert.deepStrictEqual(
    [broken.commands[0].x1, broken.commands[0].y1, broken.commands[0].x2, broken.commands[0].y2],
    [14, -35, 46, 45], 'bounds untouched, not NaN');
}
{
  // An image on the SHADOW pass with no shadow colour draws nothing, and one WITH a colour emits exactly
  // ONE command -- the early `return` after the shadow rectangle is what stops the image command being
  // emitted on top of it.
  const none = collector();
  renderImage({
    type: PrimitiveType.image, x1: -8, y1: -8, x2: 8, y2: 8, anchorIndex: -1,
    url: 'a.png', itemPrimitives: itemOf(),
  }, view, true, 1, 1, none, {});
  assert.strictEqual(none.commands.length, 0, 'no shadow colour, no shadow');
  const one = collector();
  renderImage({
    type: PrimitiveType.image, x1: -8, y1: -8, x2: 8, y2: 8, anchorIndex: -1,
    url: 'a.png', shadowColour: 'rgb(1,2,3)', itemPrimitives: itemOf(),
  }, view, true, 1, 1, one, {});
  assert.strictEqual(one.commands.length, 1, 'the shadow rect replaces the image, it does not precede it');
}
{
  // An image's SHADOW is a solid rectangle, since the image's own transparency is not available to the
  // shadow pass -- and the emitted type changes accordingly, from image to rectangle.
  const emit = collector();
  renderImage({
    type: PrimitiveType.image, x1: -8, y1: -8, x2: 8, y2: 8, anchorIndex: -1,
    url: 'a.png', shadowColour: 'rgb(1,2,3)', itemPrimitives: itemOf(),
  }, view, true, 1, 1, emit, {});
  assert.strictEqual(emit.commands[0].type, PrimitiveType.rectangle);
  assert.deepStrictEqual(emit.commands[0].fill, { type: 'solid', colour: 'rgb(1,2,3)', opacity: 1 });
}

/** A line primitive. */
const lineShape = (over = {}) => ({
  type: PrimitiveType.line, x1: 0, y1: 0, x2: 30, y2: 40, anchorIndex: -1,
  width: 2, colour: 'rgb(0,0,0)', lineStyle: 'solid', flowVelocity: 0,
  itemPrimitives: itemOf(), ...over,
});

{
  // The line command: endpoints as points, a resolved stroke width and a solid style.
  const emit = collector();
  renderLine(lineShape(), view, false, 1, 1, emit, {}, 1, 0, true);
  const [command] = emit.commands;
  assert.deepStrictEqual(command.start, { x: 0, y: 0 });
  assert.deepStrictEqual(command.end, { x: 30, y: 40 });
  assert.strictEqual(command.strokeWidth, 2);
  assert.deepStrictEqual(command.strokeStyle, { type: 'solid', colour: 'rgb(0,0,0)', opacity: 1 });
  assert.strictEqual(command.offset, 0);
}
{
  // Under the skewed viewport: startX and endX go through `x`, startY and endY through `y`, and the width
  // through `w` -- or `sw` on the shadow pass. The identity viewport made all five the same function.
  const emit = collector();
  renderLine(lineShape(), rectView, false, 1, 1, emit, {}, 1, 0, true);
  assert.deepStrictEqual(emit.commands[0].start, { x: 30, y: 5 });
  assert.deepStrictEqual(emit.commands[0].end, { x: 90, y: 205 });
  assert.strictEqual(emit.commands[0].strokeWidth, 6, 'w: 3 * 2');
  const shadow = collector();
  renderLine(lineShape({ shadowColour: 'rgb(1,2,3)' }), rectView, true, 1, 1, shadow, {}, 1, 0, true);
  assert.strictEqual(shadow.commands[0].strokeWidth, 18, 'sw: 9 * 2');
}
{
  // CULLING a line. `isOutsideViewport` takes the resolved stroke width as a MARGIN on every side, because
  // a stroke straddles its path. Under the unbounded viewport none of this could fire.
  const cullingLine = (over, options) => {
    const emit = collector();
    renderLine(lineShape(over), rectView, false, 1, 1, emit, options, 1, 0, true);
    return emit.commands.length;
  };
  assert.strictEqual(cullingLine({}, cullingOn), 1, 'on screen');
  // Both ends clear of the right edge at 200: view x 230 and 270, less the 3px margin.
  assert.strictEqual(cullingLine({ x1: 100, y1: 0, x2: 120, y2: 1 }, cullingOn), 0);
  // Below the BOTTOM edge at 150 -- view y 155 and 165 -- while view x stays at 10 and 30, well inside the
  // right edge. So a test that compares y against the width instead of the height fails to cull.
  assert.strictEqual(cullingLine({ x1: -10, y1: 30, x2: 0, y2: 32 }, cullingOn), 0);
  // JUST off the left, by less than the margin: view x -2 and -1 with a 3px margin, so half the stroke is
  // still on screen and the line is KEPT. Without the margin both ends are negative and it is dropped.
  assert.strictEqual(cullingLine({ x1: -16, y1: 0, x2: -15.5, y2: 1 }, cullingOn), 1, 'the stroke straddles the edge');
  // The flag is read, not merely the presence of `_rendering`.
  assert.strictEqual(cullingLine({ x1: 100, y1: 0, x2: 120, y2: 1 }, { _rendering: { canvasSkipItemsOutOfView: false } }), 1);
}
{
  // The ADAPTIVE FLOOR is the zoom's detail level, which is only distinguishable from the fixed floor of 1
  // at a scale where `detailForScale` returns something else: at 0.01 it returns 0.2. Every fixture above
  // ran at scale 1, where the two branches agree and the whole conditional is inert.
  const lowZoom = { ...createUnboundedViewport(1), getZoomScale: () => 0.01 };
  const adaptive = { zoom: { adaptiveStyling: true } };
  const faint = collector();
  renderLine(lineShape({ width: 0.1 }), lowZoom, false, 1, 1, faint, adaptive, 1, 0);
  assert.strictEqual(faint.commands[0].strokeWidth, 0.2, 'floored at the detail level, not at 1');
  // Without adaptive styling the floor is 1, which is HIGHER here -- the two branches are not orderable,
  // so neither can stand in for the other.
  const fixed = collector();
  renderLine(lineShape({ width: 0.1 }), lowZoom, false, 1, 1, fixed, {}, 1, 0);
  assert.strictEqual(fixed.commands[0].strokeWidth, 1);
  // And the floor is a FLOOR: a width above it passes through untouched.
  const wide = collector();
  renderLine(lineShape({ width: 3 }), lowZoom, false, 1, 1, wide, adaptive, 1, 0);
  assert.strictEqual(wide.commands[0].strokeWidth, 3, 'not replaced by the floor');
}
{
  // A FLOW line's dash offset is driven by `flowVelocity * direction`, and `renderLine` hardcodes the
  // direction to +1 -- unlike `renderArc`, which derives it from the shape's offset. The sign is what
  // makes the dashes travel along the link rather than against it, and no fixture used a flow style.
  const emit = collector();
  renderLine(lineShape({ lineStyle: 'flow', flowVelocity: 5 }), view, false, 1, 1, emit, {}, 1, 1000, true);
  assert.deepStrictEqual(emit.commands[0].dashing, { dash: 20, gap: 10, dashOffset: -30 });
  // Negating the velocity gives a different offset, which is what makes the sign above load-bearing.
  const against = collector();
  renderLine(lineShape({ lineStyle: 'flow', flowVelocity: -5 }), view, false, 1, 1, against, {}, 1, 1000, true);
  assert.notStrictEqual(against.commands[0].dashing.dashOffset, -30);
}
{
  // Stroke width is FLOORED AT 1 unless `skipAdaptive`, so a hairline link does not vanish; with
  // adaptive styling the floor is the zoom's detail level instead.
  const emit = collector();
  renderLine(lineShape({ width: 0.1 }), view, false, 1, 1, emit, {}, 1, 0);
  assert.strictEqual(emit.commands[0].strokeWidth, 1);
  const raw = collector();
  renderLine(lineShape({ width: 0.1 }), view, false, 1, 1, raw, {}, 1, 0, true);
  assert.strictEqual(raw.commands[0].strokeWidth, 0.1, 'skipAdaptive passes it through');
}
{
  // A TWO-COLOUR line is a straight gradient along the line, with its two stops placed SYMMETRICALLY
  // about the midpoint -- so `transition` widens the fade without moving where the colours meet.
  const emit = collector();
  renderLine(lineShape({ colour2: 'rgb(0,0,255)' }), view, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0, true);
  const { strokeStyle } = emit.commands[0];
  assert.strictEqual(strokeStyle.type, 'gradient');
  assert.deepStrictEqual(strokeStyle.stops.map(stop => stop.offset), [0.25, 0.75]);
  assert.strictEqual((strokeStyle.stops[0].offset + strokeStyle.stops[1].offset) / 2, 0.5, 'symmetric');
  // WHICH colour goes at WHICH end. The offsets are symmetric about the midpoint, so swapping the two
  // colours leaves them untouched -- and reverses the direction of every two-colour link in the chart.
  assert.strictEqual(strokeStyle.stops[0].colour, 'rgb(0,0,0)', "the shape's own colour first");
  assert.strictEqual(strokeStyle.stops[1].colour, 'rgb(0,0,255)');
  // The gradient axis runs from the line's start to its end, and is the SAME point objects the command
  // carries -- so a reversed axis is caught even though both endpoints are still present.
  assert.strictEqual(strokeStyle.direction.start, emit.commands[0].start);
  assert.strictEqual(strokeStyle.direction.end, emit.commands[0].end);
  // A transition of 0 puts both stops at the midpoint: a hard edge, no fade at all.
  const hard = collector();
  renderLine(lineShape({ colour2: 'rgb(0,0,255)' }), view, false, 1, 1, hard, { linkStyle: { transition: 0 } }, 1, 0, true);
  assert.deepStrictEqual(hard.commands[0].strokeStyle.stops.map(stop => stop.offset), [0.5, 0.5]);
}
{
  // A DASHED line's pattern is fitted to the line's own length, so the dashes tile it exactly.
  const emit = collector();
  renderLine(lineShape({ lineStyle: 'dashed' }), view, false, 1, 1, emit, {}, 1, 0, true);
  const { dashing } = emit.commands[0];
  assert.ok(dashing);
  const length = 50; // 3-4-5 triangle
  const repeats = Math.round((length - dashing.dash) / (dashing.dash + dashing.gap));
  assert.ok(Math.abs((repeats + 1) * dashing.dash + repeats * dashing.gap - length) < 1e-9);
}
{
  // DEFECT PINNED (GAPS.md §5): on the shadow path the guard tests only `shadowColour`, but the colour
  // used is `colour && shadowColour`. A line with no colour of its own is emitted anyway, with a colour
  // of `rgb(undefined,undefined,undefined)`. `renderArc` and `renderBezier` both guard on the
  // combination and return early.
  const emit = collector();
  renderLine(lineShape({ colour: undefined, shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, emit, {}, 1, 0, true);
  assert.strictEqual(emit.commands.length, 1, 'emitted despite having no colour');
  assert.strictEqual(emit.commands[0].strokeStyle.colour, 'rgb(undefined,undefined,undefined)',
    'an unpaintable colour string, exactly as the artifact produces');
  // With a colour it behaves, and shadows are never dashed.
  const proper = collector();
  renderLine(lineShape({ shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, proper, {}, 1, 0, true);
  assert.strictEqual(proper.commands[0].strokeStyle.colour, 'rgb(1,2,3)');
  assert.strictEqual(proper.commands[0].dashing, undefined);
}
{
  // A custom shape's geometry is passed through UNINTERPRETED -- only the stroke and fill are resolved.
  // The line width is floored at 1 so a custom shape cannot become invisible under zoom.
  const emit = collector();
  renderCustomShape({
    type: AreaType.smoothArea, custom: { points: [[0, 0], [1, 1]] },
    lineColour: 'rgb(0,0,0)', lineWidth: 0.2, fillColour: 'rgb(255,0,0)',
    itemPrimitives: itemOf(),
  }, view, false, 1, 1, emit);
  const [command] = emit.commands;
  assert.deepStrictEqual(command.points, [[0, 0], [1, 1]]);
  assert.strictEqual(command.stroke.width, 1);
  assert.strictEqual(command.type, AreaType.smoothArea);
  assert.strictEqual(AreaType.smoothArea, 'smootharea');
}
{
  // A custom shape's line width goes through `w`, and its shadow's through `sw`. Under the identity
  // viewport the two are the same function, so the pair could be swapped freely.
  const emit = collector();
  const shape = (over = {}) => ({
    type: AreaType.smoothArea, custom: { points: [[0, 0]] }, lineColour: 'rgb(0,0,0)', lineWidth: 2,
    itemPrimitives: itemOf(), ...over,
  });
  renderCustomShape(shape(), rectView, false, 1, 1, emit);
  assert.strictEqual(emit.commands[0].stroke.width, 6, 'w: 3 * 2');
  const shadow = collector();
  renderCustomShape(shape({ shadowColour: 'rgb(1,2,3)' }), rectView, true, 1, 1, shadow);
  assert.strictEqual(shadow.commands[0].stroke.width, 18, 'sw: 9 * 2');
  // NO fill colour means NO fill, on both passes -- an unfilled area must not pick up a solid one.
  assert.strictEqual(emit.commands[0].fill, undefined);
  assert.strictEqual(shadow.commands[0].fill, undefined);
  // And a shadow pass with NO shadow colour emits nothing at all. Every shadow fixture here supplied one,
  // so the early return was never taken and dropping it went unnoticed.
  const noShadow = collector();
  renderCustomShape(shape(), rectView, true, 1, 1, noShadow);
  assert.strictEqual(noShadow.commands.length, 0);
}
{
  // DEFECT PINNED (GAPS.md §5): the custom shape's FILL IGNORES the layer opacity, unlike the stroke
  // beside it and unlike every other renderer. Consistent within the function, so left as found.
  const emit = collector();
  renderCustomShape({
    type: AreaType.smoothArea, custom: {}, lineColour: 'rgb(0,0,0)', lineWidth: 2,
    fillColour: 'rgb(255,0,0)', itemPrimitives: itemOf({ bg: true }),
  }, view, false, 0.5, 1, emit);
  assert.strictEqual(emit.commands[0].stroke.opacity, 0.5, 'the stroke is dimmed');
  assert.strictEqual(emit.commands[0].fill.opacity, 1, 'and the fill is not');
}

/* ----------------------------------------- rectRendering: gaps found by mutation (wave 8) ------- */

{
  // THE TINY-RECT THRESHOLD'S CONSTANT. The fade fixtures above use widths of 4, 5 and 7, which pin
  // `<=` against `<` at 5 but leave the constant free -- a threshold of 6 classifies all three
  // identically. Width exactly 6 must NOT fade, which is the smallest case that separates 5 from 6.
  const options = { zoom: { adaptiveStyling: true } };
  const six = collector();
  renderRect(rectShape({ x1: -4, x2: 4, y1: -20, y2: 20, borderWidth: 2 }), view, false, 1, 1, six, options);
  assert.strictEqual(six.commands[0].x2 - six.commands[0].x1, 6, 'width is 6 after the inset');
  assert.strictEqual(six.commands[0].fill.opacity, 1, 'and 6 is above the threshold of 5');
}
{
  // `textHeight` IS A DISTANCE, so it goes through `worldToViewDistance` -- not through `viewport.y`,
  // which would pick up the translation. The existing fixture used 0.7 world units, where 11 * 0.7 = 7.7
  // and 5 * 0.7 + 5 = 8.5 are BOTH above the fade threshold, so the two transforms gave the same verdict
  // and the same (unfaded) opacity. At 0.4 they disagree: 4.4 fades to (4.4 - 3) / 2 = 0.7, while 7 does
  // not fade at all.
  const emit = collector();
  renderRect(rectShape({ isLabelBacking: true, textHeight: 0.4, borderWidth: 0 }), rectView, false, 1, 1, emit,
    { zoom: { adaptiveStyling: true } });
  assert.strictEqual(emit.commands.length, 1);
  assert.ok(Math.abs(emit.commands[0].fill.opacity - 0.7) < 1e-9,
    'scaled to 4.4px, which fades; read as a position it would be 7 and would not');
}
{
  // THE TWO LAYER OPACITIES ARE NOT INTERCHANGEABLE. Every rect fixture passed 1 for both, so
  // `resolveFillAndStroke(shape, …, backgroundOpacity, glyphOpacity, …)` could have its last two
  // arguments swapped without effect. This shape belongs to the BACKGROUND layer, so it must take the
  // background opacity (0.5) and not the glyph one (0.25).
  const emit = collector();
  renderRect(rectShape({ itemPrimitives: itemOf({ bg: true }) }), view, false, 0.5, 0.25, emit, {});
  assert.strictEqual(emit.commands[0].fill.opacity, 0.5, 'the background layer opacity, not the glyph one');
  assert.strictEqual(emit.commands[0].stroke.opacity, 0.5);
}
{
  // A CULLED RECT EMITS NOTHING. `rectBounds` returning `undefined` is tested directly above, but no
  // fixture drove `renderRect` through it, so its `if (!bounds) return` guard was dead and substituting a
  // zero-size fallback survived -- which would put a degenerate command in the stream for every
  // off-screen shape in a large chart.
  const emit = collector();
  renderRect(rectShape({ x1: 100, y1: 0, x2: 120, y2: 2, borderWidth: 0 }), rectCullView, false, 1, 1, emit, cullingOn);
  assert.strictEqual(emit.commands.length, 0);
  // The same guard in `renderImage`, which has its own `rectBounds` call.
  const image = collector();
  renderImage({
    type: PrimitiveType.image, x1: 100, y1: 0, x2: 120, y2: 2, anchorIndex: -1,
    url: 'a.png', itemPrimitives: itemOf(),
  }, rectCullView, false, 1, 1, image, cullingOn);
  assert.strictEqual(image.commands.length, 0);
}
{
  // `mapNonZero` LEAVES EXACT ZEROS ALONE -- it is not `map`. Under every fixture so far the inset is
  // non-negative, so `Math.max(0, wtvd(0 - inset))` is 0 anyway and a plain `map` was indistinguishable.
  // A NEGATIVE selection margin makes the inset negative, at which point a plain `map` turns a square
  // corner into a rounded one. Nonsense input, pinned deliberately: the point of `mapNonZero` is that
  // square corners stay square regardless of the arithmetic around them.
  const emit = collector();
  renderRect(rectShape({ selectionMargin: -3, cornerRadii: [0, 0, 1, 0] }), view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.commands[0].cornerRadii, [0, 0, 3, 0], 'the zeros survive a negative inset');
  assert.deepStrictEqual(
    [emit.commands[0].x1, emit.commands[0].y1, emit.commands[0].x2, emit.commands[0].y2],
    [-12, -7, 12, 7], 'and the bounds grow, confirming the inset really is negative');
}
{
  // A PATTERNED BORDER WITH A ZERO WIDTH: `isPatternedBorder` is true (the guard is `>= 0`) but
  // `resolveFillAndStroke` yields NO stroke (its own guard is `> 0`), so the path pass must be skipped.
  // The `style.stroke` conjunct is the only thing that skips it, and dropping it dereferences
  // `style.stroke.colour` on undefined. No fixture combined a dashed border with a zero width.
  const emit = collector();
  renderRect(rectShape({ borderStyle: 'dashed', borderWidth: 0 }), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 1, 'the fill alone, no path runs');
  assert.strictEqual(emit.commands[0].type, PrimitiveType.rectangle);
  assert.strictEqual(emit.commands[0].stroke, undefined);
}
{
  // THE DASHED BORDER'S PATH RUNS, PINNED WHOLE, UNDER THE SKEWED VIEWPORT. The existing dashed fixtures
  // assert only per-command predicates (`every(… width === 6)`), which cannot see the run GEOMETRY. Three
  // mutants lived there: the bounds handed to `buildRoundedRectPath` shifted, the builder given the
  // shape's unscaled border width instead of the resolved one (which moves every square-corner mitre,
  // since the leg is `-strokeWidth / 2`), and `isClosed` dropped from the emitted command.
  //
  // Bounds after the inset are 12, -15, 48, 25 -- four distinct values, and the box is not square. The two
  // dash patterns differ per axis (gap 5 vertically, 3 horizontally) because each edge is solved to its
  // own length, which is the whole reason a dashed border cannot be one `strokeRect`.
  const emit = collector();
  renderRect(rectShape({ borderStyle: 'dashed', borderWidth: 2 }), rectView, false, 1, 1, emit, {}, 1, 0);
  const [fillCommand, ...paths] = emit.commands;
  assert.deepStrictEqual(
    [fillCommand.type, fillCommand.x1, fillCommand.y1, fillCommand.x2, fillCommand.y2, fillCommand.stroke],
    [PrimitiveType.rectangle, 12, -15, 48, 25, undefined]);
  assert.deepStrictEqual(
    paths.map(command => [command.stroke.width, command.dashing.dash, command.dashing.gap, command.isClosed,
      command.segments.map(segment => [segment.type, segment.x, segment.y])]),
    [
      [6, 12, 5, false, [['M', 12, 28], ['L', 12, -18]]],
      [6, 12, 3, false, [['M', 9, -15], ['L', 51, -15]]],
      [6, 12, 5, false, [['M', 48, -18], ['L', 48, 28]]],
      [6, 12, 3, false, [['M', 51, 25], ['L', 9, 25]]],
    ]);
}
{
  // AN IMAGE'S SHADOW CARRIES NO STROKE, and the key is present-and-undefined rather than absent -- the
  // command is built with an explicit `stroke: undefined` so the backend's `stroke &&` guard sees a field
  // rather than relying on the spread. Never asserted, so putting a real stroke there survived.
  const emit = collector();
  renderImage({
    type: PrimitiveType.image, x1: -8, y1: -8, x2: 8, y2: 8, anchorIndex: -1,
    url: 'a.png', shadowColour: 'rgb(1,2,3)', itemPrimitives: itemOf(),
  }, view, true, 1, 1, emit, {});
  assert.ok('stroke' in emit.commands[0], 'the field is present');
  assert.strictEqual(emit.commands[0].stroke, undefined, 'and it is undefined');
}
{
  // AN IMAGE'S ALPHA takes the layer opacity of the layer it is IN. Both image fixtures ran at 1/1, so the
  // two arguments to `combinedOpacity` were interchangeable.
  const emit = collector();
  renderImage({
    type: PrimitiveType.image, x1: -8, y1: -8, x2: 8, y2: 8, anchorIndex: -1,
    url: 'a.png', itemPrimitives: itemOf({ bg: true }),
  }, view, false, 0.5, 0.25, emit, {});
  assert.strictEqual(emit.commands[0].alpha, 0.5, 'background, not glyph');
}
{
  // A LINE'S OPACITY, on both the solid and the two-colour paths, and with the two layer opacities
  // DISTINCT. Every line fixture ran fully opaque, so three separate `toColorAndOpacity` calls -- one
  // solid and the gradient's two stops -- could each drop their opacity argument unnoticed, and the
  // background/glyph pair could be swapped.
  const gradient = collector();
  renderLine(lineShape({ colour2: 'rgb(0,0,255)', itemPrimitives: itemOf({ bg: true }) }),
    view, false, 0.5, 0.25, gradient, { linkStyle: { transition: 0.5 } }, 1, 0, true);
  assert.deepStrictEqual(gradient.commands[0].strokeStyle.stops.map(stop => stop.opacity), [0.5, 0.5],
    'both stops dimmed by the BACKGROUND opacity');
  const solid = collector();
  renderLine(lineShape({ itemPrimitives: itemOf({ bg: true }) }), view, false, 0.5, 0.25, solid, {}, 1, 0, true);
  assert.strictEqual(solid.commands[0].strokeStyle.opacity, 0.5);
}
{
  // A CUSTOM SHAPE at full opacity: `combinedOpacity` returns null for a shape in no dimmed layer, and the
  // `?? 1` fallback was never asserted -- only the widths were. An opacity of 0 there makes every custom
  // area invisible.
  const emit = collector();
  renderCustomShape({
    type: AreaType.smoothArea, custom: { points: [[1, 2]] }, lineColour: 'rgb(0,0,0)', lineWidth: 2,
    fillColour: 'rgb(255,0,0)', itemPrimitives: itemOf(),
  }, view, false, 1, 1, emit);
  assert.strictEqual(emit.commands[0].stroke.opacity, 1);
}
{
  // A CUSTOM SHAPE'S SHADOW: a SUB-PIXEL line width is floored at 1 (not 2), and the shadow's fill takes
  // the SHADOW colour rather than the shape's own. The existing shadow fixture used width 2, where
  // `sw` gives 18 and every floor between 1 and 18 agrees, and it had no fill at all.
  const emit = collector();
  renderCustomShape({
    type: AreaType.smoothArea, custom: { points: [[1, 2]] }, lineColour: 'rgb(0,0,0)', lineWidth: 0.05,
    fillColour: 'rgb(255,0,0)', shadowColour: 'rgb(1,2,3)', itemPrimitives: itemOf(),
  }, rectView, true, 1, 1, emit);
  assert.strictEqual(emit.commands[0].stroke.width, 1, 'sw(0.05) = 0.45, floored to 1 and not to 2');
  assert.deepStrictEqual(emit.commands[0].fill, { colour: 'rgb(1,2,3)', opacity: 1 },
    "the shadow's colour, not the shape's fill colour");
}
{
  // DEFECT PINNED (GAPS.md §5), the custom-shape twin of `renderLine`'s: the shadow guard tests only
  // `shadowColour` while the STROKE colour used is `lineColour && shadowColour`. With no line colour that
  // is `undefined`, and the command is emitted with an unpaintable colour string. Never exercised, so
  // repairing the `&&` -- which would change rendering -- survived.
  const emit = collector();
  renderCustomShape({
    type: AreaType.smoothArea, custom: { points: [[1, 2]] }, lineColour: undefined, lineWidth: 2,
    fillColour: 'rgb(255,0,0)', shadowColour: 'rgb(1,2,3)', itemPrimitives: itemOf(),
  }, rectView, true, 1, 1, emit);
  assert.strictEqual(emit.commands[0].stroke.colour, 'rgb(undefined,undefined,undefined)',
    'exactly as the artifact produces');
  // The FILL beside it does have its `&&` satisfied, so it resolves properly -- the two are independent.
  assert.strictEqual(emit.commands[0].fill.colour, 'rgb(1,2,3)');
}
{
  // THE CUSTOM GEOMETRY IS SPREAD AFTER `type`, so a `type` inside `shape.custom` WINS. Pinned as
  // observed: reordering the spread would silently change which type a caller-supplied shape draws as.
  const emit = collector();
  renderCustomShape({
    type: AreaType.smoothArea, custom: { type: 'overridden', points: [[1, 2]] },
    lineColour: 'rgb(0,0,0)', lineWidth: 2, itemPrimitives: itemOf(),
  }, view, false, 1, 1, emit);
  assert.strictEqual(emit.commands[0].type, 'overridden', 'the geometry spread overrides the shape type');
}

// =============================================================== arcRendering
{
  // A point on a circle, which every arc gradient's axis is built from.
  const east = pointOnCircle(10, 20, 5, 0);
  assert.ok(Math.abs(east.x - 15) < 1e-12 && Math.abs(east.y - 20) < 1e-12);
  // Positive angles go clockwise in screen space, because y grows downward on a canvas.
  const south = pointOnCircle(0, 0, 1, Math.PI / 2);
  assert.ok(Math.abs(south.x) < 1e-12 && Math.abs(south.y - 1) < 1e-12);
}
{
  // An arc gradient is laid along the CHORD between the two angles -- canvas gradients are straight,
  // arcs are not -- and its stops take the supplied offsets rather than being spread evenly.
  const gradient = arcGradient(0, 0, 10, 0, Math.PI / 2, ['rgb(255,0,0)', 'rgb(0,0,255)'], 0.5, [0.25, 0.75]);
  assert.strictEqual(gradient.type, 'gradient');
  assert.ok(Math.abs(gradient.direction.start.x - 10) < 1e-12);
  assert.ok(Math.abs(gradient.direction.end.y - 10) < 1e-12);
  // The same axis about an OFF-ORIGIN centre whose x and y differ, which is what catches the centre
  // arguments being swapped on their way into `pointOnCircle`. At (0,0) they are interchangeable.
  const offset = arcGradient(7, 3, 20, 0, Math.PI / 2, ['rgb(255,0,0)', 'rgb(0,0,255)'], 1, [0, 1]);
  assert.ok(Math.abs(offset.direction.start.x - 27) < 1e-12, '7 + 20');
  assert.ok(Math.abs(offset.direction.start.y - 3) < 1e-12);
  assert.ok(Math.abs(offset.direction.end.x - 7) < 1e-12);
  assert.ok(Math.abs(offset.direction.end.y - 23) < 1e-12, '3 + 20');
  assert.deepStrictEqual(gradient.stops.map(stop => stop.offset), [0.25, 0.75]);
  assert.strictEqual(gradient.stops[0].opacity, 0.5, 'the opacity is folded into every stop');
}
{
  // RECONSTRUCTED (GAPS.md §2): every start channel in this ramp had been replaced by an event-name
  // string literal, so the interpolation produced garbage. The reconstruction is pinned by its two
  // endpoints and by monotonicity: `steps + 1` colours running from the first colour to the second.
  const ramp = interpolateColourRamp(['rgb(0,0,0)', 'rgb(100,200,50)'], 4);
  assert.strictEqual(ramp.length, 5, 'steps + 1');
  assert.strictEqual(ramp[0], 'rgb(0,0,0)', 'the first entry is the start colour verbatim');
  // The last entry reaches the end colour; alpha is carried because `rgba` is used for the steps.
  assert.strictEqual(ramp[4], 'rgba(100,200,50,1)');
  const reds = ramp.map(colour => Number(`${colour}`.match(/\d+/)[0]));
  assert.deepStrictEqual(reds, [0, 25, 50, 75, 100], 'evenly spaced, floored per channel');
}
{
  // The SAME ramp with a start colour whose three channels are all DIFFERENT and all NON-ZERO, pinned
  // whole. A start of `rgb(0,0,0)` makes `start[n] +` invisible on every channel and makes the three
  // channels interchangeable with each other, which is how a green delta applied to blue survives.
  // Channels: 20 -> 100 (+20/step), 60 -> 200 (+35/step), 140 -> 50 (-22.5/step, so the flooring is
  // observable and the direction of the delta is signed).
  assert.deepStrictEqual(interpolateColourRamp(['rgb(20,60,140)', 'rgb(100,200,50)'], 4), [
    'rgb(20,60,140)',
    'rgba(40,95,117,1)',
    'rgba(60,130,95,1)',
    'rgba(80,165,72,1)',
    'rgba(100,200,50,1)',
  ]);
  // Every intermediate entry carries an alpha of exactly 1 when both inputs are 3-channel, which is what
  // the `push(1)` defaults are for: pushing 0 instead ramps the alpha from transparent to opaque and
  // fades the first half of every two-colour arc out.
}
{
  // ALPHA IS INTERPOLATED TOO, and unlike the colour channels it is NOT floored -- flooring a fractional
  // alpha collapses it to 0 and makes the arc invisible. Both facts need FOUR-channel inputs with
  // DIFFERENT alphas; with two opaque colours the alpha delta is 0, which hides its sign and its rounding
  // alike.
  const ramp = interpolateColourRamp(['rgba(0,0,0,0.2)', 'rgba(255,255,255,1)'], 4);
  const alphas = ramp.map(colour => Number(`${colour}`.match(/,([\d.]+)\)$/)[1]));
  assert.strictEqual(alphas.length, 5);
  assert.ok(Math.abs(alphas[0] - 0.2) < 1e-9, 'the start colour is kept verbatim, alpha included');
  for (let at = 1; at < alphas.length; at++) {
    assert.ok(Math.abs(alphas[at] - (0.2 + at * 0.2)) < 1e-9, `alpha ramps up at step ${at}`);
  }
  assert.ok(alphas.some(alpha => alpha % 1 !== 0), 'fractional, so not floored');
}
{
  // One step is the degenerate ramp: two entries, start and end. Used when the whole blend fits in a
  // single sub-arc, which is the common case for a shallow curve.
  const ramp = interpolateColourRamp(['rgb(0,0,0)', 'rgb(10,10,10)'], 1);
  assert.strictEqual(ramp.length, 2);
  assert.strictEqual(ramp[1], 'rgba(10,10,10,1)');
}
{
  // TRANSITION 0 is a HARD EDGE at the midpoint: ONE segment whose two stops sit at the same position,
  // so there is no visible fade and none of the chunking is needed.
  const segments = buildArcSegments(0, 0, 10, 0, Math.PI, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 0);
  assert.strictEqual(segments.length, 1);
  assert.deepStrictEqual(segments[0].strokeStyle.stops.map(stop => stop.offset), [0.5, 0.5]);
  assert.strictEqual(segments[0].offset, 0);
  assert.deepStrictEqual([segments[0].startAngle, segments[0].endAngle], [0, Math.PI]);
}
{
  // TRANSITION 1 fades end to end, so there are NO solid segments -- only the gradient chunks. A half
  // turn needs two chunks, because a chunk is capped at a quarter turn: beyond that the chord departs
  // far enough from the arc that the stops visibly drift off the stroke.
  const segments = buildArcSegments(0, 0, 10, 0, Math.PI, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 1);
  assert.strictEqual(segments.length, 2);
  assert.strictEqual(segments.every(segment => segment.strokeStyle.type === 'gradient'), true);
  // Consecutive chunks share a ramp colour at the join, which is what makes the chain read as one fade
  // rather than as a series of independent gradients.
  assert.strictEqual(segments[0].strokeStyle.stops[1].colour, segments[1].strokeStyle.stops[0].colour);
  // The offsets are true arc lengths, advanced by the NOMINAL chunk length rather than the overlapped
  // one, so a dash pattern stays continuous across the joins.
  assert.strictEqual(segments[0].offset, 0);
  assert.ok(Math.abs(segments[1].offset - 10 * (Math.PI / 2)) < 1e-9);
}
{
  // Chunks OVERLAP slightly at each join: adjacent sub-arcs that merely touch leave a hairline seam,
  // because two antialiased partial coverages do not add up to one. Each chunk starts early, and the
  // last also ends late, so the run has no seams and no ragged ends.
  const segments = buildArcSegments(0, 0, 10, 0, Math.PI, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 1);
  assert.ok(segments[0].startAngle < 0, 'the first chunk starts before the arc does');
  assert.ok(segments[1].startAngle < segments[0].endAngle, 'and chunks overlap at the join');
  assert.ok(segments[1].endAngle > Math.PI, 'the last chunk overshoots the end');
}
{
  // A PARTIAL transition is solid at each end with a fade across the middle: one solid segment, the
  // chunks, then the other solid segment -- in curve order, so the emitted list can be stroked in
  // sequence without sorting.
  const segments = buildArcSegments(0, 0, 10, 0, Math.PI, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 0.5);
  assert.strictEqual(segments[0].strokeStyle.type, 'solid');
  assert.strictEqual(segments[segments.length - 1].strokeStyle.type, 'solid');
  assert.strictEqual(segments[0].strokeStyle.colour, 'rgb(255,0,0)');
  assert.strictEqual(segments[segments.length - 1].strokeStyle.colour, 'rgb(0,0,255)');
  // The solid ends take a quarter of the sweep each: (1 - 0.5) / 2.
  assert.ok(Math.abs(segments[0].endAngle - Math.PI / 4) < 1e-12);
  // Offsets are strictly increasing along the arc.
  const offsets = segments.map(segment => segment.offset);
  assert.deepStrictEqual(offsets, [...offsets].sort((a, b) => a - b));
}
{
  // THE WHOLE SEGMENT LIST, pinned value by value, at a fixture where nothing is symmetric: the centre is
  // off the origin with x != y, the radius is 20 (not 1, so `radius *` factors show), the arc starts at
  // 0.5 rather than 0 (so `startAngle +` cannot be dropped), the sweep is 4.5 rad -- not a multiple of the
  // quarter-turn cap, so the chunk count is a genuine `ceil` -- and the transition is 0.4, not 0.5, where
  // `(1 - t) / 2` and `t / 2` happen to agree.
  //
  // Derivation: solidSweep = 4.5 * (1 - 0.4) / 2 = 1.35; blendSweep = 4.5 - 2 * 1.35 = 1.8; chunks =
  // ceil(1.8 / (pi/2)) = 2; chunkSweep = 0.9; overlap = 0.25 / 20 = 0.0125; chunkLength = 20 * 0.9 = 18.
  const close = (actual, expected, why) =>
    assert.ok(Math.abs(actual - expected) < 1e-9, `${why}: ${actual} != ${expected}`);
  const colours = ['rgb(20,60,140)', 'rgb(100,200,50)'];
  const segments = buildArcSegments(7, 3, 20, 0.5, 5, colours[0], colours[1], 0.8, false, 0.4);

  // Four segments: solid, chunk, chunk, solid. A count assertion is the one thing the earlier fixtures
  // never made for a partial transition, and both `blendSweep` mutants change it.
  assert.strictEqual(segments.length, 4);
  assert.deepStrictEqual(segments.map(segment => segment.strokeStyle.type),
    ['solid', 'gradient', 'gradient', 'solid']);

  // The leading solid run: the first colour, from the arc's start across `solidSweep`, at offset 0.
  close(segments[0].startAngle, 0.5, 'leading solid starts at the arc start');
  close(segments[0].endAngle, 1.85, 'and ends solidSweep later');
  assert.strictEqual(segments[0].strokeStyle.colour, 'rgb(20,60,140)');
  assert.strictEqual(segments[0].strokeStyle.opacity, 0.8);
  assert.strictEqual(segments[0].offset, 0);

  // Chunk 0 starts at `startAngle + solidSweep` MINUS the overlap, and runs one nominal chunk. Its offset
  // is the ARC LENGTH of the solid run -- radius * solidSweep = 27, not 1.35 -- which is the factor a
  // radius of 1 would hide.
  close(segments[1].startAngle, 1.85 - 0.0125, 'chunk 0 starts early by the seam overlap');
  close(segments[1].endAngle, 1.85 + 0.9, 'and ends on the nominal boundary, NOT extended');
  close(segments[1].offset, 27, 'radius * solidSweep');

  // Chunk 1 is the last, so it alone is extended past its nominal end. Its offset advances by the nominal
  // chunk length, not the overlapped one, so the offsets stay a true measure of distance.
  close(segments[2].startAngle, 1.85 + 0.9 - 0.0125, 'chunk 1 also starts early');
  close(segments[2].endAngle, 1.85 + 1.8 + 0.0125, 'the last chunk overshoots');
  close(segments[2].offset, 27 + 18, 'plus one nominal chunk length');

  // The trailing solid run: the second colour, ending AT the arc's end, starting `solidSweep` before it.
  close(segments[3].startAngle, 5 - 1.35, 'trailing solid is measured back from the arc END');
  close(segments[3].endAngle, 5, 'and finishes exactly there');
  assert.strictEqual(segments[3].strokeStyle.colour, 'rgb(100,200,50)');
  // The TRAILING solid's opacity was unasserted -- only the leading one's was -- so dropping the
  // opacity argument from the second `toColorAndOpacity` call survived. The two calls are separate
  // sites and neither covers the other.
  assert.strictEqual(segments[3].strokeStyle.opacity, 0.8);
  close(segments[3].offset, 27 + 18 + 18, 'two chunk lengths after the leading run');

  // The chunks CHAIN through the ramp: chunk i runs from ramp entry i to entry i + 1. The ramp itself is
  // pinned separately above, so this asserts the wiring rather than restating the interpolation.
  // (`toColorAndOpacity` re-emits each ramp entry as `rgb(...)` with the alpha folded into `opacity`.)
  assert.deepStrictEqual(interpolateColourRamp(colours, 2),
    ['rgb(20,60,140)', 'rgba(60,130,95,1)', 'rgba(100,200,50,1)']);
  assert.deepStrictEqual(segments[1].strokeStyle.stops.map(stop => stop.colour), ['rgb(20,60,140)', 'rgb(60,130,95)']);
  assert.deepStrictEqual(segments[2].strokeStyle.stops.map(stop => stop.colour), ['rgb(60,130,95)', 'rgb(100,200,50)']);
  // Each chunk's gradient spans its own full length: stops at 0 and 1, not inset.
  assert.deepStrictEqual(segments[1].strokeStyle.stops.map(stop => stop.offset), [0, 1]);
  assert.deepStrictEqual(segments[2].strokeStyle.stops.map(stop => stop.offset), [0, 1]);
  // And each chunk's gradient axis is the chord of ITS OWN angles about the arc's centre.
  const chord = pointOnCircle(7, 3, 20, segments[1].startAngle);
  close(segments[1].strokeStyle.direction.start.x, chord.x, 'chunk axis starts on the chunk');
  close(segments[1].strokeStyle.direction.start.y, chord.y, 'chunk axis starts on the chunk');
}
{
  // The SOLID FRACTION is `(1 - transition) / 2` of the sweep. Every earlier fixture used transition 0.5,
  // where that is numerically identical to `transition / 2` -- so the expression could be read either way.
  // At 0.25 the two differ: 0.375 of the sweep versus 0.125.
  const segments = buildArcSegments(0, 0, 10, 0, 4, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 0.25);
  assert.ok(Math.abs(segments[0].endAngle - 1.5) < 1e-9, '4 * 0.75 / 2');
}
{
  // The CHUNK COUNT is a `ceil`, and it takes a sweep that is not a whole number of quarter turns to show
  // it: 2 rad over a cap of pi/2 is 1.27 chunks, so 2. Rounding down or to nearest both give 1, and a
  // half-turn fixture -- exactly 2 -- agrees with all three.
  const segments = buildArcSegments(0, 0, 10, 0, 2, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 1);
  assert.strictEqual(segments.length, 2, 'ceil(2 / (pi/2))');
  // The two chunks split the sweep EVENLY, so the cap is a maximum rather than a fixed size.
  assert.ok(Math.abs(segments[1].endAngle - segments[1].startAngle - 1 - 2 * 0.025) < 1e-9);
}
{
  // The seam overlap is a fixed number of PIXELS converted to radians, so it goes as 1 / radius: a wide arc
  // overlaps by a smaller angle than a tight one. Multiplying by the radius instead is the same at radius
  // 1 and wrong everywhere else, and both radii used above happened to make it look plausible.
  const wide = buildArcSegments(0, 0, 100, 0, Math.PI, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 1);
  assert.ok(Math.abs(wide[0].startAngle + 0.0025) < 1e-12, '0.25 / 100');
  const tight = buildArcSegments(0, 0, 5, 0, Math.PI, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 1);
  assert.ok(Math.abs(tight[0].startAngle + 0.05) < 1e-12, '0.25 / 5');
}
{
  // A NEGATIVE transition is NOT the hard-edge case: the test is `=== 0`, not `<= 0`. It falls through to
  // the general path, which is solid at both ends -- nonsense geometry for a nonsense input, but it must
  // not be silently reinterpreted as a hard edge, which would hide the bad option value.
  const segments = buildArcSegments(0, 0, 10, 0, Math.PI, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, -0.5);
  assert.strictEqual(segments[0].strokeStyle.type, 'solid', 'not the single-gradient hard edge');
}
{
  // `reversed` swaps the colour order, used when the link is drawn against its natural direction. The
  // geometry is untouched -- only which end is which.
  const forward = buildArcSegments(0, 0, 10, 0, Math.PI, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 0.5);
  const reversed = buildArcSegments(0, 0, 10, 0, Math.PI, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, true, 0.5);
  assert.strictEqual(reversed[0].strokeStyle.colour, 'rgb(0,0,255)');
  assert.strictEqual(forward[0].startAngle, reversed[0].startAngle, 'same geometry');
}

/** An arc primitive. */
const arcShape = (over = {}) => ({
  type: PrimitiveType.arc, x: 0, y: 0, r: 50, startAngle: 0, endAngle: Math.PI / 2,
  width: 3, colour: 'rgb(255,0,0)', lineStyle: 'solid', flowVelocity: 0, offset: 1,
  anchorIndex: -1, itemPrimitives: itemOf(), ...over,
});

{
  // A SINGLE-COLOUR arc is one segment, carrying the whole sweep. The renderer still wraps it in the
  // segment list, so the backend has one code path for both cases.
  const emit = collector();
  renderArc(arcShape(), view, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(emit.commands.length, 1);
  const [command] = emit.commands;
  assert.deepStrictEqual([command.x, command.y, command.r], [0, 0, 50]);
  assert.strictEqual(command.strokeWidth, 3);
  assert.strictEqual(command.segments.length, 1);
  assert.strictEqual(command.segments[0].strokeStyle.type, 'solid');
  assert.strictEqual(command.segments[0].offset, 0);
}
{
  // A TWO-COLOUR arc is decomposed. The command is otherwise identical, which is what lets the backend
  // stroke both cases with one function.
  // A quarter turn is exactly the chunk cap, so a full-transition quarter arc is still ONE segment --
  // but a gradient one rather than a solid.
  const quarter = collector();
  renderArc(arcShape({ colour2: 'rgb(0,0,255)' }), view, false, 1, 1, quarter, { linkStyle: { transition: 1 } }, 1, 0);
  assert.strictEqual(quarter.commands[0].segments.length, 1);
  assert.strictEqual(quarter.commands[0].segments[0].strokeStyle.type, 'gradient');
  // A half turn exceeds it and is split.
  const half = collector();
  renderArc(arcShape({ colour2: 'rgb(0,0,255)', endAngle: Math.PI }), view, false, 1, 1, half, { linkStyle: { transition: 1 } }, 1, 0);
  assert.strictEqual(half.commands[0].segments.length, 2);
}
{
  // Under the skewed viewport, every quantity in the command goes through a DIFFERENT transform: the centre
  // through `x` and `y`, the radius through `worldToViewDistance`, the width through `w` -- or `sw` on the
  // shadow pass. With `createUnboundedViewport(1)` all five are the identity and the arc's centre sat at
  // the origin, so swapping x with y, reading the wrong scratch slot, or scaling the radius as a position
  // were all invisible.
  const emit = collector();
  renderArc(arcShape({ x: 1, y: 2, r: 4, width: 3 }), rectView, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  const [command] = emit.commands;
  assert.strictEqual(command.x, 32, 'x: 2 * 1 + 30');
  assert.strictEqual(command.y, 15, 'y: 5 * 2 + 5');
  assert.strictEqual(command.r, 44, 'a DISTANCE: 11 * 4, with no translation');
  assert.strictEqual(command.strokeWidth, 9, 'w: 3 * 3');
  const shadow = collector();
  renderArc(arcShape({ x: 1, y: 2, r: 4, width: 3, shadowColour: 'rgb(1,2,3)' }), rectView, true, 1, 1, shadow,
    { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(shadow.commands[0].strokeWidth, 27, 'sw: 9 * 3');
  // The same VIEW centre is what reaches `buildArcSegments`, so each sub-arc's gradient axis is a chord of
  // the arc as drawn. Every two-colour fixture sat at the origin, where the centre's two arguments are
  // interchangeable all the way down.
  const split = collector();
  renderArc(arcShape({ x: 1, y: 2, r: 4, colour2: 'rgb(0,0,255)' }), rectView, false, 1, 1, split,
    { linkStyle: { transition: 1 } }, 1, 0);
  const axis = split.commands[0].segments[0].strokeStyle.direction;
  const expected = pointOnCircle(32, 15, 44, split.commands[0].segments[0].startAngle);
  assert.ok(Math.abs(axis.start.x - expected.x) < 1e-9, 'chord about the VIEW centre, x first');
  assert.ok(Math.abs(axis.start.y - expected.y) < 1e-9);
}
{
  // The ADAPTIVE FLOOR, at a zoom where `detailForScale` is not 1. At scale 1 -- every fixture above -- both
  // branches of the conditional give 1 and the whole thing is inert.
  const lowZoom = { ...createUnboundedViewport(1), getZoomScale: () => 0.01 };
  const faint = collector();
  renderArc(arcShape({ width: 0.1 }), lowZoom, false, 1, 1, faint, { zoom: { adaptiveStyling: true }, linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(faint.commands[0].strokeWidth, 0.2, 'floored at the detail level');
  const fixed = collector();
  renderArc(arcShape({ width: 0.1 }), lowZoom, false, 1, 1, fixed, { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(fixed.commands[0].strokeWidth, 1, 'and at 1 without adaptive styling');
}
{
  // CULLING an arc. The stroke straddles the arc, so the reach is `radius + strokeWidth` -- the FULL width,
  // not half of it -- and each side compares the NEAR edge of that reach. Under the unbounded viewport this
  // whole block was dead: `viewport.width()` is Infinity and no comparison can fire.
  //
  // Under `rectCullView`: centreX = 2x + 30, centreY = 5y + 5, radius = r, strokeWidth = 3 * width. With
  // r = 10 and width = 1 the reach is 13. The right edge is 200 and the bottom is 150, and they DIFFER.
  const arcAt = (x, y, options) => {
    const emit = collector();
    renderArc(arcShape({ x, y, r: 10, width: 1 }), rectCullView, false, 1, 1, emit, { ...options, linkStyle: { transition: 0.5 } }, 1, 0);
    return emit.commands.length;
  };
  assert.strictEqual(arcAt(0, 0, cullingOn), 1, 'on screen');
  // Clear of the LEFT: centreX = -20, so even the right edge of the reach (-7) is off screen.
  assert.strictEqual(arcAt(-25, 0, cullingOn), 0);
  // The left test compares the NEAR edge `centreX + reach`. At centreX = 5 the far edge is at -8, which is
  // negative -- so a test written `centreX - reach < 0` culls an arc that is plainly visible.
  assert.strictEqual(arcAt(-12.5, 0, cullingOn), 1, 'the near edge is what decides');
  // EXACTLY touching: centreX + reach == 0, strict `<`, so it is drawn.
  assert.strictEqual(arcAt(-21.5, 0, cullingOn), 1, 'centreX + reach == 0 is drawn');
  // Clear of the RIGHT: centreX = 230, near edge 217 > 200.
  assert.strictEqual(arcAt(100, 0, cullingOn), 0);
  // Near the right: centreX = 195, near edge 182 is inside, far edge 208 is not -- so the far-edge form
  // culls a visible arc here too.
  assert.strictEqual(arcAt(82.5, 0, cullingOn), 1);
  // EXACTLY touching the right: centreX - reach == 200.
  assert.strictEqual(arcAt(91.5, 0, cullingOn), 1, 'centreX - reach == right is drawn');
  // Clear of the TOP: centreY = -20 while centreX stays at 30, so a vertical test that reads centreX
  // instead fails to cull.
  assert.strictEqual(arcAt(0, -5, cullingOn), 0);
  // Clear of the BOTTOM: centreY = 180, near edge 167 -- past the bottom at 150 but NOT past the right at
  // 200, so a test comparing against `width()` misses it.
  assert.strictEqual(arcAt(0, 35, cullingOn), 0);
  // THE STROKE WIDTH IS PART OF THE REACH. At centreX = -12 the arc alone (radius 10) is off screen, and it
  // is the stroke that brings it back: 10 + 3 = 13 > 12. Half the stroke, or the radius alone, both cull it.
  assert.strictEqual(arcAt(-21, 0, cullingOn), 1, 'kept by the stroke width alone');
  // And culling is opt-in: the flag itself is read, not merely `_rendering`.
  assert.strictEqual(arcAt(100, 0, { _rendering: { canvasSkipItemsOutOfView: false } }), 1);
}
{
  // A FLOW arc's direction comes from `sign(shape.offset)`, unlike `renderLine` which hardcodes +1. Every
  // fixture used offset 1, so both the `sign` call and its argument were unpinned.
  const forward = collector();
  renderArc(arcShape({ lineStyle: 'flow', flowVelocity: 5, offset: 1 }), view, false, 1, 1, forward,
    { linkStyle: { transition: 0.5 } }, 1, 1000);
  const backward = collector();
  renderArc(arcShape({ lineStyle: 'flow', flowVelocity: 5, offset: -1 }), view, false, 1, 1, backward,
    { linkStyle: { transition: 0.5 } }, 1, 1000);
  assert.notStrictEqual(forward.commands[0].dashing.dashOffset, backward.commands[0].dashing.dashOffset,
    'the offset sign reverses the flow');
  // A ZERO offset gives sign 0, a third distinct phase -- so the direction is genuinely three-valued and
  // cannot be replaced by a constant.
  const still = collector();
  renderArc(arcShape({ lineStyle: 'flow', flowVelocity: 5, offset: 0 }), view, false, 1, 1, still,
    { linkStyle: { transition: 0.5 } }, 1, 1000);
  const phases = [forward, backward, still].map(each => each.commands[0].dashing.dashOffset);
  assert.strictEqual(new Set(phases).size, 3, 'three signs, three phases');
  // And pinned ABSOLUTELY, not just as three distinct values: a negated sign permutes the set without
  // changing it, so the forward phase has to be nailed down. -44.27 is the offset a velocity of +5 gives
  // at t = 1000 for this arc length; the zero-flow phase of -29.27 is the midpoint the other two sit
  // either side of, so the ordering is what encodes the direction.
  assert.ok(Math.abs(phases[0] + 44.269908169872416) < 1e-9, 'forward');
  assert.ok(Math.abs(phases[1] + 14.269908169872416) < 1e-9, 'backward');
  assert.ok(Math.abs(phases[2] + 29.269908169872416) < 1e-9, 'still');
}
{
  // WHICH END IS WHICH on a two-colour arc, and the `reversed` flag that decides it: `shape.offset < 0`.
  // Every arc fixture had offset 1, so the flag was constant and the colour order unpinned.
  const options = { linkStyle: { transition: 0.5 } };
  const forward = collector();
  renderArc(arcShape({ colour2: 'rgb(0,0,255)', offset: 1 }), view, false, 1, 1, forward, options, 1, 0);
  assert.strictEqual(forward.commands[0].segments[0].strokeStyle.colour, 'rgb(255,0,0)', "the shape's colour first");
  const reversed = collector();
  renderArc(arcShape({ colour2: 'rgb(0,0,255)', offset: -1 }), view, false, 1, 1, reversed, options, 1, 0);
  assert.strictEqual(reversed.commands[0].segments[0].strokeStyle.colour, 'rgb(0,0,255)', 'a negative offset swaps them');
  // The boundary is STRICT: offset 0 is not reversed. An arc with no offset is drawn in its natural
  // direction, which is the common case for a straightened link.
  const zero = collector();
  renderArc(arcShape({ colour2: 'rgb(0,0,255)', offset: 0 }), view, false, 1, 1, zero, options, 1, 0);
  assert.strictEqual(zero.commands[0].segments[0].strokeStyle.colour, 'rgb(255,0,0)');
}
{
  // A SHADOW is never decomposed, even for a two-colour arc: the shadow is one silhouette, and its segment
  // list is the single solid fallback. `!isShadow` is the first conjunct and no shadow fixture had a
  // second colour.
  const emit = collector();
  renderArc(arcShape({ colour2: 'rgb(0,0,255)', shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, emit,
    { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(emit.commands[0].segments.length, 1);
  assert.strictEqual(emit.commands[0].segments[0].strokeStyle.type, 'solid');
  assert.strictEqual(emit.commands[0].segments[0].strokeStyle.colour, 'rgb(1,2,3)');
}
{
  // The SINGLE-SEGMENT fallback carries the arc's own angles, in order, and a LAYER OPACITY of 1 when the
  // shape belongs to no dimmed layer. Both were unasserted: the fallback's angles never checked at all, and
  // `combined === null ? 1 : combined` never exercised with a real layer opacity.
  const emit = collector();
  renderArc(arcShape({ startAngle: 0.5, endAngle: 2.5 }), view, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.deepStrictEqual([emit.commands[0].segments[0].startAngle, emit.commands[0].segments[0].endAngle], [0.5, 2.5]);
  assert.strictEqual(emit.commands[0].segments[0].strokeStyle.opacity, 1, 'no layer, full opacity');
  const dimmed = collector();
  renderArc(arcShape({ itemPrimitives: itemOf({ bg: true }) }), view, false, 0.25, 1, dimmed,
    { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(dimmed.commands[0].segments[0].strokeStyle.opacity, 0.25, 'the background layer dims it');
}
{
  // A dashed arc's pattern is fitted to the ARC LENGTH (`r * sweep`), which is what a dash pattern has
  // to tile. Using the chord or the sweep in radians would misfit every curved link in the chart.
  const emit = collector();
  renderArc(arcShape({ lineStyle: 'dashed' }), view, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  const { dashing } = emit.commands[0];
  const arcLength = 50 * (Math.PI / 2);
  const repeats = Math.round((arcLength - dashing.dash) / (dashing.dash + dashing.gap));
  assert.ok(Math.abs((repeats + 1) * dashing.dash + repeats * dashing.gap - arcLength) < 1e-9);
}
{
  // Unlike `renderLine`, the arc's shadow path guards on `colour && shadowColour` -- an arc with no
  // colour of its own is not drawn, so it casts no shadow either. This is the correct sibling of the
  // defect pinned above.
  const emit = collector();
  renderArc(arcShape({ colour: undefined, shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(emit.commands.length, 0, 'no colour, no shadow');
  const proper = collector();
  renderArc(arcShape({ shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, proper, { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(proper.commands[0].segments[0].strokeStyle.colour, 'rgb(1,2,3)');
  assert.strictEqual(proper.commands[0].dashing, undefined, 'shadows are never dashed');
}
{
  // A ZERO-RADIUS arc does not throw, either as a single colour or decomposed -- the two-colour path
  // divides by the radius to convert the pixel overlap into radians, so this is the case that would
  // produce Infinity rather than an exception.
  const single = collector();
  assert.doesNotThrow(() => renderArc(arcShape({ r: 0 }), view, false, 1, 1, single, { linkStyle: { transition: 0.5 } }, 1, 0));
  assert.strictEqual(single.commands[0].r, 0);
  const split = collector();
  assert.doesNotThrow(() => renderArc(arcShape({ r: 0, colour2: 'rgb(0,0,255)' }), view, false, 1, 1, split, { linkStyle: { transition: 1 } }, 1, 0));
  assert.strictEqual(split.commands.length, 1, 'still emitted, with degenerate geometry');
}
{
  // A ZERO-SWEEP arc -- both angles equal -- likewise does not throw.
  const emit = collector();
  assert.doesNotThrow(() => renderArc(arcShape({ startAngle: 1, endAngle: 1, lineStyle: 'dashed' }), view, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0));
  assert.strictEqual(emit.commands.length, 1);
}

/* ------------------------------------------ arcRendering: gaps found by mutation (wave 8) ------ */

{
  // CHANNEL ROUNDING, on channels whose deltas are FRACTIONAL. Every ramp fixture above uses deltas of
  // 20, 35 and -22.5 -- the first two are integers, so `Math.floor` and `Math.ceil` agree on red and
  // green at every step, and only blue could see the difference. Replacing red's floor with ceil
  // therefore survived. Here all three deltas are fractional (2.5, 6.25, 11.25), so each channel's
  // rounding is separately observable, and the three channels stay distinct at every step.
  assert.deepStrictEqual(interpolateColourRamp(['rgb(10,20,30)', 'rgb(20,45,75)'], 4), [
    'rgb(10,20,30)',
    'rgba(12,26,41,1)',
    'rgba(15,32,52,1)',
    'rgba(17,38,63,1)',
    'rgba(20,45,75,1)',
  ]);
}
{
  // THE HARD-EDGE SEGMENT'S GRADIENT AXIS. The transition-0 block above asserts the stop offsets and the
  // segment's angles, but never the axis, and the fixture ran from 0 to pi about the origin -- where
  // swapping the two axis ends is a reflection through the centre and leaves both stops at plausible
  // points. Off-centre with an asymmetric sweep, the swap is visible.
  const segments = buildArcSegments(7, 3, 20, 0.5, 2, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, false, 0);
  assert.strictEqual(segments.length, 1);
  assert.deepStrictEqual(segments[0].strokeStyle.direction, {
    start: pointOnCircle(7, 3, 20, 0.5),
    end: pointOnCircle(7, 3, 20, 2),
  });
}
{
  // THE BOTTOM CULL BOUNDARY, exactly. The culling block above lands on the LEFT, RIGHT and TOP edges
  // exactly but only overshoots the bottom, so `>` and `>=` were indistinguishable there. Under
  // `rectCullView` the bottom edge is 150; with r = 12 and width = 1 the reach is 12 + 3 = 15, so
  // `centreY - reach === 150` needs centreY = 165, i.e. y = 32 -- chosen so every intermediate value is
  // exactly representable and the boundary is hit rather than approached. Strict `>`, so it is drawn.
  const emit = collector();
  renderArc(arcShape({ x: 0, y: 32, r: 12, width: 1 }), rectCullView, false, 1, 1, emit,
    { ...cullingOn, linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(emit.commands.length, 1, 'centreY - reach == bottom is drawn');
  // And one world unit further down culls, which is what keeps the assertion above from passing vacuously.
  const past = collector();
  renderArc(arcShape({ x: 0, y: 33, r: 12, width: 1 }), rectCullView, false, 1, 1, past,
    { ...cullingOn, linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(past.commands.length, 0);
}
{
  // THE LAYER OPACITY REACHES A DECOMPOSED ARC. Every two-colour fixture ran at full opacity, so the
  // `opacity` argument into `buildArcSegments` could be replaced by the constant 1 -- which would make
  // every two-colour link ignore layer dimming while every single-colour one obeyed it. Asserted on both
  // the solid ends and the gradient chunk, because they fold the opacity in at different sites
  // (`toColorAndOpacity` directly, versus through `arcGradient`).
  const emit = collector();
  renderArc(arcShape({ colour2: 'rgb(0,0,255)', itemPrimitives: itemOf({ bg: true }) }),
    view, false, 0.25, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  const { segments } = emit.commands[0];
  assert.deepStrictEqual(segments.map(segment => segment.strokeStyle.type), ['solid', 'gradient', 'solid']);
  assert.strictEqual(segments[0].strokeStyle.opacity, 0.25, 'leading solid dimmed');
  assert.strictEqual(segments[2].strokeStyle.opacity, 0.25, 'trailing solid dimmed');
  assert.deepStrictEqual(segments[1].strokeStyle.stops.map(stop => stop.opacity), [0.25, 0.25],
    'and every gradient stop too');
}

// ============================================================ bezierRendering
{
  // Projection onto a ray: how far up the gradient axis a colour stop belongs. A point already on the
  // ray projects to itself; one perpendicular to it projects to the origin.
  assert.deepStrictEqual(projectOntoRay(5, 0, 0, 0, 0), { x: 5, y: 0 });
  const perpendicular = projectOntoRay(0, 7, 0, 0, 0);
  assert.ok(Math.abs(perpendicular.x) < 1e-12 && Math.abs(perpendicular.y) < 1e-12);
  // A point behind the origin projects to a NEGATIVE position along the ray, which is what lets the
  // caller detect an axis too short to reach a stop.
  assert.ok(projectOntoRay(-3, 0, 0, 0, 0).x < 0);
}
{
  // COINCIDENT STOPS -- the degenerate blend band, `transition` 0 -- mean the colour changes abruptly.
  // The second stop is the first, nothing is extended, and `undrawnFrac` is 0.
  const { gradient, undrawnFrac } = buildTangentGradient(
    0, 0, 10, 0, 0, 5, 0, true, 5, 0, 1, 'rgb(255,0,0)', 'rgb(0,0,255)', 1,
  );
  assert.strictEqual(undrawnFrac, 0);
  assert.deepStrictEqual(gradient.stops.map(stop => stop.offset), [0.5, 0.5]);
  assert.deepStrictEqual(gradient.direction, { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } });
}
{
  // A band that FITS inside the axis leaves the axis alone, and the stops land at their projected
  // fractions of it. Offsets are clamped to 1, since a canvas gradient rejects anything beyond.
  const { gradient, undrawnFrac } = buildTangentGradient(
    0, 0, 10, 0, 0, 2, 0, true, 8, 0, 1, 'rgb(255,0,0)', 'rgb(0,0,255)', 1,
  );
  assert.strictEqual(undrawnFrac, 0);
  assert.deepStrictEqual(gradient.stops.map(stop => stop.offset), [0.2, 0.8]);
  assert.strictEqual(gradient.stops[0].colour, 'rgb(255,0,0)', 'first half: colour then colour2');
  assert.strictEqual(gradient.stops[1].colour, 'rgb(0,0,255)');
}
{
  // A band that OVERRUNS the axis extends the axis to reach it and reports the shortfall, so the caller
  // can lay a second gradient over the remainder along the neighbouring cubic's chord.
  const { gradient, undrawnFrac } = buildTangentGradient(
    0, 0, 4, 0, 0, 0, 0, true, 8, 0, 1, 'rgb(255,0,0)', 'rgb(0,0,255)', 1,
  );
  assert.ok(undrawnFrac > 0, 'the shortfall is reported');
  assert.strictEqual(undrawnFrac, 0.5, '(8 wanted - 4 available) / 8');
  assert.strictEqual(gradient.direction.end.x, 8, 'the far end moved out to the stop');
}
{
  // `isFirstHalf` decides WHICH END MOVES: the far end for the first half of a curve, the NEAR end for
  // the second, since the gradient runs outwards from the midpoint in both cases. It also swaps the
  // stop colours, so the fade always runs colour -> colour2 along the curve.
  const second = buildTangentGradient(
    10, 0, 14, 0, 0, 20, 0, false, 30, 0, 1, 'rgb(255,0,0)', 'rgb(0,0,255)', 1,
  );
  assert.strictEqual(second.gradient.stops[0].colour, 'rgb(0,0,255)', 'second half starts at colour2');
  assert.strictEqual(second.gradient.stops[1].colour, 'rgb(255,0,0)');
}
{
  // `divisor` scales the stop separation: the caller passes 0.5 when it has only HALF the blend band and
  // wants it doubled, exploiting the band's symmetry about the midpoint.
  const whole = buildTangentGradient(0, 0, 20, 0, 0, 0, 0, true, 4, 0, 1, 'rgb(0,0,0)', 'rgb(1,1,1)', 1);
  const halved = buildTangentGradient(0, 0, 20, 0, 0, 0, 0, true, 4, 0, 0.5, 'rgb(0,0,0)', 'rgb(1,1,1)', 1);
  assert.strictEqual(halved.gradient.stops[1].offset, 2 * whole.gradient.stops[1].offset);
}
{
  // FIXTURE SYMMETRY BROKEN. Every `buildTangentGradient` case above uses `angle` 0 with every point on
  // the x axis and the axis starting at the origin. That fixture cannot see four separate defects:
  // `cos(bearing + angle)` for `cos(bearing - angle)` (identical at angle 0); projecting from the axis
  // END rather than its START (a projection of a collinear point onto its own line is the point itself,
  // whichever point on the line you measure from); a coincident-stop guard testing `!==` instead of
  // `===` (needs stopA and stopB to differ in BOTH coordinates, never true when every y is 0); and
  // measuring the band from the axis start rather than from the first stop (identical when the first
  // stop IS the axis start). So: a non-zero angle, an axis not through the origin, and a stopB off the
  // axis in both coordinates. Expected values are the whole observable return, so any drift shows.
  const general = buildTangentGradient(
    1, 2, 11, 5, 0.6, 3, 9, true, 7, 4, 1, 'rgb(255,0,0)', 'rgb(0,0,255)', 1,
  );
  assert.strictEqual(general.undrawnFrac, 0, 'this band fits, so nothing is extended');
  assert.strictEqual(general.gradient.direction.start.x, 1);
  assert.strictEqual(general.gradient.direction.start.y, 2);
  // The axis end is the PROJECTION of (11, 5) onto the ray, not (11, 5) itself.
  assert.ok(Math.abs(general.gradient.direction.end.x - 9.209847401334208) < 1e-9, 'axis end x');
  assert.ok(Math.abs(general.gradient.direction.end.y - 7.616658798121122) < 1e-9, 'axis end y');
  // Both offsets are strictly interior and distinct, so an unclamped or swapped one is visible. A
  // coincident-stop misfire would make them equal.
  assert.ok(Math.abs(general.gradient.stops[0].offset - 0.5632862986723023) < 1e-9, 'first stop offset');
  assert.ok(Math.abs(general.gradient.stops[1].offset - 0.6113526968335095) < 1e-9, 'second stop offset');
  assert.notStrictEqual(general.gradient.stops[0].offset, general.gradient.stops[1].offset);
}
{
  // The same skewed geometry with the axis too SHORT, which is the only branch where `wanted` and
  // `available` are read. Both are measured from the FIRST STOP, not from the axis start -- the fixtures
  // above put the first stop exactly on the axis start, which makes the two indistinguishable. Here the
  // first stop is well away from it, so either substitution changes the shortfall.
  const overrun = buildTangentGradient(
    1, 2, 4, 3, 0.6, 3, 9, true, 30, 20, 1, 'rgb(255,0,0)', 'rgb(0,0,255)', 1,
  );
  assert.ok(Math.abs(overrun.undrawnFrac - 0.9100716742656155) < 1e-9, 'the exact shortfall');
  // The FAR end moved out to the second stop, since this is the first half.
  assert.ok(Math.abs(overrun.gradient.direction.end.x - 29.142539213616804) < 1e-9);
  assert.ok(Math.abs(overrun.gradient.direction.end.y - 21.253346956234715) < 1e-9);
  assert.strictEqual(overrun.gradient.direction.start.x, 1, 'the near end did not move');
  assert.ok(Math.abs(overrun.gradient.stops[0].offset - 0.1643239979256882) < 1e-9);
  assert.strictEqual(overrun.gradient.stops[1].offset, 1, 'the stop sits at the extended end');

  // And the mirror: for the SECOND half the NEAR end moves instead, so the axis runs backwards and the
  // colours are swapped. Asserted on skewed geometry because a collinear fixture cannot tell the two
  // ends apart once both are on one line through the origin.
  const second = buildTangentGradient(
    1, 2, 4, 3, 0.6, 3, 9, false, 30, 20, 1, 'rgb(255,0,0)', 'rgb(0,0,255)', 1,
  );
  assert.ok(Math.abs(second.undrawnFrac - 0.8033639861407964) < 1e-9);
  assert.ok(Math.abs(second.gradient.direction.start.x - 29.142539213616804) < 1e-9, 'near end moved');
  assert.ok(Math.abs(second.gradient.direction.end.x - 3.509556174698624) < 1e-9, 'far end untouched');
  assert.strictEqual(second.gradient.stops[0].colour, 'rgb(0,0,255)');
  assert.strictEqual(second.gradient.stops[1].colour, 'rgb(255,0,0)');
}
{
  // THE EXTENSION BOUNDARY IS STRICT: `available < wanted`. Equality must NOT extend. Built so the two
  // are exactly equal AND the second stop is on the OPPOSITE side of the first stop from the axis end --
  // equal distances, different points -- because when they coincide the extension is a no-op and the
  // boundary is unobservable. axisStart 0, axisEnd 2, firstStop 4, secondStop 6: wanted 2, available 2.
  const atBoundary = buildTangentGradient(
    0, 0, 2, 0, 0, 4, 0, true, 6, 0, 1, 'rgb(255,0,0)', 'rgb(0,0,255)', 1,
  );
  assert.strictEqual(atBoundary.undrawnFrac, 0);
  assert.strictEqual(atBoundary.gradient.direction.end.x, 2, 'the axis was NOT extended at equality');
  // Both stops project beyond the un-extended axis, so both clamp to 1. Extending would move the far end
  // out to 6 and pull the first offset down to 4/6, which is what distinguishes `<=` from `<`.
  assert.deepStrictEqual(atBoundary.gradient.stops.map(stop => stop.offset), [1, 1]);
}
{
  // A SINGLE CUBIC yields exactly one style: the whole blend band sits inside it, so one gradient laid
  // along the tangent at the midpoint covers everything.
  const xs = [0, 10, 20, 30];
  const ys = [0, 10, 10, 0];
  const styles = buildBezierGradients(xs, ys, 0.5, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, 0.5);
  assert.strictEqual(styles.length, 1);
  assert.strictEqual(styles[0].type, 'gradient');
  // The axis runs between the cubic's own endpoints, projected onto the midpoint tangent.
  assert.deepStrictEqual(styles[0].direction.start, { x: 0, y: 0 });
  assert.strictEqual(styles[0].stops.length, 2);
  assert.ok(styles[0].stops[0].offset <= styles[0].stops[1].offset, 'stops in order');
}
{
  // CORRUPTION FIX PINNED (GAPS.md §2): four `ys` references inside the fallback branches had been
  // replaced by string literals, so `Math.atan2(-NaN, …)` gave the gradient axis no direction and the
  // whole style came out unusable. Any style produced for a SPLIT curve must therefore be free of NaN --
  // that is the property the corruption violated, whichever branch is taken.
  const xs = [0, 10, 20, 30, 40, 50, 60];
  const ys = [0, 20, 20, 0, -20, -20, 0];
  for (const midpoint of [0.5, 1, 1.5]) {
    const styles = buildBezierGradients(xs, ys, midpoint, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, 1);
    assert.ok(styles.length >= 1 && styles.length <= 2, `midpoint ${midpoint}: one or two styles`);
    for (const style of styles) {
      if (style.type !== 'gradient') continue;
      for (const value of [style.direction.start.x, style.direction.start.y,
        style.direction.end.x, style.direction.end.y, ...style.stops.map(stop => stop.offset)]) {
        assert.ok(Number.isFinite(value), `midpoint ${midpoint}: finite gradient geometry`);
      }
    }
  }
}
{
  // A band confined to one cubic of a SPLIT curve pushes a SOLID style for the other half, so the far
  // half is a flat colour rather than part of the fade. Styles stay in curve order either way.
  const xs = [0, 10, 20, 30, 40, 50, 60];
  const ys = [0, 0, 0, 0, 0, 0, 0];
  const styles = buildBezierGradients(xs, ys, 0.5, 'rgb(255,0,0)', 'rgb(0,0,255)', 1, 0.1);
  assert.strictEqual(styles.length, 2);
  assert.strictEqual(styles[1].type, 'solid');
  assert.strictEqual(styles[1].colour, 'rgb(0,0,255)', 'the far half is the end colour');
}
/**
 * FIXTURE SYMMETRY BROKEN, part two. The three `buildBezierGradients` cases above use a cubic that is
 * SYMMETRIC about its midpoint (`ys` [0, 10, 10, 0]) or a curve with every `ys` ZERO, and they assert
 * shape -- style count, type, stop ordering, finiteness -- rather than geometry. Between them that let
 * nineteen mutants live: the band fractions could be swapped or re-halved, the tangent's atan2 arguments
 * swapped, `ys` read as `xs` in three places, the gradient's own stops swapped, its divisor changed, its
 * colours swapped, its axis end index changed, and every comparison in the branch selector moved.
 *
 * These curves are asymmetric in both axes and share no coordinate between `xs` and `ys`, opacity is
 * 0.8 rather than 1, and the whole returned geometry is asserted.
 */
const ASYM_CUBIC_XS = [3, 8, 40, 50];
const ASYM_CUBIC_YS = [-4, 30, -10, 20];
const ASYM_SPLIT_XS = [0, 10, 25, 30, 45, 55, 70];
const ASYM_SPLIT_YS = [0, 20, 5, -10, 25, 40, 15];
/** Asserts a gradient style's axis and stops against exact expected values. */
const assertGradientStyle = (style, expected, why) => {
  assert.strictEqual(style.type, 'gradient', `${why}: is a gradient`);
  const actual = [style.direction.start.x, style.direction.start.y,
    style.direction.end.x, style.direction.end.y,
    style.stops[0].offset, style.stops[1].offset];
  for (let at = 0; at < expected.length; at++) {
    assert.ok(Math.abs(actual[at] - expected[at]) < 1e-9,
      `${why}: value ${at} was ${actual[at]}, expected ${expected[at]}`);
  }
};

{
  // A SINGLE ASYMMETRIC CUBIC. The axis starts at the cubic's own first control point -- (3, -4), not the
  // origin -- and ends at the projection of the LAST control point onto the midpoint tangent. The two
  // offsets are interior, unequal, and neither is the other's complement, so swapping the band's start
  // and end fractions, halving one again, swapping the tangent's atan2 arguments, or reading `ys` where
  // `xs` was meant all change at least one of these six numbers.
  const [style] = buildBezierGradients(
    ASYM_CUBIC_XS, ASYM_CUBIC_YS, 0.5, 'rgb(255,0,0)', 'rgb(0,0,255)', 0.8, 0.4,
  );
  assertGradientStyle(style,
    [3, -4, 43.47883638602433, -12.198245344004926, 0.17866176028837483, 0.734474316611595],
    'single asymmetric cubic');
  // Opacity is 0.8 in BOTH stops: a fixture at opacity 1 cannot tell a dropped opacity argument from a
  // kept one, which has already bitten this suite seven times elsewhere.
  assert.deepStrictEqual(style.stops.map(stop => stop.opacity), [0.8, 0.8]);
  assert.deepStrictEqual(style.stops.map(stop => stop.colour), ['rgb(255,0,0)', 'rgb(0,0,255)'],
    'colour then colour2, since this is the first half');
}
{
  // A SPLIT CURVE with the band CONFINED to the cubic containing the midpoint, on both sides of the join.
  // With the midpoint in the FIRST cubic the gradient comes first and the second half is a flat colour2;
  // with it in the SECOND, a flat colour comes first. That ordering is the whole point of the two solid
  // pushes, and the values pin which control points each axis is built from.
  const firstCubic = buildBezierGradients(
    ASYM_SPLIT_XS, ASYM_SPLIT_YS, 0.5, 'rgb(255,0,0)', 'rgb(0,0,255)', 0.8, 0.1,
  );
  assert.deepStrictEqual(firstCubic.map(style => style.type), ['gradient', 'solid']);
  assertGradientStyle(firstCubic[0],
    [0, 0, 27.169811320754718, -15.09433962264151, 0.28719140625000017, 0.5444257812500002],
    'split, midpoint in the first cubic');
  assert.deepStrictEqual(firstCubic[1], { type: 'solid', colour: 'rgb(0,0,255)', opacity: 0.8 });

  const secondCubic = buildBezierGradients(
    ASYM_SPLIT_XS, ASYM_SPLIT_YS, 1.5, 'rgb(255,0,0)', 'rgb(0,0,255)', 0.8, 0.1,
  );
  assert.deepStrictEqual(secondCubic.map(style => style.type), ['solid', 'gradient']);
  assert.deepStrictEqual(secondCubic[0], { type: 'solid', colour: 'rgb(255,0,0)', opacity: 0.8 },
    'the leading solid is the START colour, not the end one');
  // The axis starts at index 3 -- the JOIN -- because `midCubic` selects the second cubic. That index is
  // what a `midpoint <= 1` boundary or swapped ternary arms would get wrong.
  assertGradientStyle(secondCubic[1],
    [30, -10, 66.58536585365854, 19.268292682926834, 0.6195874999999998, 0.8482374999999999],
    'split, midpoint in the second cubic');
}
{
  // THE TWO SPILL BRANCHES, which are where the four repaired `ys` corruptions live (GAPS.md §2). Each
  // lays a SECOND gradient along the neighbouring cubic's CHORD, and that chord's angle is
  // `atan2(ys[6] - ys[3], xs[6] - xs[3])` or `atan2(ys[3] - ys[0], xs[3] - xs[0])`. The corrupted form
  // was `atan2(-NaN, …)`. Asserting exact chord endpoints rather than finiteness alone means a chord
  // angle that is merely WRONG -- arguments swapped, or the delta negated -- is caught too, which
  // finiteness cannot do.
  const spillForward = buildBezierGradients(
    ASYM_SPLIT_XS, ASYM_SPLIT_YS, 0.9, 'rgb(255,0,0)', 'rgb(0,0,255)', 0.8, 1,
  );
  assert.deepStrictEqual(spillForward.map(style => style.type), ['gradient', 'gradient'],
    'midpoint in the first cubic, band spilling into the second: no solid at all');
  assertGradientStyle(spillForward[0],
    [0, 0, 14.371289261886103, -30.735677034544732, 0, 1], 'spill forward, tangent gradient');
  // The chord gradient runs from the extended NEAR end to (xs[6], ys[6]) = (70, 15) -- a point on its own
  // chord projects to itself, so that endpoint is exactly the last control point. A NaN chord angle makes
  // both coordinates NaN; a negated delta reflects them.
  assertGradientStyle(spillForward[1],
    [-41.573446657957106, -54.733404161223206, 70, 15, 1, 0], 'spill forward, chord gradient');
  assert.deepStrictEqual(spillForward[1].stops.map(stop => stop.colour), ['rgb(0,0,255)', 'rgb(255,0,0)'],
    'the chord half is the second half, so its colours are reversed');

  // MIDPOINT EXACTLY 1 -- the join -- takes the SECOND-cubic branch, and the chord gradient is laid
  // BACKWARDS along the first cubic from (xs[0], ys[0]). Pushed BEFORE the tangent gradient so the styles
  // stay in curve order; asserting the order is what catches a swapped pair of pushes.
  const spillBack = buildBezierGradients(
    ASYM_SPLIT_XS, ASYM_SPLIT_YS, 1, 'rgb(255,0,0)', 'rgb(0,0,255)', 0.8, 1,
  );
  assert.deepStrictEqual(spillBack.map(style => style.type), ['gradient', 'gradient']);
  assertGradientStyle(spillBack[0],
    [0, 0, 60.00000000000001, -20.000000000000004, 0, 1], 'spill back, chord gradient comes first');
  assert.deepStrictEqual(spillBack[0].stops.map(stop => stop.colour), ['rgb(255,0,0)', 'rgb(0,0,255)'],
    'the chord half here is the FIRST half, so colour then colour2');
  assertGradientStyle(spillBack[1],
    [33.5, -20.5, 26.5, 0.5000000000000018, 1, 0], 'spill back, tangent gradient comes second');
}
{
  // THE TWO BRANCH-SELECTOR BOUNDARIES, each hit EXACTLY rather than approximately -- a boundary fixture
  // that is not on the boundary tests nothing, which has already happened in this file's rotated-cull
  // block. `remapThroughMidpoint(2, m, (1 + t) / 2)` is `m + (2 - m) * t`, so `t = 0.5, m = 0` puts
  // bandEndParam at exactly 1; and the start fraction path is `m * (1 - t)`, so `t = 0.5, m = 2` puts
  // bandStartParam at exactly 1. Both comparisons are inclusive, so equality takes the ONE-CUBIC branch.
  const atEnd = buildBezierGradients(
    ASYM_SPLIT_XS, ASYM_SPLIT_YS, 0, 'rgb(255,0,0)', 'rgb(0,0,255)', 0.8, 0.5,
  );
  // bandEndParam === 1: a single gradient plus the trailing solid. An exclusive `< 1` would fall through
  // to the spill branch instead and produce a different axis entirely.
  assert.deepStrictEqual(atEnd.map(style => style.type), ['gradient', 'solid'],
    'bandEndParam exactly 1 stays in the one-cubic branch');
  assertGradientStyle(atEnd[0],
    [0, 0, 2.000000000000003, 4.000000000000004, 0, 1], 'bandEndParam at the boundary');
  assert.deepStrictEqual(atEnd[1], { type: 'solid', colour: 'rgb(0,0,255)', opacity: 0.8 });

  const atStart = buildBezierGradients(
    ASYM_SPLIT_XS, ASYM_SPLIT_YS, 2, 'rgb(255,0,0)', 'rgb(0,0,255)', 0.8, 0.5,
  );
  // bandStartParam === 1: the LEADING solid fires and the gradient follows. An exclusive `> 1` would
  // instead take the mirror spill branch, which pushes its styles in the same order but with a chord
  // gradient in place of the solid -- so the types are what distinguish them.
  assert.deepStrictEqual(atStart.map(style => style.type), ['solid', 'gradient'],
    'bandStartParam exactly 1 stays in the one-cubic branch');
  assert.deepStrictEqual(atStart[0], { type: 'solid', colour: 'rgb(255,0,0)', opacity: 0.8 });
  assertGradientStyle(atStart[1],
    [30, -10, 29.558823529411764, -9.264705882352938, 0, 1], 'bandStartParam at the boundary');
}

/** A bezier primitive. `xs`/`ys` are 4 points for a plain curve, 7 for a split one. */
const bezierShape = (over = {}) => ({
  type: PrimitiveType.bezier, anchorIndex: -1, width: 2, colour: 'rgb(255,0,0)',
  lineStyle: 'solid', flowVelocity: 0, itemPrimitives: itemOf(),
  bezier: { xs: [0, 10, 20, 30], ys: [0, 10, 10, 0], midpoint: 0.5 },
  ...over,
});

{
  // A plain curve is ONE segment of four control points, with its style attached.
  const emit = collector();
  renderBezier(bezierShape(), view, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  const [command] = emit.commands;
  assert.strictEqual(command.segments.length, 1);
  assert.deepStrictEqual(command.segments[0].xs, [0, 10, 20, 30]);
  assert.strictEqual(command.segments[0].offset, 0);
  assert.strictEqual(command.strokeWidth, 2);
  assert.deepStrictEqual(command.segments[0].strokeStyle, { type: 'solid', colour: 'rgb(255,0,0)', opacity: 1 });
}
{
  // A SPLIT curve is emitted as TWO segments rather than one seven-point curve, because each half may
  // carry its own style -- and the second half's first control point is pulled back half a pixel along
  // the join tangent so the halves overlap, hiding the seam.
  const emit = collector();
  renderBezier(bezierShape({
    bezier: { xs: [0, 10, 20, 30, 40, 50, 60], ys: [0, 0, 0, 0, 0, 0, 0], midpoint: 1 },
  }), view, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  const [command] = emit.commands;
  assert.strictEqual(command.segments.length, 2);
  assert.strictEqual(command.segments[0].xs.length, 4);
  assert.strictEqual(command.segments[1].xs.length, 4);
  assert.strictEqual(command.segments[1].xs[0], 29.5, 'nudged back 0.5px from the join at 30');
  // ONE STYLE spanning both halves means the second carries NONE of its own -- that absence is the
  // signal to the backend to continue the current path rather than open a new one.
  assert.strictEqual(command.segments[1].strokeStyle, undefined);
  // And the dash phase is -1 rather than 0 when not dashing, so a zero offset is distinguishable from
  // "not measured".
  assert.strictEqual(command.segments[1].offset, -1);
}
{
  // A split TWO-COLOUR curve gives the second half its own style, and a dashed one measures the first
  // cubic's arc length as the second half's dash phase, so the pattern continues across the join.
  const emit = collector();
  renderBezier(bezierShape({
    colour2: 'rgb(0,0,255)', lineStyle: 'dashed',
    bezier: { xs: [0, 10, 20, 30, 40, 50, 60], ys: [0, 0, 0, 0, 0, 0, 0], midpoint: 1 },
  }), view, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  const [command] = emit.commands;
  assert.ok(command.segments[1].strokeStyle, 'the second half has its own style');
  assert.ok(command.segments[1].offset > 0, 'measured, not -1');
  assert.ok(Math.abs(command.segments[1].offset - 30) < 1e-6, "the first cubic's length");
  assert.ok(command.dashing);
  // `assert.ok(strokeStyle)` above cannot tell styles[1] from styles[0] -- both are truthy. The two
  // segments must carry DIFFERENT styles, and specifically the second must be the SECOND one, or the
  // whole point of splitting the curve is lost: both halves would paint in the first half's colour.
  assert.notDeepStrictEqual(command.segments[1].strokeStyle, command.segments[0].strokeStyle);
  assert.strictEqual(command.segments[0].strokeStyle.type, 'gradient');
  // Both halves are gradients here, but they run in OPPOSITE senses -- the first fades colour ->
  // colour2, the second colour2 -> colour, because each runs outwards from the midpoint. So the stop
  // colours are the discriminator: a second segment handed styles[0] would start at rgb(255,0,0).
  assert.deepStrictEqual(command.segments[1].strokeStyle.stops.map(stop => stop.colour),
    ['rgb(0,0,255)', 'rgb(255,0,0)'], 'the second half starts at colour2');
  assert.deepStrictEqual(command.segments[0].strokeStyle.stops.map(stop => stop.colour),
    ['rgb(255,0,0)', 'rgb(0,0,255)'], 'the first half starts at colour');
}
{
  // A curve whose colour2 EQUALS its colour is not treated as two-coloured -- decomposing it would cost
  // a gradient per link for no visible difference.
  const emit = collector();
  renderBezier(bezierShape({ colour2: 'rgb(255,0,0)' }), view, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(emit.commands[0].segments[0].strokeStyle.type, 'solid');
}
{
  // COINCIDENT CONTROL POINTS -- every point the same -- do not throw. The join tangent is normalised
  // through a guarded divisor, which is the line that would otherwise produce NaN coordinates.
  const plain = collector();
  assert.doesNotThrow(() => renderBezier(bezierShape({
    bezier: { xs: [5, 5, 5, 5], ys: [5, 5, 5, 5], midpoint: 0.5 },
  }), view, false, 1, 1, plain, { linkStyle: { transition: 0.5 } }, 1, 0));
  assert.strictEqual(plain.commands.length, 1);

  const split = collector();
  assert.doesNotThrow(() => renderBezier(bezierShape({
    bezier: { xs: [5, 5, 5, 5, 5, 5, 5], ys: [5, 5, 5, 5, 5, 5, 5], midpoint: 1 },
  }), view, false, 1, 1, split, { linkStyle: { transition: 0.5 } }, 1, 0));
  assert.strictEqual(split.commands[0].segments.length, 2);
  assert.ok(Number.isFinite(split.commands[0].segments[1].xs[0]), 'the nudge stayed finite');

  // And the two-colour path over a degenerate curve, which is where the gradient axis has no direction.
  const gradient = collector();
  assert.doesNotThrow(() => renderBezier(bezierShape({
    colour2: 'rgb(0,0,255)',
    bezier: { xs: [5, 5, 5, 5], ys: [5, 5, 5, 5], midpoint: 0.5 },
  }), view, false, 1, 1, gradient, { linkStyle: { transition: 0.5 } }, 1, 0));
  assert.strictEqual(gradient.commands.length, 1);
}
{
  // The bezier shadow guards on `colour && shadowColour`, like the arc and unlike the line.
  const emit = collector();
  renderBezier(bezierShape({ colour: undefined, shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, emit, {}, 1, 0);
  assert.strictEqual(emit.commands.length, 0);
}
{
  // FIXTURE SYMMETRY BROKEN, part three. Every `renderBezier` case above uses the IDENTITY unbounded
  // viewport, under which `viewport.x` and `viewport.y` are the same function, `sw` and `w` are the same
  // function, and no culling comparison can ever fire. Against it, mapping `xs` through `viewport.y`,
  // mapping `ys` through `viewport.x`, taking the first segment's `ys` from `xs`, and swapping the shadow
  // and normal stroke-width scalers all survived. `skewView` distinguishes all four.
  const emit = collector();
  renderBezier(bezierShape({
    bezier: { xs: ASYM_SPLIT_XS, ys: ASYM_SPLIT_YS, midpoint: 1 },
  }), skewView, false, 1, 1, emit, { linkStyle: { transition: 0.5 } }, 1, 0);
  const [command] = emit.commands;
  // x adds 5, y adds 7: no coordinate of one axis can be produced by the other's transform.
  assert.deepStrictEqual(command.segments[0].xs, [5, 15, 30, 35]);
  assert.deepStrictEqual(command.segments[0].ys, [7, 27, 12, -3]);
  assert.deepStrictEqual(command.segments[1].xs.slice(1), [50, 60, 75]);
  assert.deepStrictEqual(command.segments[1].ys.slice(1), [32, 47, 22]);
  // `w` scales a normal stroke (x2), `sw` a shadow's (x3). The identity viewport cannot tell them apart.
  assert.strictEqual(command.strokeWidth, 4, 'w: 2 * 2');
  // The command ECHOES the primitive's own type. Nothing asserted this anywhere, so a command emitted
  // under any other type -- 'path', say, which has a real handler in the 2D backend -- would have been
  // dispatched to the wrong draw function with nothing in the suite noticing.
  assert.strictEqual(command.type, PrimitiveType.bezier);
  // The seam nudge runs along the JOIN TANGENT in the MAPPED space, so it is not axis-aligned here --
  // which is what makes a swapped tangent component or a flipped sign observable.
  assert.ok(Math.abs(command.segments[1].xs[0] - 34.80304035071042) < 1e-9, 'nudged x');
  assert.ok(Math.abs(command.segments[1].ys[0] - -3.459572515009029) < 1e-9, 'nudged y');

  // The SHADOW pass over the same shape: `sw` gives 6, and the style is the SHADOW colour, not the
  // shape's own. Asserting the colour is what separates `colour && shadowColour` from
  // `shadowColour && colour` -- both are truthy here, and the two expressions return different strings.
  const shadow = collector();
  renderBezier(bezierShape({
    shadowColour: 'rgb(1,2,3)', bezier: { xs: ASYM_SPLIT_XS, ys: ASYM_SPLIT_YS, midpoint: 1 },
  }), skewView, true, 1, 1, shadow, {}, 1, 0);
  assert.strictEqual(shadow.commands[0].strokeWidth, 6, 'sw: 2 * 3');
  assert.deepStrictEqual(shadow.commands[0].segments[0].strokeStyle,
    { type: 'solid', colour: 'rgb(1,2,3)', opacity: 1 }, 'the shadow colour, not rgb(255,0,0)');
  // A shadow is never dashed, so it carries no pattern at all.
  assert.strictEqual(shadow.commands[0].dashing, undefined);
}
{
  // THE STROKE-WIDTH FLOOR. Without adaptive styling the floor is 1 -- a sub-pixel link would otherwise
  // vanish -- and WITH it the floor is `detailForScale(zoomScale)`, which is below 1 when zoomed out so a
  // thin link stays thin rather than being fattened. A fixture whose scaled width already exceeds both
  // floors cannot see either, which is why the width here is 0.1 (scaled to 0.2 by `w`).
  const zoomedOut = { ...skewView, getZoomScale: () => 0.1 };
  const plain = collector();
  renderBezier(bezierShape({ width: 0.1 }), zoomedOut, false, 1, 1, plain, { linkStyle: { transition: 0.5 } }, 1, 0);
  assert.strictEqual(plain.commands[0].strokeWidth, 1, 'floored at 1, not left at 0.2 and not 0.5');

  const adaptive = collector();
  renderBezier(bezierShape({ width: 0.1 }), zoomedOut, false, 1, 1, adaptive,
    { linkStyle: { transition: 0.5 }, zoom: { adaptiveStyling: true } }, 1, 0);
  // detailForScale(0.1) is 0.5, so the floor drops below 1. Distinct from both 1 and 0.2, so the two
  // ternary arms cannot be swapped and the floor cannot be dropped to 0 without changing this.
  assert.strictEqual(adaptive.commands[0].strokeWidth, 0.5, 'floored at detailForScale(0.1)');
}
{
  // A FLOW-STYLE link, which is the only style whose pattern depends on the zoom scale and the clock at
  // all: `resolveStrokePattern` ignores both for `dashed` and `dotted`. The suite's dashed cases
  // therefore could not see the `zoomScale` and `timeMs` arguments being passed in the wrong order.
  const emit = collector();
  renderBezier(bezierShape({ lineStyle: 'flow', flowVelocity: 4 }), skewView, false, 1, 1, emit,
    { linkStyle: { transition: 0.5 } }, 0.1, 500);
  // Exact pattern: gap from the stroke width, dash twice the gap, and the offset from the nominal
  // 100px length with the travelled distance folded in. Swapping scale and clock changes the gap.
  assert.deepStrictEqual(emit.commands[0].dashing, { dash: 8, gap: 4, dashOffset: -49 });
}
{
  // CULLING WAS ENTIRELY UNTESTED for beziers: ten mutants across the control-hull bounds and the four
  // edge comparisons survived, including one that inverted the decision so every visible link was
  // dropped. `skewView` has a FINITE 200x100 extent, so all four comparisons are live.
  const cull = { linkStyle: { transition: 0.5 }, _rendering: { canvasSkipItemsOutOfView: true } };
  const flat = value => [value, value, value, value];
  const emitted = (xs, ys, options = cull) => {
    const emit = collector();
    renderBezier(bezierShape({ bezier: { xs, ys, midpoint: 0.5 } }), skewView, false, 1, 1, emit, options, 1, 0);
    return emit.commands.length;
  };

  // An on-screen link is NOT dropped. Load-bearing twice over: it is the case that catches an inverted
  // `if (offScreen) return`, and the one that catches `minX` accumulating with `Math.max` -- which leaves
  // it at Infinity and culls everything.
  assert.strictEqual(emitted([0, 10, 20, 30], [0, 10, 10, 0]), 1, 'a visible link survives culling');
  // Each edge in turn. Distinct per-axis translations mean a comparison reading the wrong axis or the
  // wrong extent gives a different answer on at least one of these.
  assert.strictEqual(emitted(flat(300), flat(0)), 0, 'wholly off the right edge');
  assert.strictEqual(emitted(flat(-100), flat(0)), 0, 'wholly off the left edge');
  assert.strictEqual(emitted(flat(0), flat(200)), 0, 'wholly below');
  // Off the TOP is the case that pins `maxY` accumulating from `ys`: with `xs` substituted the bound
  // comes out positive and the link is kept.
  assert.strictEqual(emitted(flat(0), flat(-100)), 0, 'wholly above');

  // Both `>` comparisons are STRICT and both `<` comparisons are strict, so a shape resting exactly on an
  // edge is KEPT. Each of these is exactly on its boundary after mapping -- 195 + 5 = 200, -5 + 5 = 0,
  // -7 + 7 = 0 -- rather than merely near it.
  assert.strictEqual(emitted(flat(195), flat(0)), 1, 'minX exactly at the right edge is kept');
  assert.strictEqual(emitted(flat(-5), flat(0)), 1, 'maxX exactly 0 is kept');
  assert.strictEqual(emitted(flat(0), flat(-7)), 1, 'maxY exactly 0 is kept');

  // WIDTH AND HEIGHT ARE NOT INTERCHANGEABLE. 200x100 with a shape at x 155 (inside the width, beyond the
  // height) and one at y 157 (beyond the height, inside the width) give opposite answers, and swapping
  // the two extents flips both.
  assert.strictEqual(emitted(flat(150), flat(0)), 1, 'x 155 is inside a 200-wide viewport');
  assert.strictEqual(emitted(flat(0), flat(150)), 0, 'y 157 is below a 100-tall viewport');

  // THE HULL SPANS EVERY CONTROL POINT, including the last. Only the fourth point is on screen here, and
  // a cubic is contained by its control hull, so the link may still be partly visible and must be kept.
  assert.strictEqual(emitted([300, 300, 300, 190], flat(0)), 1, 'the last control point counts');

  // And with the option off, nothing is culled however far away it is -- the bounds are not even computed.
  assert.strictEqual(emitted(flat(300), flat(0), { linkStyle: { transition: 0.5 } }), 1, 'culling opt-in');
}

// ========================================================== primitiveRenderers
{
  // The dispatch table: nine primitive types plus the custom-area type, each to its own renderer. A
  // missing entry means that primitive silently never draws, so the mapping is pinned by identity.
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.circle], renderCircle);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.rectangle], renderRect);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.line], renderLine);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.arc], renderArc);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.bezier], renderBezier);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.image], renderImage);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.text], renderText);
  assert.strictEqual(PRIMITIVE_RENDERERS[PrimitiveType.triangle], renderTriangle);
  assert.strictEqual(PRIMITIVE_RENDERERS[AreaType.smoothArea], renderCustomShape);
  assert.strictEqual(Object.keys(PRIMITIVE_RENDERERS).length, 9);
}
{
  // The unbounded viewport reports INFINITE size, so every culling test fails to exclude anything -- an
  // export must contain the whole graph, not just what happened to be on screen. World and view differ
  // only by `scale`, with no pan.
  const scaled = createUnboundedViewport(2);
  assert.strictEqual(scaled.width(), Infinity);
  assert.strictEqual(scaled.height(), Infinity);
  assert.strictEqual(scaled.x(3), 6);
  assert.strictEqual(scaled.y(3), 6);
  assert.strictEqual(scaled.w(3), 6);
  assert.strictEqual(scaled.sw(3), 6);
  assert.strictEqual(scaled.worldToViewDistance(3), 6);
  assert.strictEqual(scaled.viewToWorldDistance(6), 3);
  assert.strictEqual(scaled.getZoomScale(), 2);
  // The round trip is exact, which matters because hit testing converts back.
  assert.strictEqual(scaled.viewToWorldDistance(scaled.worldToViewDistance(7)), 7);
}

/** A text primitive, as the factory would have built it. */
const textShape = (over = {}) => ({
  type: PrimitiveType.text, x: 0, y: 0, yOffset: 3, text: 'Label', anchorIndex: -1,
  fontSize: 12, isBold: false, fontFamily: 'Arial', fontColour: 'rgb(0,0,0)',
  isCentred: true, textWidth: 40, isFontIcon: false, back: false,
  x1: -20, y1: -8, x2: 20, y2: 8, paddingFactor: STYLE.textPaddingFactor,
  itemPrimitives: itemOf(), ...over,
});

{
  // The text command: position, resolved colour and size, and the alignment derived from `isCentred` --
  // the backend takes a canvas `textAlign`, not a boolean.
  const emit = collector();
  renderText(textShape(), view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 1);
  const [command] = emit.commands;
  assert.strictEqual(command.textAlign, 'center');
  assert.strictEqual(command.size, 12);
  assert.strictEqual(command.text, 'Label');
  assert.deepStrictEqual(command.colour, { colour: 'rgb(0,0,0)', opacity: 1 });
  assert.strictEqual(command.y, 3, 'the vertical nudge was applied');
  assert.strictEqual(command.rotation, undefined);
  const left = collector();
  renderText(textShape({ isCentred: false }), view, false, 1, 1, left, {});
  assert.strictEqual(left.commands[0].textAlign, 'left');
}
{
  // A BACKING is a separate rectangle command, emitted BEFORE the text so it sits behind it, and it is
  // padded at the bottom by a fraction of the font size -- descenders, which the box does not include.
  const emit = collector();
  renderText(textShape({ back: true, backColour: 'rgb(255,255,255)' }), view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.types(), [PrimitiveType.rectangle, PrimitiveType.text]);
  const [backing] = emit.commands;
  assert.strictEqual(backing.y2, 8 + 12 * STYLE.textPaddingFactor);
  assert.strictEqual(backing.stroke, undefined, 'a backing is never stroked');
  assert.strictEqual(backing.fill.type, 'solid');
}
{
  // ROTATION is honoured only in INLINE-LABEL mode, where a label follows the angle of the link it sits
  // on. Without an anchor angle there is nothing to rotate by, so the flag alone changes nothing --
  // which is why this asserts the flag's effect on the vertical nudge instead: an inline label is
  // already positioned along its link, so `yOffset` does not apply to it.
  const inline = collector();
  renderText(textShape(), view, false, 1, 1, inline, { linkStyle: { inline: true } });
  assert.strictEqual(inline.commands[0].y, 0, 'no nudge for an inline label');
  const stacked = collector();
  renderText(textShape(), view, false, 1, 1, stacked, { linkStyle: { inline: false } });
  assert.strictEqual(stacked.commands[0].y, 3);
}
{
  // With ADAPTIVE STYLING, text at or below 5px fades and below 3px is dropped entirely. Font ICONS are
  // exempt at any size, because an icon is meaningful even when tiny.
  const options = { zoom: { adaptiveStyling: true } };
  const faded = collector();
  renderText(textShape({ fontSize: 4 }), view, false, 1, 1, faded, options);
  assert.strictEqual(faded.commands[0].colour.opacity, 0.5, '(4 - 3) / 2');
  const gone = collector();
  renderText(textShape({ fontSize: 3 }), view, false, 1, 1, gone, options);
  assert.strictEqual(gone.commands.length, 0);
  const icon = collector();
  renderText(textShape({ fontSize: 3, isFontIcon: true }), view, false, 1, 1, icon, options);
  assert.strictEqual(icon.commands.length, 1, 'icons are exempt');
  assert.strictEqual(icon.commands[0].colour.opacity, 1);
}
{
  // WITHOUT adaptive styling, illegible text is replaced by a TRANSLUCENT BLOCK the width of the string
  // rather than being dropped -- browsers refuse to render below their minimum size, so without this the
  // text would either vanish or jump to a larger size. The block is a rectangle, and no text command
  // follows it.
  const emit = collector();
  renderText(textShape({ fontSize: 2 }), view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.types(), [PrimitiveType.rectangle]);
  assert.strictEqual(emit.commands[0].fill.opacity, 0.4, 'light enough to read as a smudge');
}
{
  // The block needs a MEASURED WIDTH to be worth drawing: without `textWidth` the greeking branch is
  // skipped and the text is emitted as normal, however small.
  const emit = collector();
  renderText(textShape({ fontSize: 2, textWidth: 0 }), view, false, 1, 1, emit, {});
  assert.deepStrictEqual(emit.types(), [PrimitiveType.text]);
}
{
  // A greeked label's OWN backing is skipped when it is the default text backing -- it would be
  // indistinguishable from the block -- but a caller-chosen colour is drawn, so two rectangles appear.
  const defaultBacking = collector();
  renderText(textShape({ fontSize: 2, back: true, backColour: NAMED_COLORS.textback }), view, false, 1, 1, defaultBacking, {});
  assert.strictEqual(defaultBacking.commands.length, 1, 'the default backing was skipped');
  const custom = collector();
  renderText(textShape({ fontSize: 2, back: true, backColour: 'rgb(255,255,0)' }), view, false, 1, 1, custom, {});
  assert.strictEqual(custom.commands.length, 2, 'a chosen colour is still drawn');
}
{
  // On the SHADOW pass ONLY THE BACKING casts a shadow -- glyphs themselves do not, since a shadow of
  // text would be unreadable noise in the hit-test image. No backing means no shadow at all.
  const withBacking = collector();
  renderText(textShape({ back: true, backColour: 'rgb(255,255,255)', shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, withBacking, {});
  assert.deepStrictEqual(withBacking.types(), [PrimitiveType.rectangle]);
  assert.strictEqual(withBacking.commands[0].fill.colour, 'rgb(1,2,3)');
  const none = collector();
  renderText(textShape({ shadowColour: 'rgb(1,2,3)' }), view, true, 1, 1, none, {});
  assert.strictEqual(none.commands.length, 0);
}
{
  // A triangle's coordinates are SCALED DISTANCES plus the anchor origin, and with no anchor the origin
  // is zero -- the `|| 0` in the source, because an unanchored triangle leaves the scratch untouched.
  const emit = collector();
  renderTriangle({
    type: PrimitiveType.triangle, x1: 0, y1: 0, x2: 10, y2: 0, x3: 5, y3: 8, anchorIndex: -1,
    borderWidth: 1, borderColour: 'rgb(0,0,0)', isFilled: true, fillColour: 'rgb(255,0,0)',
    itemPrimitives: itemOf(),
  }, view, false, 1, 1, emit, {});
  const [command] = emit.commands;
  assert.deepStrictEqual([command.x1, command.y1, command.x2, command.y2, command.x3, command.y3],
    [0, 0, 10, 0, 5, 8]);
  assert.strictEqual(command.rotation, undefined);
  assert.deepStrictEqual(command.fill, { colour: 'rgb(255,0,0)', opacity: 1 });
}
{
  // A triangle with nothing to draw is declined by `resolveFillAndStroke` rather than emitted empty.
  const emit = collector();
  renderTriangle({
    type: PrimitiveType.triangle, x1: 0, y1: 0, x2: 10, y2: 0, x3: 5, y3: 8, anchorIndex: -1,
    borderWidth: 0, isFilled: false, itemPrimitives: itemOf(),
  }, view, false, 1, 1, emit, {});
  assert.strictEqual(emit.commands.length, 0);
}
{
  // VISIBILITY, no shadow config: a normal pass draws everything; a shadow pass needs BOTH a shadow
  // colour and an item that is hit-tested. `isHitTested` doubles as the test because a shape excluded
  // from hit testing is decoration, and decoration casting a shadow would imply depth it does not have.
  const drawn = (isShadow, over) => {
    const emit = collector();
    renderPrimitive(circleShape(over), view, isShadow, undefined, 1, 1, emit, {}, 1, 0);
    return emit.commands.length;
  };
  assert.strictEqual(drawn(false, {}), 1, 'normal pass: always drawn');
  assert.strictEqual(drawn(true, { shadowColour: 'rgb(1,2,3)' }), 1);
  assert.strictEqual(drawn(true, {}), 0, 'no shadow colour');
  assert.strictEqual(drawn(true, { shadowColour: 'rgb(1,2,3)', itemPrimitives: itemOf({ isHitTested: false }) }), 0);
}
{
  // A HIDDEN ITEM is dropped before anything else, on either pass -- this is the flag consumers
  // actually read, as opposed to the per-primitive one the triangle builder sets.
  const emit = collector();
  renderPrimitive(circleShape({ itemPrimitives: itemOf({ hiddenByGenerator: true }) }),
    view, false, undefined, 1, 1, emit, {}, 1, 0);
  assert.strictEqual(emit.commands.length, 0);
}
{
  // WITH a shadow config, `shadowType` restricts which pass a shape appears in: `> -1` lets it cast a
  // shadow, `< 1` lets it draw normally. So a type of 1 is shadow-only and -1 is normal-only.
  const drawn = (isShadow, shadowType) => {
    const emit = collector();
    renderPrimitive(circleShape({ shadowColour: 'rgb(1,2,3)' }), view, isShadow, { shadowType }, 1, 1, emit, {}, 1, 0);
    return emit.commands.length;
  };
  assert.strictEqual(drawn(true, 1), 1, 'shadow-only casts a shadow');
  assert.strictEqual(drawn(false, 1), 0, '...and does not draw normally');
  assert.strictEqual(drawn(true, -1), 0, 'normal-only casts none');
  assert.strictEqual(drawn(false, -1), 1, '...and draws');
  assert.strictEqual(drawn(true, 0), 1, 'zero is falsy, so both passes draw');
  assert.strictEqual(drawn(false, 0), 1);
}
{
  // LAYER OPACITIES ARE PASSED THROUGH ONLY FOR THE LAYERS THE SHAPE BELONGS TO; the others arrive as 1
  // so they cannot dim it. Asserted through the resulting fill opacity, which is the only place it shows.
  const opacityOf = over => {
    const emit = collector();
    renderPrimitive(circleShape({ itemPrimitives: itemOf(over) }), view, false, undefined, 0.5, 0.25, emit, {}, 1, 0);
    return emit.commands[0].fill.opacity;
  };
  assert.strictEqual(opacityOf({}), 1);
  assert.strictEqual(opacityOf({ bg: true }), 0.5);
  assert.strictEqual(opacityOf({ gh: true }), 0.25);
  assert.strictEqual(opacityOf({ bg: true, gh: true }), 0.125);
}
{
  // An unknown type is dropped rather than throwing, which is what keeps one bad primitive from killing
  // a frame.
  const emit = collector();
  assert.doesNotThrow(() => renderPrimitive({ type: 'no-such-type', itemPrimitives: itemOf() },
    view, false, undefined, 1, 1, emit, {}, 1, 0));
  assert.strictEqual(emit.commands.length, 0);
}

// ============================================================== glyphRendering
{
  // The icon box is exactly 5/6 of the glyph radius: an icon is drawn into a box slightly SMALLER than
  // the circle containing it, so the icon's own internal padding does not make it look like it is
  // bursting out. The node-content path divides by this to recover a font size from a box, so the exact
  // value is shared API rather than a local tuning constant.
  assert.strictEqual(ICON_BOX_FACTOR, 0.8333333333333334);
  assert.ok(Math.abs(ICON_BOX_FACTOR - 5 / 6) < 1e-15);
}

/** An emitter double recording every primitive call by name. */
const glyphEmitter = () => {
  const calls = [];
  const record = name => (...args) => calls.push({ name, args });
  return {
    calls,
    names: () => calls.map(call => call.name),
    of: name => calls.filter(call => call.name === name),
    rect: record('rect'), text: record('text'), circle: record('circle'), image: record('image'),
  };
};

/** An image store double. `getImage` returns a per-icon correction record, or undefined. */
const imageStoreOf = (records = {}) => ({ getImage: key => records[key] });

const measureContext = recordingContext();

{
  // `emitFontIcon` emits a TRANSPARENT RECT FIRST, exactly the size of the box, then the text. The rect
  // is not decoration: it gives the icon a hit region of predictable size, since a text primitive's box
  // is derived from measured glyph extents and would otherwise vary per character.
  const emitter = glyphEmitter();
  emitFontIcon(emitter, { fontFamily: 'Arial' }, measureContext, 'n1', 0, 100, 50, 10,
    '\uf015', 'rgb(0,0,0)', 'icons', imageStoreOf());
  assert.deepStrictEqual(emitter.names(), ['rect', 'text']);
  const [rect] = emitter.of('rect');
  assert.deepStrictEqual(rect.args.slice(0, 4), [90, 40, 110, 60], 'the full box');
  assert.strictEqual(rect.args[6], NAMED_COLORS.transparent);
  assert.deepStrictEqual(rect.args[10], [0, 0, 0, 0], 'square corners');
  assert.strictEqual(rect.args[5], -1, 'and no border');
}
{
  // The icon's font size is CORRECTED ONCE, not iterated: measure at the box diameter, see how far the
  // drawn extent overshoots, take half that overshoot back off. Halving is deliberate underdamping --
  // it converges from above without overshooting into a too-small icon.
  //
  // With the recording context's measured width of 6px per character, the probe at size 20 is
  // predictable, so the emitted size can be pinned exactly rather than by inequality.
  const emitter = glyphEmitter();
  emitFontIcon(emitter, { fontFamily: 'Arial' }, measureContext, 'n1', 0, 0, 0, 10,
    'i', 'rgb(0,0,0)', 'icons', imageStoreOf());
  const [text] = emitter.of('text');
  const emittedSize = text.args[4];
  // The probe: measured at the box diameter, the extent compared is the DIAGONAL, not the width. That
  // is consistently the wrong quantity to compare against a linear box dimension -- it overstates a
  // square icon by root 2 -- but it is applied identically in probe and final measurement, so it acts as
  // a fixed shrink rather than a distortion. Transcribed as found.
  const probe = measureText(measureContext, 'i', 20, false, 'Arial', true);
  const probeExtent = Math.sqrt(probe.width ** 2 + probe.height ** 2);
  assert.ok(Math.abs(emittedSize - (20 - (probeExtent - 20) / 2)) < 1e-12,
    'exactly one half-correction step, not a convergence loop');
  // The text is a font icon, centred, with a backing box of `ICON_BOX_FACTOR * radius` half-extent.
  assert.strictEqual(text.args[9], true, 'isCentred');
  assert.strictEqual(text.args[11], true, 'isFontIcon');
  assert.strictEqual(text.args[13], -ICON_BOX_FACTOR * 10, 'the box, not the circle');
  assert.strictEqual(text.args[15], ICON_BOX_FACTOR * 10);
}
{
  // An IMAGE RECORD keyed by the icon's character scales and nudges it -- the mechanism by which a
  // badly-centred icon font can be corrected per glyph. `e` scales, `dx`/`dy` offset as a percentage of
  // the half-extent.
  const emitter = glyphEmitter();
  emitFontIcon(emitter, { fontFamily: 'Arial' }, measureContext, 'n1', 0, 0, 0, 10,
    'j', 'rgb(0,0,0)', 'icons', imageStoreOf({ j: { e: 2, dx: 50, dy: -50 } }));
  const [text] = emitter.of('text');
  assert.strictEqual(text.args[0], 5, 'dx of 50% of a 10px half-extent');
  assert.strictEqual(text.args[1], -5);
  assert.strictEqual(text.args[13], -ICON_BOX_FACTOR * 10 * 2 + 5, 'the box scaled by `e` and shifted');
}

/** Glyph-emitting call arguments shared by the row and single-glyph cases. */
const viewOptionsOf = () => ({ easingValue: 1, unzoom: 1, stillDirty: new Map() });

{
  // AN ABSENT GLYPH returns 0 and emits nothing, which is what lets a caller emit an optional glyph
  // unconditionally rather than branching at every site.
  const emitter = glyphEmitter();
  const radius = emitGlyph(emitter, measureContext, 'n1', 0, 0, 1, undefined, viewOptionsOf(), {}, 0, imageStoreOf());
  assert.strictEqual(radius, 0);
  assert.deepStrictEqual(emitter.calls, []);
}
{
  // A FILLED glyph with an IMAGE draws the disc and then INSCRIBES the content in it: `radius / √2`, the
  // half-side of the largest square that fits the circle. Order matters -- the disc must be under the
  // content.
  const emitter = glyphEmitter();
  const outer = emitGlyph(emitter, measureContext, 'n1', 100, 50, 1,
    { c: 'rgb(255,0,0)', u: 'badge.png' }, viewOptionsOf(), {}, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.names(), ['circle', 'image']);
  const [circle] = emitter.of('circle');
  assert.deepStrictEqual(circle.args.slice(0, 3), [100, 50, STYLE.glyphBaseRadius]);
  assert.strictEqual(circle.args[4], STYLE.glyphBorderWidth, 'the default border');
  // The outer radius includes HALF the border, because a border straddles the nominal radius.
  assert.strictEqual(outer, STYLE.glyphBaseRadius + STYLE.glyphBorderWidth / 2);
  const [image] = emitter.of('image');
  const inscribed = STYLE.glyphBaseRadius / 1.41421;
  assert.ok(Math.abs(image.args[0] - (100 - inscribed)) < 1e-4, 'inscribed, not fitted');
}
{
  // WITHOUT a fill the content gets the FULL radius, because there is no disc for it to stay inside --
  // so the same image is drawn noticeably larger on an unfilled glyph. Recorded as observed asymmetry.
  const emitter = glyphEmitter();
  emitGlyph(emitter, measureContext, 'n1', 100, 50, 1, { u: 'badge.png' }, viewOptionsOf(), {}, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.names(), ['image'], 'no disc at all');
  assert.strictEqual(emitter.of('image')[0].args[0], 100 - STYLE.glyphBaseRadius);
}
{
  // An UNFILLED glyph with a font ICON routes to `emitFontIcon` at the full radius -- rect then text.
  const emitter = glyphEmitter();
  emitGlyph(emitter, measureContext, 'n1', 0, 0, 1, { fi: { t: '\uf015' } }, viewOptionsOf(),
    { iconFontFamily: 'icons' }, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.names(), ['rect', 'text']);
  assert.strictEqual(emitter.of('rect')[0].args[0], -STYLE.glyphBaseRadius);
}
{
  // THE MISSING CASE, recorded as observed (and flagged in the module's own docstring): a glyph with
  // NEITHER a fill colour NOR content draws NOTHING, yet still returns a non-zero radius -- so the
  // caller reserves space for something that was never drawn, and a run of such glyphs shows as gaps in
  // the row.
  const emitter = glyphEmitter();
  const radius = emitGlyph(emitter, measureContext, 'n1', 0, 0, 1, { t: 'X' }, viewOptionsOf(), {}, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.calls, [], 'nothing drawn');
  assert.ok(radius > 0, 'but space is reserved');
}
{
  // `b: null` suppresses the border -- tested with `in` rather than truthiness, so an explicit null is
  // distinguishable from an absent `b`. With no border the outer radius gains no half-width.
  const emitter = glyphEmitter();
  const outer = emitGlyph(emitter, measureContext, 'n1', 0, 0, 1,
    { c: 'rgb(255,0,0)', b: null, u: 'a.png' }, viewOptionsOf(), {}, 0, imageStoreOf());
  assert.strictEqual(outer, STYLE.glyphBaseRadius);
  assert.strictEqual(emitter.of('circle')[0].args[4], -1, '-1 is the no-stroke sentinel');
}
{
  // EASING APPLIES TO THE RADIUS, not the alpha: an animated glyph GROWS into place rather than fading
  // in, and marks the chart dirty for two more frames so the growth is actually stepped. The dirty map
  // is keyed by ITEM, not by glyph sub-id.
  const emitter = glyphEmitter();
  const viewOptions = { ...viewOptionsOf(), easingValue: 0.5 };
  emitGlyph(emitter, measureContext, 'n1', 0, 0, 1, { c: 'rgb(255,0,0)', a: true, u: 'a.png' },
    viewOptions, {}, 0, imageStoreOf());
  assert.strictEqual(emitter.of('circle')[0].args[2], STYLE.glyphBaseRadius * 0.5, 'half-grown');
  assert.strictEqual(viewOptions.stillDirty.get('n1'), 2);
  // A glyph with no animation leaves the dirty map alone, so a static chart settles.
  const still = { ...viewOptionsOf() };
  emitGlyph(glyphEmitter(), measureContext, 'n1', 0, 0, 1, { c: 'rgb(255,0,0)', u: 'a.png' }, still, {}, 0, imageStoreOf());
  assert.strictEqual(still.stillDirty.size, 0);
}
{
  // A glyph's own `e` scales it, and the border scales with it so a scaled-up glyph keeps its stroke in
  // proportion rather than looking hairline.
  const emitter = glyphEmitter();
  emitGlyph(emitter, measureContext, 'n1', 0, 0, 2, { c: 'rgb(255,0,0)', e: 3, u: 'a.png' },
    viewOptionsOf(), {}, 0, imageStoreOf());
  const [circle] = emitter.of('circle');
  assert.strictEqual(circle.args[2], STYLE.glyphBaseRadius * 6, 'scale 2 times e 3');
  assert.strictEqual(circle.args[4], STYLE.glyphBorderWidth * 6);
}
{
  // A ROW walks from LAST TO FIRST, and the slot numbering follows the walk -- so the RIGHTMOST glyph is
  // slot 0. That is the direction the anchor is defined from in the non-centred case: the row abuts the
  // label, so its right edge is the known quantity. The ids are `baseId + separator + slot`.
  //
  // PARTIAL COVERAGE: glyphs carrying text route through `emitLinkLabel` (the whole label layout stack),
  // so this row uses image glyphs. The layout walk is what is under test here, not the label.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png' }],
    500, 100, 1, false, false, 'node1', undefined, {}, () => 'rgb(0,0,0)', viewOptionsOf(), {}, 0, imageStoreOf());
  const circles = emitter.of('circle');
  assert.strictEqual(circles.length, 2);
  // The first glyph EMITTED is the row's last, and it sits to the RIGHT of the one emitted second.
  assert.ok(circles[0].args[0] > circles[1].args[0], 'walked right to left');
  // ...and it took slot 0, from the ids on the image calls.
  const ids = emitter.of('image').map(call => call.args[5]);
  assert.match(ids[0], /0$/);
  assert.match(ids[1], /1$/);
  // Row y is constant on the horizontal layout.
  assert.strictEqual(circles[0].args[1], circles[1].args[1]);
}
{
  // A `subIdSuffix` is appended for glyphs belonging to a SECONDARY label, so two labels' glyph rows on
  // one item do not collide in the sub-id space.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }],
    0, 0, 1, false, false, 'node1', 'lab2', {}, () => 'rgb(0,0,0)', viewOptionsOf(), {}, 0, imageStoreOf());
  assert.match(emitter.of('image')[0].args[5], /0-lab2$/);
}
{
  // BACKING DISCS are drawn in a SEPARATE FULL PASS before the glyphs, not interleaved. They have to be:
  // adjacent glyphs in a row overlap, so interleaving would let one glyph's backing paint over its
  // neighbour. Discs are 1.25x the glyph radius and unstroked.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png' }],
    0, 0, 1, true, true, 'node1', undefined, {}, () => 'rgb(9,9,9)', viewOptionsOf(), {}, 0, imageStoreOf());
  const circles = emitter.of('circle');
  assert.strictEqual(circles.length, 4, 'two discs then two glyphs');
  // The disc is sized from `glyphRadius`, which already includes half the border -- so it clears the
  // glyph's outer edge rather than just its fill.
  const discRadius = (STYLE.glyphBaseRadius + STYLE.glyphBorderWidth / 2) * 1.25;
  assert.strictEqual(circles[0].args[2], discRadius);
  assert.strictEqual(circles[1].args[2], discRadius, 'both discs first');
  assert.strictEqual(circles[0].args[4], -1, 'discs are unstroked');
  assert.strictEqual(circles[0].args[5], 'rgb(9,9,9)', 'and filled from the supplied colour');
  assert.strictEqual(circles[2].args[2], STYLE.glyphBaseRadius, 'then the glyphs themselves');
}
{
  // Backing discs are only drawn on the CENTRED layout -- the guard is `centreOnAnchor && drawBackingDiscs`.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }],
    0, 0, 1, false, true, 'node1', undefined, {}, () => 'rgb(9,9,9)', viewOptionsOf(), {}, 0, imageStoreOf());
  assert.strictEqual(emitter.of('circle').length, 1, 'no disc');
}
{
  // The CENTRED layout centres the row on the anchor: with two glyphs, the anchor lies midway between
  // them. Compare against the non-centred layout, which ends just BEFORE the anchor -- the case where
  // the glyphs sit to the left of a label.
  const row = [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png' }];
  const centred = glyphEmitter();
  emitGlyphRow(centred, measureContext, row, 0, 0, 1, true, false, 'n', undefined, {},
    () => 'rgb(0,0,0)', viewOptionsOf(), {}, 0, imageStoreOf());
  const xs = centred.of('circle').map(call => call.args[0]);
  assert.ok(Math.abs((xs[0] + xs[1]) / 2) < 1e-9, 'the anchor is the row midpoint');

  const trailing = glyphEmitter();
  emitGlyphRow(trailing, measureContext, row, 0, 0, 1, false, false, 'n', undefined, {},
    () => 'rgb(0,0,0)', viewOptionsOf(), {}, 0, imageStoreOf());
  assert.ok(trailing.of('circle').every(call => call.args[0] < 0), 'the whole row sits before the anchor');
}
{
  // ALONG A TANGENT: with `glyphsAlongLink` and no arc radius, the row is a straight line rotated to the
  // link's direction. A purely vertical tangent gives a row that varies in y and not in x.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png' }],
    0, 0, 1, true, false, 'n', undefined, { tdx: 0, tdy: 1 },
    () => 'rgb(0,0,0)', viewOptionsOf(), { glyphsAlongLink: true }, 0, imageStoreOf());
  const circles = emitter.of('circle');
  assert.ok(Math.abs(circles[0].args[0]) < 1e-9 && Math.abs(circles[1].args[0]) < 1e-9, 'no x spread');
  assert.ok(Math.abs(circles[0].args[1] - circles[1].args[1]) > 1, 'spread along y instead');
}
{
  // ALONG AN ARC: an anchor radius plus `glyphsAlongLink` bends the row to follow the link's curvature.
  // The half-angle step decrements the shared angle cursor once in each of `advanceX` and `advanceY`,
  // which looks like a double-decrement bug and is not -- `asin(chord / 2R)` is the HALF-angle, and the
  // pair lands exactly one full chord-angle further round. Pinned by the row curving in BOTH axes while
  // staying at a constant distance from the arc centre.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext,
    [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png' }, { c: 'rgb(0,0,1)', u: 'c.png' }],
    0, 0, 1, true, false, 'n', undefined, { R: 200, signf: 1, tangent: 0 },
    () => 'rgb(0,0,0)', viewOptionsOf(), { glyphsAlongLink: true }, 0, imageStoreOf());
  const circles = emitter.of('circle');
  assert.strictEqual(circles.length, 3);
  const spreadX = Math.abs(circles[0].args[0] - circles[2].args[0]);
  const spreadY = Math.abs(circles[0].args[1] - circles[2].args[1]);
  // With a tangent of 0 the row runs along y (the tangent direction), and the x spread is the CURVATURE:
  // non-zero only because the angle cursor advances, which is exactly what the half-angle step produces.
  assert.ok(spreadY > 1, 'the row spreads along the tangent');
  // The outer two are SYMMETRIC about the centre -- equal x, mirrored y -- because their angles are
  // plus/minus the same half-sweep. A sheared row, which is what mis-ordering the angle decrements
  // produces, breaks that symmetry.
  assert.ok(spreadX < 1e-9, 'the outer glyphs are mirror images');
  assert.ok(Math.abs(circles[1].args[0] - circles[0].args[0]) > 0,
    'while the middle sits off them, so the row is curved rather than straight');
  const chordMidY = (circles[0].args[1] + circles[2].args[1]) / 2;
  assert.ok(Math.abs(circles[1].args[1] - chordMidY) < 1e-6, 'evenly spaced along the sweep');
  assert.ok(circles.every(call => Number.isFinite(call.args[0]) && Number.isFinite(call.args[1])));
}
{
  // AN EMPTY ROW still shifts the cursor, by the radius of a DEFAULT glyph -- and the shift is unscaled
  // there, unlike every other branch. Transcribed as found; asserted so a "tidy-up" has to be deliberate.
  const emitter = glyphEmitter();
  assert.doesNotThrow(() => emitGlyphRow(emitter, measureContext, [], 0, 0, 1, false, false, 'n',
    undefined, {}, () => 'rgb(0,0,0)', viewOptionsOf(), {}, 0, imageStoreOf()));
  assert.deepStrictEqual(emitter.calls, [], 'nothing emitted for an empty row');
  // An undefined row behaves the same, rather than throwing on `.length`.
  assert.doesNotThrow(() => emitGlyphRow(glyphEmitter(), measureContext, undefined, 0, 0, 1, false, false,
    'n', undefined, {}, () => 'rgb(0,0,0)', viewOptionsOf(), {}, 0, imageStoreOf()));
}

/* ------------------------------------------------- glyphRendering: mutation evidence */

{
  // MUTATION EVIDENCE. Both of `emitFontIcon`'s measurements are NON-BOLD and in the ICON family, and
  // neither was observable through a measured width -- the measuring double returns the same width for
  // bold and non-bold, so `measureText(..., true, ...)` survived. What IS observable is the `font`
  // string the measurement assigns to the context, which is why it sits in `RECORDED_STATE`. A fresh
  // context and an unused character are needed: `textMeasurement` caches by text+bold+family and a
  // cache hit skips the font assignment entirely.
  const probeContext = recordingContext();
  emitFontIcon(glyphEmitter(), { fontFamily: 'Arial' }, probeContext, 'n1', 0, 0, 0, 13,
    '\ue0a1', 'rgb(0,0,0)', 'IconFontA', imageStoreOf());
  const fonts = probeContext.setsOf('font');
  assert.strictEqual(fonts.length >= 1, true, 'the measurement did assign a font');
  assert.ok(fonts.every(font => !/bold/.test(font)), 'measured non-bold');
  // And in the ICON family, not the chart's text family: `fontFamily || options.fontFamily`, in that
  // order. Reversing the fallback picks Arial whenever both are set, which no width could reveal.
  assert.ok(fonts.every(font => font.includes('IconFontA') && !font.includes('Arial')));
}
{
  // The `extent` handed to the text primitive is the extent at the CORRECTED size, from the SECOND
  // measurement -- measuring the second time at the box diameter again survived, because the emitted
  // width was never asserted. And `e` from the image record scales the FONT SIZE as well as the box, so
  // dropping it from the size left an icon in a box too large for it.
  const plain = glyphEmitter();
  emitFontIcon(plain, { fontFamily: 'Arial' }, measureContext, 'n1', 0, 0, 0, 10,
    'ij', 'rgb(0,0,0)', 'icons', imageStoreOf());
  const scaled = glyphEmitter();
  emitFontIcon(scaled, { fontFamily: 'Arial' }, measureContext, 'n1', 0, 0, 0, 10,
    'ij', 'rgb(0,0,0)', 'icons', imageStoreOf({ ij: { e: 2, dx: 0, dy: 0 } }));
  const [bare] = plain.of('text');
  const [doubled] = scaled.of('text');
  assert.ok(Math.abs(bare.args[4] - 25.25658350974743) < 1e-9, 'the corrected size');
  assert.strictEqual(doubled.args[4], bare.args[4] * 2, '`e` scales the font size, not just the box');
  assert.ok(Math.abs(bare.args[10] - 12.649110640673518) < 1e-9, 'the extent at the corrected size');
  assert.strictEqual(doubled.args[10], bare.args[10], 'which `e` does NOT touch');
  assert.strictEqual(doubled.args[15], ICON_BOX_FACTOR * 10 * 2);
}
{
  // THE FILLED TEXT BRANCH, previously covered only for its `emitter.circle` call shape. It routes
  // through `emitLinkLabel`, but the arguments `emitGlyph` computes are all visible in the emitted text
  // primitive, and eight mutants lived in them: the disc losing its fill, the four-character cap, the
  // font-size table index, easing not reaching the font size, the white default font colour, and both
  // halves of the bold test.
  const emitter = glyphEmitter();
  emitGlyph(emitter, measureContext, 'n1', 100, 50, 1,
    { c: 'rgb(255,0,0)', t: 'ABCDEF' }, viewOptionsOf(), { fontFamily: 'Arial' }, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.names(), ['circle', 'text'], 'disc under, text over');
  assert.strictEqual(emitter.of('circle')[0].args[5], 'rgb(255,0,0)', 'the disc IS filled');
  const [text] = emitter.of('text');
  assert.strictEqual(text.args[2], 'ABCD', 'capped at four characters -- a glyph never wraps');
  assert.strictEqual(text.args[3], NAMED_COLORS.white, 'white by default');
  assert.strictEqual(text.args[4], STYLE.glyphFontSizes[3], 'sized by text LENGTH minus one');
  assert.strictEqual(text.args[5], true, 'bold unless switched off');
  // The sub-id: a glyph's text is a label on the glyph, so it carries its own suffix.
  assert.strictEqual(text.args[6], 'n1\u2704t');
}
{
  // BOLD IS TESTED WITH `hasOwnProperty`, not truthiness, so `fb: false` reads as "not bold" while an
  // ABSENT `fb` still defaults to bold. Both mutations of that expression -- inverting the
  // `hasOwnProperty` test, and `&&` for `||` -- leave an absent `fb` reading as NOT bold, and neither
  // was caught while only image glyphs were tested.
  const absent = glyphEmitter();
  emitGlyph(absent, measureContext, 'n1', 0, 0, 1, { c: 'rgb(255,0,0)', t: 'A' },
    viewOptionsOf(), {}, 0, imageStoreOf());
  assert.strictEqual(absent.of('text')[0].args[5], true, 'no `fb` at all: bold');
  const off = glyphEmitter();
  emitGlyph(off, measureContext, 'n1', 0, 0, 1, { c: 'rgb(255,0,0)', t: 'A', fb: false, fc: 'rgb(1,2,3)' },
    viewOptionsOf(), {}, 0, imageStoreOf());
  assert.strictEqual(off.of('text')[0].args[5], false, '`fb: false`: not bold');
  assert.strictEqual(off.of('text')[0].args[3], 'rgb(1,2,3)', 'and `fc` overrides the white default');
  assert.strictEqual(off.of('text')[0].args[4], STYLE.glyphFontSizes[0], 'one character: the largest size');
  const on = glyphEmitter();
  emitGlyph(on, measureContext, 'n1', 0, 0, 1, { c: 'rgb(255,0,0)', t: 'A', fb: true },
    viewOptionsOf(), {}, 0, imageStoreOf());
  assert.strictEqual(on.of('text')[0].args[5], true, '`fb: true`: bold');
}
{
  // EASING SCALES THE FONT SIZE TOO, so the text grows with the disc instead of overflowing it. Only the
  // disc radius was asserted before, so dropping easing from the font size survived. The dirty map is
  // keyed by ITEM: an id carrying a glyph sub-id is stripped back before it is recorded, and using the
  // full id survived because no test used an id with a suffix.
  const emitter = glyphEmitter();
  const viewOptions = { ...viewOptionsOf(), easingValue: 0.5 };
  emitGlyph(emitter, measureContext, `n1${'\u2704'}3`, 0, 0, 1,
    { c: 'rgb(255,0,0)', t: 'AB', a: true }, viewOptions, {}, 0, imageStoreOf());
  assert.strictEqual(emitter.of('text')[0].args[4], STYLE.glyphFontSizes[1] * 0.5);
  assert.strictEqual(emitter.of('circle')[0].args[2], STYLE.glyphBaseRadius * 0.5);
  assert.deepStrictEqual([...viewOptions.stillDirty], [['n1', 2]], 'keyed by item, suffix stripped');
}
{
  // `maxWidth` is 1.7 TIMES THE RADIUS, not the diameter -- text sits over a circle, so some overflow
  // past the diameter still reads as inside the badge. It only binds when the text is wider than that,
  // which the shared measuring double's 6px-per-character never is, so the constant survived. A
  // deliberately fat measuring context makes the clamp bite, and then the emitted width IS the clamp.
  const fat = recordingContext();
  fat.measureText = text => ({ width: `${text}`.length * 60 });
  const emitter = glyphEmitter();
  emitGlyph(emitter, fat, 'n1', 0, 0, 1, { c: 'rgb(255,0,0)', t: 'MMMM', ff: 'FatFontB' },
    viewOptionsOf(), {}, 0, imageStoreOf());
  const [text] = emitter.of('text');
  assert.strictEqual(text.args[10], Math.round(1.7 * STYLE.glyphBaseRadius), 'shrunk to 1.7 * radius');
  assert.ok(text.args[4] < STYLE.glyphFontSizes[3], 'and the font size came down with it');
}
{
  // A FILLED GLYPH WITH NO CONTENT draws the disc and stops. The `hasContent` guard inside the fill
  // branch is what makes that safe: without it the icon path reads `glyph.fi.t` off an absent `fi` and
  // throws inside the draw loop, killing the whole frame. Nothing above reached the branch, because the
  // no-content case tested carried `t` and so went down the text path instead.
  const emitter = glyphEmitter();
  const outer = emitGlyph(emitter, measureContext, 'n1', 0, 0, 1, { c: 'rgb(255,0,0)' },
    viewOptionsOf(), {}, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.names(), ['circle'], 'the disc alone');
  assert.strictEqual(outer, STYLE.glyphBaseRadius + STYLE.glyphBorderWidth / 2);
}
{
  // A FILLED glyph with a font ICON inscribes the icon in the disc -- `radius / √2` -- and defaults the
  // icon colour to BLACK, since it sits on a coloured fill. Only the UNFILLED icon path was covered, so
  // passing the full radius here, and defaulting to white, both survived.
  const emitter = glyphEmitter();
  emitGlyph(emitter, measureContext, 'n1', 0, 0, 1, { c: 'rgb(255,0,0)', fi: { t: 'i' } },
    viewOptionsOf(), { iconFontFamily: 'icons' }, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.names(), ['circle', 'rect', 'text'], 'disc, hit box, icon');
  const inscribed = STYLE.glyphBaseRadius / 1.41421;
  assert.ok(Math.abs(emitter.of('rect')[0].args[0] + inscribed) < 1e-9, 'inscribed, not the full radius');
  assert.strictEqual(emitter.of('text')[0].args[3], NAMED_COLORS.black);
}
{
  // AN UNFILLED IMAGE GLYPH recomputes its own offsets against the RADIUS rather than reusing
  // `writeHaloBounds`, and that arithmetic was entirely untested -- every unfilled-image case above used
  // a store with no record at all. Six mutants lived in these four lines: the `e` fallback, `dx`/`dy`
  // read as absolute rather than as a percentage of the radius, `dy` taken from `dx`, `e` dropped from
  // the extent, and the offset subtracted at the far corner.
  const emitter = glyphEmitter();
  emitGlyph(emitter, measureContext, 'n1', 0, 0, 1, { u: 'a.png' }, viewOptionsOf(), {}, 0,
    imageStoreOf({ 'a.png': { e: 2, dx: 50, dy: -25 } }));
  const radius = STYLE.glyphBaseRadius;
  // e 2 doubles the extent; dx 50 shifts by half a radius, dy -25 by a quarter, BOTH corners the same way.
  assert.deepStrictEqual(emitter.of('image')[0].args.slice(0, 4), [
    -2 * radius + 0.5 * radius, -2 * radius - 0.25 * radius,
    2 * radius + 0.5 * radius, 2 * radius - 0.25 * radius,
  ]);
}
{
  // THE HORIZONTAL ROW, coordinate by coordinate, at a scale that is NOT 1 and with glyphs of DIFFERENT
  // sizes. Both omissions mattered: every row case above used scale 1 and identical glyphs, so dropping
  // `* scale` from the step, dropping `GLYPH_GAP`, measuring the gap from the left glyph twice, taking
  // the trailing shift from the first glyph rather than the last, dropping `GLYPH_LABEL_GAP`, and
  // passing `row[slot]` instead of the walked glyph were all invisible.
  //
  // Anchor 500, scale 2, glyphs of `e` 1 and 3. The row ends before the anchor: the last glyph's radius
  // (9 * 3 + 1, the border's outer half) plus the 3px label gap, all times 2, back off 500 -> 434. The
  // step to the next is (28 + 1 + 10) * 2 = 82, so 352.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png', e: 3 }],
    500, 100, 2, false, false, 'node1', undefined, {}, () => 'rgb(0,0,0)', viewOptionsOf(), {}, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.of('circle').map(call => call.args.slice(0, 3)), [
    [434, 100, 54],
    [352, 100, 18],
  ]);
  // The ids are `baseId + separator + slot`, and the separator is a literal character rather than a
  // punctuation mark an id could contain. Dropping it, or decrementing the slot, both survived a
  // regex that only anchored the trailing digit.
  assert.deepStrictEqual(emitter.of('image').map(call => call.args[5]), ['node1\u27040', 'node1\u27041']);
}
{
  // THE CENTRED HORIZONTAL ROW is the same walk with the start pre-shifted by HALF the row length. With
  // unequal glyphs the midpoint test above was satisfied by the wrong halving too, so the positions are
  // pinned outright: half of the single 82px step is 41 either side.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png', e: 3 }],
    0, 0, 2, true, false, 'n', undefined, {}, () => 'rgb(0,0,0)', viewOptionsOf(), {}, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.of('circle').map(call => call.args.slice(0, 3)), [
    [41, 0, 54],
    [-41, 0, 18],
  ]);
}
{
  // ALONG A TANGENT, with a tangent that is neither axis-aligned so `tdx` and `tdy` are distinguishable,
  // and at scale 2. The earlier vertical-tangent case could not see the two advance functions swapped,
  // nor the half-row pre-shift dropped, nor its sign flipped.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png' }],
    0, 0, 2, true, false, 'n', undefined, { tdx: 0.6, tdy: 0.8 },
    () => 'rgb(0,0,0)', viewOptionsOf(), { glyphsAlongLink: true }, 0, imageStoreOf());
  const circles = emitter.of('circle');
  // Row length (10 + 1 + 10) * 2 = 42; half of it along (0.6, 0.8) is (12.6, 16.8).
  assert.ok(Math.abs(circles[0].args[0] - 12.6) < 1e-9 && Math.abs(circles[0].args[1] - 16.8) < 1e-9);
  assert.ok(Math.abs(circles[1].args[0] + 12.6) < 1e-9 && Math.abs(circles[1].args[1] + 16.8) < 1e-9);
}
{
  // ALONG AN ARC, pinned by coordinate rather than by symmetry. The symmetry argument above holds under
  // a NEGATIVE `signf`, a non-zero starting tangent, a scale of 1 and equal glyph sizes, so eleven
  // mutants walked through it: the sweep losing its sign, the sweep pairing a glyph with itself, the
  // start angle not seeded from the tangent, the end angle taking the full sweep or negating it, three
  // separate errors in the chord, the chord's sine and cosine swapped, its sign flipped, and
  // `advanceX`'s sign flipped. All four of those degeneracies are removed here at once.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext,
    [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png', e: 2 }, { c: 'rgb(0,0,1)', u: 'c.png', e: 3 }],
    0, 0, 2, true, false, 'n', undefined, { R: 200, signf: -1, tangent: 0.3 },
    () => 'rgb(0,0,0)', viewOptionsOf(), { glyphsAlongLink: true }, 0, imageStoreOf());
  const circles = emitter.of('circle');
  const expected = [
    [16.07788098276822, -80.43476597399403, 54],
    [-6.422585433589877, 19.052564933244312, 36],
    [-32.1472374191492, 75.46393152032371, 18],
  ];
  circles.forEach((call, index) => {
    assert.ok(Math.abs(call.args[0] - expected[index][0]) < 1e-9, `arc x ${index}`);
    assert.ok(Math.abs(call.args[1] - expected[index][1]) < 1e-9, `arc y ${index}`);
    assert.strictEqual(call.args[2], expected[index][2]);
  });
}
{
  // THE ARC LAYOUT NEEDS BOTH an anchor radius AND `glyphsAlongLink`. A link anchor carries `R` whether
  // or not glyphs are meant to follow the link, so dropping the flag from the test would bend every
  // centred row on a link -- and survived, since no case supplied `R` with the flag off.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png' }],
    0, 0, 1, true, false, 'n', undefined, { R: 200, signf: -1, tangent: 0.3 },
    () => 'rgb(0,0,0)', viewOptionsOf(), {}, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.of('circle').map(call => call.args.slice(0, 2)), [[10.5, 0], [-10.5, 0]],
    'a plain horizontal row, on the anchor');
}
{
  // The BACKING DISCS are scaled, and sized per glyph. Both discs were the same size at scale 1 with
  // identical glyphs, so dropping `* scale` from the disc radius survived.
  const emitter = glyphEmitter();
  emitGlyphRow(emitter, measureContext, [{ c: 'rgb(1,0,0)', u: 'a.png' }, { c: 'rgb(0,1,0)', u: 'b.png', e: 3 }],
    0, 0, 2, true, true, 'n', undefined, {}, () => 'rgb(9,9,9)', viewOptionsOf(), {}, 0, imageStoreOf());
  assert.deepStrictEqual(emitter.of('circle').map(call => call.args.slice(0, 3)), [
    [41, 0, 75], [-41, 0, 25],
    [41, 0, 54], [-41, 0, 18],
  ]);
}

console.log('suite-rendering: all assertions passed');
