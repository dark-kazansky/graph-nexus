/**
 * Persisted suite for the drag gestures and the two hit-testing helpers they depend on.
 *
 * Modules covered:
 *   src/createLinkDragger.js   src/marqueeDragger.js     src/nodeMoveDragger.js
 *   src/resizeDragger.js       src/viewPanDragger.js     src/panDragger.js
 *   src/linkOffsetDragger.js   src/selectionHandles.js   src/hitRegions.js
 *   src/shadowHitTest.js
 *
 * Every dragger is driven through its real lifecycle -- construct, `dragMove` one or more times,
 * `endDrag(false)` or `endDrag(true)` -- against a recording chart double, and the assertions are
 * about the *observable outcome*: where the nodes ended up, what the view offsets are, which
 * events fired on which of the two event buses. The draggers mutate a shared model in place and
 * commit or rewind at the end, so "what is in the model after endDrag" is the contract that
 * matters and is what is pinned here.
 *
 * Run: node tests/suite-draggers.mjs
 */
import assert from 'node:assert';

import { createLinkDragger } from '../src/input/createLinkDragger.js';
import { marqueeDragger } from '../src/draggers/marqueeDragger.js';
import { nodeMoveDragger, comboParentsOf, alsoDragFromLegacyRequest } from '../src/draggers/nodeMoveDragger.js';
import {
  resizeDragger, HANDLE_EDGES, handleEdgesFor, resizeSubIdOf, linkIsPathRouted,
  chooseDraggerKind, createDragger,
} from '../src/draggers/resizeDragger.js';
import { viewPanDragger } from '../src/input/viewPanDragger.js';
import { panDragger } from '../src/draggers/panDragger.js';
import { linkOffsetDragger } from '../src/draggers/linkOffsetDragger.js';
import {
  drawResizeHandles, drawSquareHandle, drawCircleHandle, drawHandlesForPrimitive,
} from '../src/draggers/selectionHandles.js';
import { roundedRectRegions } from '../src/draggers/hitRegions.js';
import {
  createShadowHitTester, createShadowColourMap, NOTHING_HIT, MAX_SEARCH_STEPS,
} from '../src/draggers/shadowHitTest.js';
import { PrimitiveType } from '../src/core/constants.js';
import { LAYER } from '../src/render/layerStack.js';
import { NAMED_COLORS, rgb, toRgbaChannelsCached } from '../src/core/color.js';

/**
 * Runs `body` with `Math.random` replaced by a fixed queue of values.
 *
 * The shadow hit tester's two secrets -- the reserved background colour and the per-item colours --
 * are drawn from `Math.random` and are otherwise unobservable, which is why several of its
 * behaviours went unpinned: the background short-circuit could only be reached by a pixel whose
 * colour equalled the reserved one, and the collision avoidance could only be reached by forcing a
 * collision. Both become reachable once the source of randomness is known.
 *
 * `channel()` is `Math.floor(239 * Math.random()) + 1`, so a queued 0 yields channel 1.
 * Exhausting the queue falls back to 0, which keeps a runaway from hanging.
 */
const withRandom = (values, body) => {
  const real = Math.random;
  const queue = [...values];
  const drawn = [];
  Math.random = () => {
    const value = queue.length ? queue.shift() : 0;
    drawn.push(value);
    return value;
  };
  try {
    return body(drawn);
  } finally {
    Math.random = real;
  }
};

/* ============================================================ shared doubles */

/** The sub-id separator the id helpers use, spelled once. */
const SUB = '\u2704';

/**
 * A recording legacy event bus.
 *
 * `answers` maps an event name to either a fixed reply or a function, because every dragger's
 * control flow turns on what a legacy `dragstart` / `dragend` handler returns -- the veto, the
 * axis-constraint request and the `alsoDrag` request all arrive that way.
 */
const makeLegacy = (answers = {}) => {
  const calls = [];
  return {
    calls,
    names: () => calls.map(call => call[0]),
    trigger(...args) {
      calls.push(args);
      const answer = answers[args[0]];
      return typeof answer === 'function' ? answer(...args) : answer;
    },
  };
};

/** A recording modern event bus. `privateFire` is a separate channel and is kept separate. */
const makeEvents = () => {
  const fired = [];
  const priv = [];
  return {
    fired,
    priv,
    names: () => fired.map(entry => entry.name),
    fire: (name, event) => fired.push({ name, event }),
    privateFire: (name, arg) => priv.push({ name, arg }),
  };
};

/**
 * A view double with an explicit, *non-identity* world transform.
 *
 * World = (view - offset) / zoom, which is the shape of a real pan/zoom. Using zoom 2 rather than
 * 1 everywhere is deliberate: it makes any dragger that forgets to convert a screen delta into
 * world units fail, which an identity transform would hide.
 */
const makeView = ({ zoom = 1, offsetX = 0, offsetY = 0 } = {}) => {
  const state = { zoom, offsetX, offsetY, cancelScrollCalls: 0 };
  const view = {
    state,
    zoom: value => (value === undefined ? state.zoom : (state.zoom = value)),
    offsetX: value => (value === undefined ? state.offsetX : (state.offsetX = value)),
    offsetY: value => (value === undefined ? state.offsetY : (state.offsetY = value)),
    viewToWorldX: x => (x - state.offsetX) / state.zoom,
    viewToWorldY: y => (y - state.offsetY) / state.zoom,
    cancelScroll: () => { state.cancelScrollCalls += 1; },
    maybeScroll: () => null,
  };
  return view;
};

/**
 * A selection double over a Set, with the extra methods the draggers use.
 *
 * `calls` records the *suppression flag* every mutating call passes, not just the id. The marquee
 * reconciles a whole rectangle per frame and relies on suppressing the model's own per-item event
 * so it can fire one `selection-change` for the batch; a double that ignored the second argument
 * would make "suppressed" and "not suppressed" indistinguishable, so it is recorded here.
 */
const makeSelection = (ids = []) => {
  const set = new Set(ids);
  const calls = [];
  return {
    set,
    calls,
    has: id => set.has(id),
    get: () => [...set],
    add: (id, suppress) => { calls.push(['add', id, suppress]); return set.add(id); },
    remove: (id, suppress) => { calls.push(['remove', id, suppress]); return set.delete(id); },
    clear: (suppress) => { calls.push(['clear', undefined, suppress]); return set.clear(); },
    // `hasChanged(before)` is asked by the marquee before it rolls back, so it must be a genuine
    // comparison against the supplied snapshot rather than a stored flag.
    hasChanged: (before) => {
      if (before.size !== set.size) return true;
      for (const id of set) if (!before.has(id)) return true;
      return false;
    },
  };
};

/**
 * A model double over a plain id->item map.
 *
 * `moveAllNodesTo` is the important one: it applies a delta to every node *from the recorded
 * baseline*, which is why the draggers can call it repeatedly per frame without accumulating
 * drift. Implemented here exactly that way so the drift-free property is actually exercised.
 */
const makeModel = (items = {}, { selection = [] } = {}) => {
  const log = [];
  const model = {
    items,
    log,
    selection: makeSelection(selection),
    // Strips the sub-id, as the real model does internally -- grabbing a node by its label still
    // identifies the node, which several draggers rely on.
    getByID: id => (id === null || id === undefined ? null : items[`${id}`.split(SUB)[0]] || null),
    getNodeByID: id => items[id] || null,
    setDirty: (id) => { log.push({ kind: 'setDirty', id }); },
    moveNode: (id, x, y, done) => {
      const node = items[id];
      node.x = x;
      node.y = y;
      log.push({ kind: 'moveNode', id, x, y });
      if (done) done();
    },
    moveAllNodesTo: (positions, dx, dy) => {
      positions.forEach((origin, node) => {
        node.x = origin.x + dx;
        node.y = origin.y + dy;
      });
      log.push({ kind: 'moveAllNodesTo', dx, dy });
    },
    removeItem: (ids) => { log.push({ kind: 'removeItem', ids }); ids.forEach((id) => { delete items[id]; }); },
    setProperties: (props, a, b) => { log.push({ kind: 'setProperties', props, a, b }); },
    drawInTransientLayer: (ids) => { log.push({ kind: 'transient', ids }); },
    clearExtraItemsInTransientLayer: () => { log.push({ kind: 'clearTransient' }); },
    setLinkOffset: (id, off) => { items[id].off = off; log.push({ kind: 'setLinkOffset', id, off }); },
    getShownNodes: () => Object.fromEntries(Object.entries(items).filter(([, i]) => i.type === 'node')),
    getShownLinks: () => Object.fromEntries(Object.entries(items).filter(([, i]) => i.type === 'link')),
    getAncestryIds: (id, includeSelf) => {
      const chain = [];
      let at = items[id];
      while (at && at.parentId) { chain.unshift(at.parentId); at = items[at.parentId]; }
      return includeSelf ? [...chain, id] : chain;
    },
    topParentId: (id) => {
      let at = items[id];
      let top = id;
      while (at && at.parentId) { top = at.parentId; at = items[at.parentId]; }
      return top;
    },
    findAllComboChildren: (into, id) => {
      Object.values(items).forEach((item) => {
        if (item.parentId === id) { into.push(item.id); model.findAllComboChildren(into, item.id); }
      });
    },
    firstVisibleItemInAncestry: id => items[id],
    updateItemInWidgetsCache: (item) => { log.push({ kind: 'widgetsCache', id: item.id }); },
  };
  return model;
};

/** A whole chart double. */
const makeChart = ({ items = {}, selection = [], options = {}, view = makeView(), legacy = makeLegacy() } = {}) => {
  const model = makeModel(items, { selection });
  const events = makeEvents();
  const merged = [];
  const comboResizes = [];
  const chart = {
    model,
    events,
    legacyEvents: legacy,
    getView: () => view,
    controller: {
      options: () => options,
      merge: (list) => { merged.push(list); },
      pushAnimation: () => {},
      combo: { internalUse: { afterComboResize: id => comboResizes.push(id) } },
    },
    overlays: { chooseDefaultDragger: id => `overlay:${id}` },
    interactionsController: { getActiveDragger: () => null, updateCursor: () => {} },
  };
  return { chart, model, events, legacy, view, merged, comboResizes, items };
};

/** Pointer props at drag start. `started` defaults to true so a move actually engages. */
const makeProps = ({ x = 0, y = 0, id = null, started = true, ctrl = false, shift = false, button = 0 } = {}) => ({
  x,
  y,
  id,
  button,
  pointerType: 'mouse',
  pointerId: 1,
  isPrimary: true,
  modifierKeys: { consistentCtrl: ctrl, shift, alt: false },
  dragging: { startX: x, startY: y, started },
});

/** A later pointer frame. Draggers read `x`/`y` and sometimes `dragging.started`. */
const frame = (base, x, y, extra = {}) => ({
  ...base,
  x,
  y,
  modifierKeys: { ...base.modifierKeys, ...(extra.modifierKeys || {}) },
  dragging: { ...base.dragging, ...(extra.dragging || {}) },
});

const node = (id, x, y, extra = {}) => ({ id, type: 'node', x, y, ...extra });
const link = (id, id1, id2, extra = {}) => ({ id, type: 'link', id1, id2, ...extra });

/* ============================================================ hitRegions */

{
  // A RECTANGLE WITH NO RADII IS RETURNED AS ITSELF -- one region, not a four-way decomposition.
  // Load-bearing because the decomposition would produce degenerate zero-height halves for a
  // square corner, and callers rely on the cheap single-region path for plain rectangles.
  const plain = roundedRectRegions(0, 0, 10, 20);
  assert.deepStrictEqual(plain, [{ x1: 0, y1: 0, x2: 10, y2: 20 }], 'default radii are all zero');
  assert.deepStrictEqual(roundedRectRegions(0, 0, 10, 20, [0, 0, 0, 0]), plain,
    'explicit zero radii take the same path');
  // The four coordinates are passed straight through in their own slots. The fixture above starts
  // at the origin, so x1 and y1 are both 0 there and an axis swap between them would be invisible;
  // this one gives all four distinct non-zero values so the identity is actually pinned.
  assert.deepStrictEqual(roundedRectRegions(3, 7, 11, 29),
    [{ x1: 3, y1: 7, x2: 11, y2: 29 }], 'each coordinate keeps its own slot');
}
{
  // THE SHORT-CIRCUIT NEEDS ALL FOUR RADII ZERO, so any single rounded corner forces the full
  // decomposition. Checked one corner at a time: dropping any one conjunct from the guard would
  // send exactly one of these four down the cheap single-region path.
  //
  // Each case also pins that the decomposition emits four rectangles plus exactly one circle, and
  // that the circle is the corner that was actually rounded -- so a guard that let a zero-radius
  // corner through (`>= 0` instead of `> 0`) shows up as a fifth region.
  const soloCases = [
    ['top-left', [6, 0, 0, 0], { cx: 6, cy: 6, r: 6 }],
    ['top-right', [0, 6, 0, 0], { cx: 34, cy: 6, r: 6 }],
    ['bottom-right', [0, 0, 6, 0], { cx: 34, cy: 24, r: 6 }],
    ['bottom-left', [0, 0, 0, 6], { cx: 6, cy: 24, r: 6 }],
  ];
  soloCases.forEach(([name, radii, circle]) => {
    const regions = roundedRectRegions(0, 0, 40, 30, radii);
    assert.strictEqual(regions.length, 5,
      `${name}: one rounded corner still forces the decomposition`);
    assert.deepStrictEqual(regions.slice(0, 4).map(region => region.cx), [undefined, undefined, undefined, undefined],
      `${name}: the first four are rectangles`);
    assert.deepStrictEqual(regions[4], circle,
      `${name}: exactly one circle, at that corner`);
  });
  // And with three of four rounded, the ZERO corner contributes no circle -- the count is three,
  // not four, which is what `> 0` buys over `>= 0`.
  [
    ['top-left zero', [0, 2, 3, 4]],
    ['top-right zero', [1, 0, 3, 4]],
    ['bottom-right zero', [1, 2, 0, 4]],
    ['bottom-left zero', [1, 2, 3, 0]],
  ].forEach(([name, radii]) => {
    const circles = roundedRectRegions(0, 0, 40, 30, radii).filter(region => region.cx !== undefined);
    assert.strictEqual(circles.length, 3, `${name}: a square corner gets no circle`);
    assert.ok(circles.every(region => region.r > 0), `${name}: and no degenerate zero-radius circle`);
  });
}
{
  // THE ORDER IS THE PRIORITY ORDER THE CALLER SEES: four rectangles first, then one circle per
  // rounded corner. A caller distinguishes them structurally (`x1` vs `cx`), so the split point
  // in the array is what makes "rectangles first, then circles" checkable at all.
  const regions = roundedRectRegions(0, 0, 100, 60, [10, 10, 10, 10]);
  assert.strictEqual(regions.length, 8, 'four rectangles plus four corner circles');
  const rects = regions.filter(region => region.x1 !== undefined);
  const circles = regions.filter(region => region.cx !== undefined);
  assert.strictEqual(rects.length, 4);
  assert.strictEqual(circles.length, 4);
  assert.deepStrictEqual(regions.slice(0, 4), rects, 'the rectangles come first, in order');
  assert.deepStrictEqual(regions.slice(4), circles, 'and the circles after them');
  // No region carries both tags, which is what makes the structural discrimination sound.
  regions.forEach((region) => {
    assert.notStrictEqual(region.x1 !== undefined, region.cx !== undefined,
      'a region is either a rectangle or a circle, never both');
  });
}
{
  // ONLY ROUNDED CORNERS GET A CIRCLE, and they are pushed in a fixed order:
  // top-left, top-right, bottom-right, bottom-left. Pinned because the radii array arrives in
  // that same order and a caller reading circles positionally would be silently wrong otherwise.
  const regions = roundedRectRegions(0, 0, 100, 60, [5, 0, 0, 7]);
  const circles = regions.filter(region => region.cx !== undefined);
  assert.strictEqual(circles.length, 2, 'two square corners contribute nothing');
  assert.deepStrictEqual(circles[0], { cx: 5, cy: 5, r: 5 }, 'top-left first');
  assert.deepStrictEqual(circles[1], { cx: 7, cy: 53, r: 7 }, 'then bottom-left');
}
{
  // CONTAINMENT: the union really is the rounded rectangle.
  //
  // This is the module's whole purpose, so it is checked by exhaustive sampling rather than by
  // spot values: every lattice point in a bounding box is tested against the union and against an
  // independent reference predicate for a rounded rectangle. Any mis-sized half or mis-centred
  // corner circle shows up as a disagreement.
  const [x1, y1, x2, y2] = [0, 0, 40, 30];
  const radii = [8, 6, 4, 10];
  const regions = roundedRectRegions(x1, y1, x2, y2, radii);

  const inUnion = (x, y) => regions.some((region) => {
    if (region.cx !== undefined) {
      const dx = x - region.cx;
      const dy = y - region.cy;
      return dx * dx + dy * dy <= region.r * region.r;
    }
    return x >= region.x1 && x <= region.x2 && y >= region.y1 && y <= region.y2;
  });

  // Reference: inside the box, and if inside a corner's radius square then also inside its circle.
  const corners = [
    { cx: x1 + radii[0], cy: y1 + radii[0], r: radii[0], sx: -1, sy: -1 },
    { cx: x2 - radii[1], cy: y1 + radii[1], r: radii[1], sx: 1, sy: -1 },
    { cx: x2 - radii[2], cy: y2 - radii[2], r: radii[2], sx: 1, sy: 1 },
    { cx: x1 + radii[3], cy: y2 - radii[3], r: radii[3], sx: -1, sy: 1 },
  ];
  const reference = (x, y) => {
    if (x < x1 || x > x2 || y < y1 || y > y2) return false;
    return corners.every((corner) => {
      const beyondX = corner.sx < 0 ? x < corner.cx : x > corner.cx;
      const beyondY = corner.sy < 0 ? y < corner.cy : y > corner.cy;
      if (!beyondX || !beyondY) return true;
      const dx = x - corner.cx;
      const dy = y - corner.cy;
      return dx * dx + dy * dy <= corner.r * corner.r;
    });
  };

  let checked = 0;
  for (let x = x1 - 2; x <= x2 + 2; x += 1) {
    for (let y = y1 - 2; y <= y2 + 2; y += 1) {
      assert.strictEqual(inUnion(x, y), reference(x, y), `containment disagrees at ${x},${y}`);
      checked += 1;
    }
  }
  assert.ok(checked > 1000, 'the sweep actually covered the box');

  // And the corner that is cut away really is outside: the extreme top-left lattice point sits
  // beyond the 8-unit arc.
  assert.strictEqual(inUnion(x1, y1), false, 'the square corner is not in the union');
  assert.strictEqual(inUnion(x1 + radii[0], y1 + radii[0]), true, 'while the arc centre is');
}
{
  // THE HALVES MEET AT THE MIDPOINT rather than being inset from it, so there is no seam down the
  // middle of the shape. Verified on the returned geometry directly, since a seam one unit wide
  // would slip through a lattice sweep.
  const [left, right, top, bottom] = roundedRectRegions(0, 0, 100, 50, [4, 4, 4, 4]);
  assert.strictEqual(left.x2, 50, 'left half ends at the midpoint');
  assert.strictEqual(right.x1, 50, 'right half begins there');
  assert.strictEqual(top.y2, 25);
  assert.strictEqual(bottom.y1, 25);
  // Each half is inset only along its own edge, by the two radii on that edge.
  assert.strictEqual(left.y1, 4, 'left half inset by the top-left radius');
  assert.strictEqual(left.y2, 46, 'and the bottom-left radius');
  assert.strictEqual(top.x1, 4);
  assert.strictEqual(top.x2, 96);
}
{
  // ASYMMETRIC RADII ARE READ PER CORNER, not averaged -- a copy-paste between the four corners
  // would survive a symmetric fixture. Each of the four is given a distinct value.
  const regions = roundedRectRegions(0, 0, 100, 80, [1, 2, 3, 4]);
  const [left, right, top, bottom] = regions;
  assert.deepStrictEqual([left.y1, left.y2], [1, 76], 'left edge: top-left 1, bottom-left 4');
  assert.deepStrictEqual([right.y1, right.y2], [2, 77], 'right edge: top-right 2, bottom-right 3');
  assert.deepStrictEqual([top.x1, top.x2], [1, 98], 'top edge: top-left 1, top-right 2');
  assert.deepStrictEqual([bottom.x1, bottom.x2], [4, 97], 'bottom edge: bottom-left 4, bottom-right 3');
  const circles = regions.filter(region => region.cx !== undefined);
  assert.deepStrictEqual(circles.map(circle => circle.r), [1, 2, 3, 4], 'all four, in radii order');
}

/* ============================================================ selectionHandles */

/** A sink recording the primitive calls, plus a viewport that is deliberately not the identity. */
const makeSink = () => {
  const rects = [];
  const circles = [];
  return {
    rects,
    circles,
    all: [],
    rect(...args) { const call = { kind: 'rect', args }; rects.push(call); this.all.push(call); },
    circle(...args) { const call = { kind: 'circle', args }; circles.push(call); this.all.push(call); },
  };
};
const viewport = { x: x => x * 2 + 100, y: y => y * 2 + 200 };

{
  // EIGHT HANDLES: four circles at the corners, four squares at the edge midpoints. The two kinds
  // are the affordance -- a corner resizes both axes -- so the counts and the shapes are pinned.
  const sink = makeSink();
  drawResizeHandles(sink, viewport, { x1: 0, y1: 0, x2: 100, y2: 60 }, 1, 'node1', 'red', SUB);
  assert.strictEqual(sink.circles.length, 4, 'corners are circles');
  assert.strictEqual(sink.rects.length, 4, 'edge midpoints are squares');
  assert.strictEqual(sink.all.length, 8);
}
{
  // EVERY HANDLE'S FULL ARGUMENT LIST, positionally, for an asymmetric box away from the origin.
  //
  // This is the assertion the block below used to be missing. Previously only the `n` and `s`
  // handles' x coordinates were checked, so eleven of the sixteen corner/edge coordinates were
  // unpinned: reading `x2` where the code reads `x1`, or `halfHeight` where it reads `halfWidth`,
  // changed nothing any assertion looked at.
  //
  // The fixture is chosen so that no two quantities coincide -- x1 != y1, x2 != y2,
  // halfWidth (50) != halfHeight (30) != halfSize (4) -- which is what makes each substitution
  // observable. Both widths are odd so the floors are live as well.
  const sink = makeSink();
  const bounds = { x1: 10, y1: 20, x2: 111, y2: 81 };
  drawResizeHandles(sink, viewport, bounds, 1, 'itm', 'red', SUB);

  const halfWidth = Math.floor((bounds.x2 - bounds.x1) / 2);
  const halfHeight = Math.floor((bounds.y2 - bounds.y1) / 2);
  assert.deepStrictEqual([halfWidth, halfHeight], [50, 30], 'the fixture is asymmetric and odd');
  const half = 4;

  // The border width and the trailing flags are part of each call and are asserted with it, so a
  // changed constant or a swapped fill/border pair cannot slip through.
  const circleAt = (x, y, direction) => ({
    kind: 'circle',
    args: [
      viewport.x(x), viewport.y(y), half + 1, 'red', 1, NAMED_COLORS.white,
      true, `itm${SUB}${direction}-resize`, -1, undefined, false,
    ],
  });
  const rectAt = (x, y, direction) => ({
    kind: 'rect',
    args: [
      viewport.x(x) - half, viewport.y(y) - half, viewport.x(x) + half, viewport.y(y) + half,
      'red', 1, NAMED_COLORS.white, true, `itm${SUB}${direction}-resize`, -1,
    ],
  });

  assert.deepStrictEqual(sink.all, [
    circleAt(10, 20, 'nw'),
    rectAt(10 + halfWidth, 20, 'n'),
    circleAt(111, 20, 'ne'),
    rectAt(111, 20 + halfHeight, 'e'),
    circleAt(111, 81, 'se'),
    rectAt(111 - halfWidth, 81, 's'),
    circleAt(10, 81, 'sw'),
    rectAt(10, 81 - halfHeight, 'w'),
  ], 'eight handles, clockwise from the top-left, each at its own corner or edge midpoint');

  // Spelled out as a cross-check on the table above: the north/south pair share the top/bottom
  // edges and the east/west pair share the sides, so an axis mix-up between halfWidth and
  // halfHeight is visible as an edge handle leaving its own edge.
  const rectCentre = call => [(call.args[0] + call.args[2]) / 2, (call.args[1] + call.args[3]) / 2];
  assert.deepStrictEqual(rectCentre(sink.rects[0])[1], viewport.y(bounds.y1), 'n sits on the top edge');
  assert.deepStrictEqual(rectCentre(sink.rects[1])[0], viewport.x(bounds.x2), 'e on the right edge');
  assert.deepStrictEqual(rectCentre(sink.rects[2])[1], viewport.y(bounds.y2), 's on the bottom edge');
  assert.deepStrictEqual(rectCentre(sink.rects[3])[0], viewport.x(bounds.x1), 'w on the left edge');
  // The vertical midpoints are floored from y1 and from y2 respectively, so on an odd height they
  // differ by one -- the same preserved asymmetry as n/s on an odd width.
  assert.strictEqual(rectCentre(sink.rects[1])[1], viewport.y(50), 'e at y1 + floor(h/2)');
  assert.strictEqual(rectCentre(sink.rects[3])[1], viewport.y(51), 'w at y2 - floor(h/2)');
}
{
  // THE EMISSION ORDER IS CLOCKWISE FROM THE TOP-LEFT, and each handle's id is
  // `<itemId><separator><direction>-resize` -- which is simultaneously the sub-id the resize
  // dragger decodes and the CSS cursor name. Both consumers depend on that exact string, so it is
  // asserted literally rather than by pattern.
  const sink = makeSink();
  drawResizeHandles(sink, viewport, { x1: 0, y1: 0, x2: 100, y2: 60 }, 1, 'node1', 'red', SUB);
  const ids = sink.all.map(call => call.args[call.kind === 'rect' ? 8 : 7]);
  assert.deepStrictEqual(ids, [
    `node1${SUB}nw-resize`, `node1${SUB}n-resize`, `node1${SUB}ne-resize`, `node1${SUB}e-resize`,
    `node1${SUB}se-resize`, `node1${SUB}s-resize`, `node1${SUB}sw-resize`, `node1${SUB}w-resize`,
  ], 'clockwise from top-left');
  // The direction in each id round-trips through the resize dragger's own decoder, which is the
  // coupling that makes the naming load-bearing rather than cosmetic.
  ids.forEach((id) => {
    const subId = id.split(SUB)[1];
    assert.ok(handleEdgesFor({ subId, type: 'resize' }), `${subId} decodes to edges`);
  });
}
{
  // MIDPOINTS USE `Math.floor`, so an odd-sized box puts its edge handle half a pixel toward the
  // near side rather than on a fractional coordinate. Pinned with an odd width and height, where
  // the floor is observable: 101/2 floors to 50, so `n` sits at x1+50 and `s` at x2-50.
  const sink = makeSink();
  drawResizeHandles(sink, viewport, { x1: 0, y1: 0, x2: 101, y2: 61 }, 1, 'n', 'red', '-');
  // Sink coordinates come back through the viewport, so undo it to read the world point.
  const worldX = value => (value - 100) / 2;
  const worldY = value => (value - 200) / 2;
  const north = sink.rects[0];
  const south = sink.rects[2];
  assert.strictEqual(worldX((north.args[0] + north.args[2]) / 2), 50, 'n at x1 + floor(w/2)');
  assert.strictEqual(worldX((south.args[0] + south.args[2]) / 2), 51, 's at x2 - floor(w/2)');
  void worldY;
  // Which means the two are NOT at the same x for an odd width -- a real asymmetry, preserved.
  assert.notStrictEqual(north.args[0], south.args[0],
    'the floor is applied to the offset, so n and s differ by a pixel on an odd box');
}
{
  // THE SQUARE IS CENTRED ON ITS POINT and the CIRCLE'S RADIUS IS ONE LARGER than the square's
  // half-size, so a corner does not read as undersized next to an edge. That +1 is the documented
  // intent and is invisible unless asserted.
  const sink = makeSink();
  drawResizeHandles(sink, viewport, { x1: 0, y1: 0, x2: 100, y2: 60 }, 1, 'n', '-', '-');
  const square = sink.rects[0].args;
  const circle = sink.circles[0].args;
  // halfSize = floor(4 * scale) = 4 at scale 1.
  assert.strictEqual((square[2] - square[0]) / 2, 4, 'square half-extent is 4');
  assert.strictEqual(circle[2], 5, 'circle radius is 4 + 1');
  // The square brackets its point symmetrically.
  const point = viewport.x(0 + 50);
  assert.strictEqual(square[0], point - 4);
  assert.strictEqual(square[2], point + 4);
}
{
  // SCALE MULTIPLIES THE HALF-SIZE AND IS FLOORED, so a fractional scale cannot produce a
  // fractional handle. Checked at a scale whose product is not an integer.
  const sink = makeSink();
  drawResizeHandles(sink, viewport, { x1: 0, y1: 0, x2: 10, y2: 10 }, 1.6, 'n', '-', '-');
  const square = sink.rects[0].args;
  assert.strictEqual((square[2] - square[0]) / 2, Math.floor(4 * 1.6), 'floor(6.4) = 6');
  assert.strictEqual(sink.circles[0].args[2], Math.floor(4 * 1.6) + 1);
}
{
  // A TRANSPARENT HANDLE GETS A TRANSPARENT OUTLINE, everything else gets white. Otherwise the
  // outline would reveal the position of a handle that is meant to be invisible -- the one case
  // where the outline colour is not simply "white for contrast".
  const sink = makeSink();
  drawSquareHandle(sink, viewport, { x: 1, y: 2 }, 4, 1, 'id', 'transparent');
  drawCircleHandle(sink, viewport, { x: 1, y: 2 }, 4, 1, 'id', NAMED_COLORS.transparent);
  drawSquareHandle(sink, viewport, { x: 1, y: 2 }, 4, 1, 'id', 'red');
  assert.strictEqual(sink.rects[0].args[6], NAMED_COLORS.transparent, 'literal "transparent"');
  // The circle's argument list is one shorter before the outline (no second corner), so the
  // outline sits at index 5 there and index 6 on the rectangle.
  assert.strictEqual(sink.circles[0].args[5], NAMED_COLORS.transparent, 'and the named colour');
  assert.strictEqual(sink.rects[1].args[6], NAMED_COLORS.white, 'anything else outlines white');
}
{
  // THE POINT IS PUT THROUGH THE VIEWPORT, both axes independently -- the handles are drawn in
  // view pixels while the bounds arrive in world coordinates. A fixture whose x and y transforms
  // differ is what catches an axis mix-up.
  const sink = makeSink();
  drawSquareHandle(sink, viewport, { x: 3, y: 7 }, 2, 1, 'id', 'red');
  assert.strictEqual(sink.rects[0].args[0], viewport.x(3) - 2);
  assert.strictEqual(sink.rects[0].args[1], viewport.y(7) - 2);
  drawCircleHandle(sink, viewport, { x: 3, y: 7 }, 2, 1, 'id', 'red');
  assert.strictEqual(sink.circles[0].args[0], viewport.x(3), 'the circle centre is not offset');
  assert.strictEqual(sink.circles[0].args[1], viewport.y(7));
  // Both kinds are filled, and both are drawn at layer index -1 so they sit above item content.
  assert.strictEqual(sink.rects[0].args[7], true, 'filled');
  assert.strictEqual(sink.rects[0].args[9], -1, 'above the item');
  assert.strictEqual(sink.circles[0].args[6], true);
  assert.strictEqual(sink.circles[0].args[8], -1);
}
{
  // `drawHandlesForPrimitive` IS `drawResizeHandles` OVER THE PRIMITIVE'S OWN BOUNDS -- it adds
  // nothing else. Pinned by driving a circle primitive, whose bounds are its centre plus radius,
  // and comparing against the explicit-bounds call.
  const shape = {
    type: PrimitiveType.circle,
    x: 50,
    y: 40,
    r: 10,
    anchorIndex: -1,
    itemPrimitives: { hiddenByGenerator: true },
  };
  const viaPrimitive = makeSink();
  drawHandlesForPrimitive(viaPrimitive, viewport, shape, 1, 'n', 'red', '-');
  const viaBounds = makeSink();
  drawResizeHandles(viaBounds, viewport, { x1: 40, y1: 30, x2: 60, y2: 50 }, 1, 'n', 'red', '-');
  assert.deepStrictEqual(viaPrimitive.all, viaBounds.all, 'identical emission');
  // The scale is FORWARDED, not defaulted. Driven at a scale other than 1, because at 1 a
  // hardcoded `1` in the forwarding call is indistinguishable from passing the argument through.
  const scaled = makeSink();
  drawHandlesForPrimitive(scaled, viewport, shape, 3, 'n', 'red', '-');
  const scaledBounds = makeSink();
  drawResizeHandles(scaledBounds, viewport, { x1: 40, y1: 30, x2: 60, y2: 50 }, 3, 'n', 'red', '-');
  assert.deepStrictEqual(scaled.all, scaledBounds.all, 'the scale reaches drawResizeHandles');
  assert.strictEqual(scaled.circles[0].args[2], Math.floor(4 * 3) + 1, 'and really did scale');
}

