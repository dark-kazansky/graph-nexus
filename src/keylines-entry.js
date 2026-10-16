/**
 * KeyLines-compatible browser entry point, built on the refactored `src/` core.
 *
 * ## Why this module exists
 *
 * The Centrality demo (`Examples/Centrality`) was written against the original
 * KeyLines UMD build, which exposes a global `KeyLines` object with a
 * promise-based `create(...)` and a rich per-chart API. The refactored `src/`
 * tree is a clean-room port of that library, but the original **chart controller**
 * (`lv`, artifact lines 14930-15559 — the render loop, layout dispatch,
 * hit-testing and canvas/WebGL drawing) did not survive the recovery. Only three
 * small subsystems of it were recoverable (see GAPS.md), so `chartApi.js`'s
 * `createChartController` cannot be assembled into a running chart today.
 *
 * ## What is real vs. new
 *
 * This entry point is therefore split honestly along the recovery line:
 *
 *   REAL, ported `src/` code (does the substantive work the demo showcases):
 *     - `chart.graph()` — every centrality measure (degrees, closeness,
 *       betweenness, pageRank, eigenCentrality) and `neighbours()` — is powered
 *       by `createStandaloneAnalysis` from `src/graph-analysis/`, which is a
 *       faithful port. This is the actual subject of the Centrality demo.
 *     - `withCallbacks` from `src/chart/callbackAdapter.js` adapts the public API.
 *     - colour handling from `src/core/color.js`, misc utilities from coreUtils.
 *
 *   NEW scaffolding (stands in for the unrecovered render engine):
 *     - a compact 2D-canvas renderer, a small force-directed layout, selection,
 *       property animation and zoom. These are marked `SCAFFOLD:` throughout.
 *       They are NOT a reconstruction of the artifact — they exist only so the
 *       demo has something to draw on while the controller region stays unported.
 *
 * The public surface (`KeyLines.create`, and the per-chart methods the demo uses:
 * `load`, `zoom`, `layout`, `on`, `selection`, `each`, `getItem`, `graph`,
 * `setProperties`, `animateProperties`, `options`) matches what the demo calls.
 */

import { createStandaloneAnalysis } from './graph-analysis/standaloneAnalysis.js';
import { withCallbacks } from './chart/callbackAdapter.js';
import { applyDefaults, forEachValue, toArray } from './chart/coreUtils.js';

/* ============================================================================
 * REAL: graph analysis facade  (chart.graph())
 * ==========================================================================*/

/**
 * Builds the object returned by `chart.graph()`, backed by the ported
 * standalone analysis engine. The engine works on plain item data, so it is
 * loaded from the same items the chart holds.
 *
 * The demo calls, on this object:
 *   neighbours(id | ids, opts)      -> { nodes: [...], links: [...] }
 *   degrees(opts)                   -> { id: score }   (sync)
 *   pageRank(opts)                  -> { id: score }   (sync)
 *   eigenCentrality(opts)           -> { id: score }   (sync)
 *   closeness(opts)                 -> Promise<{ id: score }>
 *   betweenness(opts)               -> Promise<{ id: score }>
 */
function createGraphFacade(getItems) {
  const analysis = createStandaloneAnalysis();

  function reload() {
    // `createStandaloneAnalysis().load` expects `{ items: [...] }`.
    analysis.load({ items: getItems() });
  }

  // Load once now, and re-load on demand so a graph() call always sees the
  // chart's current items.
  reload();

  return {
    reload,
    neighbours: (ids, opts) => analysis.neighbours(ids, opts),
    degrees: opts => analysis.degrees(opts),
    pageRank: opts => analysis.pageRank(opts),
    eigenCentrality: opts => analysis.eigenCentrality(opts),
    closeness: opts => analysis.closeness(opts),
    betweenness: opts => analysis.betweenness(opts),
    distances: (source, opts) => analysis.distances(source, opts),
    components: opts => analysis.components(opts),
    clusters: opts => analysis.clusters(opts),
    shortestPaths: (from, to, opts) => analysis.shortestPaths(from, to, opts),
  };
}

/* ============================================================================
 * SCAFFOLD: 2D canvas chart
 *
 * Everything below is new code standing in for the unrecovered controller.
 * ==========================================================================*/

const DEFAULT_NODE_RADIUS = 25;