/* ============================================================ shadowHitTest */

{
  // COLOURS ARE ALLOCATED ONCE AND CACHED BOTH WAYS. The reverse lookup is only unambiguous
  // because a colour is never reused, so both halves are asserted: the same id yields the very
  // same entry object, and the colour maps back to that id.
  const map = createShadowColourMap();
  const first = map.getColour('n1');
  assert.strictEqual(map.getColour('n1'), first, 'the same entry object, not an equal one');
  assert.strictEqual(map.getId(first.rgb), 'n1', 'and it maps back');
  const second = map.getColour('n2');
  assert.notStrictEqual(second.rgb, first.rgb, 'distinct ids get distinct colours');
  assert.strictEqual(map.getId(second.rgb), 'n2');
  // An entry carries both a css string for the 2D canvas and channel array for WebGL.
  assert.match(first.rgb, /^rgb\(\d+,\d+,\d+\)$/);
  assert.ok(Array.isArray(first.webgl), 'plus pre-converted channels');
}
{
  // A FALSY ID IS "NOTHING" rather than an allocation, so an unidentified primitive does not
  // consume a colour and cannot later be looked up. `NOTHING_HIT` is returned by identity.
  const map = createShadowColourMap();
  [null, undefined, '', 0, false].forEach((falsy) => {
    assert.strictEqual(map.getColour(falsy), NOTHING_HIT, `falsy id ${String(falsy)}`);
  });
  assert.deepStrictEqual(NOTHING_HIT.webgl, [0, 0, 0, 0], 'fully transparent');
  assert.strictEqual(NOTHING_HIT.rgb, undefined, 'and no css colour to draw with');
  // An unallocated colour reads back as null, not undefined -- callers test against null.
  assert.strictEqual(map.getId('rgb(1,2,3)'), null);
}
{
  // COLLISIONS ARE ACTIVELY AVOIDED: the existing colour-to-id map is handed to `randomColor`, which
  // redraws until it finds a colour nobody holds. Two random 24-bit colours essentially never
  // collide, so the previous `notStrictEqual(second.rgb, first.rgb)` assertion passed either way and
  // the avoidance was untested. Here the randomness is pinned so that the SECOND allocation draws
  // the FIRST one's colour and must redraw.
  //
  // Without the avoidance the reverse map is clobbered -- two ids share one colour and the earlier
  // one becomes unreachable, which silently breaks every hit test on it. That is the failure this
  // guards, so it is asserted on the reverse lookup, not just on the two colours differing.
  withRandom([0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5], (drawn) => {
    const map = createShadowColourMap();
    const first = map.getColour('n1');
    assert.strictEqual(first.rgb, rgb(1, 1, 1), 'the first allocation is the queued colour');
    const second = map.getColour('n2');
    assert.strictEqual(second.rgb, rgb(120, 120, 120),
      'the second draws n1\'s colour, finds it taken, and redraws');
    assert.strictEqual(drawn.length, 9, 'nine channel draws: three allocations\' worth');
    assert.strictEqual(map.getId(rgb(1, 1, 1)), 'n1', 'n1 still owns its colour');
    assert.strictEqual(map.getId(rgb(120, 120, 120)), 'n2');
  });
}
{
  // THE WEBGL CHANNELS BYPASS THE SHARED COLOUR CACHE. `toRgbaChannelsCached(colour, true)` skips
  // the cache, so each entry owns its own channel array rather than aliasing the module-wide one --
  // which matters because a WebGL caller receiving the shared array could mutate it under every
  // other consumer of the same colour.
  //
  // Observable only by identity: the values are equal either way, so a value assertion cannot see
  // the difference. That is why the flag was unpinned before.
  const map = createShadowColourMap();
  const entry = map.getColour('gl');
  const cached = toRgbaChannelsCached(entry.rgb);
  assert.deepStrictEqual(entry.webgl, cached, 'same channel values');
  assert.notStrictEqual(entry.webgl, cached, 'but not the shared cached array');
  assert.strictEqual(toRgbaChannelsCached(entry.rgb), cached, 'the cache itself does alias');
  assert.strictEqual(entry.webgl.length, 4, 'rgba, ready for a shader');
}
{
  // THE RESERVED BACKGROUND COLOUR SHORT-CIRCUITS, and that is the only reason an empty pixel is
  // cheap: it returns null on the first read, with NO outward search.
  //
  // Previously the background was untestable -- it is drawn from `Math.random` at construction and
  // exposed nowhere -- so the suite settled for an *unallocated* colour, which also returns null but
  // takes all six reads. Removing the background check entirely was therefore invisible. Pinning the
  // randomness makes the reserved colour known, so the short-circuit can be exercised directly.
  withRandom([0, 0, 0], () => {
    const background = rgb(1, 1, 1);
    const reads = [];
    const context = {
      getImageData(x, y) { reads.push({ x, y }); return { data: [1, 1, 1, 255] }; },
    };
    const tester = createShadowHitTester(context, { webgl: false }, 'state');
    assert.strictEqual(tester.test(60, 70, { drawShadowCanvas: () => {} }), null,
      'the background means nothing there');
    assert.deepStrictEqual(reads, [{ x: 60, y: 70 }],
      'exactly one read: the background short-circuits before the search');
    // And the reserved colour is genuinely reserved -- an item cannot be allocated it, so a
    // background pixel can never be mistaken for an item.
    assert.strictEqual(tester.getShadowColourMap().getId(background), null,
      'no id was ever allocated the background colour');
  });
  // Contrast: a non-background unknown colour costs the full six reads. Asserted alongside so the
  // "one read" figure above is a real discrimination rather than an arbitrary count.
  withRandom([0, 0, 0], () => {
    const reads = [];
    const context = {
      getImageData(x, y) { reads.push({ x, y }); return { data: [200, 200, 200, 255] }; },
    };
    const tester = createShadowHitTester(context, { webgl: false }, 'state');
    assert.strictEqual(tester.test(60, 70, { drawShadowCanvas: () => {} }), null);
    assert.strictEqual(reads.length, MAX_SEARCH_STEPS + 1, 'an unreserved miss does search');
  });
}
{
  // THE DIRECTION GUARD IS A CONJUNCTION OVER BOTH AXES, checked on a point where the two axes
  // DISAGREE. Every earlier fixture used x === y, so `&&`, `||` and a duplicated `x + attempt`
  // test were all indistinguishable -- three quite different guards passing the same assertions.
  //
  // At (100, 0) the x test is true and the y test is false, so the conjunction is false and the
  // walk steps OUTWARDS until y catches up with the try count, then turns round. Under `||`, or
  // under an x-only guard, it would step inward from the first try and read negative y.
  const reads = [];
  const context = { getImageData(x, y) { reads.push([x, y]); return { data: [200, 200, 200, 255] }; } };
  const tester = createShadowHitTester(context, { webgl: false }, 'state');
  tester.test(100, 0, { drawShadowCanvas: () => {} });
  assert.deepStrictEqual(reads, [[100, 0], [101, 1], [102, 2], [103, 3], [102, 2], [101, 1]],
    'both axes must exceed the try count before the walk turns inward');
  assert.ok(reads.every(([, y]) => y >= 0), 'so y never goes negative');

  // The mirrored point, where it is y that is large: the same shape, which is what makes the guard
  // symmetric in its two operands rather than secretly reading x twice.
  const mirrorReads = [];
  const mirror = { getImageData(x, y) { mirrorReads.push([x, y]); return { data: [200, 200, 200, 255] }; } };
  const mirrorTester = createShadowHitTester(mirror, { webgl: false }, 'state');
  mirrorTester.test(0, 100, { drawShadowCanvas: () => {} });
  assert.deepStrictEqual(mirrorReads, [[0, 100], [1, 101], [2, 102], [3, 103], [2, 102], [1, 101]],
    'symmetric in x and y');
}
{
  // The search radius is a small fixed number; pinned so the recursion depth below is anchored to
  // the module's own constant rather than to a copy of it.
  assert.strictEqual(MAX_SEARCH_STEPS, 5);
}

/**
 * A 2D context double backed by a sparse pixel map.
 *
 * The shadow canvas is the mechanism under test, so the double is a real pixel buffer: items are
 * "drawn" by writing their allocated colour into the map, and `getImageData` reads it back. That
 * is what lets the topmost-item assertion below be about painting order rather than about a stub.
 */
const makeShadowContext = (background) => {
  const pixels = new Map();
  const reads = [];
  const parse = colour => colour.slice(4, -1).split(',').map(Number);
  return {
    pixels,
    reads,
    paint: (x, y, colour) => pixels.set(`${x},${y}`, parse(colour)),
    getImageData(x, y) {
      reads.push({ x, y });
      const at = pixels.get(`${x},${y}`) || parse(background);
      return { data: [at[0], at[1], at[2], 255] };
    },
  };
};

{
  // TOPMOST WINS, and it wins because of *painting order*: the shadow canvas holds one colour per
  // pixel, so whichever item is drawn last owns the pixel and is what the read reports. This is
  // the entire hit-testing model, so it is exercised through a real redraw with three overlapping
  // items rather than asserted on a stub.
  //
  // The background colour is reserved at construction and is not observable, so it is recovered
  // by reading a pixel nothing was painted to: that read must come back as null ("nothing there").
  const tester = createShadowHitTester({ getImageData: () => ({ data: [0, 0, 0, 255] }) },
    { webgl: false }, 'drawState');
  const map = tester.getShadowColourMap();
  assert.ok(map && typeof map.getColour === 'function',
    'getShadowColourMap is the reconstructed accessor (GAPS §1) -- it returns the live map');
  // The renderer draws each item in order; the last one to touch a pixel owns it.
  const bottom = map.getColour('bottom');
  const middle = map.getColour('middle');
  const top = map.getColour('top');
  assert.notStrictEqual(bottom.rgb, top.rgb);

  const context = makeShadowContext('rgb(0,0,0)');
  const painted = createShadowHitTester(context, { webgl: false }, 'drawState');
  const colours = painted.getShadowColourMap();
  const zOrder = ['bottom', 'middle', 'top'];
  const renderer = {
    drawShadowCanvas: () => {
      // Painted bottom-to-top over the same pixel, exactly as the real renderer does.
      zOrder.forEach(id => context.paint(20, 30, colours.getColour(id).rgb));
      // And each item also owns a pixel of its own, to prove the reverse lookup is per colour.
      context.paint(1, 1, colours.getColour('bottom').rgb);
      context.paint(2, 2, colours.getColour('middle').rgb);
    },
  };
  assert.strictEqual(painted.test(20, 30, renderer), 'top', 'the last item painted is the hit');
  assert.strictEqual(painted.test(1, 1, renderer), 'bottom', 'and elsewhere, its own item');
  assert.strictEqual(painted.test(2, 2, renderer), 'middle');
  void middle;
}
{
  // THE REDRAW IS LAZY AND HAPPENS ONCE per stale mark, so a burst of hit tests in one frame costs
  // one redraw. `dirty()` is what re-arms it. Without this a chart-wide hover check would redraw
  // the shadow canvas per item.
  const context = makeShadowContext('rgb(0,0,0)');
  const tester = createShadowHitTester(context, { webgl: false }, 'state');
  let draws = 0;
  const renderer = {
    drawShadowCanvas: (target, drawState) => {
      draws += 1;
      assert.strictEqual(target, context, 'the shadow context is the draw target');
      assert.strictEqual(drawState, 'state', 'and the construction-time draw state is passed through');
      context.paint(5, 5, tester.getShadowColourMap().getColour('item').rgb);
    },
  };
  assert.strictEqual(tester.test(5, 5, renderer), 'item');
  assert.strictEqual(draws, 1, 'stale at construction, so the first read draws');
  tester.test(5, 5, renderer);
  tester.test(5, 5, renderer);
  assert.strictEqual(draws, 1, 'and no further reads redraw');
  tester.dirty();
  tester.test(5, 5, renderer);
  assert.strictEqual(draws, 2, 'until it is marked dirty again');
}
{
  // A DEBUG CANVAS GETS AN EXTRA DRAW, and it is drawn FIRST so it shows the same frame the real
  // read sees. The first call receives the renderMode object as its target, which is how the
  // artifact spells it -- pinned as behaviour, not endorsed.
  const context = makeShadowContext('rgb(0,0,0)');
  const renderMode = { webgl: false };
  const tester = createShadowHitTester(context, renderMode, 'state');
  const targets = [];
  const renderer = { drawShadowCanvas: target => targets.push(target) };
  tester.debugCanvas({ marker: 'visible' });
  tester.test(0, 0, renderer);
  assert.strictEqual(targets.length, 2, 'debug copy plus the real draw');
  assert.strictEqual(targets[0], renderMode,
    'DEFECT (as-found): the debug draw is handed renderMode, not the debug canvas');
  assert.strictEqual(targets[1], context, 'the real draw gets the shadow context');
}
{
  // THE RESERVED BACKGROUND COLOUR MEANS NOTHING THERE, and it is distinguishable from an
  // unallocated colour: both return null here, but only the background short-circuits before the
  // outward search. Observable through the read count.
  //
  // The background is random and private, so it is identified by elimination: a pixel that was
  // never painted reads back as the background, and that read must not trigger a search.
  const neverPainted = { getImageData: () => ({ data: [0, 0, 0, 255] }) };
  const reads = [];
  const context = {
    getImageData(x, y) { reads.push({ x, y }); return { data: [7, 7, 7, 255] }; },
  };
  void neverPainted;
  const tester = createShadowHitTester(context, { webgl: false }, 'state');
  const renderer = { drawShadowCanvas: () => {} };
  assert.strictEqual(tester.test(100, 100, renderer), null, 'an unknown colour is still a miss');
  // An unknown (non-background) colour DOES spiral: the initial read plus five steps.
  assert.strictEqual(reads.length, MAX_SEARCH_STEPS + 1,
    'one read per step, plus the requested point');
  // THE STEP IS ONE PIXEL PER TRY, and the recursion counter only bounds the number of tries.
  // Artifact 14670 is
  //   `l + y > s && d + y > s ? u(l - 1, d - 1, f, ++y) : u(l + 1, d + 1, f, ++y)`
  // so the offsets are the literal 1 while `y` appears only in the guard. This assertion is a
  // REPAIR of a port error, not a pinned defect: the module had substituted the counter for the
  // offset, giving 100, 99, 97, 94, 90, 85 -- an accelerating walk that skipped the four nearest
  // pixels on the diagonal and reached fifteen pixels out instead of five. See GAPS.md.
  assert.deepStrictEqual(reads.map(read => read.x), [100, 99, 98, 97, 96, 95],
    'one pixel per try, five tries');
  assert.deepStrictEqual(reads.map(read => read.y), [100, 99, 98, 97, 96, 95],
    'and the same on y -- it is a diagonal, not a ring');
  // DEFECT (as-found, and genuinely the artifact's): the guard compares pixel COORDINATES against a
  // step COUNT, so for any point more than five pixels from the origin it is TRUE and the true
  // branch subtracts -- the search walks up and to the LEFT rather than outwards, contradicting the
  // module's own comment. Only one diagonal is ever searched. Preserved; see GAPS.md §5.
  assert.ok(reads.every((read, at) => read.x === 100 - at), 'and it walks inwards, not outwards');
}
{
  // THE OUTWARD SEARCH IS WHAT MAKES A THIN ITEM CLICKABLE: a one-pixel link two pixels off the
  // aim point is still found, because the search retries diagonally.
  const context = makeShadowContext('rgb(0,0,0)');
  const tester = createShadowHitTester(context, { webgl: false }, 'state');
  const renderer = {
    // Three pixels off the aim point, on the diagonal the search actually walks (see above). With the
    // one-pixel step this is the third try, comfortably inside the five-try budget.
    drawShadowCanvas: () => context.paint(47, 47, tester.getShadowColourMap().getColour('thin').rgb),
  };
  assert.strictEqual(tester.test(50, 50, renderer), 'thin', 'found three steps along the diagonal');
  // The opposite diagonal is NOT searched, which is the practical cost of the defect above.
  const mirror = makeShadowContext('rgb(0,0,0)');
  const mirrorTester = createShadowHitTester(mirror, { webgl: false }, 'state');
  const mirrorRenderer = {
    drawShadowCanvas: () => mirror.paint(53, 53, mirrorTester.getShadowColourMap().getColour('m').rgb),
  };
  assert.strictEqual(mirrorTester.test(50, 50, mirrorRenderer), null,
    'three pixels the other way is a miss');
  // THE REACHABLE RADIUS IS FIVE PIXELS, not fifteen: five tries at one pixel each. This is the
  // assertion that would have caught the accelerating-step port error, and it did not exist before.
  const edge = makeShadowContext('rgb(0,0,0)');
  const edgeTester = createShadowHitTester(edge, { webgl: false }, 'state');
  assert.strictEqual(
    edgeTester.test(50, 50, {
      drawShadowCanvas: () => edge.paint(45, 45, edgeTester.getShadowColourMap().getColour('e').rgb),
    }),
    'e', 'exactly five pixels away is the last reachable pixel',
  );
  const beyond = makeShadowContext('rgb(0,0,0)');
  const beyondTester = createShadowHitTester(beyond, { webgl: false }, 'state');
  assert.strictEqual(
    beyondTester.test(50, 50, {
      drawShadowCanvas: () => beyond.paint(44, 44, beyondTester.getShadowColourMap().getColour('b').rgb),
    }),
    null, 'and six pixels away is out of reach',
  );
  // But not beyond the step limit.
  const far = makeShadowContext('rgb(0,0,0)');
  const farTester = createShadowHitTester(far, { webgl: false }, 'state');
  const farRenderer = {
    drawShadowCanvas: () => far.paint(70, 70, farTester.getShadowColourMap().getColour('far').rgb),
  };
  assert.strictEqual(farTester.test(50, 50, farRenderer), null, 'twenty pixels away is a miss');
}
{
  // THE PRESERVED DEVIATION (GAPS §5): the step direction is chosen by comparing *pixel
  // coordinates* against the *step count*, so which diagonal is searched depends on how far the
  // point happens to be from the canvas origin. Within five pixels of it the search goes one way;
  // everywhere else the other, as asserted above.
  //
  // Pinned precisely because it looks like a bug and is deliberately left as found.
  const reads = [];
  const context = { getImageData(x, y) { reads.push({ x, y }); return { data: [9, 9, 9, 255] }; } };
  const tester = createShadowHitTester(context, { webgl: false }, 'state');
  tester.test(0, 0, { drawShadowCanvas: () => {} });
  // The direction flips mid-search as the coordinate crosses the try count, so the walk turns round
  // and doubles back over pixels it has already read: out to 3, then back to 1. Pinned as the literal
  // behaviour -- there is no residue to reconstruct an intent from.
  //
  // With the one-pixel step restored (see the block above and GAPS.md) the sequence is a clean
  // out-and-back. Under the accelerating-step port error it read 0, 1, 3, 0, 4, -1 -- reaching a
  // NEGATIVE coordinate, i.e. off the canvas entirely, which `getImageData` would have rejected in a
  // real context rather than a recording double. That is the sharpest evidence the step was wrong.
  assert.deepStrictEqual(reads.map(read => read.x), [0, 1, 2, 3, 2, 1],
    'DEVIATION: near the origin the walk changes direction and revisits pixels');
  assert.ok(reads.every(read => read.x >= 0), 'and it never leaves the canvas');
}
{
  // FLOORED COORDINATES: a fractional pointer position reads a whole pixel, since `getImageData`
  // has no sub-pixel meaning. Asserted on the recorded read.
  const reads = [];
  const context = { getImageData(x, y) { reads.push({ x, y }); return { data: [0, 0, 0, 255] }; } };
  const tester = createShadowHitTester(context, { webgl: false }, 'state');
  tester.test(10.9, 20.2, { drawShadowCanvas: () => {} });
  assert.deepStrictEqual(reads[0], { x: 10, y: 20 }, 'floored, not rounded');
}
{
  // IN WEBGL MODE the renderer reads the pixel itself, no 2D redraw happens at all, and the read
  // is AUTHORITATIVE -- an unrecognised colour returns null immediately rather than spiralling.
  // That last part is the behavioural difference worth pinning: the same miss costs six reads in
  // 2D mode and one here.
  const calls = [];
  const webglRenderer = {
    drawShadowCanvas: (x, y) => { calls.push({ x, y }); return [11, 22, 33, 255]; },
  };
  const context = { getImageData: () => assert.fail('the 2D context must not be touched') };
  const tester = createShadowHitTester(context, { webgl: true }, 'state', webglRenderer);
  const colour = tester.getShadowColourMap().getColour('gl-item');
  assert.strictEqual(tester.test(4.7, 8.2, { drawShadowCanvas: () => assert.fail('no 2D redraw') }),
    null, 'an unallocated colour is a miss with no search');
  assert.deepStrictEqual(calls, [{ x: 4, y: 8 }], 'exactly one read, floored');

  // And a colour that IS allocated resolves to its id.
  const channels = colour.rgb.slice(4, -1).split(',').map(Number);
  const hitRenderer = { drawShadowCanvas: () => channels };
  const hitTester = createShadowHitTester(context, { webgl: true }, 'state', hitRenderer);
  const glColour = hitTester.getShadowColourMap().getColour('gl-item');
  assert.strictEqual(rgb(...glColour.rgb.slice(4, -1).split(',').map(Number)), glColour.rgb,
    'rgb() round-trips the channel triple the pixel read produces');
}

/* ============================================================ panDragger (the stub) */

{
  // THE STUB'S CONTRACT IS ITS EVENT BRACKETING AND ITS SLOT, nothing more: it moves nothing, so
  // the only observable outcome is the three legacy triggers and the tracked position.
  const legacy = makeLegacy();
  const { chart } = makeChart({ legacy });
  const props = makeProps({ x: 10, y: 20, id: `n1${SUB}glyph` });
  const dragger = panDragger(chart, `n1${SUB}glyph`, props);

  assert.strictEqual(dragger.type, 'map', 'occupies the active-dragger slot as type "map"');
  assert.strictEqual(dragger.rebuild, undefined,
    'explicitly undefined rather than 0 -- panning changes no item, so there is nothing to rebuild');
  assert.deepStrictEqual(dragger.direction, {}, 'no axis constraints of its own');
  assert.strictEqual(dragger.getCursor(), 'move');
  // `dragstart` is given the BASE id and the SUFFIX separately, so a handler can see which glyph
  // was grabbed while still identifying the item.
  assert.deepStrictEqual(legacy.calls, [['dragstart', 'hand', 'n1', 10, 20, 'glyph']]);
}
{
  // MOVEMENT IS TRACKING ONLY. The view is panned elsewhere, so after three frames the model and
  // view are untouched and the only change is the reported end position. This is the distinction
  // from `viewPanDragger`, which does the arithmetic.
  const legacy = makeLegacy();
  const { chart, model, view } = makeChart({ legacy });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = panDragger(chart, null, props);
  const before = { ...view.state };

  dragger.dragMove(frame(props, 10, 10));
  dragger.dragMove(frame(props, 40, 25));
  assert.strictEqual(dragger.getLastProps().x, 40, 'the latest frame is retained');
  assert.deepStrictEqual({ ...view.state }, before, 'and the view was not touched');
  assert.deepStrictEqual(model.log, [], 'nor the model');

  dragger.endDrag();
  assert.deepStrictEqual(legacy.names(), ['dragstart', 'dragend', 'dragcomplete']);
  // `dragend`/`dragcomplete` report where the gesture finished, which is the whole reason
  // `dragMove` records anything.
  assert.deepStrictEqual(legacy.calls[1], ['dragend', 'hand', null, 40, 25]);
  assert.deepStrictEqual(legacy.calls[2], ['dragcomplete', 'hand', null, 40, 25]);
}
{
  // `endDrag` IS IDEMPOTENT -- a second call fires nothing. Every dragger here guards this way,
  // because a gesture can be ended both by pointer-up and by teardown.
  const legacy = makeLegacy();
  const { chart } = makeChart({ legacy });
  const dragger = panDragger(chart, null, makeProps());
  dragger.endDrag();
  const after = legacy.calls.length;
  dragger.endDrag();
  dragger.endDrag();
  assert.strictEqual(legacy.calls.length, after, 'no duplicate events');
  // But `dragMove` is NOT guarded by the same latch -- unlike `viewPanDragger`, which returns early
  // once ended. There is nothing to protect here, since a move only records a position, so the
  // tracking keeps working after the gesture is over. Pinned because adding the guard for symmetry
  // would be an invisible behaviour change otherwise.
  dragger.dragMove(frame(makeProps(), 123, 456));
  assert.strictEqual(dragger.getLastProps().x, 123, 'a post-end move still updates the tracking');
  assert.strictEqual(legacy.calls.length, after, 'and still fires nothing');
}
{
  // THE END EVENTS REPORT THE BASE ID, not the sub-id-bearing id the pan began on. Only `dragstart`
  // gets the suffix, and separately. Previously every `endDrag` fixture passed `id: null`, so
  // reporting the raw id and reporting the stripped id were indistinguishable at the end of the
  // gesture -- the whole point of computing `itemId` once was unpinned.
  const legacy = makeLegacy();
  const { chart } = makeChart({ legacy });
  const grabbed = `n1${SUB}glyph`;
  const props = makeProps({ x: 1, y: 2, id: grabbed });
  const dragger = panDragger(chart, grabbed, props);
  dragger.dragMove(frame(props, 33, 44));
  dragger.endDrag();
  assert.deepStrictEqual(legacy.calls, [
    ['dragstart', 'hand', 'n1', 1, 2, 'glyph'],
    ['dragend', 'hand', 'n1', 33, 44],
    ['dragcomplete', 'hand', 'n1', 33, 44],
  ], 'the suffix is reported only by dragstart, and only in its own slot');
}
{
  // THE PRESERVED DEVIATION (GAPS §5): the `dragstart` return value is DISCARDED, so unlike every
  // other dragger a handler cannot veto a pan. A truthy answer still yields a working dragger.
  const legacy = makeLegacy({ dragstart: true });
  const { chart } = makeChart({ legacy });
  const dragger = panDragger(chart, null, makeProps());
  assert.ok(dragger, 'DEVIATION: the veto is ignored');
  assert.strictEqual(dragger.type, 'map');
  // And `setLastProps` still feeds the end report, so the caller can override the position.
  dragger.setLastProps(frame(makeProps(), 7, 8));
  dragger.endDrag();
  assert.deepStrictEqual(legacy.calls[1], ['dragend', 'hand', null, 7, 8]);
}

/* ============================================================ viewPanDragger */

{
  // THE VIEW MOVES *WITH* THE POINTER, NOT AGAINST IT.
  //
  // Asserted explicitly because either convention is plausible. `updatePan` computes
  // `panX = pointerX - startX` and `applyOffsets` writes `baseOffsetX + panX`, so dragging right by
  // 30 raises `offsetX` by 30. Since the view's world transform is `world = (view - offset) / zoom`,
  // a larger offset means the world content appears further right -- i.e. the content follows the
  // finger, which is the grab-and-drag feel. The offsets are NOT inverted anywhere in this module.
  const { chart, view, legacy } = makeChart({ view: makeView({ offsetX: 100, offsetY: 200 }) });
  const props = makeProps({ x: 10, y: 20 });
  const dragger = viewPanDragger(chart, props, () => assert.fail('not refused'));

  dragger.dragMove(frame(props, 40, 20));
  assert.strictEqual(view.state.offsetX, 130, '+30 pointer, +30 offset -- same direction');
  assert.strictEqual(view.state.offsetY, 200, 'y untouched');
  assert.strictEqual(dragger.type, 'pan');
  assert.strictEqual(dragger.rebuild, 0, 'panning changes no item geometry');
  assert.strictEqual(dragger.getCursor(), 'move');
  void legacy;
}
{
  // TOTAL DISPLACEMENT EQUALS THE SUMMED POINTER DELTAS, and it is computed from the ORIGIN each
  // frame rather than accumulated -- so intermediate frames cannot drift. Driven over five frames
  // whose deltas sum to (+55, -30), including a backtrack.
  const { chart, view, events, legacy } = makeChart({ view: makeView({ offsetX: 0, offsetY: 0 }) });
  const props = makeProps({ x: 100, y: 100 });
  const dragger = viewPanDragger(chart, props, () => assert.fail('not refused'));

  const deltas = [[10, -10], [20, 5], [-5, -20], [25, -10], [5, 5]];
  let x = 100;
  let y = 100;
  deltas.forEach(([dx, dy]) => {
    x += dx;
    y += dy;
    dragger.dragMove(frame(props, x, y));
  });
  const summedX = deltas.reduce((total, [dx]) => total + dx, 0);
  const summedY = deltas.reduce((total, [, dy]) => total + dy, 0);
  assert.strictEqual(summedX, 55);
  assert.strictEqual(summedY, -30);
  assert.strictEqual(view.state.offsetX, summedX, 'total displacement = summed deltas');
  assert.strictEqual(view.state.offsetY, summedY);

  // One `view-change` per frame, on both event APIs -- the pan is announced as it happens rather
  // than only on commit, since the rendered view has already moved.
  assert.strictEqual(events.fired.filter(entry => entry.name === 'view-change').length, 5);
  assert.strictEqual(legacy.names().filter(name => name === 'viewchange').length, 5);
}
{
  // COMMITTING LEAVES THE PAN IN PLACE. `endDrag(false)` with no veto does not rewind, and it fires
  // no further `view-change` -- the view is already where it belongs.
  const { chart, view, events, legacy } = makeChart({ view: makeView() });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = viewPanDragger(chart, props, () => {});
  dragger.dragMove(frame(props, 40, 60));
  const beforeEnd = events.fired.length;

  dragger.endDrag(false);
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [40, 60], 'the pan stands');
  assert.strictEqual(events.fired.length, beforeEnd, 'and no extra view-change');
  assert.deepStrictEqual(legacy.names(), [
    'dragstart', 'viewchange', 'dragend', 'dragcomplete',
  ], 'no selectionchange, because the gesture did become a drag');
}
{
  // CANCEL RESTORES THE ORIGINAL STATE. The offsets go back to exactly where the drag began, from
  // whatever they had reached -- which is the whole point of holding a baseline rather than
  // integrating deltas.
  const { chart, view, events } = makeChart({ view: makeView({ offsetX: 500, offsetY: -250 }) });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = viewPanDragger(chart, props, () => {});

  dragger.dragMove(frame(props, 100, 100));
  dragger.dragMove(frame(props, 313, -77));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [813, -327], 'moved');

  dragger.endDrag(true);
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [500, -250],
    'cancel restores the pre-drag offsets exactly');
  // And the restore is announced, since the rendered view really did change back.
  assert.strictEqual(events.fired.filter(entry => entry.name === 'view-change').length, 3);
}
{
  // A CANCEL THAT MOVED NOTHING FIRES NO `view-change`. The guard is `|panX| + |panY| > 0`, so a
  // press-and-release does not emit a spurious view event for a pan that never happened.
  const { chart, view, events } = makeChart({ view: makeView({ offsetX: 7, offsetY: 8 }) });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = viewPanDragger(chart, props, () => {});
  dragger.endDrag(true);
  assert.strictEqual(events.fired.length, 0, 'nothing moved, nothing announced');
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [7, 8]);
}
{
  // A `dragend` VETO REWINDS EXACTLY AS A CANCEL DOES -- the two share the branch, so a handler
  // refusing the pan at the end is indistinguishable in outcome from the user aborting it.
  const legacy = makeLegacy({ dragend: true });
  const { chart, view } = makeChart({ legacy, view: makeView({ offsetX: 10, offsetY: 10 }) });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = viewPanDragger(chart, props, () => {});
  dragger.dragMove(frame(props, 60, 60));
  dragger.endDrag(false);
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [10, 10], 'rewound by the veto');
}
{
  // A PRESS THAT NEVER BECAME A DRAG IS A BACKGROUND CLICK, reported as a legacy
  // `selectionchange`. Only on the committed branch -- a cancelled click is not a click.
  const legacy = makeLegacy();
  const { chart } = makeChart({ legacy });
  const props = makeProps({ x: 5, y: 5, started: false });
  const dragger = viewPanDragger(chart, props, () => {});
  dragger.dragMove(frame(props, 5, 5));
  dragger.endDrag(false);
  assert.deepStrictEqual(legacy.names(), ['dragstart', 'dragend', 'selectionchange', 'dragcomplete']);

  const cancelledLegacy = makeLegacy();
  const cancelled = makeChart({ legacy: cancelledLegacy });
  const stub = viewPanDragger(cancelled.chart, makeProps({ started: false }), () => {});
  stub.endDrag(true);
  assert.deepStrictEqual(cancelledLegacy.names(), ['dragstart', 'dragend', 'dragcomplete'],
    'no selectionchange for a cancelled click');
}
{
  // NO MOVEMENT BEFORE THE DRAG THRESHOLD, but the position is still recorded -- that is what
  // `rebaseline` falls back on and what `endDrag` reports. The two halves are asserted together
  // because the early return sits above the `lastProps` assignment.
  const { chart, view } = makeChart({ view: makeView({ offsetX: 3, offsetY: 4 }) });
  const props = makeProps({ x: 0, y: 0, started: false });
  const dragger = viewPanDragger(chart, props, () => {});
  dragger.dragMove(frame(props, 90, 90));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [3, 4], 'the view did not move');
  assert.strictEqual(dragger.getLastProps().x, 90, 'but the frame was recorded');
}
{
  // THE PRESERVED DEVIATION (GAPS §5): `started` is read from the *initial* props object, not from
  // the incoming pointer. Every other dragger consults the current pointer.
  //
  // Observable here because the doubles do NOT alias: a frame reporting `started: true` while the
  // original props still say false leaves the view unmoved. In production the pointer layer mutates
  // its props in place, so the two agree -- which is why this is left as found.
  const { chart, view } = makeChart();
  const props = makeProps({ x: 0, y: 0, started: false });
  const dragger = viewPanDragger(chart, props, () => {});
  dragger.dragMove(frame(props, 50, 50, { dragging: { started: true } }));
  assert.strictEqual(view.state.offsetX, 0,
    'DEVIATION: the fresh frame says started, but the captured props are consulted');
  // Mutating the original props in place -- the aliasing the module relies on -- engages the pan.
  props.dragging.started = true;
  dragger.dragMove(frame(props, 50, 50));
  assert.strictEqual(view.state.offsetX, 50, 'and now it moves');
}
{
  // A NON-OBJECT `dragstart` RETURN REFUSES THE PAN, which is INVERTED relative to
  // `nodeMoveDragger` -- there a plain object is a request and `true` is the veto. Here anything
  // that is not a plain object refuses, and the caller's undo hook is invoked so it can put back
  // whatever it cleared in anticipation.
  [true, 'yes', 42, [1, 2], new Date()].forEach((answer) => {
    const refusals = [];
    const { chart } = makeChart({ legacy: makeLegacy({ dragstart: answer }) });
    const dragger = viewPanDragger(chart, makeProps(), () => refusals.push('undone'));
    assert.strictEqual(dragger, null, `refused by ${String(answer)}`);
    assert.deepStrictEqual(refusals, ['undone'], 'and the caller was told to undo');
  });
  // A falsy answer is silence, not a refusal.
  [undefined, null, false, 0, ''].forEach((answer) => {
    const { chart } = makeChart({ legacy: makeLegacy({ dragstart: answer }) });
    assert.ok(viewPanDragger(chart, makeProps(), () => assert.fail('not refused')),
      `falsy ${String(answer)} is silence`);
  });
}
{
  // A PLAIN OBJECT IS READ AS AXIS CONSTRAINTS, under the legacy API's own short names. The locked
  // axis is ZEROED rather than clamped, so the drag still tracks freely along the axis it keeps.
  const { chart, view } = makeChart({ legacy: makeLegacy({ dragstart: { x: true, y: false } }) });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = viewPanDragger(chart, props, () => assert.fail('not refused'));
  assert.deepStrictEqual(dragger.direction, { horizontalMovement: true, verticalMovement: false },
    'the short names are mapped onto the long ones');

  dragger.dragMove(frame(props, 80, 80));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [80, 0],
    'horizontal tracks fully, vertical is pinned at zero');
}
{
  // AN ABSENT KEY LEAVES THE DEFAULT rather than locking the axis: the constraints are
  // nullish-coalesced, so `{}` permits both axes while `{x: false}` narrows only one.
  //
  // Worth pinning because `nodeMoveDragger` does the opposite with its options object -- an absent
  // flag there means "no". The two draggers genuinely differ.
  const both = makeChart({ legacy: makeLegacy({ dragstart: {} }) });
  const permissive = viewPanDragger(both.chart, makeProps(), () => {});
  assert.deepStrictEqual(permissive.direction,
    { horizontalMovement: true, verticalMovement: true }, 'an empty request narrows nothing');
  const props = makeProps({ x: 0, y: 0 });
  const moved = viewPanDragger(both.chart, props, () => {});
  moved.dragMove(frame(props, 11, 22));
  assert.deepStrictEqual([both.view.state.offsetX, both.view.state.offsetY], [11, 22]);
}
{
  // REBASELINING ON ZOOM. A pan is "original offset plus pointer displacement", which is only
  // meaningful at a fixed zoom -- a zoom changes what a pixel of displacement is worth. So on a
  // zoom change the baseline resets: current offsets and the last pointer position become the new
  // origin, and the drag continues from wherever the zoom left it.
  //
  // The load-bearing part is that it does NOT jump: after the zoom, a further 10px of pointer
  // movement moves the view by exactly 10, measured from the post-zoom offsets.
  const view = makeView({ zoom: 1, offsetX: 0, offsetY: 0 });
  const { chart } = makeChart({ view });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = viewPanDragger(chart, props, () => {});

  dragger.dragMove(frame(props, 100, 50));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [100, 50]);

  // Something else zooms and repositions the view mid-drag.
  view.state.zoom = 2;
  view.state.offsetX = 400;
  view.state.offsetY = 400;

  dragger.dragMove(frame(props, 110, 60));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [410, 410],
    'continues from the post-zoom offsets, by the post-zoom displacement only');

  // And a subsequent frame at the same zoom accumulates from that same new baseline, so the
  // rebaseline was a one-off rather than a per-frame reset.
  dragger.dragMove(frame(props, 130, 60));
  assert.deepStrictEqual([view.state.offsetX, view.state.offsetY], [430, 410]);
}
{
  // `setLastProps` FEEDS THE END REPORT AND THE REBASELINE ORIGIN, so the caller can substitute a
  // scrolled pointer. Both uses are exercised: the substituted position is what `dragend` reports.
  const legacy = makeLegacy();
  const { chart } = makeChart({ legacy });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = viewPanDragger(chart, props, () => {});
  dragger.setLastProps(frame(props, 77, 88));
  assert.strictEqual(dragger.getLastProps().x, 77);
  dragger.endDrag(false);
  assert.deepStrictEqual(legacy.calls[1], ['dragend', 'hand', null, 77, 88]);
}
{
  // AFTER `endDrag` THE DRAGGER IS INERT: further moves do not touch the view, and a second
  // `endDrag` fires nothing. A pan that outlives its gesture must not keep panning.
  const legacy = makeLegacy();
  const { chart, view } = makeChart({ legacy });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = viewPanDragger(chart, props, () => {});
  dragger.endDrag(false);
  const calls = legacy.calls.length;
  dragger.dragMove(frame(props, 999, 999));
  dragger.endDrag(false);
  assert.strictEqual(view.state.offsetX, 0, 'no post-end panning');
  assert.strictEqual(legacy.calls.length, calls, 'and no duplicate end events');
}

/* ============================================================ marqueeDragger */

/** A generate target double, recording the layer switching around the copy. */
const makeTarget = (layer = LAYER.NODES, path = ['some', 'path']) => {
  const log = [];
  let currentLayer = layer;
  let currentPath = path;
  return {
    log,
    copied: [],
    getLayer: () => currentLayer,
    getLayerPath: () => currentPath,
    setLayer(value) { currentLayer = value; log.push({ kind: 'setLayer', value }); },
    setLayerPath(value) { currentPath = value; log.push({ kind: 'setLayerPath', value }); },
    copyPrimitive(primitive) {
      this.copied.push({ ...primitive });
      log.push({ kind: 'copy', layer: currentLayer, path: currentPath });
    },
  };
};

/** Nodes laid out so a rectangle can straddle some and not others. */
const marqueeItems = () => ({
  a: node('a', 10, 10),
  b: node('b', 50, 50),
  c: node('c', 200, 200),
  ab: link('ab', 'a', 'b', { _x: 30, _y: 30 }),
  ac: link('ac', 'a', 'c', { _x: 105, _y: 105 }),
});