/**
 * SCAFFOLD: resolve a node's display label to a plain string.
 *
 * The dataset stores `t` as a string, but KeyLines also allows a label object
 * (`{ t: 'name' }` / `{ text: 'name' }`). Stringifying a bare object yields
 * `[object Object]`, so resolve the string form explicitly and never coerce an
 * object with `String()`.
 */
function labelText(node) {
  if (!node) return '';
  const t = node.t;
  if (t == null) return '';
  if (typeof t === 'string') return t;
  if (typeof t === 'object') {
    if (typeof t.t === 'string') return t.t;
    if (typeof t.text === 'string') return t.text;
    return '';
  }
  return String(t);
}

/** SCAFFOLD: split a flat item list into id-keyed node and link maps. */
function indexItems(items) {
  const nodes = {};
  const links = {};
  toArray(items || []).forEach(item => {
    if (!item || typeof item !== 'object') return;
    if (item.type === 'link') links[item.id] = { ...item };
    else nodes[item.id] = { ...item };
  });
  return { nodes, links };
}

/**
 * SCAFFOLD: a small force-directed layout (Fruchterman-Reingold style).
 *
 * This is deliberately simple — enough to spread the demo graph out
 * legibly. It is not the ported organic layout (that needs the unrecovered
 * property-bag/phased-runner wiring); see the module header.
 */
function runForceLayout(nodes, links, { iterations = 400 } = {}) {
  const ids = Object.keys(nodes);
  const n = ids.length;
  if (n === 0) return;

  // The ideal edge length `k` is derived from the node size, not an arbitrary
  // constant, so the result scales with how big nodes draw. Nodes range up to
  // `e * DEFAULT_NODE_RADIUS`; spacing a few diameters apart keeps labels legible
  // and leaves room to click. `k` grows gently with node count so a large graph
  // spreads out rather than collapsing to the centre.
  const maxRadius = ids.reduce((m, id) => Math.max(m, (nodes[id].e || 1) * DEFAULT_NODE_RADIUS), DEFAULT_NODE_RADIUS);
  const k = Math.max(maxRadius * 6, DEFAULT_NODE_RADIUS * 8);
  const k2 = k * k;

  // Seed on a jittered grid filling a square sized for `n` cells at spacing `k`.
  // A grid (vs. a thin circle) gives the simulation an evenly spread, non-radial
  // starting state, so clusters do not have to tunnel through a central blob and
  // weakly-connected nodes do not get flung to the edges.
  const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
  const span = cols * k;
  ids.forEach((id, i) => {
    const node = nodes[id];
    if (typeof node.x !== 'number' || typeof node.y !== 'number' || (node.x === 0 && node.y === 0)) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      node.x = col * k - span / 2 + (Math.random() - 0.5) * k * 0.5;
      node.y = row * k - span / 2 + (Math.random() - 0.5) * k * 0.5;
    }
  });

  const edges = Object.values(links)
    .filter(l => nodes[l.id1] && nodes[l.id2])
    .map(l => [l.id1, l.id2]);

  // Start warm (allow movement up to ~a tenth of the span) and cool linearly so
  // the graph settles instead of oscillating.
  let temperature = span * 0.1;
  const minTemp = k * 0.01;
  const cooling = (temperature - minTemp) / (iterations + 1);

  // Cap repulsion distance so far-flung pairs stop dragging the whole graph
  // apart — this is what previously let a few nodes escape to huge coordinates.
  const maxRepelDistSq = (span * 1.5) * (span * 1.5);

  for (let step = 0; step < iterations; step++) {
    const disp = {};
    ids.forEach(id => { disp[id] = { x: 0, y: 0 }; });

    // Repulsion between every pair.
    for (let a = 0; a < n; a++) {
      const va = nodes[ids[a]];
      for (let b = a + 1; b < n; b++) {
        const vb = nodes[ids[b]];
        let dx = va.x - vb.x;
        let dy = va.y - vb.y;
        let distSq = dx * dx + dy * dy;
        if (distSq < 0.01) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; distSq = 0.01; }
        if (distSq > maxRepelDistSq) continue;
        const dist = Math.sqrt(distSq);
        const force = k2 / dist;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        disp[ids[a]].x += fx; disp[ids[a]].y += fy;
        disp[ids[b]].x -= fx; disp[ids[b]].y -= fy;
      }
    }

    // Attraction along edges. The force is capped so a densely connected core
    // (many edges pulling the same few nodes together) cannot overwhelm pairwise
    // repulsion and implode into an unreadable blob — the main layout failure
    // here. Nodes stop being pulled closer once they are within one ideal edge
    // length of each other.
    const maxAttract = k * 2;
    edges.forEach(([id1, id2]) => {
      const v1 = nodes[id1];
      const v2 = nodes[id2];
      const dx = v1.x - v2.x;
      const dy = v1.y - v2.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
      if (dist <= k) return;
      const force = Math.min((dist * dist) / k, maxAttract);
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      disp[id1].x -= fx; disp[id1].y -= fy;
      disp[id2].x += fx; disp[id2].y += fy;
    });

    // Apply displacement, capped by the current temperature, then clamp to a
    // bounded frame. The clamp stops disconnected / leaf nodes — which have
    // nothing pulling them back — from drifting to extreme coordinates and
    // collapsing the `fit` zoom to a dot.
    const bound = span * 1.1;
    ids.forEach(id => {
      const node = nodes[id];
      const d = disp[id];
      const len = Math.sqrt(d.x * d.x + d.y * d.y) || 0.01;
      node.x += (d.x / len) * Math.min(len, temperature);
      node.y += (d.y / len) * Math.min(len, temperature);
      node.x = Math.max(-bound, Math.min(bound, node.x));
      node.y = Math.max(-bound, Math.min(bound, node.y));
    });

    temperature = Math.max(temperature - cooling, minTemp);
  }

  // Recentre the final layout on the origin so `fit` frames it symmetrically.
  let cx = 0; let cy = 0;
  ids.forEach(id => { cx += nodes[id].x; cy += nodes[id].y; });
  cx /= n; cy /= n;
  ids.forEach(id => { nodes[id].x -= cx; nodes[id].y -= cy; });
}