{
  // AN INVERTED DRAG IS NORMALISED. Dragging up and to the left makes the anchor the
  // *bottom-right* corner, and the rectangle still comes out well-formed with x1 <= x2 and
  // y1 <= y2 -- which is what lets the containment test below be a plain range check.
  const { chart } = makeChart({
    items: marqueeItems(), options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 100, y: 80 });
  const dragger = marqueeDragger(chart, props);

  dragger.dragMove(frame(props, 20, 10));
  const target = makeTarget();
  dragger.generate(target);
  const outline = target.copied[0];
  assert.deepStrictEqual(
    { x1: outline.x1, y1: outline.y1, x2: outline.x2, y2: outline.y2 },
    { x1: 20, y1: 10, x2: 100, y2: 80 },
    'the anchor became the far corner and the rectangle is still well-formed',
  );
  assert.ok(outline.x1 <= outline.x2 && outline.y1 <= outline.y2);

  // Dragging back past the anchor the other way re-normalises rather than going negative.
  dragger.dragMove(frame(props, 260, 300));
  const later = makeTarget();
  dragger.generate(later);
  assert.deepStrictEqual(
    [later.copied[0].x1, later.copied[0].y1, later.copied[0].x2, later.copied[0].y2],
    [100, 80, 260, 300], 'the anchor is now the near corner again');
}
{
  // THE RECTANGLE IS AN OUTLINE, NOT A FILL, and it is emitted into the HANDLES layer with the
  // layer path cleared -- the marquee is chart furniture, not part of any item's tree. The
  // surrounding layer state is saved and restored, so the generate pass is left as it was found.
  const { chart } = makeChart({ items: marqueeItems(), options: { marqueeLinkSelection: 'off' } });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = marqueeDragger(chart, props);
  const target = makeTarget(LAYER.NODES, ['original', 'path']);
  dragger.generate(target);

  assert.deepStrictEqual(target.log.map(entry => entry.kind),
    ['setLayerPath', 'setLayer', 'copy', 'setLayerPath', 'setLayer']);
  const copy = target.log[2];
  assert.strictEqual(copy.layer, LAYER.HANDLES, 'drawn on top of everything');
  assert.strictEqual(copy.path, null, 'with no layer path');
  assert.strictEqual(target.getLayer(), LAYER.NODES, 'and the caller\'s layer is restored');
  assert.deepStrictEqual(target.getLayerPath(), ['original', 'path'], 'as is its path');

  const outline = target.copied[0];
  assert.strictEqual(outline.type, PrimitiveType.rectangle);
  assert.strictEqual(outline.isFilled, false, 'an outline');
  assert.strictEqual(outline.borderColour, NAMED_COLORS.midgrey);
  assert.strictEqual(outline.fillColour, NAMED_COLORS.blue,
    'the fill colour is still supplied, because the primitive shape is shared');
  // `ok(outline.webglBorderColour)` was vacuous: any truthy channel array satisfied it, including
  // the fill's. Mutation confirmed -- pre-converting the BORDER slot from `fillColour` survived.
  // The two slots are pinned as distinct instead, which is the only thing that separates them.
  assert.ok(Array.isArray(outline.webglBorderColour),
    'colours are pre-converted once, not per frame');
  assert.ok(Array.isArray(outline.webglFillColour));
  assert.notDeepStrictEqual(outline.webglBorderColour, outline.webglFillColour,
    'each pre-converted slot came from its OWN colour -- midgrey and blue are not the same channels');
  // The border width is 1: a hairline outline. Nothing else in the file read it, so a widened
  // marquee border was invisible.
  assert.strictEqual(outline.borderWidth, 1, 'a hairline outline');
  assert.strictEqual(outline.id, null, 'and the marquee is not hit-testable');
  assert.strictEqual(dragger.type, 'marquee');
  assert.strictEqual(dragger.rebuild, 0, 'selection changes no geometry');
  assert.strictEqual(dragger.getCursor(), 'crosshair');
  assert.strictEqual(dragger.scrollable, true);
}
{
  // NODES ARE SELECTED BY CENTRE POINT, so a node counts only when its position is inside -- not
  // when it merely overlaps. Two nodes are inside the swept rectangle and one is far outside.
  const items = marqueeItems();
  const { chart, model, events } = makeChart({ items, options: { marqueeLinkSelection: 'off' } });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = marqueeDragger(chart, props);

  dragger.dragMove(frame(props, 100, 100));
  assert.deepStrictEqual(model.selection.get().sort(), ['a', 'b'], 'the two inside, not the far one');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'selection-change').length, 1,
    'one event for the whole reconciliation, not one per item');
  assert.strictEqual(events.priv.filter(entry => entry.name === 'redraw').length, 1);

  // Shrinking the rectangle deselects again, so the selection tracks the rectangle both ways.
  dragger.dragMove(frame(props, 20, 20));
  assert.deepStrictEqual(model.selection.get(), ['a'], 'b fell outside and was dropped');
  // A frame that changes nothing fires nothing -- the `changed` flag guards the event.
  const before = events.fired.length;
  dragger.dragMove(frame(props, 21, 21));
  assert.strictEqual(events.fired.length, before, 'an unchanged frame is silent');
}
{
  // THE THREE `marqueeLinkSelection` MODES. Each is driven with the same rectangle so the modes are
  // compared directly, which is the only way the distinction between `centre` and `ends` shows up:
  // link `ac` has its midpoint inside the box while one of its endpoints is far outside.
  const sweep = (mode) => {
    const { chart, model } = makeChart({
      items: marqueeItems(), options: { marqueeLinkSelection: mode },
    });
    const props = makeProps({ x: 0, y: 0 });
    const dragger = marqueeDragger(chart, props);
    dragger.dragMove(frame(props, 110, 110));
    return model.selection.get().sort();
  };
  assert.deepStrictEqual(sweep('off'), ['a', 'b'], 'off: links are never caught');
  assert.deepStrictEqual(sweep('centre'), ['a', 'ab', 'ac', 'b'],
    'centre: ac counts, because its midpoint (105,105) is inside even though c is not');
  assert.deepStrictEqual(sweep('ends'), ['a', 'ab', 'b'],
    'ends: ac is refused, because both endpoints must be inside');
}
{
  // AN ADDITIVE MARQUEE ADDS TO THE PRE-DRAG SELECTION instead of replacing it, and either
  // modifier does it. The pre-drag member is retained even once the rectangle no longer covers it,
  // which is the behaviour that distinguishes additive from plain.
  const items = marqueeItems();
  const { chart, model } = makeChart({
    items, selection: ['c'], options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 0, y: 0, ctrl: true });
  const dragger = marqueeDragger(chart, props);

  dragger.dragMove(frame(props, 100, 100));
  assert.deepStrictEqual(model.selection.get().sort(), ['a', 'b', 'c'],
    'c was selected before the drag and is kept');

  // Shift behaves the same way.
  const shiftItems = marqueeItems();
  const shiftChart = makeChart({
    items: shiftItems, selection: ['c'], options: { marqueeLinkSelection: 'off' },
  });
  const shiftProps = makeProps({ x: 0, y: 0, shift: true });
  marqueeDragger(shiftChart.chart, shiftProps).dragMove(frame(shiftProps, 100, 100));
  assert.deepStrictEqual(shiftChart.model.selection.get().sort(), ['a', 'b', 'c']);

  // While a plain marquee replaces it.
  const plainItems = marqueeItems();
  const plain = makeChart({
    items: plainItems, selection: ['c'], options: { marqueeLinkSelection: 'off' },
  });
  const plainProps = makeProps({ x: 0, y: 0 });
  marqueeDragger(plain.chart, plainProps).dragMove(frame(plainProps, 100, 100));
  assert.deepStrictEqual(plain.model.selection.get().sort(), ['a', 'b'], 'c was dropped');
}
{
  // THE MODIFIER IS READ PER FRAME, not captured at drag start, so releasing ctrl mid-drag turns
  // an additive marquee back into a replacing one.
  const items = marqueeItems();
  const { chart, model } = makeChart({
    items, selection: ['c'], options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 0, y: 0, ctrl: true });
  const dragger = marqueeDragger(chart, props);
  dragger.dragMove(frame(props, 100, 100));
  assert.ok(model.selection.has('c'));
  dragger.dragMove(frame(props, 100, 100, { modifierKeys: { consistentCtrl: false } }));
  assert.deepStrictEqual(model.selection.get().sort(), ['a', 'b'], 'no longer additive');
}
{
  // CANCEL RESTORES THE ORIGINAL SELECTION EXACTLY, including dropping everything the marquee
  // added. The `changed` question is asked BEFORE the rollback, because afterwards the selection
  // matches the snapshot by construction and the question could no longer be answered.
  const items = marqueeItems();
  const { chart, model, events } = makeChart({
    items, selection: ['c'], options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = marqueeDragger(chart, props);
  dragger.dragMove(frame(props, 100, 100));
  assert.deepStrictEqual(model.selection.get().sort(), ['a', 'b']);

  dragger.endDrag(true);
  assert.deepStrictEqual(model.selection.get(), ['c'], 'exactly the pre-drag selection');
  // The rollback really did change something, so `selection-change` fires for the round trip.
  assert.strictEqual(events.fired.filter(entry => entry.name === 'selection-change').length, 2);
}
{
  // A CANCELLED MARQUEE THAT SELECTED NOTHING NEW IS SILENT, because the round trip left the
  // selection where it started. `hasChanged` is a real comparison, not a dirty flag.
  const items = marqueeItems();
  const { chart, model, events, view } = makeChart({
    items, selection: ['a'], options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = marqueeDragger(chart, props);
  // A rectangle covering exactly the already-selected node.
  dragger.dragMove(frame(props, 20, 20));
  assert.deepStrictEqual(model.selection.get(), ['a'], 'no net change');
  const before = events.fired.length;
  dragger.endDrag(true);
  assert.strictEqual(events.fired.length, before, 'so the rollback announces nothing');
  assert.strictEqual(view.state.cancelScrollCalls, 1, 'auto-scroll is stopped either way');
}
{
  // COMMITTING KEEPS THE SELECTION and reports it on the LEGACY bus.
  //
  // THE PRESERVED DEVIATION (GAPS §5): the committed path fires legacy `selectionchange` while the
  // cancelled path fires the MODERN `selection-change` -- the two event APIs are notified on
  // opposite branches. Both are asserted against each other here so the asymmetry is explicit.
  const items = marqueeItems();
  const { chart, model, events, legacy } = makeChart({
    items, options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = marqueeDragger(chart, props);
  dragger.dragMove(frame(props, 100, 100));
  const modernBefore = events.fired.length;

  dragger.endDrag(false);
  assert.deepStrictEqual(model.selection.get().sort(), ['a', 'b'], 'the selection stands');
  assert.strictEqual(events.fired.length, modernBefore,
    'DEVIATION: the committed path fires no modern selection-change at end');
  assert.deepStrictEqual(legacy.names(),
    ['dragstart', 'dragend', 'selectionchange', 'dragcomplete'],
    'only the legacy bus hears about the commit');
}
{
  // A `dragend` VETO ROLLS BACK exactly as a cancel does -- same branch, same outcome.
  const items = marqueeItems();
  const legacy = makeLegacy({ dragend: true });
  const { chart, model } = makeChart({
    items, selection: ['c'], legacy, options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = marqueeDragger(chart, props);
  dragger.dragMove(frame(props, 100, 100));
  dragger.endDrag(false);
  assert.deepStrictEqual(model.selection.get(), ['c'], 'rolled back by the veto');
}
{
  // A `dragstart` VETO YIELDS NO DRAGGER AT ALL, and nothing is selected in passing.
  const items = marqueeItems();
  const { chart, model } = makeChart({
    items, legacy: makeLegacy({ dragstart: true }), options: { marqueeLinkSelection: 'off' },
  });
  assert.strictEqual(marqueeDragger(chart, makeProps()), null);
  assert.deepStrictEqual(model.selection.get(), [], 'and the selection is untouched');
}
{
  // THE ANCHOR IS NUDGED BY A MID-DRAG PAN, so it stays pinned to the same WORLD point while the
  // chart auto-scrolls beneath it. Without this the rectangle would shear as the view moved.
  //
  // The pan here is +40 on x, so the anchor moves with the content and the rectangle keeps
  // covering the same world region -- checked in world coordinates, which is what selection uses.
  const view = makeView({ zoom: 1, offsetX: 0, offsetY: 0 });
  const items = marqueeItems();
  const { chart } = makeChart({ items, view, options: { marqueeLinkSelection: 'off' } });
  const props = makeProps({ x: 100, y: 100 });
  const dragger = marqueeDragger(chart, props);

  dragger.dragMove(frame(props, 200, 200));
  view.state.offsetX = 40;
  dragger.dragMove(frame(props, 240, 200));

  const target = makeTarget();
  dragger.generate(target);
  const outline = target.copied[0];
  // Anchor was 100; the pan delta is `last - current = -40`, so the anchor becomes 140.
  assert.strictEqual(outline.x1, 140, 'the anchor followed the pan');
  assert.strictEqual(outline.x2, 240);
  // In world terms that is still the same 100 -> 200 span the user drew.
  assert.strictEqual(view.viewToWorldX(outline.x1), 100, 'pinned to the same world point');
  assert.strictEqual(view.viewToWorldX(outline.x2), 200);
}
{
  // A ZOOM IS EXPLICITLY *NOT* COMPENSATED: the correction requires the zoom to be unchanged,
  // since a zoom would need the anchor rescaled about the zoom centre rather than translated. So a
  // simultaneous pan-and-zoom leaves the anchor where it was.
  const view = makeView({ zoom: 1, offsetX: 0, offsetY: 0 });
  const items = marqueeItems();
  const { chart } = makeChart({ items, view, options: { marqueeLinkSelection: 'off' } });
  const props = makeProps({ x: 100, y: 100 });
  const dragger = marqueeDragger(chart, props);

  dragger.dragMove(frame(props, 200, 200));
  view.state.offsetX = 40;
  view.state.zoom = 2;
  dragger.dragMove(frame(props, 240, 200));

  const target = makeTarget();
  dragger.generate(target);
  assert.strictEqual(target.copied[0].x1, 100,
    'the anchor is left alone -- skipped rather than applied wrongly');
}
{
  // AFTER `endDrag` THE DRAGGER IS INERT for selection purposes, but it still records the frame --
  // `lastProps` is assigned before the `ended` guard, unlike every other dragger here. Pinned as
  // found; it is harmless because the position is only ever reported.
  const items = marqueeItems();
  const legacy = makeLegacy();
  const { chart, model } = makeChart({
    items, legacy, options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = marqueeDragger(chart, props);
  dragger.endDrag(false);
  const calls = legacy.calls.length;

  dragger.dragMove(frame(props, 100, 100));
  assert.deepStrictEqual(model.selection.get(), [], 'no post-end selection');
  assert.strictEqual(dragger.getLastProps().x, 100,
    'but the frame was still recorded -- the assignment precedes the guard');
  dragger.endDrag(false);
  assert.strictEqual(legacy.calls.length, calls, 'and no duplicate end events');
}

/**
 * A DELIBERATELY ASYMMETRIC MARQUEE FIXTURE.
 *
 * `marqueeItems` above lays every node and link midpoint on the x = y diagonal, drags a square
 * rectangle from the origin, and runs at zoom 1 with no offset. That hides four whole classes of
 * defect at once: an x/y axis swap, a dropped view-to-world conversion, a conversion done with the
 * wrong axis's transform, and an inclusive boundary turned strict. Mutation runs confirmed it --
 * fourteen distinct mutations of `updateRects` and `selectWithinRect` survived that fixture.
 *
 * So: zoom 2 with two different non-zero offsets, a rectangle 140 x 40, and every coordinate in the
 * fixture different from every other. The world rectangle works out to x in [15, 85], y in [52, 72],
 * and each node below is placed to make exactly one comparison observable.
 */
const skewView = () => makeView({ zoom: 2, offsetX: 30, offsetY: -14 });
const skewItems = () => ({
  // Comfortably inside on both axes.
  in1: node('in1', 20, 55),
  // Inside on one axis only, in each of the four directions -- these are what an `&&` turned `||`,
  // or an axis tested against the other axis's bounds, wrongly admits.
  outX: node('outX', 90, 60),
  outY: node('outY', 30, 80),
  outUp: node('outUp', 25, 40),
  far: node('far', 500, 900),
  // Exactly on each of the four edges: the comparisons are `<=`, so all four are inside.
  bx1: node('bx1', 15, 63),
  bx2: node('bx2', 85, 68),
  by1: node('by1', 44, 52),
  by2: node('by2', 51, 72),
  // Link midpoints: inside, inside-on-x-only, inside-on-y-only, and above the top edge.
  lcIn: link('lcIn', 'in1', 'outX', { _x: 30, _y: 60 }),
  lcXonly: link('lcXonly', 'outX', 'outY', { _x: 70, _y: 200 }),
  lcAbove: link('lcAbove', 'outUp', 'far', { _x: 40, _y: 25 }),
  // Endpoints both inside, but a midpoint far outside -- so `centre` and `ends` disagree about it.
  lcBoth: link('lcBoth', 'bx1', 'by1', { _x: 999, _y: 999 }),
  // id1 outside, id2 inside: the asymmetry that makes the two endpoint reads distinguishable.
  rev: link('rev', 'outX', 'in1', { _x: 999, _y: 998 }),

  // A midpoint sitting exactly on each of the four world edges. Mutation showed the four `centre`
  // comparisons were `<=` only by assumption: `lcIn` at (30, 60) is comfortably interior, so
  // turning any of them strict changed nothing. Endpoints are `far`/`outX`, both outside, so these
  // four contribute to `centre` and to nothing else.
  lcEdgeX1: link('lcEdgeX1', 'far', 'outX', { _x: 15, _y: 60 }),
  lcEdgeX2: link('lcEdgeX2', 'far', 'outX', { _x: 85, _y: 65 }),
  lcEdgeY1: link('lcEdgeY1', 'far', 'outX', { _x: 40, _y: 52 }),
  lcEdgeY2: link('lcEdgeY2', 'far', 'outX', { _x: 45, _y: 72 }),

  // `ends` reads FOUR comparisons per endpoint, eight in all, and each needs its own boundary case
  // to be more than decoration -- `lcBoth`'s endpoints are (15, 63) and (44, 52), which sit on only
  // two of the eight. Each link below puts exactly one endpoint on exactly one edge, and the
  // from/to pairs are mirrored so the two endpoint reads stay distinguishable. Midpoints are far
  // outside so none of these leak into `centre`.
  evFromX1: link('evFromX1', 'bx1', 'in1', { _x: 999, _y: 997 }),
  evToX1: link('evToX1', 'in1', 'bx1', { _x: 999, _y: 996 }),
  evFromX2: link('evFromX2', 'bx2', 'in1', { _x: 999, _y: 995 }),
  evToX2: link('evToX2', 'in1', 'bx2', { _x: 999, _y: 994 }),
  evFromY1: link('evFromY1', 'by1', 'in1', { _x: 999, _y: 993 }),
  evToY1: link('evToY1', 'in1', 'by1', { _x: 999, _y: 992 }),
  evFromY2: link('evFromY2', 'by2', 'in1', { _x: 999, _y: 991 }),
  evToY2: link('evToY2', 'in1', 'by2', { _x: 999, _y: 990 }),
});

{
  // THE WHOLE SELECTION, NOT A SPOT CHECK, over the asymmetric fixture. A `deepStrictEqual` on the
  // sorted id list is what turns "the right number of nodes" into "the right nodes": a mutant that
  // swaps an axis or drops a conversion generally keeps the count plausible.
  const sweep = (mode) => {
    const view = skewView();
    const { chart, model } = makeChart({
      items: skewItems(), view, options: { marqueeLinkSelection: mode },
    });
    const props = makeProps({ x: 60, y: 90 });
    const dragger = marqueeDragger(chart, props);
    dragger.dragMove(frame(props, 200, 130));
    return model.selection.get().sort();
  };

  // The five nodes inside, four of them exactly on an edge. Each boundary node is the only one on
  // its edge, so turning any single `<=` into `<` drops exactly one id and is caught here.
  assert.deepStrictEqual(sweep('off'), ['bx1', 'bx2', 'by1', 'by2', 'in1'],
    'inside plus all four edges; nothing that is inside on only one axis');

  // `centre` adds the one link whose midpoint is inside. `lcXonly` and `lcAbove` are each inside on
  // a single axis, which is what an `&&` turned `||` -- or a `_y` tested against the x bounds --
  // would let through.
  // `centre` adds the link whose midpoint is interior plus the four sitting exactly on an edge.
  // Each of the four is the only link on its edge, so each `<=` turned `<` drops exactly one id.
  assert.deepStrictEqual(sweep('centre'),
    ['bx1', 'bx2', 'by1', 'by2', 'in1', 'lcEdgeX1', 'lcEdgeX2', 'lcEdgeY1', 'lcEdgeY2', 'lcIn'],
    'centre: midpoint inside on BOTH axes, edges included');

  // `ends` adds the link with both endpoints inside, the eight one-edge cases, and refuses `rev`,
  // whose id1 is outside and id2 inside -- so reading the same endpoint twice is observable. All
  // eight boundary comparisons are covered, four per endpoint, each by exactly one link.
  assert.deepStrictEqual(sweep('ends'), [
    'bx1', 'bx2', 'by1', 'by2',
    'evFromX1', 'evFromX2', 'evFromY1', 'evFromY2',
    'evToX1', 'evToX2', 'evToY1', 'evToY2',
    'in1', 'lcBoth',
  ], 'ends: both endpoints, all eight edge comparisons inclusive, and the reads are not swappable');
}
{
  // THE VIEW-TO-WORLD CONVERSION IS PER AXIS AND IS REALLY APPLIED. The screen rectangle and the
  // world rectangle are different numbers here, and the two axes use different transforms, so
  // dropping either conversion or using the wrong one changes which ids come back -- pinned above.
  // This block pins the two rectangles themselves so the arithmetic is visible rather than implied.
  const view = skewView();
  const { chart } = makeChart({
    items: skewItems(), view, options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 60, y: 90 });
  const dragger = marqueeDragger(chart, props);
  dragger.dragMove(frame(props, 200, 130));

  const target = makeTarget();
  dragger.generate(target);
  const outline = target.copied[0];
  assert.deepStrictEqual([outline.x1, outline.y1, outline.x2, outline.y2], [60, 90, 200, 130],
    'the drawn rectangle is in VIEW coordinates, undivided by the zoom');
  // And the same rectangle in world units is a different, non-square box on both axes.
  assert.deepStrictEqual(
    [view.viewToWorldX(outline.x1), view.viewToWorldY(outline.y1),
      view.viewToWorldX(outline.x2), view.viewToWorldY(outline.y2)],
    [15, 52, 85, 72], 'while selection happens against this world box');
}
{
  // AN ASYMMETRIC MID-DRAG PAN, TWICE OVER, THEN A ZOOM.
  //
  // The existing pan block pans on x only, at zoom 1, over a single frame. That leaves the y
  // correction, the sign of the y delta, and the *refresh* of the remembered transform all
  // unobserved -- a stale `lastOffset` only shows up on a second consecutive pan, and a stale
  // `lastZoom` only after a zoom followed by a pan. All four steps are driven here with different
  // magnitudes on x and y, so the two axes cannot stand in for one another.
  const view = makeView({ zoom: 1, offsetX: 0, offsetY: 0 });
  const { chart } = makeChart({
    items: marqueeItems(), view, options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 100, y: 200 });
  const dragger = marqueeDragger(chart, props);
  const anchorNow = () => {
    const target = makeTarget();
    dragger.generate(target);
    const { x1, y1 } = target.copied[0];
    return [x1, y1];
  };

  dragger.dragMove(frame(props, 150, 260));
  assert.deepStrictEqual(anchorNow(), [100, 200], 'no pan yet, so the anchor is where the drag began');

  // Pan 1: +40 on x, +7 on y. The delta is `remembered - current`, so the anchor moves the other way.
  view.state.offsetX = 40;
  view.state.offsetY = 7;
  dragger.dragMove(frame(props, 190, 267));
  assert.deepStrictEqual(anchorNow(), [140, 207],
    'each axis moved by its OWN pan delta, +40 and +7, not by a shared one');

  // Pan 2: a further +20 on x and +3 on y. Correct only if the remembered offsets were refreshed
  // after pan 1 -- a stale pair would apply the cumulative delta a second time.
  view.state.offsetX = 60;
  view.state.offsetY = 10;
  dragger.dragMove(frame(props, 210, 275));
  assert.deepStrictEqual(anchorNow(), [160, 210],
    'the second pan applies only its own increment, so the remembered offsets were updated');

  // A simultaneous pan and zoom is skipped entirely (as the existing block pins), and it must still
  // refresh the remembered zoom...
  view.state.offsetX = 100;
  view.state.zoom = 2;
  dragger.dragMove(frame(props, 220, 280));
  assert.deepStrictEqual(anchorNow(), [160, 210], 'pan-with-zoom leaves the anchor alone');

  // ...because otherwise this next pure pan would look like a zoom change and be skipped too.
  view.state.offsetX = 130;
  dragger.dragMove(frame(props, 250, 285));
  assert.deepStrictEqual(anchorNow(), [190, 210],
    'a pure pan after a zoom is still compensated, so the remembered zoom was refreshed');
}
{
  // EVERY SELECTION MUTATION DURING THE DRAG SUPPRESSES THE MODEL'S OWN EVENT, and so does the
  // rollback. That is the mechanism behind "one event for the whole reconciliation" -- without it
  // dragging across a large chart would emit an event per item per frame. The flag is invisible in
  // the resulting selection, so it is read off the recorded calls.
  const items = marqueeItems();
  const { chart, model } = makeChart({
    items, selection: ['c'], options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = marqueeDragger(chart, props);
  dragger.dragMove(frame(props, 100, 100));
  // Both an add and a remove happened: `c` was dropped, `a` and `b` added.
  const kinds = model.selection.calls.map(call => call[0]);
  assert.ok(kinds.includes('add') && kinds.includes('remove'), 'both directions were exercised');
  assert.deepStrictEqual(model.selection.calls.filter(call => call[2] !== true), [],
    'every add and remove passed the suppression flag');

  dragger.endDrag(true);
  assert.deepStrictEqual(model.selection.calls.filter(call => call[2] !== true), [],
    'and so does the rollback, including the clear');
  assert.ok(model.selection.calls.some(call => call[0] === 'clear'),
    'the rollback really did go through clear -- absence would make the line above vacuous');
}
{
  // A REMOVAL-ONLY FRAME STILL COUNTS AS A CHANGE. Every other frame in this file both adds and
  // removes, so a `changed = true` dropped from the removal branch is masked by the one in the add
  // branch. Here the second frame only ever removes: `a` is already selected and stays.
  const items = marqueeItems();
  const { chart, model, events } = makeChart({
    items, options: { marqueeLinkSelection: 'off' },
  });
  const props = makeProps({ x: 0, y: 0 });
  const dragger = marqueeDragger(chart, props);
  dragger.dragMove(frame(props, 100, 100));
  assert.deepStrictEqual(model.selection.get().sort(), ['a', 'b']);
  const addsBefore = model.selection.calls.filter(call => call[0] === 'add').length;

  dragger.dragMove(frame(props, 20, 20));
  assert.deepStrictEqual(model.selection.get(), ['a'], 'b dropped, a untouched');
  assert.strictEqual(model.selection.calls.filter(call => call[0] === 'add').length, addsBefore,
    'nothing was added on that frame -- otherwise the assertion below proves nothing');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'selection-change').length, 2,
    'the removal alone announced a change');
  // The redraw request carries priority 2, which is what the batching relies on.
  assert.deepStrictEqual(events.priv.filter(entry => entry.name === 'redraw').map(e => e.arg),
    [2, 2], 'one redraw per changed frame, at priority 2');
}
{
  // THE START POSITION IS REPORTED WITH x AND y THE RIGHT WAY ROUND, on all three legacy triggers,
  // and the initial rectangle is a degenerate point AT that position. Every other marquee block
  // starts at 0,0 or on the diagonal, where an x/y transposition is invisible.
  const items = marqueeItems();
  const legacy = makeLegacy();
  const { chart } = makeChart({ items, legacy, options: { marqueeLinkSelection: 'off' } });
  const props = makeProps({ x: 13, y: 41 });
  const dragger = marqueeDragger(chart, props);
  assert.deepStrictEqual(legacy.calls[0], ['dragstart', 'area', null, 13, 41, null],
    'startX then startY');

  // Before any movement the rectangle is the start point in all four fields.
  const target = makeTarget();
  dragger.generate(target);
  const outline = target.copied[0];
  assert.deepStrictEqual([outline.x1, outline.y1, outline.x2, outline.y2], [13, 41, 13, 41],
    'a degenerate rectangle at the start point, both corners seeded from the same point');

  // And the end triggers report the last frame, x then y.
  dragger.dragMove(frame(props, 33, 77));
  dragger.endDrag(false);
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'area', null, 33, 77],
    'dragcomplete: x then y');
  assert.deepStrictEqual(legacy.calls[1], ['dragend', 'area', null, 33, 77],
    'and dragend agrees');
}

/* ============================================================ nodeMoveDragger helpers */

{
  // `comboParentsOf` RETURNS THE *TOP* ANCESTOR, not the immediate parent -- grabbing a node two
  // levels deep should move the outermost combo, since that is the thing the user sees.
  const model = makeModel({
    outer: node('outer', 0, 0),
    inner: node('inner', 0, 0, { parentId: 'outer' }),
    leaf: node('leaf', 0, 0, { parentId: 'inner' }),
    lone: node('lone', 0, 0),
    l1: link('l1', 'lone', 'leaf', { parentId: 'outer' }),
  });
  assert.deepStrictEqual(comboParentsOf(model, ['leaf']), ['outer'], 'the top, not "inner"');
  assert.deepStrictEqual(comboParentsOf(model, ['inner']), ['outer']);
  // Parentless nodes, links and unknown ids contribute nothing rather than throwing.
  assert.deepStrictEqual(comboParentsOf(model, ['lone']), [], 'a parentless node has no combo');
  assert.deepStrictEqual(comboParentsOf(model, ['l1']), [],
    'a link is skipped even though it has a parentId');
  assert.deepStrictEqual(comboParentsOf(model, ['missing']), [], 'and an unknown id is ignored');
  // Duplicates are NOT collapsed here -- the caller pours the result into a Set.
  assert.deepStrictEqual(comboParentsOf(model, ['leaf', 'inner']), ['outer', 'outer']);
}
{
  // `alsoDragFromLegacyRequest` IS DELIBERATELY LOOSE, because it parses whatever arbitrary user
  // code returned. Every recognised shape and a spread of unrecognised ones are checked, since the
  // guarantee is "never throws, never invents ids".
  assert.deepStrictEqual(alsoDragFromLegacyRequest(['a', 'b']), { a: true, b: true },
    'a bare array of ids');
  assert.deepStrictEqual(alsoDragFromLegacyRequest({ add: ['a'] }), { a: true },
    'or an object with an `add` array');
  // Ids are reduced to base ids, so a sub-id in the request still names its item.
  assert.deepStrictEqual(alsoDragFromLegacyRequest([`a${SUB}glyph`]), { a: true });
  [true, 42, 'a', null, undefined, {}, { add: 'a' }, new Date(), () => {}].forEach((request) => {
    assert.deepStrictEqual(alsoDragFromLegacyRequest(request), {},
      `unrecognised request ${String(request)} yields an empty lookup`);
  });
}

/* ============================================================ nodeMoveDragger */

/** Three loose nodes plus a two-level combo, which is what the root reduction needs. */
const moveItems = () => ({
  n1: node('n1', 0, 0),
  n2: node('n2', 100, 0),
  n3: node('n3', 200, 0),
  combo: node('combo', 500, 500, { w: 80, h: 60 }),
  child: node('child', 510, 510, { parentId: 'combo' }),
  grandchild: node('grandchild', 515, 515, { parentId: 'child' }),
  l1: link('l1', 'n1', 'n2'),
});

/** Default direction options: both axes free. */
const freeAxes = { horizontalMovement: true, verticalMovement: true };

{
  // TOTAL DISPLACEMENT EQUALS THE SUMMED POINTER DELTAS, CONVERTED TO WORLD UNITS.
  //
  // The view is at zoom 2, so a 100px screen drag is 50 world units -- a dragger that forgot to
  // convert would land at 100 and fail here. Driven over four frames including a backtrack, and
  // the final position is compared against the original plus the world-space sum.
  const items = moveItems();
  const view = makeView({ zoom: 2, offsetX: 30, offsetY: -10 });
  const { chart } = makeChart({ items, view, selection: [] });
  const props = makeProps({ x: 200, y: 200, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);

  [[50, 20], [30, -40], [-10, 10], [30, 10]].forEach(([dx, dy]) => {
    props.x += dx;
    props.y += dy;
    dragger.dragMove(frame(props, props.x, props.y));
  });
  // Screen displacement (100, 0) at zoom 2 is 50 world units on x, 0 on y.
  assert.deepStrictEqual([props.x - 200, props.y - 200], [100, 0], 'the deltas sum to +100, 0');
  assert.deepStrictEqual([items.n1.x, items.n1.y], [50, 0],
    'and the node moved by 50 world units -- the screen delta divided by the zoom');
  assert.strictEqual(dragger.type, 'node');
  assert.strictEqual(dragger.rebuild, 1);
  assert.strictEqual(dragger.getCursor(), 'move');
}
{
  // POSITIONS ARE REAPPLIED FROM THE BASELINE EVERY FRAME, so no drift accumulates over many
  // frames. Pinned by driving fifty frames of one pixel each and comparing against a single jump.
  const items = moveItems();
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  for (let step = 1; step <= 50; step += 1) dragger.dragMove(frame(props, step, step * 2));
  assert.deepStrictEqual([items.n1.x, items.n1.y], [50, 100], 'exactly the total, not 50 sums');

  const oneShot = moveItems();
  const other = makeChart({ items: oneShot });
  const jumpProps = makeProps({ x: 0, y: 0, id: 'n1' });
  nodeMoveDragger(other.chart, jumpProps, freeAxes).dragMove(frame(jumpProps, 50, 100));
  assert.deepStrictEqual([oneShot.n1.x, oneShot.n1.y], [items.n1.x, items.n1.y],
    'identical to a single frame of the same total');
}
{
  // CANCEL RESTORES THE ORIGINAL STATE and commits nothing. `resetPositions` is a zero delta from
  // the same baseline, which is why the restore is exact rather than approximate.
  const items = moveItems();
  const { chart, model, events, view } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.dragMove(frame(props, 123, -456));
  assert.deepStrictEqual([items.n1.x, items.n1.y], [123, -456], 'moved');

  dragger.endDrag(true);
  assert.deepStrictEqual([items.n1.x, items.n1.y], [0, 0], 'cancel puts it back exactly');
  assert.strictEqual(model.log.some(entry => entry.kind === 'setProperties'), false,
    'and nothing was committed');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'prechange').length, 0,
    'nor was a change announced');
  assert.strictEqual(view.state.cancelScrollCalls, 1, 'auto-scroll is stopped');
}
{
  // COMMITTING REWINDS FIRST, THEN COMMITS THROUGH `setProperties`.
  //
  // The order is the whole point: positions have been mutated live every frame, so the dragged
  // positions are captured, the model is rewound to the originals, `prechange` fires against that
  // pre-drag state, and only then are the new positions written properly. Without the rewind an
  // undo handler would record the post-drag positions and undo would do nothing.
  //
  // Asserted by having the `prechange` handler read the model at the moment it fires.
  const items = moveItems();
  const observed = [];
  const { chart, model, events, legacy } = makeChart({ items });
  const originalFire = events.fire;
  events.fire = (name, event) => {
    if (name === 'prechange') observed.push({ x: items.n1.x, y: items.n1.y });
    return originalFire(name, event);
  };
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.dragMove(frame(props, 60, 80));
  dragger.endDrag(false);

  assert.deepStrictEqual(observed, [{ x: 0, y: 0 }],
    'prechange observes the PRE-drag position, because the model was rewound first');
  const commit = model.log.find(entry => entry.kind === 'setProperties');
  assert.ok(commit, 'and then the dragged positions are committed');
  assert.deepStrictEqual(commit.props, [{ id: 'n1', x: 60, y: 80 }]);
  assert.deepStrictEqual([commit.a, commit.b], [false, true],
    'not a merge, and flagged as an internal update');
  // Both event APIs are told, legacy first.
  assert.ok(legacy.names().indexOf('prechange') < legacy.names().indexOf('dragcomplete'));
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'move', 'n1', 60, 80]);
}
{
  // A PRESS THAT NEVER BECAME A DRAG COMMITS NOTHING -- neither a rewind-and-commit nor a reset.
  // The `started` flag is what distinguishes a click from a drag, and a click must not write
  // positions or fire `prechange`.
  const items = moveItems();
  const { chart, model, events } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'n1', started: false });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.dragMove(frame(props, 40, 40));
  // `dragDelta` reports zero before the threshold, so the node has not moved anyway.
  assert.deepStrictEqual([items.n1.x, items.n1.y], [0, 0], 'no movement before the threshold');
  dragger.endDrag(false);
  assert.strictEqual(model.log.some(entry => entry.kind === 'setProperties'), false);
  assert.strictEqual(events.fired.filter(entry => entry.name === 'prechange').length, 0);
}
{
  // A `dragend` VETO RESETS, exactly as a cancel does.
  const items = moveItems();
  const legacy = makeLegacy({ dragend: true });
  const { chart, model } = makeChart({ items, legacy });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.dragMove(frame(props, 90, 90));
  dragger.endDrag(false);
  assert.deepStrictEqual([items.n1.x, items.n1.y], [0, 0], 'vetoed and reset');
  assert.strictEqual(model.log.some(entry => entry.kind === 'setProperties'), false);
}
{
  // EXACTLY `true` REFUSES THE DRAG. Any other truthy value is a *request* to also drag things, so
  // a handler can extend the gesture rather than only vetoing it. That distinction is unusual
  // enough to be worth pinning both ways.
  const refused = makeChart({ items: moveItems(), legacy: makeLegacy({ dragstart: true }) });
  assert.strictEqual(nodeMoveDragger(refused.chart, makeProps({ id: 'n1' }), freeAxes), null,
    'exactly true refuses');

  const items = moveItems();
  const extended = makeChart({ items, legacy: makeLegacy({ dragstart: { add: ['n2'] } }) });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(extended.chart, props, freeAxes);
  assert.ok(dragger, 'an object is a request, not a veto');
  assert.deepStrictEqual(dragger.getDragIds().sort(), ['n1', 'n2']);
  dragger.dragMove(frame(props, 10, 10));
  assert.deepStrictEqual([items.n2.x, items.n2.y], [110, 10],
    'the requested node moved by the same delta, from its own start');
  // The request object is handed back to the caller.
  assert.deepStrictEqual(dragger.getLegacyDragStartRequest(), { add: ['n2'] });
}
{
  // A HANDLER'S REQUEST WINS OVER THE `alsoDrag` OPTION: the option is only consulted when no
  // legacy handler spoke. Both are supplied here and only the handler's takes effect.
  const items = moveItems();
  const { chart } = makeChart({ items, legacy: makeLegacy({ dragstart: ['n2'] }) });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, { ...freeAxes, alsoDrag: 'n3' });
  assert.deepStrictEqual(dragger.getDragIds().sort(), ['n1', 'n2'], 'n3 was not enrolled');
  // And with no handler, the option is used -- accepting either a single id or an array.
  const optItems = moveItems();
  const optChart = makeChart({ items: optItems });
  const single = nodeMoveDragger(optChart.chart, makeProps({ id: 'n1' }),
    { ...freeAxes, alsoDrag: 'n3' });
  assert.deepStrictEqual(single.getDragIds().sort(), ['n1', 'n3']);
  const arrayItems = moveItems();
  const arrayChart = makeChart({ items: arrayItems });
  const many = nodeMoveDragger(arrayChart.chart, makeProps({ id: 'n1' }),
    { ...freeAxes, alsoDrag: ['n2', 'n3'] });
  assert.deepStrictEqual(many.getDragIds().sort(), ['n1', 'n2', 'n3']);
  // `getLegacyDragStartRequest` returns undefined when the handler said nothing.
  assert.strictEqual(single.getLegacyDragStartRequest(), undefined);
  // ...and also when it returned a non-object, since only objects are passed back.
  const arrayRequest = makeChart({ items: moveItems(), legacy: makeLegacy({ dragstart: ['n2'] }) });
  assert.ok(nodeMoveDragger(arrayRequest.chart, makeProps({ id: 'n1' }), freeAxes)
    .getLegacyDragStartRequest(), 'an array IS an object, so it is passed back');
}
{
  // NON-NODES IN THE DRAG SET ARE DROPPED rather than crashing later -- only nodes can be moved,
  // and an `alsoDrag` naming a link or nothing at all is quietly discarded.
  const items = moveItems();
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, { ...freeAxes, alsoDrag: ['l1', 'missing', 'n2'] });
  assert.deepStrictEqual(dragger.getDragIds().sort(), ['n1', 'n2'], 'the link and the ghost went');
  assert.doesNotThrow(() => dragger.dragMove(frame(props, 5, 5)));
}
{
  // DRAGGING A SELECTED NODE MOVES THE WHOLE SELECTION, and every member moves by the same delta
  // from its own start -- so their relative positions are preserved.
  const items = moveItems();
  const { chart } = makeChart({ items, selection: ['n1', 'n2', 'l1'] });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.deepStrictEqual(dragger.getDragIds().sort(), ['n1', 'n2'],
    'the selected link is not a movable node');

  dragger.dragMove(frame(props, 25, 35));
  assert.deepStrictEqual([items.n1.x, items.n1.y], [25, 35]);
  assert.deepStrictEqual([items.n2.x, items.n2.y], [125, 35], 'moved from its own 100, not to 25');
  assert.strictEqual(items.n2.x - items.n1.x, 100, 'the gap is preserved');
}
{
  // DRAGGING AN *UNSELECTED* NODE MOVES ONLY IT, leaving the selection alone -- which is the other
  // half of the same rule and easy to get backwards.
  const items = moveItems();
  const { chart } = makeChart({ items, selection: ['n2', 'n3'] });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.deepStrictEqual(dragger.getDragIds(), ['n1']);
  dragger.dragMove(frame(props, 10, 10));
  assert.deepStrictEqual([items.n2.x, items.n2.y], [100, 0], 'the selection did not move');
}
{
  // A DRAG ON EMPTY SPACE ALSO MOVES THE SELECTION, because `dragsSelection` is true when there is
  // no grabbed node at all.
  const items = moveItems();
  const { chart } = makeChart({ items, selection: ['n3'] });
  const props = makeProps({ x: 0, y: 0, id: null });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.deepStrictEqual(dragger.getDragIds(), ['n3']);
  dragger.dragMove(frame(props, -20, 0));
  assert.deepStrictEqual([items.n3.x, items.n3.y], [180, 0]);
}
{
  // A SUB-ID STILL IDENTIFIES ITS NODE: the pointer id is passed through suffix and all, and the
  // model strips it internally -- so grabbing a node by its label drags the node.
  const items = moveItems();
  const legacy = makeLegacy();
  const { chart } = makeChart({ items, legacy });
  const props = makeProps({ x: 0, y: 0, id: `n1${SUB}label` });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.deepStrictEqual(dragger.getDragIds(), ['n1']);
  // The legacy triggers, by contrast, strip it explicitly and report the suffix separately.
  assert.deepStrictEqual(legacy.calls[0], ['dragstart', 'move', 'n1', 0, 0, 'label']);
  dragger.dragMove(frame(props, 7, 7));
  dragger.endDrag(false);
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'move', 'n1', 7, 7]);
}
{
  // THE ROOT REDUCTION. With `dragCombos` on, grabbing a node inside a combo enrols the top combo,
  // and the node itself is then dropped from the *roots* because its combo will carry it.
  //
  // Both lists are observable: `getDragIds` is everything enrolled (used for dirtying), while only
  // the roots are actually moved. Asserted by checking the child did NOT get its own delta applied.
  const items = moveItems();
  const { chart, model } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'grandchild' });
  const dragger = nodeMoveDragger(chart, props, { ...freeAxes, dragCombos: true });
  assert.deepStrictEqual(dragger.getDragIds().sort(), ['combo', 'grandchild'],
    'the top combo was enrolled alongside the grabbed node');

  dragger.dragMove(frame(props, 40, 0));
  assert.deepStrictEqual([items.combo.x, items.combo.y], [540, 500], 'the combo moved');
  assert.deepStrictEqual([items.grandchild.x, items.grandchild.y], [515, 515],
    'while the grabbed descendant was NOT moved separately -- its combo carries it');
  // Only the roots are promoted into the transient layer.
  const transient = model.log.filter(entry => entry.kind === 'transient').at(-1);
  assert.deepStrictEqual(transient.ids, ['combo']);
}
{
  // WITHOUT `dragCombos` the grabbed node moves on its own, so the option really is what enrols
  // the combo rather than something else doing it incidentally.
  const items = moveItems();
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'grandchild' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.deepStrictEqual(dragger.getDragIds(), ['grandchild']);
  dragger.dragMove(frame(props, 40, 0));
  assert.deepStrictEqual([items.grandchild.x, items.grandchild.y], [555, 515], 'moved alone');
  assert.deepStrictEqual([items.combo.x, items.combo.y], [500, 500], 'the combo stayed put');
}
{
  // A SIZED GRABBED NODE IS REBUILT INTO POSITION 0 of the drag set. Set iteration order is
  // insertion order, so this makes the grabbed combo element 0 of `roots` -- and `fireDragOver`
  // skips `dragIds[0]`. Without it an open combo being dragged would report drag-over onto itself.
  const items = moveItems();
  const { chart, events } = makeChart({ items, selection: ['combo', 'n2'] });
  const props = makeProps({ x: 0, y: 0, id: 'combo' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.strictEqual(dragger.getDragIds()[0], 'combo',
    'the sized grabbed node is first, ahead of the rest of the selection');

  // And that ordering is what suppresses the self drag-over.
  dragger.dragMove(frame(props, 10, 10));
  const overId = dragger.afterDraw(() => 'combo');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'drag-over').length, 0,
    'no drag-over onto the thing being dragged');
  // The previous over-id is returned unchanged -- here it is the pointer's own starting id, which
  // is what `lastOverId` is seeded with -- so the edge-trigger state is preserved rather than
  // clobbered by the self-hover.
  assert.strictEqual(overId, 'combo', 'the seeded previous id, passed straight back');
}
{
  // `afterDraw` STASHES THE HOVERED ID ON THE POINTER PROPS, because what is under the cursor can
  // only be known once the frame reflects the moved nodes -- and `endDrag` then needs it without
  // hit testing again. Edge-triggered, so a second frame over the same item is silent.
  const items = moveItems();
  const { chart, events, legacy } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.dragMove(frame(props, 10, 10));

  const over = dragger.afterDraw(() => 'n2');
  assert.strictEqual(over, 'n2');
  assert.strictEqual(dragger.getLastProps().id, 'n2', 'stashed on the props');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'drag-over').length, 1);
  assert.ok(legacy.calls.some(call => call[0] === 'dragover' && call[1] === 'n2'));

  dragger.afterDraw(() => 'n2');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'drag-over').length, 1,
    'the same item on the next frame does not re-fire');
  dragger.afterDraw(() => 'n3');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'drag-over').length, 2,
    'a different item does');
}
{
  // AXIS LOCKING ZEROES THE DELTA RATHER THAN CLAMPING THE POSITION, so a constrained drag still
  // tracks freely along its permitted axis instead of sticking.
  const items = moveItems();
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props,
    { horizontalMovement: true, verticalMovement: false });
  dragger.dragMove(frame(props, 40, 500));
  assert.deepStrictEqual([items.n1.x, items.n1.y], [40, 0], 'x tracks, y is pinned');
  dragger.dragMove(frame(props, 90, -500));
  assert.deepStrictEqual([items.n1.x, items.n1.y], [90, 0], 'and keeps tracking on x');
  assert.deepStrictEqual(dragger.direction,
    { horizontalMovement: true, verticalMovement: false },
    'the options object IS the direction the controller reads');
}
{
  // BOTH FLAGS MUST BE *EXPLICITLY* TRUTHY: an options object without them locks the drag
  // completely. So an absent flag means "no", not "unspecified" -- the opposite of
  // `viewPanDragger`, which defaults both to true. Pinned because the two draggers genuinely
  // differ and a reader would expect them to agree.
  const items = moveItems();
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  nodeMoveDragger(chart, props, {}).dragMove(frame(props, 100, 100));
  assert.deepStrictEqual([items.n1.x, items.n1.y], [0, 0],
    'an empty options object pins both axes');
}
{
  // HIT TESTING IS SUSPENDED LAZILY, on the first actual move -- a press with no movement leaves it
  // alone -- and it is RESTORED at the end. The dragged nodes and every descendant are excused, so
  // they cannot shadow the drop target the user is aiming at.
  const items = moveItems();
  const { chart, events } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'combo' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.strictEqual(items.combo._disableHitTesting, undefined, 'not touched at construction');

  dragger.dragMove(frame(props, 5, 5));
  assert.strictEqual(items.combo._disableHitTesting, true, 'the root is excused');
  assert.strictEqual(items.child._disableHitTesting, true, 'and its children');
  assert.strictEqual(items.grandchild._disableHitTesting, true, 'to any depth');
  assert.strictEqual(events.priv.filter(entry => entry.name === 'redraw').length, 1,
    'one redraw request, not one per frame');
  dragger.dragMove(frame(props, 6, 6));
  assert.strictEqual(events.priv.filter(entry => entry.name === 'redraw').length, 1);

  dragger.endDrag(false);
  assert.strictEqual(items.combo._disableHitTesting, false, 'restored on end');
  assert.strictEqual(items.grandchild._disableHitTesting, false);
}
{
  // AND A PRESS WITH NO MOVEMENT NEVER SUSPENDS IT, so hit testing is untouched by a click.
  const items = moveItems();
  const { chart } = makeChart({ items });
  const dragger = nodeMoveDragger(chart, makeProps({ id: 'n1' }), freeAxes);
  dragger.endDrag(false);
  assert.strictEqual(items.n1._disableHitTesting, false,
    'the restore runs regardless, which is how it ends up defined at all');
}
{
  // AFTER `endDrag` THE DRAGGER IS INERT: further frames move nothing and a second end fires
  // nothing.
  const items = moveItems();
  const legacy = makeLegacy();
  const { chart } = makeChart({ items, legacy });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.dragMove(frame(props, 10, 10));
  dragger.endDrag(false);
  const calls = legacy.calls.length;
  dragger.dragMove(frame(props, 900, 900));
  dragger.endDrag(false);
  // The commit goes through `setProperties`, which the double only records -- so the live item is
  // left at the rewound original, and a post-end frame must not move it away from there.
  assert.deepStrictEqual([items.n1.x, items.n1.y], [0, 0], 'no post-end movement');
  assert.strictEqual(legacy.calls.length, calls);
}

{
  // THE `Date` EXCLUSION IS LOAD-BEARING, and the only way to see that is a Date carrying an `add`
  // array -- otherwise the `Array.isArray(request.add)` test already rejects every Date and the
  // exclusion is invisible. `typeof new Date() === 'object'`, so without the exclusion this would
  // be read as a plain request object.
  const dateWithAdd = new Date();
  dateWithAdd.add = ['a', 'b'];
  assert.deepStrictEqual(alsoDragFromLegacyRequest(dateWithAdd), {},
    'a Date is refused even when it looks like an add-request');
  // The same shape on a plain object IS accepted, so the assertion above is about the Date and not
  // about the `add` array being unreadable.
  assert.deepStrictEqual(alsoDragFromLegacyRequest({ add: ['a', 'b'] }), { a: true, b: true });
}
{
  // A TRUTHY NON-OBJECT REQUEST IS NOT HANDED BACK. `getLegacyDragStartRequest` only passes objects
  // through, and a number or a string request is neither a veto (that is exactly `true`) nor
  // something a caller can read `add` off. Distinguished from "the handler said nothing" by driving
  // both and comparing.
  const { chart } = makeChart({ items: moveItems(), legacy: makeLegacy({ dragstart: 42 }) });
  const dragger = nodeMoveDragger(chart, makeProps({ id: 'n1' }), freeAxes);
  assert.ok(dragger, '42 is not the veto');
  assert.strictEqual(dragger.getLegacyDragStartRequest(), undefined,
    'a number request is not passed back');
  assert.deepStrictEqual(dragger.getDragIds(), ['n1'], 'and it enrolled nothing');
}
{
  // GRABBING A LINK IS NOT GRABBING A NODE. `grabbedNodeId` is null unless the item really is a
  // node, which is what makes a press on a link behave like a press on empty space: the selection
  // moves and the link itself is never enrolled or repositioned.
  const items = moveItems();
  const { chart } = makeChart({ items, selection: ['n3'] });
  const props = makeProps({ x: 0, y: 0, id: 'l1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.deepStrictEqual(dragger.getDragIds(), ['n3'],
    'the selection drags, and the grabbed link is not part of it');
  dragger.dragMove(frame(props, 12, 34));
  assert.deepStrictEqual([items.n3.x, items.n3.y], [212, 34], 'the selected node moved');
  assert.strictEqual(items.l1.x, undefined,
    'and nothing wrote a position onto the link -- absence, not a coincidentally equal value');
}
{
  // THE COMMITTED PATCH NAMES THE *NODE*, NOT THE ID THAT ENROLLED IT. A single-value `alsoDrag` is
  // the one route by which an un-stripped sub-id reaches the drag set (the array route goes through
  // `toIdLookup`, which strips), so the patch's `id` field and the enrolling id genuinely differ
  // here. A handler receiving `n2<sub>label` from `setProperties` would fail to find the node.
  const items = moveItems();
  const { chart, model } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, { ...freeAxes, alsoDrag: `n2${SUB}label` });
  assert.deepStrictEqual(dragger.getDragIds().sort(), ['n1', `n2${SUB}label`],
    'the drag set keeps the id as given');
  dragger.dragMove(frame(props, 10, 20));
  dragger.endDrag(false);
  const commit = model.log.find(entry => entry.kind === 'setProperties');
  assert.deepStrictEqual(commit.props.map(patch => patch.id).sort(), ['n1', 'n2'],
    'while the patch names the base ids the model can resolve');
}
{
  // A SIZED GRABBED NODE IS FIRST *BECAUSE IT WAS REBUILT INTO POSITION 0*, and "sized" means BOTH
  // dimensions.
  //
  // The existing block for this puts the combo first in the selection already, so the rebuild is
  // indistinguishable from doing nothing. Here the grabbed item is deliberately last in the
  // selection, which is the only arrangement where the rebuild is observable.
  const sized = makeChart({ items: moveItems(), selection: ['n2', 'n3', 'combo'] });
  const sizedDragger = nodeMoveDragger(sized.chart, makeProps({ id: 'combo' }), freeAxes);
  assert.deepStrictEqual(sizedDragger.getDragIds(), ['combo', 'n2', 'n3'],
    'the grabbed combo was moved to the front, ahead of the earlier selection members');

  // An UNSIZED grabbed node is appended instead, so it stays behind the selection.
  const unsized = makeChart({ items: moveItems(), selection: ['n2', 'n3', 'n1'] });
  const unsizedDragger = nodeMoveDragger(unsized.chart, makeProps({ id: 'n1' }), freeAxes);
  assert.deepStrictEqual(unsizedDragger.getDragIds(), ['n2', 'n3', 'n1'],
    'a point node is appended, not promoted');

  // And a node with only ONE dimension set counts as unsized -- both are required.
  const halfItems = { ...moveItems(), wide: node('wide', 300, 40, { w: 30 }) };
  const half = makeChart({ items: halfItems, selection: ['n2', 'wide'] });
  const halfDragger = nodeMoveDragger(half.chart, makeProps({ id: 'wide' }), freeAxes);
  assert.deepStrictEqual(halfDragger.getDragIds(), ['n2', 'wide'],
    'a width with no height is not a size, so no promotion');
}
{
  // THE FIRST-FRAME `setDirty` ON AN UNSIZED GRABBED NODE, once and only once.
  //
  // The window is read as an exact id sequence rather than a count, because two different things
  // dirty items on the first frame: suspending hit testing dirties every root and descendant, and
  // then the grabbed node is dirtied again for the first draw. Distinguishing them is what makes
  // "only until the first draw, and only for an unsized node" checkable.
  const items = moveItems();
  const { chart, model } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  const dirtiedSince = (mark) => model.log.slice(mark)
    .filter(entry => entry.kind === 'setDirty').map(entry => entry.id);

  let mark = model.log.length;
  dragger.dragMove(frame(props, 10, 10));
  assert.deepStrictEqual(dirtiedSince(mark), ['n1', 'n1'],
    'once for the hit-testing suspension, once for the pre-first-draw redraw');

  // After a draw the extra dirty stops, and hit testing is already suspended, so the window empties.
  dragger.afterDraw(() => null);
  mark = model.log.length;
  dragger.dragMove(frame(props, 20, 20));
  assert.deepStrictEqual(dirtiedSince(mark), [], 'nothing more after the first draw');
}
{
  // AND A SIZED GRABBED NODE NEVER GETS THAT EXTRA DIRTY, because it is already being redrawn as a
  // root. The hit-testing suspension is all that appears -- children first, then the roots.
  const items = moveItems();
  const { chart, model } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'combo' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  const mark = model.log.length;
  dragger.dragMove(frame(props, 10, 10));
  assert.deepStrictEqual(
    model.log.slice(mark).filter(entry => entry.kind === 'setDirty').map(entry => entry.id),
    ['child', 'grandchild', 'combo'],
    'descendants then roots, and no extra dirty for the sized grabbed node',
  );
}
{
  // A NON-ROOT ENROLLED *FIRST*.
  //
  // Every other combo case in this file enrols the ancestor before the descendant, which makes
  // `allDragged[0]` and `roots[0]` the same id and hides three separate things: which list
  // `fireDragOver` skips, which list is committed, and whether the root reduction looks at the whole
  // ancestor chain or only part of it. Selecting the grandchild before the child inverts that.
  const items = moveItems();
  const { chart, model, events } = makeChart({ items, selection: ['grandchild', 'child'] });
  const props = makeProps({ x: 0, y: 0, id: null });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.deepStrictEqual(dragger.getDragIds(), ['grandchild', 'child'],
    'enrolment order, with the descendant first');

  dragger.dragMove(frame(props, 40, 60));
  // Only `child` is a root, because `grandchild` has a dragged ancestor -- and the ancestor in
  // question is its IMMEDIATE parent, so a reduction that looked past the nearest ancestor would
  // wrongly promote it.
  assert.deepStrictEqual([items.child.x, items.child.y], [550, 570], 'the root moved');
  assert.deepStrictEqual([items.grandchild.x, items.grandchild.y], [515, 515],
    'the descendant was NOT moved separately -- its parent carries it');
  assert.deepStrictEqual(model.log.filter(e => e.kind === 'transient').at(-1).ids, ['child']);

  // `fireDragOver` skips element 0 of the list it is given, and it is given the ROOTS. Hovering the
  // non-root descendant must therefore still report -- which it would not if `allDragged` were
  // passed, since that list starts with `grandchild`.
  const overId = dragger.afterDraw(() => 'grandchild');
  assert.strictEqual(overId, 'grandchild');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'drag-over').length, 1,
    'the descendant is not the grabbed root, so hovering it is a real drag-over');

  // And only the roots are committed: a patch for `grandchild` would move it a second time.
  dragger.endDrag(false);
  const commit = model.log.find(entry => entry.kind === 'setProperties');
  assert.deepStrictEqual(commit.props, [{ id: 'child', x: 550, y: 570 }],
    'exactly the roots, in order');
}
{
  // THE DIRTY PASSES COVER THE WHOLE DRAG SET, NOT JUST THE ROOTS -- at construction and again at
  // the end -- because a child moved with its combo and needs redrawing too. Observable only when
  // the two lists differ, so this is the combo case.
  const items = moveItems();
  const { chart, model } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'grandchild' });
  const dragger = nodeMoveDragger(chart, props, { ...freeAxes, dragCombos: true });
  assert.deepStrictEqual(dragger.getDragIds(), ['combo', 'grandchild'],
    'the combo is a root; the grabbed grandchild is not');
  assert.deepStrictEqual(model.log.filter(e => e.kind === 'setDirty').map(e => e.id),
    ['combo', 'grandchild'], 'construction dirties everything enrolled');

  dragger.dragMove(frame(props, 10, 0));
  const mark = model.log.length;
  dragger.endDrag(false);
  const endDirty = model.log.slice(mark).filter(e => e.kind === 'setDirty').map(e => e.id);
  // The restore of hit testing dirties the descendants and roots first; the final pass then dirties
  // the whole set again. The grabbed non-root appearing in that final pass is the point.
  assert.deepStrictEqual(endDirty.slice(-2), ['combo', 'grandchild'],
    'and so does the final pass, non-roots included');
}
{
  // AN ASYMMETRIC START POINT AND AN ASYMMETRIC DELTA.
  //
  // The displacement block above starts at (200, 200) and ends with a delta of (100, 0), so the
  // drag origin's two axes are interchangeable and a y delta of zero cannot detect much. Here the
  // start point, the two offsets, the two deltas and the resulting position are all different
  // numbers, which is what makes an axis transposition anywhere in the chain observable.
  const items = moveItems();
  const view = skewView();
  const legacy = makeLegacy();
  const { chart } = makeChart({ items, view, legacy });
  const props = makeProps({ x: 60, y: 90, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);

  // The drag origin is the start point in WORLD units: ((60-30)/2, (90+14)/2) = (15, 52).
  assert.deepStrictEqual(legacy.calls[0], ['dragstart', 'move', 'n1', 60, 90, null],
    'the legacy report is startX then startY');

  dragger.dragMove(frame(props, 200, 130));
  // Pointer world position (85, 72), so the delta is (70, 20) -- different on each axis.
  assert.deepStrictEqual([items.n1.x, items.n1.y], [70, 20],
    'each axis is converted with its own transform and measured from its own origin');

  // `afterDraw` hit-tests at the pointer position, x first.
  const seen = [];
  dragger.afterDraw((x, y) => { seen.push([x, y]); return null; });
  assert.deepStrictEqual(seen, [[200, 130]], 'x then y, not transposed');

  dragger.endDrag(false);
  // `dragend` gets the same pair the same way round. Mutation showed only `dragcomplete` was
  // pinned at an asymmetric position, so a transposition in the `dragend` argument list survived.
  const dragEnd = legacy.calls.filter(call => call[0] === 'dragend');
  assert.deepStrictEqual(dragEnd, [['dragend', 'move', 'n1', 200, 130]],
    'dragend fired once, x then y, at a position where the two differ');
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'move', 'n1', 200, 130]);
}
{
  // A FUNCTION IS NOT A PLAIN REQUEST OBJECT. `typeof request === 'object'` is what rejects it, and
  // the only way to see that is a function carrying an `add` array -- widening the test to
  // "anything defined" otherwise changes nothing, because `Array.isArray(request.add)` rejects
  // every other non-object. Confirmed by mutation: the widened test survived until this existed.
  const fnWithAdd = () => {};
  fnWithAdd.add = ['a', 'b'];
  assert.deepStrictEqual(alsoDragFromLegacyRequest(fnWithAdd), {},
    'a function is not a request object, even carrying an add array');
  // A string and a number likewise yield nothing, and are NOT the veto path -- they get here.
  assert.deepStrictEqual(alsoDragFromLegacyRequest('n1'), {});
  assert.deepStrictEqual(alsoDragFromLegacyRequest(7), {});
}
{
  // A PRESS ON EMPTY SPACE NEVER ASKS THE MODEL TO RESOLVE A NULL ID. The `pointerId &&`
  // short-circuit in front of `getByID` is the guard, and it is invisible against a tolerant model
  // double -- both variants produce a falsy `grabbedItem`. So the double is made intolerant here:
  // a falsy id reaching `getByID` throws, and constructing the dragger must not.
  const items = moveItems();
  const { chart } = makeChart({ items, selection: ['n2'] });
  const realGetByID = chart.model.getByID;
  chart.model.getByID = (id) => {
    if (!id) throw new Error('getByID called with a falsy id');
    return realGetByID(id);
  };
  const props = makeProps({ x: 0, y: 0, id: null });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  assert.deepStrictEqual(dragger.getDragIds(), ['n2'],
    'the drag was built from the selection alone, with no lookup of the null pointer id');
}
{
  // THE FLAT PARTS OF THE DRAGGER CONTRACT the interactions controller reads. `scrollable` drives
  // auto-scroll at the viewport edge and nothing else in this file looked at it, so a dragger that
  // silently stopped being scrollable was invisible.
  const { chart } = makeChart({ items: moveItems() });
  const dragger = nodeMoveDragger(chart, makeProps({ id: 'n1' }), freeAxes);
  assert.strictEqual(dragger.scrollable, true, 'a node drag auto-scrolls at the viewport edge');
  assert.strictEqual(dragger.rebuild, 1);
  assert.strictEqual(dragger.type, 'node');
}
{
  // `setLastProps` REALLY STORES, and what it stores is what the end events report. Read back
  // through `getLastProps` AND through the legacy trigger, because a no-op setter leaves
  // `getLastProps` returning the construction props -- whose x and y are both 0 in most fixtures,
  // so an asymmetric pair is used.
  const { chart, legacy } = makeChart({ items: moveItems() });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.setLastProps(frame(props, 17, 43));
  assert.deepStrictEqual([dragger.getLastProps().x, dragger.getLastProps().y], [17, 43],
    'stored, not discarded');
  dragger.endDrag(true);
  assert.deepStrictEqual(legacy.calls[1], ['dragend', 'move', 'n1', 17, 43],
    'and the end report reads it back');
}
{
  // THE FIRST-MOVEMENT REDRAW IS REQUESTED AT PRIORITY 2, which is the batching band the other
  // draggers use. The priority was unasserted, so demoting it changed nothing observable.
  const { chart, events } = makeChart({ items: moveItems() });
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.dragMove(frame(props, 10, 20));
  dragger.dragMove(frame(props, 20, 30));
  assert.deepStrictEqual(events.priv.map(entry => [entry.name, entry.arg]), [['redraw', 2]],
    'exactly one redraw request, at priority 2, on first movement only');
}
{
  // THE COMMIT HAPPENS *AFTER* BOTH `prechange` EVENTS, not before.
  //
  // The cross-bus ordering block above pins legacy-before-modern but says nothing about where
  // `setProperties` falls, and mutation confirmed it: hoisting the commit above both prechange
  // events survived. The question is asked from inside the modern handler, as a boolean snapshot --
  // `indexOf` would answer -1 for a commit that never happened and satisfy an ordering test.
  const items = moveItems();
  const { chart, model, events } = makeChart({ items });
  const committedAtPrechange = [];
  const originalFire = events.fire;
  events.fire = (name, event) => {
    if (name === 'prechange') {
      committedAtPrechange.push(model.log.some(entry => entry.kind === 'setProperties'));
    }
    return originalFire(name, event);
  };
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.dragMove(frame(props, 30, 40));
  dragger.endDrag(false);

  assert.deepStrictEqual(committedAtPrechange, [false],
    'prechange fired exactly once, and nothing had been committed yet');
  assert.strictEqual(model.log.filter(entry => entry.kind === 'setProperties').length, 1,
    'and the commit did happen afterwards -- otherwise the line above is vacuous');
}
{
  // THE TWO EVENT BUSES ARE TOLD `prechange` IN ORDER, LEGACY FIRST, and the legacy trigger really
  // happens.
  //
  // An `indexOf(...) < indexOf(...)` comparison cannot see this: a missing 'prechange' yields -1,
  // which is less than any real index, so the check passes against the very mutation it is meant to
  // catch. The full legacy sequence is pinned instead, and the cross-bus order is read from inside
  // the modern handler.
  const items = moveItems();
  const { chart, model, events, legacy } = makeChart({ items });
  const legacyAtModernPrechange = [];
  const originalFire = events.fire;
  events.fire = (name, event) => {
    if (name === 'prechange') legacyAtModernPrechange.push(legacy.names().slice());
    return originalFire(name, event);
  };
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = nodeMoveDragger(chart, props, freeAxes);
  dragger.dragMove(frame(props, 30, 40));
  dragger.endDrag(false);

  assert.deepStrictEqual(legacy.names(), ['dragstart', 'dragend', 'prechange', 'dragcomplete'],
    'the whole legacy sequence, so an absent trigger is not mistaken for a well-ordered one');
  assert.deepStrictEqual(legacyAtModernPrechange, [['dragstart', 'dragend', 'prechange']],
    'the legacy bus had already been told when the modern event fired');
  assert.ok(model.log.find(entry => entry.kind === 'setProperties'),
    'and the commit followed both');
}