/**
 * SCAFFOLD: the per-chart object. Implements only what the demo drives.
 *
 * @param {HTMLElement} container the element to draw into
 * @param {object} options initial chart options
 */
function createScaffoldChart(container, options) {
  const canvas = document.createElement('canvas');
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  container.appendChild(canvas);
  const ctx = canvas.getContext('2d');

  let chartOptions = applyDefaults(options, {});
  let nodes = {};
  let links = {};
  let selection = [];
  const listeners = { 'selection-change': [], click: [], 'hover-change': [] };

  // View transform (world -> screen): screen = (world + pan) * zoom + centre.
  const view = { zoom: 1, panX: 0, panY: 0 };

  const graphFacade = createGraphFacade(() => allItems());

  function allItems() {
    return [...Object.values(nodes), ...Object.values(links)];
  }

  function sizeCanvas() {
    const rect = container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  function worldBounds() {
    const ids = Object.keys(nodes);
    if (ids.length === 0) return { minX: -100, minY: -100, maxX: 100, maxY: 100 };
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    ids.forEach(id => {
      const node = nodes[id];
      const r = (node.e || 1) * DEFAULT_NODE_RADIUS;
      minX = Math.min(minX, node.x - r);
      minY = Math.min(minY, node.y - r);
      maxX = Math.max(maxX, node.x + r);
      maxY = Math.max(maxY, node.y + r);
    });
    return { minX, minY, maxX, maxY };
  }

  function worldToScreen(x, y, size) {
    return {
      x: (x + view.panX) * view.zoom + size.w / 2,
      y: (y + view.panY) * view.zoom + size.h / 2,
    };
  }

  function render() {
    const size = sizeCanvas();
    ctx.clearRect(0, 0, size.w, size.h);

    const bg = (chartOptions.backColour || chartOptions.backgroundColour || '#2d383f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size.w, size.h);

    // Links first.
    Object.values(links).forEach(link => {
      const a = nodes[link.id1];
      const b = nodes[link.id2];
      if (!a || !b || a.hi || b.hi || link.hi) return;
      const pa = worldToScreen(a.x, a.y, size);
      const pb = worldToScreen(b.x, b.y, size);
      ctx.strokeStyle = link.c || '#bcced8';
      ctx.lineWidth = Math.max(0.5, (link.w || 1) * view.zoom);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    });

    // Nodes.
    Object.values(nodes).forEach(node => {
      if (node.hi) return;
      const p = worldToScreen(node.x, node.y, size);
      const r = (node.e || 1) * DEFAULT_NODE_RADIUS * view.zoom;

      // Halo (used for selection/hover highlight via ha0).
      if (node.ha0 && node.ha0.c) {
        const halo = node.ha0;
        ctx.beginPath();
        ctx.arc(p.x, p.y, ((halo.r || r) + (halo.w || 4)) * view.zoom, 0, Math.PI * 2);
        ctx.strokeStyle = halo.c;
        ctx.lineWidth = (halo.w || 4) * view.zoom;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = node.c || '#ffa726';
      ctx.fill();
      if (node.b) {
        ctx.strokeStyle = node.b;
        ctx.lineWidth = Math.max(1, (node.bw || 2) * view.zoom);
        ctx.stroke();
      }

      const label = labelText(node);
      if (label) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `${Math.max(8, 11 * view.zoom)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(label, p.x, p.y + r + 2);
      }
    });
  }

  function fit(animate) {
    const size = sizeCanvas();
    const b = worldBounds();
    const w = b.maxX - b.minX || 1;
    const h = b.maxY - b.minY || 1;
    const pad = 0.9;
    view.zoom = Math.min((size.w / w) * pad, (size.h / h) * pad, 4);
    view.panX = -(b.minX + b.maxX) / 2;
    view.panY = -(b.minY + b.maxY) / 2;
    render();
    return Promise.resolve();
  }

  function emit(name, payload) {
    (listeners[name] || []).forEach(fn => fn(payload));
  }

  // --- pointer interaction: click to select nearest node ---
  canvas.addEventListener('click', evt => {
    const size = { w: canvas.clientWidth, h: canvas.clientHeight };
    const rect = canvas.getBoundingClientRect();
    const sx = evt.clientX - rect.left;
    const sy = evt.clientY - rect.top;
    let hit = null;
    let best = Infinity;
    Object.values(nodes).forEach(node => {
      if (node.hi) return;
      const p = worldToScreen(node.x, node.y, size);
      const r = (node.e || 1) * DEFAULT_NODE_RADIUS * view.zoom;
      const d = Math.hypot(p.x - sx, p.y - sy);
      if (d <= r && d < best) { best = d; hit = node.id; }
    });
    selection = hit ? [hit] : [];
    emit('click', { id: hit });
    emit('selection-change', { selection });
    render();
  });

  let resizeRaf = null;
  window.addEventListener('resize', () => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(render);
  });

  /* ---- animation of item properties (SCAFFOLD) ---- */
  function animateProperties(items, opts) {
    const settings = applyDefaults(opts, { time: 500 });
    const list = toArray(items);
    const startAt = performance.now();

    // Capture start/end for numeric props we animate; colours snap immediately.
    const tweens = list.map(update => {
      const target = nodes[update.id] || links[update.id];
      if (!target) return null;
      const numeric = {};
      ['e', 'w', 'x', 'y'].forEach(key => {
        if (typeof update[key] === 'number') numeric[key] = { from: target[key] ?? (key === 'e' || key === 'w' ? 1 : 0), to: update[key] };
      });
      // Non-numeric props (colours, halos) applied straight away.
      Object.keys(update).forEach(key => {
        if (key === 'id' || key in numeric) return;
        target[key] = update[key];
      });
      return { target, numeric };
    }).filter(Boolean);

    return new Promise(resolve => {
      function frame(now) {
        const t = settings.time > 0 ? Math.min(1, (now - startAt) / settings.time) : 1;
        const ease = t * (2 - t); // easeOutQuad
        tweens.forEach(({ target, numeric }) => {
          Object.keys(numeric).forEach(key => {
            const { from, to } = numeric[key];
            target[key] = from + (to - from) * ease;
          });
        });
        render();
        if (t < 1) requestAnimationFrame(frame);
        else resolve();
      }
      requestAnimationFrame(frame);
    });
  }

  const api = {
    /* ---- data ---- */
    load(payload) {
      const indexed = indexItems(payload && payload.items);
      nodes = indexed.nodes;
      links = indexed.links;
      selection = [];
      graphFacade.reload();
      return Promise.resolve();
    },

    merge(items) {
      const indexed = indexItems(items);
      Object.assign(nodes, indexed.nodes);
      Object.assign(links, indexed.links);
      graphFacade.reload();
      render();
      return Promise.resolve();
    },

    /* ---- analysis ---- */
    graph() {
      return graphFacade;
    },

    /* ---- iteration / lookup ---- */
    each(query, visit) {
      const type = query && query.type;
      const pool = type === 'link' ? links : type === 'node' ? nodes : { ...nodes, ...links };
      forEachValue(pool, item => visit(item));
    },

    getItem(id) {
      return nodes[id] || links[id];
    },

    /* ---- selection ---- */
    selection(ids) {
      if (ids === undefined) return selection.slice();
      selection = toArray(ids);
      emit('selection-change', { selection });
      render();
      return undefined;
    },

    /* ---- styling ---- */
    setProperties(props) {
      toArray(props).forEach(update => {
        if (!update || update.id === undefined) return;
        const target = nodes[update.id] || links[update.id];
        if (!target) return;
        Object.keys(update).forEach(key => {
          if (key === 'id') return;
          if (update[key] === null) delete target[key];
          else target[key] = update[key];
        });
      });
      render();
      return Promise.resolve();
    },

    animateProperties,

    /* ---- layout ---- */
    layout(name, opts) {
      const settings = applyDefaults(opts, {});
      runForceLayout(nodes, links, {
        iterations: settings.time ? Math.min(400, Math.max(250, settings.time / 2)) : 300,
      });
      render();
      // Fit unless the caller opted out.
      return fit(settings.animate !== false);
    },

    /* ---- viewport ---- */
    zoom(action, opts) {
      const settings = applyDefaults(opts, {});
      if (action === 'fit') return fit(settings.animate);
      if (action === 'in') view.zoom = Math.min(view.zoom * 1.3, 8);
      else if (action === 'out') view.zoom = Math.max(view.zoom / 1.3, 0.05);
      else if (typeof action === 'number') view.zoom = action;
      render();
      return Promise.resolve();
    },

    pan() { return Promise.resolve(); },

    /* ---- options ---- */
    options(next) {
      if (next === undefined) return chartOptions;
      chartOptions = { ...chartOptions, ...next };
      render();
      return chartOptions;
    },

    /* ---- events ---- */
    on(name, handler) {
      if (!listeners[name]) listeners[name] = [];
      listeners[name].push(handler);
      return undefined;
    },

    off(name, handler) {
      if (!listeners[name]) return;
      listeners[name] = handler ? listeners[name].filter(h => h !== handler) : [];
    },

    /* ---- misc no-ops the demo may touch ---- */
    ping() { return Promise.resolve(); },
    foreground() { return Promise.resolve(); },
    filter() { return Promise.resolve(); },
    hide() { return Promise.resolve(); },
    show() { return Promise.resolve(); },
    viewOptions(next) { return next === undefined ? {} : undefined; },
    toString() { return '[GraphNexus chart]'; },
  };

  // First paint.
  render();

  // SCAFFOLD: optional debug accessor for automated verification only. A no-op
  // unless the page URL carries `?debug`, so production behaviour is unchanged.
  // It lets a Playwright probe read real node labels, world positions and the
  // resolved view transform without the renderer's private API.
  if (typeof window !== 'undefined' && /[?&]debug\b/.test(window.location.search)) {
    const registry = (window.__gnCharts = window.__gnCharts || []);
    registry.push({
      container,
      labelOf: id => labelText(nodes[id]),
      nodeState: () => Object.values(nodes).map(node => ({
        id: node.id,
        label: labelText(node),
        rawT: node.t,
        x: node.x,
        y: node.y,
        e: node.e || 1,
        selected: selection.includes(node.id),
        halo: !!(node.ha0 && node.ha0.c),
      })),
      view: () => ({ ...view }),
      selection: () => selection.slice(),
    });
  }

  return api;
}

/* ============================================================================
 * Public KeyLines-compatible surface
 * ==========================================================================*/

/** Resolves the `container` field of a create definition to a DOM element. */
function resolveContainer(definition) {
  const target = definition.container ?? definition.element ?? definition.id;
  if (typeof target === 'string') {
    const el = document.getElementById(target);
    if (!el) throw new Error(`Container not found: ${target}`);
    return el;
  }
  if (target && target.nodeType === 1) return target;
  throw new Error('create: a container id or element is required');
}

/** Promise-based create, matching KeyLines.create(definition | definition[]). */
function create(definitions) {
  return new Promise((resolve, reject) => {
    try {
      const wasArray = Array.isArray(definitions);
      const list = toArray(definitions);
      if (list.length < 1) throw new Error('No definition passed to create');
      const charts = list.map(def => {
        const container = resolveContainer(def);
        return createScaffoldChart(container, def.options || {});
      });
      resolve(wasArray ? charts : charts[0]);
    } catch (error) {
      reject(error);
    }
  });
}

/** The object exposed as the UMD global. `withCallbacks` adapts create's result. */
const KeyLines = withCallbacks({ create }, []);

export default KeyLines;
export { KeyLines, create };