/* ============================================================ linkOffsetDragger */

/**
 * Two horizontal links, both left-to-right, one above the other.
 *
 * Horizontal geometry keeps the point-to-line arithmetic readable: for a link from (0,0) to (100,0)
 * the signed perpendicular distance of a point is just its negated y.
 */
const offsetItems = () => ({
  a: node('a', 0, 0),
  b: node('b', 100, 0),
  c: node('c', 0, 200),
  d: node('d', 100, 200),
  ab: link('ab', 'a', 'b'),
  cd: link('cd', 'c', 'd'),
});

{
  // THE SIGN CONVENTION IS BACKWARDS FROM THE NAIVE READING, and this is the assertion that fixes
  // it: for a left-to-right link, a pointer BELOW the line (larger y) produces a NEGATIVE offset.
  //
  // Derived from the formula rather than assumed -- `spanX * (from.y - worldY)` with spanX > 0 and
  // worldY > from.y is negative. Dragging 50 below therefore stores -50, not +50.
  const items = offsetItems();
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);

  dragger.dragMove(frame(props, 50, 50));
  assert.strictEqual(items.ab.off, -50, 'below the line is a negative offset');
  dragger.dragMove(frame(props, 50, -50));
  assert.strictEqual(items.ab.off, 50, 'and above it is positive');
  assert.strictEqual(dragger.type, 'link');
  assert.strictEqual(dragger.rebuild, 2);
  assert.strictEqual(dragger.getCursor(), 'move');
  assert.deepStrictEqual(dragger.getDragIds(), ['ab'], 'an unselected link drags alone');
}
{
  // THE 8-UNIT DEAD ZONE. Grabbing an already-bowed link must not snap it to the pointer, so the
  // link stays put until the pointer has moved 8 units of perpendicular distance from the link's
  // ORIGINAL offset -- at which point the pointer has caught up and can take over smoothly.
  //
  // Driven right up to the boundary: the link starts at off = 100, and a pointer implying an offset
  // of 108 is still inside (the test is strictly greater), while 109 engages.
  const items = offsetItems();
  items.ab.off = 100;
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);

  dragger.dragMove(frame(props, 50, -108));
  assert.strictEqual(items.ab.off, 100, 'exactly 8 away is still inside the dead zone');
  dragger.dragMove(frame(props, 50, -109));
  assert.strictEqual(items.ab.off, 109, 'one further engages, and the link jumps to the pointer');
  // ONCE ENGAGED IT STAYS ENGAGED for the rest of the gesture, even back inside the old dead zone.
  dragger.dragMove(frame(props, 50, -101));
  assert.strictEqual(items.ab.off, 101, 'the dead zone is not re-armed');
}
{
  // THE 12-UNIT SNAP-TO-STRAIGHT. Restoring a link to exactly straight by hand is fiddly, so any
  // resulting offset within 12 of zero becomes exactly zero -- not merely small.
  const items = offsetItems();
  items.ab.off = 100;
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);

  // Engage first, then aim near the line.
  dragger.dragMove(frame(props, 50, -200));
  assert.strictEqual(items.ab.off, 200);
  dragger.dragMove(frame(props, 50, -11));
  assert.strictEqual(items.ab.off, 0, 'inside the snap zone: exactly straight');
  dragger.dragMove(frame(props, 50, -13));
  assert.strictEqual(items.ab.off, 13, 'outside it: the real value');
  // The boundary is strict, so exactly 12 does not snap.
  dragger.dragMove(frame(props, 50, -12));
  assert.strictEqual(items.ab.off, 12, 'exactly 12 is not "closer than 12"');
}
{
  // A ZOOMED VIEW IS CONVERTED BEFORE THE ARITHMETIC, so the offset is in world units. At zoom 2 a
  // pointer 100px below the line implies a 50-unit offset -- a dragger measuring in screen pixels
  // would store -100 here.
  const items = offsetItems();
  const view = makeView({ zoom: 2, offsetX: 10, offsetY: 20 });
  const { chart } = makeChart({ items, view });
  const props = makeProps({ x: 10, y: 20, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  // View (10, 120) is world (0, 50).
  dragger.dragMove(frame(props, 10, 120));
  assert.strictEqual(items.ab.off, -50, 'world units, not screen pixels');
}
{
  // DRAGGING ONE LINK OF A MULTI-LINK SELECTION DRAGS THEM ALL, and the two follow DIFFERENT rules:
  // the grabbed link follows the pointer ABSOLUTELY, the others shift RELATIVELY on top of their
  // own original offset. That is the point -- links that started out differently bowed keep their
  // difference in curvature instead of being flattened to one value.
  const items = offsetItems();
  items.ab.off = 0;
  items.cd.off = 60;
  const { chart } = makeChart({ items, selection: ['ab', 'cd'] });
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  assert.deepStrictEqual(dragger.getDragIds().sort(), ['ab', 'cd'], 'both enrolled');

  // Pointer 100 above the grabbed link's line.
  dragger.dragMove(frame(props, 50, -100));
  assert.strictEqual(items.ab.off, 100, 'the grabbed link follows the pointer absolutely');
  // `cd` is measured from its own midpoint shifted by the world drag (0, -100), which implies +100,
  // added to its original 60.
  assert.strictEqual(items.cd.off, 160, 'the other shifts by the same amount from its own 60');
  assert.strictEqual(items.cd.off - items.ab.off, 60,
    'so the difference in curvature is preserved, which is the whole design');
}
{
  // A MIXED SELECTION QUIETLY CONTRIBUTES ONLY ITS LINKS -- nodes have no offset, so enrolling one
  // would throw on the first frame.
  const items = offsetItems();
  const { chart } = makeChart({ items, selection: ['ab', 'a', 'b'] });
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  assert.deepStrictEqual(dragger.getDragIds(), ['ab']);
  assert.doesNotThrow(() => dragger.dragMove(frame(props, 50, -50)));
}
{
  // CANCEL RESTORES EVERY ORIGINAL OFFSET, not just the grabbed link's.
  const items = offsetItems();
  items.ab.off = 10;
  items.cd.off = -70;
  const { chart, model, view } = makeChart({ items, selection: ['ab', 'cd'] });
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 50, -300));
  assert.notStrictEqual(items.ab.off, 10, 'moved first');

  dragger.endDrag(true);
  assert.strictEqual(items.ab.off, 10, 'the grabbed link is restored');
  assert.strictEqual(items.cd.off, -70, 'and so is the other');
  assert.strictEqual(view.state.cancelScrollCalls, 1);
  void model;
}
{
  // COMMITTING REWINDS, FIRES `prechange`, THEN RE-APPLIES -- the same pattern as
  // `nodeMoveDragger`, and for the same reason: the offsets have been mutated live every frame, so
  // without the rewind an undo handler would record the post-drag state and undo would do nothing.
  //
  // Asserted by reading the model from inside the `prechange` handler.
  const items = offsetItems();
  items.ab.off = 10;
  const observed = [];
  const { chart, events, legacy } = makeChart({ items });
  const originalFire = events.fire;
  events.fire = (name, event) => {
    if (name === 'prechange') observed.push(items.ab.off);
    return originalFire(name, event);
  };
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 50, -200));
  dragger.endDrag(false);

  assert.deepStrictEqual(observed, [10], 'prechange saw the pre-drag offset');
  assert.strictEqual(items.ab.off, 200, 'and the dragged offset was re-applied afterwards');
  assert.ok(legacy.names().includes('prechange'), 'both event APIs are told');
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'offset', 'ab', 50, -200],
    'the completion reports the last frame\'s pointer position');
}
{
  // A PRESS THAT NEVER BECAME A DRAG NEITHER COMMITS NOR RESTORES: with `started` false the whole
  // rewind block is skipped, so the model keeps whatever the frames left -- which is the original
  // offset anyway, since the dead zone never opened.
  const items = offsetItems();
  items.ab.off = 40;
  const { chart, events } = makeChart({ items });
  const props = makeProps({ x: 50, y: 0, id: 'ab', started: false });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 50, -300, { dragging: { started: false } }));
  dragger.endDrag(false);
  assert.strictEqual(events.fired.filter(entry => entry.name === 'prechange').length, 0,
    'no change was announced');
}
{
  // A `dragend` VETO RESTORES, exactly as a cancel does.
  const items = offsetItems();
  items.ab.off = 5;
  const { chart } = makeChart({ items, legacy: makeLegacy({ dragend: true }) });
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 50, -100));
  dragger.endDrag(false);
  assert.strictEqual(items.ab.off, 5, 'restored by the veto');
}
{
  // A LINK DELETED MID-DRAG LEAVES NOTHING TO COMMIT OR RESTORE, and `endDrag` must not throw --
  // the guard is on the grabbed link specifically.
  const items = offsetItems();
  const legacy = makeLegacy();
  const { chart } = makeChart({ items, legacy });
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 50, -100));
  delete items.ab;
  assert.doesNotThrow(() => dragger.endDrag(false));
  // The completion event still fires, so a handler waiting on it is not left hanging.
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'offset', 'ab', 50, -100],
    'fired even though the link is gone');
}
{
  // A `dragstart` VETO YIELDS NO DRAGGER, and the sub-id is reported alongside the base id.
  const items = offsetItems();
  const legacy = makeLegacy({ dragstart: true });
  const { chart } = makeChart({ items, legacy });
  assert.strictEqual(linkOffsetDragger(chart, items.ab, makeProps({ id: 'ab' })), null);
  assert.deepStrictEqual(legacy.calls[0], ['dragstart', 'offset', 'ab', 0, 0, null],
    'no suffix on a plain link id');
}
{
  // AFTER `endDrag` FURTHER FRAMES CHANGE NOTHING, and a second end fires nothing.
  const items = offsetItems();
  const legacy = makeLegacy();
  const { chart } = makeChart({ items, legacy });
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 50, -100));
  dragger.endDrag(false);
  const calls = legacy.calls.length;
  dragger.dragMove(frame(props, 50, -900));
  dragger.endDrag(false);
  assert.strictEqual(items.ab.off, 100, 'unchanged after the end');
  assert.strictEqual(legacy.calls.length, calls);
}
{
  // AN END INSIDE A COLLAPSED COMBO IS STOOD IN FOR BY ITS VISIBLE ANCESTOR, which is why the
  // endpoints are resolved through `firstVisibleItemInAncestry` rather than read directly. Pinned
  // by making that resolution return a different node and observing the geometry change.
  const items = offsetItems();
  const { chart, model } = makeChart({ items });
  // `b` is hidden; the visible stand-in sits at (0, 100), turning the link vertical.
  model.firstVisibleItemInAncestry = id => (id === 'b' ? node('stand-in', 0, 100) : items[id]);
  const props = makeProps({ x: 0, y: 50, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  // For a link from (0,0) to (0,100), a pointer at x = 60 is 60 to the right; with spanX = 0 and
  // spanY = 100 the formula gives -(0 - 60) * 100 / 100 = 60.
  dragger.dragMove(frame(props, 60, 50));
  assert.strictEqual(items.ab.off, 60, 'measured against the stand-in, not the hidden node');
}
{
  // THE POINTER'S *X* IS CONVERTED TO WORLD UNITS TOO, not just its y.
  //
  // Every fixture above uses a HORIZONTAL link, for which `spanY` is zero and the offset reduces to
  // the negated world y -- so `viewToWorldX` could have been dropped altogether and nothing would
  // have noticed. Here the grabbed link is VERTICAL, which makes the offset depend on x alone, and
  // the view is zoomed and panned so the conversion is not the identity.
  const items = {
    a: node('a', 0, 0),
    g: node('g', 0, 100),
    ag: link('ag', 'a', 'g'),
  };
  const view = makeView({ zoom: 2, offsetX: 10, offsetY: 20 });
  const { chart } = makeChart({ items, view });
  const props = makeProps({ x: 10, y: 20, id: 'ag' });
  const dragger = linkOffsetDragger(chart, items.ag, props);
  // For a link from (0,0) to (0,100): spanX = 0, spanY = 100, so offset = worldX.
  // View x 110 is world x 50 -- an unconverted read would give 110.
  dragger.dragMove(frame(props, 110, 20));
  assert.strictEqual(items.ag.off, 50, 'world x, not screen x');
}

/**
 * A grabbed HORIZONTAL link plus a non-grabbed VERTICAL one, at a zoom, from a non-square origin.
 *
 * The vertical partner is the point: for a link from (50,100) to (50,300) the offset is
 * `worldX - 50`, so the *x* half of the world drag delta and the *x* half of the midpoint are both
 * directly observable in its stored offset. Against the two horizontal links used elsewhere they
 * were not observable at all.
 */
const mixedOffsetItems = () => ({
  a: node('a', 0, 0),
  b: node('b', 100, 0),
  p: node('p', 50, 100),
  q: node('q', 50, 300),
  ab: link('ab', 'a', 'b', { off: 0 }),
  pq: link('pq', 'p', 'q', { off: 30 }),
});

{
  // THE WORLD DRAG DELTA IS A DIFFERENCE OF TWO CONVERSIONS, on both axes, measured from the drag
  // ORIGIN. At zoom 2 a screen delta of +120 is a world delta of +60, and the non-grabbed link's
  // offset is exactly that delta added to its own original -- which is what makes the x half
  // checkable at last.
  const items = mixedOffsetItems();
  const view = makeView({ zoom: 2 });
  const { chart, legacy } = makeChart({ items, selection: ['ab', 'pq'], view });
  // A start position whose x and y DIFFER, so a swap between them is visible in the dragstart
  // report as well as in the arithmetic. Previously every fixture started at x = 0 or y = 0.
  const props = makeProps({ x: 200, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  assert.deepStrictEqual(legacy.calls[0], ['dragstart', 'offset', 'ab', 200, 0, null],
    'the start position is reported x then y');

  // Screen (320, -100) at zoom 2 is a world delta of (+60, -50) from the origin (100, 0).
  dragger.dragMove(frame(props, 320, -100));
  assert.strictEqual(items.ab.off, 50,
    'the grabbed horizontal link follows the pointer: -worldY');
  assert.strictEqual(items.pq.off, 90,
    'the vertical partner shifts by the world x delta (+60) on top of its own 30');

  // AND THE SNAP APPLIES TO A NON-GRABBED LINK RELATIVELY: a world x delta of -25 proposes
  // 30 - 25 = 5, which is inside the 12-unit zone, so the partner lands on exactly straight -- via
  // `-originalOffsets`, since its offset is a delta rather than an absolute.
  dragger.dragMove(frame(props, 150, -100));
  assert.strictEqual(items.ab.off, 50, 'the grabbed link is unmoved on y');
  assert.strictEqual(items.pq.off, 0,
    'a partner proposed inside the snap zone becomes exactly straight, not merely small');
}
{
  // THE ENDPOINT RESOLUTION ORDER IS `id1` THEN `id2`, EVERY TIME -- including the extra pair the
  // non-grabbed branch resolves for its own midpoint.
  //
  // `firstVisibleItemInAncestry` is the model double's weakest method: it was `id => items[id]`,
  // recording nothing. Swapping `id1` and `id2` in the midpoint block is arithmetically invisible,
  // because `(from.x + to.x) / 2` is symmetric in its operands -- a 94,080-case differential sweep
  // over every offset, geometry, zoom and ending found ZERO divergence in any value. The only
  // observable difference is the ORDER of the two lookups, which a non-recording double discards.
  // Recorded here, so the two resolutions are pinned as a sequence rather than as a set.
  const items = mixedOffsetItems();
  const { chart, model } = makeChart({ items, selection: ['ab', 'pq'] });
  const looked = [];
  const realAncestry = model.firstVisibleItemInAncestry;
  model.firstVisibleItemInAncestry = (id) => { looked.push(id); return realAncestry(id); };
  const props = makeProps({ x: 200, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 320, -100));
  assert.deepStrictEqual(looked, ['a', 'b', 'p', 'q', 'p', 'q'],
    'grabbed link: id1, id2. Partner: id1, id2 for the midpoint, then id1, id2 again for the offset');
  // The partner really is resolved twice per frame -- once for its midpoint and once inside the
  // shared offset routine -- which is worth pinning because deduplicating it would be a plausible
  // and behaviour-preserving-looking refactor that changed the model's observed access pattern.
  assert.strictEqual(looked.filter(id => id === 'p').length, 2, 'twice per frame, not once');
}
{
  // A LINK DELETED MID-DRAG IS SKIPPED, not thrown on. The guard is inside the per-link loop and is
  // separate from the grabbed-link guard in `endDrag`, so it needs a NON-grabbed link to disappear
  // while the gesture continues. No fixture did that before.
  const items = mixedOffsetItems();
  const { chart } = makeChart({ items, selection: ['ab', 'pq'] });
  const props = makeProps({ x: 200, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 200, -100));
  assert.strictEqual(items.pq.off, 30 + 0, 'partner enrolled and tracking');

  delete items.pq;
  assert.doesNotThrow(() => dragger.dragMove(frame(props, 200, -140)),
    'the vanished link is skipped');
  assert.strictEqual(items.ab.off, 140, 'and the surviving link keeps following the pointer');
  // DEFECT (as-found): `endDrag`'s existence guard covers only the GRABBED link, while the commit
  // loop walks every enrolled id and reads `model.getByID(id).off` on each. So a *partner* deleted
  // mid-drag survives `dragMove` -- which does guard -- and then throws on commit. Preserved, and
  // pinned here so the asymmetry between the two guards is recorded rather than accidental.
  assert.throws(() => dragger.endDrag(false), TypeError,
    'DEFECT: the commit loop is unguarded for non-grabbed links');
}
{
  // The cancel path takes the same walk but reads only `originalOffsets`, which the dragger owns, so
  // a deleted partner is harmless there. The two paths genuinely differ.
  const items = mixedOffsetItems();
  const { chart } = makeChart({ items, selection: ['ab', 'pq'] });
  const props = makeProps({ x: 200, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 200, -100));
  delete items.pq;
  assert.throws(() => dragger.endDrag(true), TypeError,
    'though the restore still writes through the model, which no longer has the link');
}
{
  // AN ABSENT `off` IS ZERO, and that zero is what a cancel restores. Every cancel fixture set an
  // explicit offset first, so `item.off || 0` could have defaulted to anything and the restore
  // would still have looked right.
  const items = offsetItems();
  assert.strictEqual(items.ab.off, undefined, 'the fixture link starts with no offset at all');
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 50, -300));
  assert.strictEqual(items.ab.off, 300, 'moved');
  dragger.endDrag(true);
  assert.strictEqual(items.ab.off, 0, 'restored to zero, not to a stand-in default');
}
{
  // THE REST OF THE DRAGGER OBJECT'S SURFACE. `scrollable` is what lets the interactions layer
  // auto-scroll during the gesture, and the props accessors are how the pointer layer substitutes a
  // scrolled position -- none of which was asserted, so any of them could have been dropped.
  const items = offsetItems();
  const legacy = makeLegacy();
  const { chart } = makeChart({ items, legacy });
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  assert.strictEqual(dragger.scrollable, true, 'the gesture may auto-scroll');
  assert.strictEqual(dragger.getLastProps(), props, 'the start props until a frame arrives');
  const moved = frame(props, 50, -100);
  dragger.dragMove(moved);
  assert.strictEqual(dragger.getLastProps(), moved, 'then the latest frame, by identity');
  const substituted = frame(props, 77, -88);
  dragger.setLastProps(substituted);
  assert.strictEqual(dragger.getLastProps(), substituted, 'and a substituted one wins');
  dragger.endDrag(false);
  // Both end events report the substituted position, x then y.
  assert.deepStrictEqual(legacy.calls.filter(call => call[0] === 'dragend'),
    [['dragend', 'offset', 'ab', 77, -88]], 'dragend reports x then y');
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'offset', 'ab', 77, -88]);
}
{
  // `started` IS READ FROM THE *LATEST* FRAME, not from the captured start props -- the opposite of
  // `viewPanDragger`'s preserved deviation. Observable only when the two disagree, which no fixture
  // arranged: here the gesture starts as a drag and the final frame reports it was not one, and the
  // commit block is skipped.
  const items = offsetItems();
  const { chart, events } = makeChart({ items });
  const props = makeProps({ x: 50, y: 0, id: 'ab', started: true });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 50, -100, { dragging: { started: false } }));
  dragger.endDrag(false);
  assert.strictEqual(events.fired.filter(entry => entry.name === 'prechange').length, 0,
    'the latest frame decides, and it says this never became a drag');
}
{
  // THE MODERN `prechange` CARRIES THE GESTURE UNDER `type`, which is the shape every other
  // dragger fires and the shape handlers destructure. The payload was never inspected before, only
  // the event name.
  const items = offsetItems();
  items.ab.off = 10;
  const { chart, events } = makeChart({ items });
  const props = makeProps({ x: 50, y: 0, id: 'ab' });
  const dragger = linkOffsetDragger(chart, items.ab, props);
  dragger.dragMove(frame(props, 50, -200));
  dragger.endDrag(false);
  assert.deepStrictEqual(events.fired.filter(entry => entry.name === 'prechange'),
    [{ name: 'prechange', event: { type: 'offset' } }], 'name and payload');
}

/* ============================================================ createLinkDragger */

/**
 * A chart mid-link-creation: the caller has already inserted a placeholder link whose target is an
 * invisible placeholder node. The dragger's whole job is to move that node under the cursor.
 */
const createLinkItems = () => ({
  src: node('src', 0, 0),
  target: node('target', 300, 0),
  other: node('other', 300, 300),
  ph: node('ph', 0, 0),
  pl: link('pl', 'src', 'ph', { off: 5, _du: 1, _disableHitTesting: true, d: { user: 'data' } }),
});

{
  // NO LINK EXISTS DURING THE DRAG. The rubber-band line the user sees is an ORDINARY link being
  // rendered normally; all the dragger does is move the invisible placeholder node. So the
  // observable outcome of a frame is the placeholder node's position, in world units.
  const items = createLinkItems();
  const view = makeView({ zoom: 2, offsetX: 0, offsetY: 0 });
  const { chart, merged } = makeChart({ items, view });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);

  dragger.dragMove(frame(props, 200, 100));
  assert.deepStrictEqual([items.ph.x, items.ph.y], [100, 50],
    'the placeholder followed the cursor, converted to world units');
  assert.deepStrictEqual(merged, [], 'and no real link has been built yet');
  assert.strictEqual(dragger.type, 'create-link');
  assert.strictEqual(dragger.rebuild, 2);
  assert.strictEqual(dragger.scrollable, true);
  assert.deepStrictEqual(dragger.getDragIds(), ['pl'], 'the LINK is the drag id, not the node');
}
{
  // TOTAL DISPLACEMENT EQUALS THE SUMMED DELTAS, applied from the placeholder's own baseline each
  // frame -- so a wandering drag lands exactly where a single jump would.
  const items = createLinkItems();
  items.ph.x = 40;
  items.ph.y = -20;
  const { chart } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  [[30, 10], [-5, 25], [45, -15]].forEach(([dx, dy]) => {
    props.x += dx;
    props.y += dy;
    dragger.dragMove(frame(props, props.x, props.y));
  });
  assert.deepStrictEqual([props.x, props.y], [70, 20], 'the deltas sum to (70, 20)');
  assert.deepStrictEqual([items.ph.x, items.ph.y], [110, 0],
    'and the placeholder is at its original position plus that sum');
}
{
  // BOTH PLACEHOLDERS ARE EXCUSED FROM HIT TESTING, lazily on the first move. They sit directly
  // under the cursor and would otherwise shadow the drop target the user is aiming at -- so
  // excusing only one of the two would be a silent bug.
  const items = createLinkItems();
  items.pl._disableHitTesting = false;
  const { chart, events } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  assert.strictEqual(items.ph._disableHitTesting, undefined, 'not at construction');

  dragger.dragMove(frame(props, 10, 10));
  assert.strictEqual(items.ph._disableHitTesting, true, 'the placeholder node');
  assert.strictEqual(items.pl._disableHitTesting, true, 'and the placeholder link');
  assert.strictEqual(events.priv.filter(entry => entry.name === 'redraw').length, 1);
  dragger.dragMove(frame(props, 20, 20));
  assert.strictEqual(events.priv.filter(entry => entry.name === 'redraw').length, 1,
    'suspended once, not per frame');
}
{
  // A DROP ON A REAL NODE BUILDS THE REAL LINK, and the placeholders are thrown away. The real
  // link's `id2` is the drop target, and the transient drag state must NOT survive onto it.
  const items = createLinkItems();
  const { chart, model, merged, events, legacy } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);

  dragger.dragMove(frame(props, 300, 0));
  dragger.afterDraw(() => 'target');
  dragger.endDrag(false);

  assert.strictEqual(merged.length, 1, 'one real link was merged in');
  const [real] = merged[0];
  assert.strictEqual(real.id1, 'src', 'from the real source');
  assert.strictEqual(real.id2, 'target', 'to the drop target');
  assert.strictEqual('off' in real, false, 'the drag-time curvature is gone');
  assert.strictEqual('_du' in real, false);
  assert.strictEqual('_disableHitTesting' in real, false);
  // Both placeholders are removed, and the node is removed from where it STARTED.
  const removal = model.log.find(entry => entry.kind === 'removeItem');
  assert.deepStrictEqual(removal.ids.sort(), ['ph', 'pl']);
  assert.ok(model.log.some(entry => entry.kind === 'moveNode' && entry.x === 0 && entry.y === 0),
    'the placeholder node was put back before being deleted');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'prechange').length, 1);
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'dummy', 'target', 300, 0],
    'and the completion reports the target, meaning a link was created');
}
{
  // THE USER'S `d` DATA IS CARRIED BY REFERENCE, not deep-copied: `dPropFilter` is the *recurse*
  // filter rather than the *include* filter. Deliberate -- `d` is arbitrary user data and may be
  // large or cyclic -- and safe because the placeholder is deleted immediately, leaving one owner.
  const items = createLinkItems();
  const userData = items.pl.d;
  const { chart, merged } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  dragger.dragMove(frame(props, 300, 0));
  dragger.afterDraw(() => 'target');
  dragger.endDrag(false);
  assert.strictEqual(merged[0][0].d, userData, 'the same object, not a clone');
}
{
  // A DROP ON NOTHING CREATES NOTHING, and `dragcomplete` reports a null target -- which is how the
  // completion handler is told no link was made.
  const items = createLinkItems();
  const { chart, merged, legacy, events } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  dragger.dragMove(frame(props, 900, 900));
  dragger.afterDraw(() => null);
  dragger.endDrag(false);

  assert.deepStrictEqual(merged, [], 'no link');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'prechange').length, 0);
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'dummy', null, 900, 900]);
  // The placeholder node is still put back, unconditionally -- leaving it displaced would move the
  // real node it stands in for if anything still referred to it.
  assert.deepStrictEqual([items.ph.x, items.ph.y], [0, 0], 'restored to where it began');
}
{
  // A SELF-LINK IS REFUSED: dropping back on the source creates nothing, since a link needs two
  // distinct ends.
  const items = createLinkItems();
  const { chart, merged, legacy } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  dragger.afterDraw(() => 'src');
  dragger.endDrag(false);
  assert.deepStrictEqual(merged, [], 'no self-link');
  assert.strictEqual(legacy.calls.at(-1)[2], null, 'reported as "nothing created"');
}
{
  // A DROP ON A TARGET THAT NO LONGER EXISTS also creates nothing -- the target is re-checked at
  // drop time rather than trusted from the hit test.
  const items = createLinkItems();
  const { chart, merged } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  dragger.afterDraw(() => 'target');
  delete items.target;
  dragger.endDrag(false);
  assert.deepStrictEqual(merged, [], 'the vanished target is refused');
}
{
  // CANCEL RESTORES THE ORIGINAL STATE: the placeholder node goes back where it started and no
  // link is built.
  const items = createLinkItems();
  const { chart, merged, view } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  dragger.dragMove(frame(props, 250, 40));
  dragger.afterDraw(() => 'target');
  assert.notDeepStrictEqual([items.ph.x, items.ph.y], [0, 0], 'moved first');

  dragger.endDrag(true);
  assert.deepStrictEqual([items.ph.x, items.ph.y], [0, 0], 'restored exactly');
  assert.deepStrictEqual(merged, [], 'and nothing was created');
  assert.strictEqual(view.state.cancelScrollCalls, 1);
}
{
  // THE PRESERVED DEVIATION (GAPS §5): the LEGACY `prechange` fires BEFORE the veto is consulted,
  // so a cancelled drag still announces a change that never happens -- while the MODERN `prechange`
  // is correctly inside the guard. Both are asserted on the same cancelled gesture so the
  // asymmetry is explicit.
  const items = createLinkItems();
  const { chart, events, legacy } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  dragger.afterDraw(() => 'target');
  dragger.endDrag(true);
  assert.ok(legacy.names().includes('prechange'),
    'DEVIATION: the legacy prechange fires on a cancelled drag');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'prechange').length, 0,
    'while the modern one correctly does not');
  // `dragcomplete` also fires unconditionally, which is the pairing legacy handlers may rely on.
  assert.strictEqual(legacy.names().at(-1), 'dragcomplete');
}
{
  // A `dragend` VETO REFUSES THE LINK but still restores the placeholder, so a refusing handler
  // leaves no debris.
  const items = createLinkItems();
  const { chart, merged } = makeChart({ items, legacy: makeLegacy({ dragend: true }) });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  dragger.dragMove(frame(props, 300, 0));
  dragger.afterDraw(() => 'target');
  dragger.endDrag(false);
  assert.deepStrictEqual(merged, [], 'refused');
  assert.deepStrictEqual([items.ph.x, items.ph.y], [0, 0], 'and cleaned up');
}
{
  // A `dragstart` VETO MEANS THE GESTURE NEVER BEGINS, so nothing needs undoing -- and the
  // placeholder is left exactly as the caller inserted it.
  const items = createLinkItems();
  const legacy = makeLegacy({ dragstart: true });
  const { chart } = makeChart({ items, legacy });
  assert.strictEqual(createLinkDragger(chart, items.pl, makeProps({ x: 3, y: 4, id: 'pl' })), null);
  assert.deepStrictEqual(legacy.calls, [['dragstart', 'dummy', 'pl', 3, 4, null]]);
  assert.deepStrictEqual([items.ph.x, items.ph.y], [0, 0]);
}
{
  // `afterDraw` STASHES THE HOVERED ID AND STRIPS ITS SUFFIX for the drop, so releasing over a
  // glyph on the target still links to the target.
  const items = createLinkItems();
  const { chart, merged, events } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  const over = dragger.afterDraw(() => `target${SUB}glyph`);
  assert.strictEqual(over, `target${SUB}glyph`, 'the raw hit is returned to the caller');
  assert.strictEqual(dragger.getLastProps().id, `target${SUB}glyph`, 'and stashed unstripped');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'drag-over').length, 1);
  dragger.endDrag(false);
  assert.strictEqual(merged[0][0].id2, 'target', 'while the link is made to the bare id');
}
{
  // AFTER `endDrag` THE DRAGGER IS INERT: a further frame does not move the placeholder back out,
  // and a second end does not build a second link.
  const items = createLinkItems();
  const { chart, merged, legacy } = makeChart({ items });
  const props = makeProps({ x: 0, y: 0, id: 'pl' });
  const dragger = createLinkDragger(chart, items.pl, props);
  dragger.afterDraw(() => 'target');
  dragger.endDrag(false);
  const calls = legacy.calls.length;
  dragger.dragMove(frame(props, 500, 500));
  dragger.endDrag(false);
  assert.strictEqual(merged.length, 1, 'still one link');
  assert.strictEqual(legacy.calls.length, calls);
}

/* ============================================================ resize handle decoding */

{
  // THE COMPASS ENCODING. Each handle names the box edges it moves, written as an axis letter plus
  // a corner digit: `x1` left, `x2` right, `y1` top, `y2` bottom. A corner moves two edges and a
  // side moves one -- which is the whole of the resize geometry, so the table is pinned literally.
  assert.deepStrictEqual(HANDLE_EDGES, {
    nw: ['x1', 'y1'],
    n: ['y1'],
    ne: ['x2', 'y1'],
    e: ['x2'],
    se: ['x2', 'y2'],
    s: ['y2'],
    sw: ['x1', 'y2'],
    w: ['x1'],
  });
  // Corners move two edges, sides one -- no handle moves three, and every direction is present.
  assert.deepStrictEqual(Object.keys(HANDLE_EDGES).filter(key => HANDLE_EDGES[key].length === 2),
    ['nw', 'ne', 'se', 'sw']);
  assert.deepStrictEqual(Object.keys(HANDLE_EDGES).filter(key => HANDLE_EDGES[key].length === 1),
    ['n', 'e', 's', 'w']);
}
{
  // ONLY THE PART BEFORE THE FIRST DASH IS THE DIRECTION, which is what lets the handle sub-ids
  // that `selectionHandles` emits (`nw-resize`) decode directly.
  assert.deepStrictEqual(handleEdgesFor({ subId: 'nw-resize', type: 'resize' }), ['x1', 'y1']);
  assert.deepStrictEqual(handleEdgesFor({ subId: 'e-resize', type: 'resize' }), ['x2']);
  // Anything that is not a resize sub-item yields an empty list rather than undefined edges, so a
  // caller can iterate the result unconditionally.
  assert.deepStrictEqual(handleEdgesFor({ subId: 'nw-resize', type: 'glyph' }), []);
  assert.deepStrictEqual(handleEdgesFor({ type: 'resize' }), []);
  assert.deepStrictEqual(handleEdgesFor({}), []);
  // DEFECT (as-found): an unrecognised direction falls off the table and yields `undefined`, not
  // the empty list the two guards above are careful to produce. `edges.forEach` would then throw.
  assert.strictEqual(handleEdgesFor({ subId: 'nonsense-resize', type: 'resize' }), undefined,
    'an unknown direction is undefined, breaking the empty-list contract');
}
{
  // `resizeSubIdOf` IS THE SAME GUARD WITHOUT THE DECODE, returning null rather than an empty list
  // -- the two are used in different places and their miss values differ.
  assert.strictEqual(resizeSubIdOf({ subId: 'se-resize', type: 'resize' }), 'se-resize');
  assert.strictEqual(resizeSubIdOf({ subId: 'se-resize', type: 'glyph' }), null);
  assert.strictEqual(resizeSubIdOf({ type: 'resize' }), null, 'no sub-id at all');
  // An empty-string sub-id is falsy, so the whole guard collapses to null -- an empty sub-id is
  // treated as no sub-id at all.
  assert.strictEqual(resizeSubIdOf({ subId: '', type: 'resize' }), null);
}
{
  // A LINK WHOSE PATH IS ROUTED CANNOT BE RESHAPED BY DRAGGING, and neither can one in a chart
  // where link dragging is off. Both routes to "true" are checked, plus the cases that must stay
  // false -- a curved path, and dragging explicitly enabled.
  const routed = { linkStyle: { path: 'horizontal' }, drag: { links: true } };
  const linkItem = link('l', 'a', 'b');
  assert.strictEqual(linkIsPathRouted(linkItem, routed), true, 'horizontal routing');
  assert.strictEqual(linkIsPathRouted(linkItem, { linkStyle: { path: 'vertical' } }), true);
  assert.strictEqual(linkIsPathRouted(linkItem, { linkStyle: { path: 'curved' } }), false,
    'a curved path is draggable');
  assert.strictEqual(linkIsPathRouted(linkItem, { drag: { links: false } }), true,
    'or dragging switched off');
  assert.strictEqual(linkIsPathRouted(linkItem, { drag: { links: true } }), false);
  assert.strictEqual(linkIsPathRouted(linkItem, {}), false, 'no options, no objection');
  // A `drag` object without a `links` key opts out, the same trap as `panAtBoundary`: the flag must
  // be explicitly truthy once the object exists.
  assert.strictEqual(linkIsPathRouted(linkItem, { drag: {} }), true,
    'an empty drag object counts as links: false');
  // Non-links are never routed, whatever the options say.
  assert.strictEqual(linkIsPathRouted(node('n', 0, 0), routed), false);
  assert.strictEqual(linkIsPathRouted(null, routed), false, 'and nothing is not a link');
}

/* ============================================================ chooseDraggerKind */

const kindChart = (options = {}) => ({
  controller: { options: () => options },
  overlays: { chooseDefaultDragger: id => `overlay:${id}` },
});
const noSub = {};
const resizeSub = { type: 'resize', subId: 'se-resize' };

{
  // ONLY THE PRIMARY BUTTON DRAGS -- everything else is refused before any policy is consulted, so
  // a right-click cannot start a marquee.
  [1, 2, undefined, -1].forEach((button) => {
    assert.strictEqual(
      chooseDraggerKind(kindChart(), 'n1', node('n1', 0, 0), noSub, button, false), null,
      `button ${String(button)}`);
  });
  assert.strictEqual(chooseDraggerKind(kindChart(), 'n1', node('n1', 0, 0), noSub, 0, false), 'node',
    'while button 0 does');
}
{
  // THE ORDER OF THE TESTS IS THE POLICY. Each rung is exercised against the rung below it, since
  // the whole value of the function is which test wins when several could apply.
  //
  // 1. MAP MODE OVERRIDES EVERYTHING: empty space or a real item pans the map.
  const mapOptions = { handMode: true };
  assert.strictEqual(chooseDraggerKind(kindChart(mapOptions), null, null, noSub, 0, true), 'map',
    'empty space in map mode');
  assert.strictEqual(
    chooseDraggerKind(kindChart(mapOptions), 'n1', node('n1', 0, 0), resizeSub, 0, true), 'map',
    'and it beats even a resize handle');
  // A chart background -- an id that resolves to no item -- falls through to the overlays.
  assert.strictEqual(chooseDraggerKind(kindChart(mapOptions), 'chart-bg', null, noSub, 0, true),
    'overlay:chart-bg', 'anything else is the overlays\' business');
  // Map mode requires hand mode as well; without it the ordinary policy applies.
  assert.strictEqual(chooseDraggerKind(kindChart({}), null, null, noSub, 0, true), 'marquee',
    'map mode alone is not enough');
}
{
  // 2. A RESIZE HANDLE BEATS THE NODE ITSELF, so grabbing a corner resizes rather than moves.
  assert.strictEqual(
    chooseDraggerKind(kindChart(), 'n1', node('n1', 0, 0), resizeSub, 0, false), 'resize');
  // And it beats a link too -- the sub-item test comes before the link test.
  assert.strictEqual(
    chooseDraggerKind(kindChart(), 'l1', link('l1', 'a', 'b'), resizeSub, 0, false), 'resize');
  // But only when there IS an item; a handle over nothing is not a resize.
  assert.strictEqual(chooseDraggerKind(kindChart(), null, null, resizeSub, 0, false), 'marquee');
}
{
  // 3. A LINK YIELDS A LINK DRAGGER unless its path is routed -- and a SELF-LINK yields nothing,
  // since there is no meaningful offset to drag on a loop.
  assert.strictEqual(
    chooseDraggerKind(kindChart(), 'l1', link('l1', 'a', 'b'), noSub, 0, false), 'link');
  assert.strictEqual(
    chooseDraggerKind(kindChart(), 'l1', link('l1', 'a', 'a'), noSub, 0, false), null,
    'a self-link is not draggable');
  // A routed link falls through to the rungs below, so it marquee-selects instead.
  const routed = { linkStyle: { path: 'horizontal' } };
  assert.strictEqual(
    chooseDraggerKind(kindChart(routed), 'l1', link('l1', 'a', 'b'), noSub, 0, false), 'marquee');
  // ...and in hand mode a routed link pans instead, which is rung 4 catching what rung 3 declined.
  assert.strictEqual(
    chooseDraggerKind(kindChart({ ...routed, handMode: true }), 'l1', link('l1', 'a', 'b'), noSub,
      0, false), 'pan');
}
{
  // 4. HAND MODE TURNS EMPTY SPACE AND LINKS INTO PANNING -- but NOT nodes, which still move. That
  // asymmetry is the point of testing hand mode after the node/link split rather than before it.
  const hand = kindChart({ handMode: true });
  assert.strictEqual(chooseDraggerKind(hand, null, null, noSub, 0, false), 'pan', 'empty space');
  assert.strictEqual(chooseDraggerKind(hand, 'n1', node('n1', 0, 0), noSub, 0, false), 'node',
    'a node still moves in hand mode');
}
{
  // 5. OTHERWISE a node moves and empty space marquee-selects; anything else is delegated.
  assert.strictEqual(chooseDraggerKind(kindChart(), 'n1', node('n1', 0, 0), noSub, 0, false), 'node');
  assert.strictEqual(chooseDraggerKind(kindChart(), null, null, noSub, 0, false), 'marquee');
  assert.strictEqual(chooseDraggerKind(kindChart(), 'widget', null, noSub, 0, false),
    'overlay:widget', 'an id with no item is the overlays\' to claim');
}

/* ============================================================ createDragger */

/** A chart the factory can build any of the real draggers against. */
const factoryChart = (options = {}) => makeChart({
  items: {
    n1: node('n1', 0, 0, { w: 100, h: 50 }),
    n2: node('n2', 200, 0),
    l1: link('l1', 'n1', 'n2'),
    loop: link('loop', 'n1', 'n1'),
  },
  options: { marqueeLinkSelection: 'off', ...options },
});

{
  // THE FACTORY DISPATCHES TO THE REAL DRAGGERS, which is checked by the `type` each one reports --
  // the one externally visible marker that distinguishes them.
  const cases = [
    ['n1', noSub, {}, false, 'node'],
    [null, noSub, {}, false, 'marquee'],
    ['l1', noSub, {}, false, 'link'],
    [null, noSub, { handMode: true }, false, 'pan'],
    ['n1', noSub, { handMode: true }, true, 'map'],
  ];
  cases.forEach(([id, subItem, options, inMapMode, expected]) => {
    const { chart } = factoryChart(options);
    const dragger = createDragger(chart, id, makeProps({ id }), subItem, freeAxes, inMapMode);
    assert.strictEqual(dragger.type, expected, `${String(id)} -> ${expected}`);
  });
}
{
  // A RESIZE HANDLE ON A NODE BUILDS A RESIZE DRAGGER over the decoded edges, which is the only
  // path by which `handleEdgesFor` reaches `resizeDragger`.
  const { chart } = factoryChart();
  const props = makeProps({ x: 0, y: 0, id: `n1${SUB}se-resize` });
  const dragger = createDragger(chart, `n1${SUB}se-resize`, props, resizeSub, freeAxes, false);
  assert.strictEqual(dragger.type, 'resize');
}
{
  // A SELF-LINK STARTS NOTHING, and neither does an unrecognised overlay kind -- the factory
  // returns null rather than a stub, so the caller can tell "no gesture" from "a gesture".
  const { chart } = factoryChart();
  assert.strictEqual(createDragger(chart, 'loop', makeProps({ id: 'loop' }), noSub, freeAxes, false),
    null, 'a self-link');
  assert.strictEqual(createDragger(chart, 'widget', makeProps({ id: 'widget' }), noSub, freeAxes,
    false), null, 'an overlay kind the factory does not build');
}
{
  // THE TRANSIENT LAYER IS CLEARED BEFORE THE VIEW-LEVEL DRAGGERS, so a previous interaction's
  // temporary items do not linger under the new one -- but NOT before the resize and link draggers,
  // which act on a real item rather than on the view. Both halves are asserted, since the ordering
  // is the documented intent and is invisible otherwise.
  const viewLevel = factoryChart();
  createDragger(viewLevel.chart, null, makeProps(), noSub, freeAxes, false);
  assert.ok(viewLevel.model.log.some(entry => entry.kind === 'clearTransient'),
    'cleared for a marquee');

  const itemLevel = factoryChart();
  createDragger(itemLevel.chart, 'l1', makeProps({ id: 'l1' }), noSub, freeAxes, false);
  assert.strictEqual(itemLevel.model.log.some(entry => entry.kind === 'clearTransient'), false,
    'not cleared for a link dragger');

  const mapLevel = factoryChart({ handMode: true });
  createDragger(mapLevel.chart, 'n1', makeProps({ id: 'n1' }), noSub, freeAxes, true);
  assert.strictEqual(mapLevel.model.log.some(entry => entry.kind === 'clearTransient'), false,
    'nor for the map pan, which returns before the clear');
}
{
  // THE SUB-ID IS STRIPPED BEFORE THE ITEM LOOKUP, so grabbing a node by its label still starts a
  // node drag on the node.
  const { chart } = factoryChart();
  const id = `n1${SUB}label`;
  const dragger = createDragger(chart, id, makeProps({ id }), noSub, freeAxes, false);
  assert.strictEqual(dragger.type, 'node');
  assert.deepStrictEqual(dragger.getDragIds(), ['n1']);
}
{
  // SUSPICIOUS, PINNED AS FOUND: `createDragger` has a `create-link` branch, but
  // `chooseDraggerKind` can never return that kind -- a link either yields `'link'`, `null`, or
  // falls through to `'pan'`/`'marquee'`. So the `createLinkDragger` wiring here is unreachable
  // through this entry point, and something else in the bundle must construct it directly.
  //
  // Pinned by exhausting every input shape a link can present and asserting none produces
  // `create-link`.
  const shapes = [
    [link('l1', 'a', 'b'), {}],
    [link('l1', 'a', 'b'), { handMode: true }],
    [link('l1', 'a', 'b'), { linkStyle: { path: 'horizontal' } }],
    [link('l1', 'a', 'a'), {}],
  ];
  shapes.forEach(([item, options]) => {
    const kind = chooseDraggerKind(kindChart(options), 'l1', item, noSub, 0, false);
    assert.notStrictEqual(kind, 'create-link',
      'chooseDraggerKind never asks for a create-link dragger');
  });
}

{
  // THE SUB-ID IS STRIPPED *BY THE FACTORY*, BEFORE THE MODEL IS ASKED ANYTHING -- and a null id is
  // never handed to the lookup at all.
  //
  // The block above already covers "a labelled id starts a node drag", but it cannot see the
  // stripping: the model double strips internally too, so a factory that passed the raw id got the
  // same node back. Mutation confirmed both the strip and the `itemId !== null` guard survived. An
  // intolerant double is the only instrument that separates them: it neither strips nor accepts a
  // falsy id.
  // The instrument is a recorded `getByID`: the factory's own lookup is the FIRST call, before any
  // dragger it builds makes its own (`nodeMoveDragger` deliberately passes the raw pointer id to
  // its lookup, so blanket strictness would fire on that instead).
  const strict = factoryChart();
  const strictItems = strict.model.items;
  const lookups = [];
  strict.chart.model.getByID = (id) => {
    lookups.push(id);
    return strictItems[`${id}`.split(SUB)[0]] || null;
  };

  const labelled = `n1${SUB}label`;
  const nodeDragger = createDragger(strict.chart, labelled, makeProps({ id: labelled }), noSub,
    freeAxes, false);
  assert.strictEqual(nodeDragger.type, 'node');
  assert.strictEqual(lookups[0], 'n1',
    'the factory stripped the suffix before looking anything up');

  lookups.length = 0;
  const marqueeBuilt = createDragger(strict.chart, null, makeProps(), noSub, freeAxes, false);
  assert.strictEqual(marqueeBuilt.type, 'marquee');
  assert.deepStrictEqual(lookups, [],
    'and a null id skipped the lookup entirely -- no call at all, rather than a call returning null');
}
{
  // THE MAP PAN IS GIVEN THE *RAW* ID, SUFFIX AND ALL. `panDragger` reports the base id and the
  // suffix separately, so handing it a pre-stripped id silently loses the suffix -- invisible
  // wherever the grabbed id has no suffix, which is every other case in this file.
  const { chart, legacy } = factoryChart({ handMode: true });
  const id = `n1${SUB}label`;
  const dragger = createDragger(chart, id, makeProps({ id }), noSub, freeAxes, true);
  assert.strictEqual(dragger.type, 'map');
  assert.deepStrictEqual(legacy.calls[0], ['dragstart', 'hand', 'n1', 0, 0, 'label'],
    'base id and suffix, both -- so the un-stripped id reached panDragger');
}
{
  // A RESIZE HANDLE ON A *LINK* STARTS NOTHING. `chooseDraggerKind` answers `'resize'` for any item
  // with a resize sub-item, link included, and it is the `node &&` in the factory that refuses it --
  // a resize dragger built over a link would immediately fail to find a node to size.
  const { chart } = factoryChart();
  const props = makeProps({ id: 'l1' });
  assert.strictEqual(chooseDraggerKind(chart, 'l1', chart.model.items.l1, resizeSub, 0, false),
    'resize', 'the kind really is resize, so the factory guard is what refuses');
  assert.strictEqual(createDragger(chart, 'l1', props, resizeSub, freeAxes, false), null,
    'and no dragger is built');
}
{
  // THE EDGES REALLY COME FROM THE SUB-ITEM. The existing dispatch check uses an `se` handle, which
  // is also the fixture any hardcoded fallback would most plausibly use, so the decode was
  // indistinguishable from a constant. A `w` handle moves the LEFT edge and holds the right, which
  // no `se` dragger does.
  const { chart, model } = factoryChart();
  const id = `n1${SUB}w-resize`;
  const props = makeProps({ x: 0, y: 0, id });
  const dragger = createDragger(chart, id, props, { subId: 'w-resize', type: 'resize' },
    freeAxes, false);
  assert.strictEqual(dragger.type, 'resize');
  dragger.dragMove(frame(props, -150, 0));
  const item = model.items.n1;
  assert.strictEqual(item.w, 200, 'the left edge was dragged to -150 from a right edge at 50');
  assert.strictEqual(item.x + item.w / 2, 50,
    'and the right edge held, which an `se` handle never does');
}
{
  // THE PAN DRAGGER IS HANDED `selection.clear` AS ITS REFUSAL CALLBACK. It is called only when a
  // legacy handler refuses the pan, so nothing short of a refusal can see which function was passed.
  const { chart, model } = factoryChart({ handMode: true });
  chart.legacyEvents = makeLegacy({ dragstart: true });
  model.selection.set.add('n1');
  assert.strictEqual(createDragger(chart, null, makeProps(), noSub, freeAxes, false), null,
    'the pan was refused');
  assert.deepStrictEqual(model.selection.get(), [],
    'and the refusal cleared the selection, so `clear` was the callback');
  assert.ok(model.selection.calls.some(call => call[0] === 'clear'),
    'through clear itself -- absence would make the line above vacuous');
}
{
  // THE NODE DRAGGER IS HANDED THE CALLER'S DIRECTION OPTIONS, which it exposes as `direction` and
  // uses to lock axes. Passing anything else -- an empty object, say -- silently locks the drag
  // completely, since an absent flag means "no" rather than "unspecified".
  const options = { horizontalMovement: true, verticalMovement: false, dragCombos: true };
  const { chart, model } = factoryChart();
  const props = makeProps({ x: 0, y: 0, id: 'n1' });
  const dragger = createDragger(chart, 'n1', props, noSub, options, false);
  assert.strictEqual(dragger.direction, options, 'the very object the caller passed');
  dragger.dragMove(frame(props, 40, 60));
  assert.deepStrictEqual([model.items.n1.x, model.items.n1.y], [40, 0],
    'and it is in force: x free, y locked');
}

/* ============================================================ resizeDragger */

/** A plain node 100 x 50 centred on the origin, so its edges are at -50/-25/50/25. */
const resizeChart = ({ shape, combo = false, comboShape, started = true, ctrl = false, shift = false } = {}) => {
  const item = combo
    ? node('n1', 0, 0, { _combo: true, oc: { w: 100, h: 50 }, w: 20, h: 20 })
    : node('n1', 0, 0, { w: 100, h: 50, ...(shape ? { sh: shape } : {}) });
  const built = makeChart({
    items: { n1: item },
    options: comboShape ? { combos: { shape: comboShape } } : {},
  });
  const props = makeProps({ x: 0, y: 0, id: `n1${SUB}se-resize`, started, ctrl, shift });
  return { ...built, item, props };
};

{
  // DRAGGING AN EDGE HOLDS THE OPPOSITE EDGE AND RECENTRES THE NODE BETWEEN THEM, so the node
  // GROWS rather than sliding. That is the behaviour worth pinning: both the new size and the fact
  // that the far edge did not move.
  const { chart, item, props } = resizeChart();
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.dragMove(frame(props, 100, 0));

  assert.strictEqual(item.w, 150, 'the right edge moved to 100, from a left edge at -50');
  assert.strictEqual(item.x, 25, 'and the centre moved to the middle of the new box');
  assert.strictEqual(item.x - item.w / 2, -50, 'so the left edge is exactly where it was');
  assert.strictEqual(item.h, 50, 'the other axis is untouched by a side handle');
  assert.strictEqual(dragger.type, 'resize');
  assert.strictEqual(dragger.rebuild, 2);
  assert.strictEqual(dragger.getCursor(), 'move');
}
{
  // DRAGGING THE *LEFT* EDGE GROWS LEFTWARDS, holding the right edge -- the mirror case, which a
  // sign error in `moveLeftEdge` would break while leaving the right edge working.
  const { chart, item, props } = resizeChart();
  const dragger = resizeDragger(chart, HANDLE_EDGES.w, props);
  dragger.dragMove(frame(props, -150, 0));
  assert.strictEqual(item.w, 200, 'from -150 to the held right edge at 50');
  assert.strictEqual(item.x + item.w / 2, 50, 'the right edge held');
}
{
  // AND THE SAME ON THE VERTICAL AXIS, with its own pair of handlers -- a fixture that only ever
  // dragged x would not catch a copy-paste between them.
  const top = resizeChart();
  resizeDragger(top.chart, HANDLE_EDGES.n, top.props).dragMove(frame(top.props, 0, -75));
  assert.strictEqual(top.item.h, 100, 'top edge to -75, bottom held at 25');
  assert.strictEqual(top.item.y + top.item.h / 2, 25);

  const bottom = resizeChart();
  resizeDragger(bottom.chart, HANDLE_EDGES.s, bottom.props).dragMove(frame(bottom.props, 0, 75));
  assert.strictEqual(bottom.item.h, 100, 'bottom edge to 75, top held at -25');
  assert.strictEqual(bottom.item.y - bottom.item.h / 2, -25);
}
{
  // A CORNER MOVES BOTH EDGES, so one drag resizes both axes and the opposite corner stays fixed.
  const { chart, item, props } = resizeChart();
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 150, 75));
  assert.deepStrictEqual([item.w, item.h], [200, 100]);
  assert.deepStrictEqual([item.x - item.w / 2, item.y - item.h / 2], [-50, -25],
    'the north-west corner is unmoved');
}
{
  // THE SYMMETRY MODIFIER GROWS THE BOX ABOUT ITS CENTRE, so the centre does NOT move and the
  // extent is TWICE the distance from it. Both halves matter: the doubling is what makes the drag
  // track the pointer while both edges move.
  const { chart, item, props } = resizeChart({ ctrl: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 80, 40, { modifierKeys: { consistentCtrl: true } }));
  assert.deepStrictEqual([item.x, item.y], [0, 0], 'the centre held');
  assert.deepStrictEqual([item.w, item.h], [160, 80], 'twice the distance from the centre');
  // The pointer is therefore still on the dragged corner, which is the point of the doubling.
  assert.deepStrictEqual([item.x + item.w / 2, item.y + item.h / 2], [80, 40]);
}
{
  // THE ASPECT MODIFIER KEEPS THE ORIGINAL WIDTH-TO-HEIGHT RATIO, and the box is then RE-ANCHORED
  // so the fixed edges stay fixed despite the ratio having changed the other dimension.
  //
  // Both are asserted, because keeping the ratio without re-anchoring would let the held corner
  // drift -- which is exactly what the re-anchoring block exists to prevent.
  const { chart, item, props } = resizeChart({ shift: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 200, 10, { modifierKeys: { shift: true } }));

  assert.strictEqual(item.w / item.h, 2, 'the original 100/50 ratio is preserved');
  assert.deepStrictEqual([item.w, item.h], [70, 35],
    'the ratio is driven by the axis handled last, so the pointer x is overridden');
  assert.deepStrictEqual([item.x - item.w / 2, item.y - item.h / 2], [-50, -25],
    'and the held north-west corner did not drift');
}
{
  // THE ASPECT RE-ANCHORING FOLLOWS THE HANDLE, so the north-west handle holds the SOUTH-EAST
  // corner instead. A fixture using only one corner would not distinguish the two.
  const { chart, item, props } = resizeChart({ shift: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.nw, props);
  dragger.dragMove(frame(props, -200, -10, { modifierKeys: { shift: true } }));
  assert.strictEqual(item.w / item.h, 2, 'ratio kept');
  assert.deepStrictEqual([item.x + item.w / 2, item.y + item.h / 2], [50, 25],
    'the south-east corner is the fixed one now');
}
{
  // A SIDE HANDLE WITH THE ASPECT MODIFIER re-anchors on its single edge, so only that edge's
  // opposite is held -- the two-edge branch is skipped entirely.
  const { chart, item, props } = resizeChart({ shift: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.dragMove(frame(props, 150, 0, { modifierKeys: { shift: true } }));
  assert.strictEqual(item.w, 200);
  assert.strictEqual(item.h, 100, 'the height followed the ratio, though the pointer never drove it');
  assert.strictEqual(item.x - item.w / 2, -50, 'the left edge held');
}
{
  // ASPECT AND SYMMETRY TOGETHER: symmetry wins the re-anchoring, because the re-anchor block is
  // skipped when symmetric -- the centre is already the anchor, so there is nothing to correct.
  const { chart, item, props } = resizeChart({ shift: true, ctrl: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 100, 50, { modifierKeys: { shift: true, consistentCtrl: true } }));
  assert.deepStrictEqual([item.x, item.y], [0, 0], 'the centre still holds');
  assert.strictEqual(item.w / item.h, 2, 'and the ratio is kept');
}
{
  // A CIRCULAR NODE IGNORES BOTH MODIFIERS AND KEEPS WIDTH AND HEIGHT EQUAL, since a circle has
  // only one dimension. Checked with the aspect modifier on, where a rectangle would have applied
  // the stored ratio instead.
  const { chart, item, props } = resizeChart({ shape: 'circle', shift: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 200, 10, { modifierKeys: { shift: true } }));
  assert.strictEqual(item.w, item.h, 'one dimension');
}
{
  // THE MODIFIERS ARE RE-READ PER FRAME, not captured at construction, so releasing shift mid-drag
  // stops constraining the ratio.
  const { chart, item, props } = resizeChart({ shift: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 150, 75, { modifierKeys: { shift: true } }));
  assert.strictEqual(item.w / item.h, 2);
  dragger.dragMove(frame(props, 150, 200, { modifierKeys: { shift: false } }));
  assert.deepStrictEqual([item.w, item.h], [200, 225], 'free again, so the ratio is abandoned');
}
{
  // DRAGGING AN EDGE PAST ITS OPPOSITE GIVES A NEGATIVE EXTENT, and a plain NODE takes the absolute
  // value -- so the box flips rather than inverting. Asserted with a drag well past the far edge.
  const { chart, item, props } = resizeChart();
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.dragMove(frame(props, -200, 0));
  assert.strictEqual(item.w, 150, 'absolute, not -150');
  assert.ok(item.h >= 0);
}
{
  // A COMBO IS SIZED BY ITS OPEN RECORD (`oc.w`/`oc.h`), not by its own `w`/`h` -- a combo has both
  // a collapsed and an expanded size, and only the expanded one is being dragged. And a combo
  // ALWAYS resizes symmetrically, with no modifier held.
  const { chart, item, props } = resizeChart({ combo: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 80, 40));
  assert.deepStrictEqual([item.oc.w, item.oc.h], [160, 80],
    'the open size grew symmetrically without ctrl');
  assert.deepStrictEqual([item.w, item.h], [20, 20], 'the collapsed size is untouched');
  assert.deepStrictEqual([item.x, item.y], [0, 0], 'and the centre held, as symmetry requires');
}
{
  // A CIRCULAR COMBO DRIVES BOTH DIMENSIONS FROM ONE, read from the chart-level `combos.shape`
  // option rather than from the item -- a different source than a plain circular node's `sh`.
  const { chart, item, props } = resizeChart({ combo: true, comboShape: 'circle' });
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.dragMove(frame(props, 60, 0));
  assert.strictEqual(item.oc.w, 120);
  assert.strictEqual(item.oc.h, 120, 'the height followed, from the single-edge drag');
}
{
  // A COMBO KEEPS A NEGATIVE EXTENT, unlike a node -- the `Math.abs` clamp is explicitly skipped
  // for combos. Pinned as found; it is the one place the two paths disagree about validity.
  const { chart, item, props } = resizeChart({ combo: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  // Symmetric (forced for a combo), so the extent is 2 * |distance| and cannot go negative here;
  // what is observable is that no clamp is applied to `w`/`h` either.
  dragger.dragMove(frame(props, -60, 0));
  assert.strictEqual(item.oc.w, 120, 'symmetry makes the direction irrelevant for a combo');
  assert.strictEqual(item.w, 20, 'and the collapsed size was never clamped or touched');
}
{
  // COMMITTING RESTORES THE START BOX FIRST, FIRES `prechange`, THEN PUTS THE DRAGGED SIZE BACK --
  // the same rewind pattern as the other draggers, so an undo handler records the pre-drag box.
  //
  // Asserted by reading the item from inside the `prechange` handler.
  const { chart, item, props, events, comboResizes } = resizeChart();
  const observed = [];
  const originalFire = events.fire;
  events.fire = (name, event) => {
    if (name === 'prechange') observed.push({ w: item.w, h: item.h, x: item.x });
    return originalFire(name, event);
  };
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.dragMove(frame(props, 150, 0));
  assert.strictEqual(item.w, 200);

  dragger.endDrag(false);
  assert.deepStrictEqual(observed, [{ w: 100, h: 50, x: 0 }],
    'prechange saw the pre-drag box, because it was restored first');
  assert.strictEqual(item.w, 200, 'and the dragged size was put back after');
  assert.strictEqual(item.x, 50, 'centred between the held left edge and the dragged right edge');
  // `afterComboResize` runs on every accepted resize, not only for combos.
  assert.deepStrictEqual(comboResizes, ['n1']);
}
{
  // CANCEL RESTORES THE ORIGINAL BOX EXACTLY -- size and centre -- and commits nothing.
  const { chart, item, props, events, comboResizes, view } = resizeChart();
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 300, 300));
  assert.notStrictEqual(item.w, 100, 'moved first');

  dragger.endDrag(true);
  assert.deepStrictEqual([item.w, item.h, item.x, item.y], [100, 50, 0, 0], 'exactly as it began');
  assert.strictEqual(events.fired.filter(entry => entry.name === 'prechange').length, 0);
  assert.deepStrictEqual(comboResizes, [], 'and no combo re-layout was triggered');
  assert.strictEqual(view.state.cancelScrollCalls, 1);
}
{
  // A CANCELLED COMBO RESIZE RESTORES THE OPEN RECORD, which is a separate code path from the
  // plain-node restore and would otherwise leave `oc` at the dragged size.
  const { chart, item, props } = resizeChart({ combo: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 300, 300));
  dragger.endDrag(true);
  assert.deepStrictEqual([item.oc.w, item.oc.h], [100, 50], 'the open size is back');
}
{
  // A COMMITTED COMBO RESIZE PUTS THE DRAGGED OPEN SIZE BACK, the mirror of the above.
  const { chart, item, props } = resizeChart({ combo: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 80, 40));
  dragger.endDrag(false);
  assert.deepStrictEqual([item.oc.w, item.oc.h], [160, 80], 'the dragged open size stands');
}
{
  // A `dragend` VETO RESTORES, exactly as a cancel does -- and it still marks the item dirty, so
  // the restored box is rendered.
  const { chart, item, props, model } = resizeChart();
  chart.legacyEvents = makeLegacy({ dragend: true });
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.dragMove(frame(props, 150, 0));
  dragger.endDrag(false);
  assert.strictEqual(item.w, 100, 'restored by the veto');
  assert.ok(model.log.some(entry => entry.kind === 'setDirty'));
}
{
  // A PRESS THAT NEVER BECAME A DRAG COMMITS NOTHING. `started` is read once at construction, so
  // the whole `dragMove` body is skipped and the end path leaves the box alone.
  const { chart, item, props, events } = resizeChart({ started: false });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 500, 500, { dragging: { started: true } }));
  assert.deepStrictEqual([item.w, item.h], [100, 50],
    'DEVIATION: `started` is captured at construction, so a fresh frame claiming otherwise is '
    + 'ignored -- unlike every other dragger, which consults the current pointer');
  dragger.endDrag(false);
  assert.strictEqual(events.fired.filter(entry => entry.name === 'prechange').length, 0,
    'and nothing was committed');
}
{
  // A `dragstart` VETO YIELDS NO DRAGGER.
  const { chart, props } = resizeChart();
  chart.legacyEvents = makeLegacy({ dragstart: true });
  assert.strictEqual(resizeDragger(chart, HANDLE_EDGES.se, props), null);
}
{
  // THE WIDGETS CACHE IS UPDATED ON EVERY FRAME AND ON END, so the cached geometry never lags the
  // item -- the resize mutates the item directly rather than going through `setProperties`.
  const { chart, props, model, legacy } = resizeChart();
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.dragMove(frame(props, 60, 0));
  dragger.dragMove(frame(props, 70, 0));
  assert.strictEqual(model.log.filter(entry => entry.kind === 'widgetsCache').length, 2);
  dragger.endDrag(false);
  assert.strictEqual(model.log.filter(entry => entry.kind === 'widgetsCache').length, 3);
  // DEFECT (as-found): `dragMove` never assigns `lastProps`, so the end events report the
  // DRAG-START position rather than where the gesture finished. Every other dragger here records
  // the frame. Only an external `setLastProps` can correct it (exercised in the last block).
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'resize', 'n1', 0, 0],
    'the start position, not the last frame');
}
{
  // AFTER `endDrag` A SECOND END IS A NO-OP. Note `dragMove` has NO `ended` guard in this dragger,
  // unlike its siblings -- pinned as found rather than corrected.
  const { chart, props, legacy, item } = resizeChart();
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.endDrag(false);
  const calls = legacy.calls.length;
  dragger.endDrag(false);
  assert.strictEqual(legacy.calls.length, calls, 'no duplicate end events');
  dragger.dragMove(frame(props, 200, 0));
  assert.strictEqual(item.w, 250,
    'DEFECT (as-found): a post-end frame still resizes, because dragMove is unguarded');
}
/**
 * A DELIBERATELY ASYMMETRIC RESIZE FIXTURE.
 *
 * `resizeChart` above centres a 100 x 50 node on the ORIGIN and runs at zoom 1 with no offset. That
 * makes four things unobservable at once, and mutation confirmed all four: view coordinates equal
 * world coordinates, so both `viewToWorld` conversions can be dropped or swapped for the other
 * axis's transform; `start.x` and `start.y` are both 0, so the symmetric branch's origin can be
 * read off the wrong axis; and `x1 = -x2`, `y1 = -y2`, so anchor signs cancel.
 *
 * Here the node is 120 x 40 centred at (30, -12) -- edges at x1 = -30, x2 = 90, y1 = -32, y2 = 8,
 * every one a different magnitude -- and the view is zoom 2 offset (30, -14), so
 * world = (view - offset) / 2 differs per axis. The drag start is (100, 210), also asymmetric, so
 * the reported positions cannot be transposed either.
 */
const skewResize = ({ started = true, ctrl = false, shift = false } = {}) => {
  const item = node('n1', 30, -12, { w: 120, h: 40 });
  const built = makeChart({ items: { n1: item }, view: skewView() });
  const props = makeProps({ x: 100, y: 210, id: `n1${SUB}se-resize`, started, ctrl, shift });
  return { ...built, item, props };
};

{
  // THE POINTER IS CONVERTED TO WORLD UNITS, PER AXIS, WITH THAT AXIS'S OWN TRANSFORM.
  //
  // Pointer (250, 300) is world (110, 157) under this view. An `e` handle drags the right edge to
  // world x 110 while holding the left edge at -30, so the extent is 140 and the centre lands at 40.
  // Dropping the conversion would give 280; using the y transform would give 162.
  const { chart, item, props } = skewResize();
  resizeDragger(chart, HANDLE_EDGES.e, props).dragMove(frame(props, 250, 300));
  assert.deepStrictEqual([item.w, item.x], [140, 40], 'world x 110, from a held left edge at -30');
  assert.strictEqual(item.x - item.w / 2, -30, 'the left edge held');
  assert.deepStrictEqual([item.h, item.y], [40, -12], 'and the other axis is untouched');
}
{
  // THE SAME ON THE Y AXIS, WHICH HAS A DIFFERENT OFFSET. World y is 157; an `s` handle drags the
  // bottom edge there while holding the top at -32, so the extent is 189 and the centre lands at
  // 62.5. Dropping the conversion gives 332; using the x transform gives 167.
  const { chart, item, props } = skewResize();
  resizeDragger(chart, HANDLE_EDGES.s, props).dragMove(frame(props, 250, 300));
  assert.deepStrictEqual([item.h, item.y], [189, 62.5], 'world y 157, from a held top edge at -32');
  assert.strictEqual(item.y - item.h / 2, -32, 'the top edge held');
  assert.strictEqual(item.w, 120, 'and the width is untouched by a side handle');
}
{
  // THE SYMMETRIC EXTENT IS MEASURED FROM THE NODE'S OWN CENTRE ON EACH AXIS -- `start.x` for x and
  // `start.y` for y. Those are 30 and -12 here, so reading one axis's distance from the other
  // axis's centre is visible; on an origin-centred fixture both are 0 and it is not.
  const sideways = skewResize({ ctrl: true });
  resizeDragger(sideways.chart, HANDLE_EDGES.e, sideways.props)
    .dragMove(frame(sideways.props, 250, 300, { modifierKeys: { consistentCtrl: true } }));
  assert.strictEqual(sideways.item.w, 160, 'twice |110 - 30|, not twice |110 - (-12)|');
  assert.strictEqual(sideways.item.x, 30, 'and the centre held');

  const downwards = skewResize({ ctrl: true });
  resizeDragger(downwards.chart, HANDLE_EDGES.s, downwards.props)
    .dragMove(frame(downwards.props, 250, 300, { modifierKeys: { consistentCtrl: true } }));
  assert.strictEqual(downwards.item.h, 338, 'twice |157 - (-12)|, not twice |157 - 30|');
  assert.strictEqual(downwards.item.y, -12, 'and the centre held');
}
{
  // THE START POSITION IS REPORTED x THEN y ON ALL THREE LEGACY TRIGGERS.
  //
  // Every other resize block starts at (0, 0), where a transposition is invisible. And because
  // `dragMove` never assigns `lastProps` (the as-found defect pinned below), the START position is
  // also what the end triggers report -- so one asymmetric start point covers all three.
  const { chart, props, legacy } = skewResize();
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  assert.deepStrictEqual(legacy.calls[0], ['dragstart', 'resize', 'n1', 100, 210, null],
    'startX then startY');
  dragger.dragMove(frame(props, 250, 300));
  dragger.endDrag(false);
  assert.deepStrictEqual(legacy.names(), ['dragstart', 'dragend', 'prechange', 'dragcomplete'],
    'the whole legacy sequence, including the `prechange` trigger no other block reads');
  assert.deepStrictEqual(legacy.calls[1], ['dragend', 'resize', 'n1', 100, 210], 'dragend: x then y');
  assert.deepStrictEqual(legacy.calls.at(-1), ['dragcomplete', 'resize', 'n1', 100, 210],
    'dragcomplete agrees');
}
{
  // THE LEGACY `dragend` IS ASKED *AFTER* THE START BOX HAS BEEN PUT BACK, so a handler inspecting
  // the item sees the pre-drag geometry and a refusal leaves nothing behind. Read from inside the
  // handler, which is the only place the intermediate state exists.
  const { chart, item, props } = skewResize();
  const seen = [];
  chart.legacyEvents = makeLegacy({
    dragend: () => { seen.push([item.w, item.h, item.x, item.y]); },
  });
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  dragger.dragMove(frame(props, 250, 300));
  assert.notStrictEqual(item.w, 120, 'the drag really changed the box first');
  dragger.endDrag(false);
  assert.deepStrictEqual(seen, [[120, 40, 30, -12]],
    'the handler saw the START box -- the restore happens before the trigger');
  assert.deepStrictEqual([item.w, item.h], [140, 189], 'and the dragged size was put back after');
}
{
  // THE SYMMETRY FLAG IS RE-READ EVERY FRAME, not captured at construction. The existing
  // re-read block only releases SHIFT, so a stale `symmetric` was invisible; here ctrl is pressed
  // after construction and released again, and each frame's geometry is different under the two
  // interpretations.
  const { chart, item, props } = skewResize();
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);

  dragger.dragMove(frame(props, 250, 300, { modifierKeys: { consistentCtrl: true } }));
  assert.deepStrictEqual([item.w, item.x], [160, 30], 'ctrl pressed mid-drag: symmetric');

  dragger.dragMove(frame(props, 250, 300, { modifierKeys: { consistentCtrl: false } }));
  assert.deepStrictEqual([item.w, item.x], [140, 40], 'and released again: anchored');
}
{
  // EVERY EDGE OF THE HANDLE MARKS THE ITEM DIRTY, once per edge per frame. Nothing else read the
  // per-frame dirty pass -- the only `setDirty` assertion in this file is on the refusal path -- so
  // dropping it entirely was invisible.
  const { chart, props, model } = skewResize();
  const dragger = resizeDragger(chart, HANDLE_EDGES.se, props);
  const dirtied = () => model.log.filter(entry => entry.kind === 'setDirty').map(entry => entry.id);
  dragger.dragMove(frame(props, 250, 300));
  assert.deepStrictEqual(dirtied(), ['n1', 'n1'], 'a corner handle moves two edges, so two');
  dragger.dragMove(frame(props, 260, 310));
  assert.deepStrictEqual(dirtied(), ['n1', 'n1', 'n1', 'n1'], 'and again next frame');

  assert.strictEqual(dragger.scrollable, true, 'and a resize auto-scrolls at the viewport edge');

  // The refusal path adds exactly one more, which the veto block above asserted only as "some" --
  // a count that cannot tell the refusal's dirty mark from the per-frame ones.
  const refused = skewResize();
  refused.chart.legacyEvents = makeLegacy({ dragend: true });
  const refusedDragger = resizeDragger(refused.chart, HANDLE_EDGES.e, refused.props);
  refusedDragger.dragMove(frame(refused.props, 250, 300));
  const mark = refused.model.log.length;
  refusedDragger.endDrag(false);
  assert.deepStrictEqual(
    refused.model.log.slice(mark).filter(e => e.kind === 'setDirty').map(e => e.id),
    ['n1'], 'exactly one on the refused path');
}
{
  // A NEGATIVE *HEIGHT* IS CLAMPED TOO, not just a negative width. The existing negative-extent
  // block drags an `e` handle, which only ever produces a negative `w`, so the `item.h` clamp was
  // unexercised. An `s` handle dragged above the top edge produces the mirror case.
  const { chart, item, props } = resizeChart();
  resizeDragger(chart, HANDLE_EDGES.s, props).dragMove(frame(props, 0, -100));
  assert.strictEqual(item.h, 75, 'absolute, not -75');
  assert.strictEqual(item.w, 100, 'and the width was left alone');
}
{
  // THE ASPECT RE-ANCHOR ON A *VERTICAL* SIDE HANDLE. The existing single-edge aspect block uses
  // `e`, whose edge is on the x axis, so the `else item.y = ...` half of the re-anchor was never
  // reached and its sign could be flipped freely.
  //
  // `s` + shift: the bottom edge goes to 75, holding the top at -25, so the height is 100 and the
  // ratio drives the width to 200. The centre must sit 50 below the held top edge.
  const { chart, item, props } = resizeChart({ shift: true });
  resizeDragger(chart, HANDLE_EDGES.s, props)
    .dragMove(frame(props, 0, 75, { modifierKeys: { shift: true } }));
  assert.deepStrictEqual([item.h, item.w], [100, 200], 'the ratio drove the width');
  assert.strictEqual(item.y, 25, 're-anchored below the held top edge, not above it');
  assert.strictEqual(item.y - item.h / 2, -25, 'so the top edge held');
}
{
  // THE ASPECT RE-ANCHOR RUNS ON A *NEGATIVE* EXTENT, BEFORE THE ABSOLUTE-VALUE CLAMP, so the sign
  // of the extent reaches the anchor arithmetic through `item.w / 2`.
  //
  // `w` + shift, dragged left past nothing in particular: the extent is +200 and the centre is
  // re-anchored to 100 left of the held right edge at 50. An extent computed with the operands the
  // other way round is -200, which the clamp later hides in `w` but not in `x` -- the anchor would
  // already have used a negative half-width and put the centre at +150.
  const { chart, item, props } = resizeChart({ shift: true });
  resizeDragger(chart, HANDLE_EDGES.w, props)
    .dragMove(frame(props, -150, 0, { modifierKeys: { shift: true } }));
  assert.deepStrictEqual([item.w, item.h], [200, 100], 'extent 200, ratio-driven height 100');
  assert.strictEqual(item.x, -50, 'the centre is 100 left of the held right edge');
  assert.strictEqual(item.x + item.w / 2, 50, 'which is where the right edge stayed');
}
{
  // THE SECOND-EDGE RE-ANCHOR'S x BRANCH.
  //
  // `HANDLE_EDGES` always lists the x edge first, so `edges[1]` is always a y edge and the
  // `if (edges[1][0] === 'x')` branch is unreachable through any real handle. `resizeDragger` takes
  // the edge list as a parameter, though, so the branch is reachable -- and mutation showed both the
  // axis test and the offset sign in it were free to change. Driven directly with the y edge first.
  //
  // ['y2', 'x2'] + shift on the 100 x 50 origin fixture, pointer (200, 10):
  //   y2 -> bottom edge to 10, top held at -25: h = 35, y = -7.5, ratio drives w = 70
  //   x2 -> right edge to 200, left held at -50: w = 250, ratio drives h = 125
  // Then the re-anchor: `second` is x2 (position -50, direction +1), so x = -50 + 125 = 75;
  // `first` is y2 (position -25, direction +1), so y = -25 + 62.5 = 37.5.
  const { chart, item, props } = resizeChart({ shift: true });
  resizeDragger(chart, ['y2', 'x2'], props)
    .dragMove(frame(props, 200, 10, { modifierKeys: { shift: true } }));
  assert.deepStrictEqual([item.w, item.h], [250, 125], 'the last edge handled drives the ratio');
  assert.strictEqual(item.x, 75,
    'the second edge is on x here, so the x branch re-anchored it to the held left edge');
  assert.strictEqual(item.x - item.w / 2, -50, 'left edge held');
  assert.strictEqual(item.y, 37.5, 'and the first edge, on y, re-anchored below the held top edge');
}
{
  // THE ITEM IS RE-READ FROM THE MODEL AT `endDrag`, so a model that replaced the item mid-drag is
  // committed to rather than to a stale object. Observable only when the two differ, so the fixture
  // swaps in a replacement with a different id and the widgets-cache log names which one was used.
  const { chart, item, props, model } = skewResize();
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.dragMove(frame(props, 250, 300));
  const replacement = { ...item, id: 'replacement' };
  model.items.n1 = replacement;

  dragger.endDrag(false);
  const cacheIds = model.log.filter(entry => entry.kind === 'widgetsCache').map(entry => entry.id);
  assert.deepStrictEqual(cacheIds, ['n1', 'replacement'],
    'the frame cached the original; the end cached the re-read replacement');
  assert.deepStrictEqual([replacement.w, replacement.x], [140, 40],
    'and the commit landed on the replacement');
}
{
  // `setLastProps` FEEDS THE END REPORT, as in every other dragger.
  const { chart, props, legacy } = resizeChart();
  const dragger = resizeDragger(chart, HANDLE_EDGES.e, props);
  dragger.setLastProps(frame(props, 11, 12));
  assert.strictEqual(dragger.getLastProps().x, 11);
  dragger.endDrag(false);
  assert.deepStrictEqual(legacy.calls[1], ['dragend', 'resize', 'n1', 11, 12]);
}

console.log('suite-draggers: all assertions passed');
