var GraphNexus = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/graph-nexus-umd.js
  var graph_nexus_umd_exports = {};
  __export(graph_nexus_umd_exports, {
    default: () => graph_nexus_umd_default
  });

  // src/engine/graphEngine.js
  var asList = (v) => Array.isArray(v) ? v : v == null ? [] : [v];
  function createHeap() {
    const a = [];
    const up = (i) => {
      while (i > 0) {
        const p = i - 1 >> 1;
        if (a[p][0] <= a[i][0]) break;
        [a[p], a[i]] = [a[i], a[p]];
        i = p;
      }
    };
    const down = (i) => {
      for (; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) return;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    };
    return {
      get size() {
        return a.length;
      },
      push(p, v) {
        a.push([p, v]);
        up(a.length - 1);
      },
      pop() {
        const top = a[0];
        const last = a.pop();
        if (a.length) {
          a[0] = last;
          down(0);
        }
        return top;
      }
    };
  }
  function progressReporter(opts, total) {
    const fn = opts && typeof opts.onProgress === "function" ? opts.onProgress : null;
    if (!fn) return () => {
    };
    const every = Math.max(1, Math.floor(total / 20));
    let done = 0;
    return () => {
      done++;
      if (done % every === 0 || done === total) fn(done / total);
    };
  }
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = s + 1831565813 >>> 0;
      let t = Math.imul(s ^ s >>> 15, s | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function createGraphEngine(engineOptions = {}) {
    const selfLinks = !!engineOptions.selfLinks;
    let nodes = /* @__PURE__ */ new Map();
    let links = /* @__PURE__ */ new Map();
    function liveNodes(all) {
      return [...nodes.values()].filter((n) => all || !n.hi).map((n) => n.id);
    }
    function liveLinks(all) {
      return [...links.values()].filter((l) => {
        const a = nodes.get(l.id1);
        const b = nodes.get(l.id2);
        if (!a || !b) return false;
        return all || !l.hi && !a.hi && !b.hi;
      });
    }
    const valueOf = (link, key) => {
      if (!key) return 1;
      const v = Number(link.d && link.d[key]);
      return Number.isFinite(v) ? v : 1;
    };
    const lengthOf = (link, opts) => {
      const v = valueOf(link, opts.value);
      return opts.weights ? v > 0 ? 1 / v : Infinity : v;
    };
    function adjacency(opts = {}) {
      const direction = opts.direction || "any";
      const adj = new Map(liveNodes(opts.all).map((id) => [id, []]));
      liveLinks(opts.all).forEach((l) => {
        const fwd = !!l.a2;
        const back = !!l.a1;
        const add = (from, to) => adj.get(from).push({ to, link: l });
        if (direction === "any") {
          add(l.id1, l.id2);
          if (l.id1 !== l.id2) add(l.id2, l.id1);
        } else if (direction === "from") {
          if (fwd) add(l.id1, l.id2);
          if (back) add(l.id2, l.id1);
        } else {
          if (fwd) add(l.id2, l.id1);
          if (back) add(l.id1, l.id2);
        }
      });
      return adj;
    }
    function indexedGraph(adj, opts) {
      const ids = [...adj.keys()];
      const idx = new Map(ids.map((id, i) => [id, i]));
      const n = ids.length;
      const best = Array.from({ length: n }, () => /* @__PURE__ */ new Map());
      adj.forEach((list, id) => {
        const u = idx.get(id);
        list.forEach(({ to, link }) => {
          if (to === id) return;
          const len = lengthOf(link, opts);
          if (!Number.isFinite(len)) return;
          const v = idx.get(to);
          const cur = best[u].get(v);
          if (cur === void 0 || len < cur) best[u].set(v, len);
        });
      });
      const build = (reverse) => {
        const count = new Int32Array(n + 1);
        best.forEach((m, u) => m.forEach((_, v) => {
          count[(reverse ? v : u) + 1]++;
        }));
        for (let i = 0; i < n; i++) count[i + 1] += count[i];
        const at = count.slice(0, n);
        const to = new Int32Array(count[n]);
        const len = new Float64Array(count[n]);
        best.forEach((m, u) => m.forEach((l, v) => {
          const a = reverse ? v : u;
          const k = at[a]++;
          to[k] = reverse ? u : v;
          len[k] = l;
        }));
        return { start: count, to, len };
      };
      const fwd = build(false);
      const rev = build(true);
      let unit = true;
      for (let k = 0; k < fwd.len.length; k++) if (fwd.len[k] !== 1) {
        unit = false;
        break;
      }
      return { ids, n, fwd, rev, unit };
    }
    function sssp(g, s, buf) {
      const { n, fwd, unit } = g;
      const { dist, order } = buf;
      dist.fill(Infinity);
      dist[s] = 0;
      let count = 0;
      if (unit) {
        order[count++] = s;
        for (let head = 0; head < count; head++) {
          const u = order[head];
          const du = dist[u] + 1;
          for (let k = fwd.start[u]; k < fwd.start[u + 1]; k++) {
            const v = fwd.to[k];
            if (dist[v] === Infinity) {
              dist[v] = du;
              order[count++] = v;
            }
          }
        }
        return count;
      }
      const hd = buf.heapDist;
      const hn = buf.heapNode;
      const done = buf.done;
      done.fill(0);
      let size = 0;
      const push = (d, v) => {
        let i = size++;
        while (i > 0) {
          const p = i - 1 >> 1;
          if (hd[p] <= d) break;
          hd[i] = hd[p];
          hn[i] = hn[p];
          i = p;
        }
        hd[i] = d;
        hn[i] = v;
      };
      const pop = () => {
        const v = hn[0];
        const last = --size;
        const d = hd[last];
        const x = hn[last];
        let i = 0;
        for (; ; ) {
          let c = 2 * i + 1;
          if (c >= size) break;
          if (c + 1 < size && hd[c + 1] < hd[c]) c++;
          if (hd[c] >= d) break;
          hd[i] = hd[c];
          hn[i] = hn[c];
          i = c;
        }
        hd[i] = d;
        hn[i] = x;
        return v;
      };
      push(0, s);
      while (size > 0) {
        const u = pop();
        if (done[u]) continue;
        done[u] = 1;
        order[count++] = u;
        const du = dist[u];
        for (let k = fwd.start[u]; k < fwd.start[u + 1]; k++) {
          const v = fwd.to[k];
          const nd = du + fwd.len[k];
          if (nd < dist[v] - 1e-12) {
            dist[v] = nd;
            push(nd, v);
          }
        }
      }
      return count;
    }
    function ssspBuffers(g) {
      const m = g.fwd.to.length + g.n + 1;
      return {
        dist: new Float64Array(g.n),
        order: new Int32Array(g.n),
        done: new Uint8Array(g.n),
        heapDist: new Float64Array(m),
        heapNode: new Int32Array(m),
        sigma: new Float64Array(g.n),
        delta: new Float64Array(g.n)
      };
    }
    function dijkstra(adj, source, opts) {
      const dist = /* @__PURE__ */ new Map([[source, 0]]);
      const preds = /* @__PURE__ */ new Map([[source, []]]);
      const order = [];
      const done = /* @__PURE__ */ new Set();
      const heap = createHeap();
      heap.push(0, source);
      while (heap.size) {
        const [d, id] = heap.pop();
        if (done.has(id)) continue;
        done.add(id);
        order.push(id);
        adj.get(id).forEach(({ to, link }) => {
          if (to === id) return;
          const nd = d + lengthOf(link, opts);
          if (!Number.isFinite(nd)) return;
          const cur = dist.get(to);
          if (cur === void 0 || nd < cur - 1e-12) {
            dist.set(to, nd);
            preds.set(to, [{ from: id, link }]);
            heap.push(nd, to);
          } else if (Math.abs(nd - cur) <= 1e-12 && !preds.get(to).some((p) => p.from === id)) {
            preds.get(to).push({ from: id, link });
          }
        });
      }
      return { dist, preds, order };
    }
    function componentsOf(all) {
      const adj = adjacency({ all });
      const seen = /* @__PURE__ */ new Set();
      const out = [];
      adj.forEach((_, start) => {
        if (seen.has(start)) return;
        const comp = [];
        const stack = [start];
        seen.add(start);
        while (stack.length) {
          const id = stack.pop();
          comp.push(id);
          adj.get(id).forEach(({ to }) => {
            if (!seen.has(to)) {
              seen.add(to);
              stack.push(to);
            }
          });
        }
        out.push(comp);
      });
      return out.sort((a, b) => b.length - a.length);
    }
    const componentSize = (all) => {
      const size = /* @__PURE__ */ new Map();
      componentsOf(all).forEach((c) => c.forEach((id) => size.set(id, c.length)));
      return size;
    };
    const api = {
      load(data) {
        nodes = /* @__PURE__ */ new Map();
        links = /* @__PURE__ */ new Map();
        asList(data && data.items).forEach((item) => {
          if (!item || item.id == null) return;
          if (item.type === "link") links.set(item.id, { ...item });
          else nodes.set(item.id, { ...item });
        });
        if (!selfLinks) links.forEach((l, id) => {
          if (l.id1 === l.id2) links.delete(id);
        });
        const parents = new Set([...nodes.values()].map((n) => n.parentId).filter((p) => p != null));
        parents.forEach((p) => {
          if (nodes.has(p) && nodes.get(p)._combo) nodes.delete(p);
        });
      },
      clear() {
        nodes = /* @__PURE__ */ new Map();
        links = /* @__PURE__ */ new Map();
      },
      degrees(opts = {}) {
        const direction = opts.direction || "any";
        const out = Object.fromEntries(liveNodes(opts.all).map((id) => [id, 0]));
        liveLinks(opts.all).forEach((l) => {
          const v = valueOf(l, opts.value);
          if (direction === "any") {
            out[l.id1] += v;
            out[l.id2] += v;
            return;
          }
          if (l.a2) out[direction === "from" ? l.id1 : l.id2] += v;
          if (l.a1) out[direction === "from" ? l.id2 : l.id1] += v;
        });
        return out;
      },
      neighbours(ids, opts = {}) {
        const start = asList(ids).filter((id) => nodes.has(id));
        const adj = adjacency(opts);
        const hops = opts.hops ?? 1;
        const seen = new Set(start);
        const linkSet = /* @__PURE__ */ new Set();
        let frontier = start.filter((id) => adj.has(id));
        for (let h = 0; h < hops && frontier.length; h++) {
          const next = [];
          frontier.forEach((id) => adj.get(id).forEach(({ to, link }) => {
            linkSet.add(link.id);
            if (!seen.has(to)) {
              seen.add(to);
              next.push(to);
            }
          }));
          frontier = next;
        }
        return { nodes: [...seen].filter((id) => !start.includes(id)), links: [...linkSet] };
      },
      distances(id, opts = {}) {
        const adj = adjacency(opts);
        if (!adj.has(id)) return {};
        return Object.fromEntries(dijkstra(adj, id, opts).dist);
      },
      shortestPaths(id1, id2, opts = {}) {
        const none = { onePath: [], one: [], items: [], distance: Infinity };
        const adj = adjacency(opts);
        if (!adj.has(id1) || !adj.has(id2)) return none;
        const { dist, preds } = dijkstra(adj, id1, opts);
        if (!dist.has(id2)) return none;
        const onePath = [id2];
        for (let at = id2; at !== id1; ) {
          const p = preds.get(at)[0];
          onePath.unshift(p.from, p.link.id);
          at = p.from;
        }
        const items = /* @__PURE__ */ new Set([id2]);
        const stack = [id2];
        while (stack.length) {
          const at = stack.pop();
          (preds.get(at) || []).forEach(({ from, link }) => {
            items.add(link.id);
            if (!items.has(from)) {
              items.add(from);
              stack.push(from);
            }
          });
        }
        return {
          onePath,
          one: onePath.filter((_, i) => i % 2 === 0),
          items: [...items],
          distance: dist.get(id2)
        };
      },
      /**
       * Closeness for graphs that may be disconnected: the reciprocals of the
       * distances to every node this one reaches are summed (as the Graph
       * centrality docs describe), then multiplied by how many nodes it reaches,
       * so a node that reaches more of the graph outranks an equally close one
       * that reaches less. With `weights`, a link's length is 1 / value.
       *  'unnormalized' the plain sum of reciprocals
       * Nodes that reach nothing score 0.
       */
      closeness(opts = {}) {
        const g = indexedGraph(adjacency(opts), opts);
        const buf = ssspBuffers(g);
        const out = {};
        const tick = progressReporter(opts, g.n);
        for (let s = 0; s < g.n; s++) {
          tick();
          const count = sssp(g, s, buf);
          let harmonic = 0;
          for (let k = 1; k < count; k++) {
            const d = buf.dist[buf.order[k]];
            if (d > 0) harmonic += 1 / d;
          }
          out[g.ids[s]] = opts.normalization === "unnormalized" ? harmonic : harmonic * (count - 1);
        }
        return Promise.resolve(out);
      },
      /**
       * Brandes betweenness. Undirected scores are halved (each pair counted once).
       *  'component'    divided by the pair count of the node's component
       *  'chart'        divided by the pair count of the whole graph
       *  'unnormalized' raw path counts
       */
      betweenness(opts = {}) {
        const directed = !!opts.directed;
        const g = indexedGraph(adjacency({ ...opts, direction: directed ? "from" : "any" }), opts);
        const buf = ssspBuffers(g);
        const { sigma, delta, dist, order } = buf;
        const { rev } = g;
        const raw = new Float64Array(g.n);
        const tick = progressReporter(opts, g.n);
        const isPred = (u, v, k) => dist[u] !== Infinity && Math.abs(dist[u] + rev.len[k] - dist[v]) <= 1e-12;
        for (let s = 0; s < g.n; s++) {
          tick();
          const count = sssp(g, s, buf);
          sigma[s] = 1;
          for (let i = 1; i < count; i++) {
            const v = order[i];
            let total = 0;
            for (let k = rev.start[v]; k < rev.start[v + 1]; k++) {
              const u = rev.to[k];
              if (isPred(u, v, k)) total += sigma[u];
            }
            sigma[v] = total;
          }
          for (let i = 0; i < count; i++) delta[order[i]] = 0;
          for (let i = count - 1; i >= 1; i--) {
            const w = order[i];
            const coeff = (1 + delta[w]) / sigma[w];
            for (let k = rev.start[w]; k < rev.start[w + 1]; k++) {
              const u = rev.to[k];
              if (isPred(u, w, k)) delta[u] += sigma[u] * coeff;
            }
            raw[w] += delta[w];
          }
        }
        const cb = new Map(g.ids.map((id, i) => [id, raw[i]]));
        const N = g.n;
        const norm = opts.normalization || "component";
        const sizes = componentSize(opts.all);
        const pairs = (n) => directed ? (n - 1) * (n - 2) : (n - 1) * (n - 2) / 2;
        const out = {};
        cb.forEach((v, id) => {
          const raw2 = directed ? v : v / 2;
          if (norm === "unnormalized") {
            out[id] = raw2;
            return;
          }
          const p = pairs(norm === "chart" ? N : sizes.get(id));
          out[id] = p > 0 ? raw2 / p : 0;
        });
        return Promise.resolve(out);
      },
      /**
       * Eigenvector centrality on the undirected graph (every link counts, so
       * parallel links add weight; direction is ignored). Scores are scaled per
       * connected component to sum to the component's size: the average node
       * scores 1, and an isolated node scores exactly 1.
       */
      eigenCentrality(opts = {}) {
        const ids = liveNodes(opts.all);
        const idx = new Map(ids.map((id, i) => [id, i]));
        const edges = liveLinks(opts.all).filter((l) => l.id1 !== l.id2).map((l) => [idx.get(l.id1), idx.get(l.id2), valueOf(l, opts.value)]);
        const comps = componentsOf(opts.all).map((c) => c.map((id) => idx.get(id)));
        const normalise = (v) => {
          comps.forEach((c) => {
            const sum = c.reduce((acc, i) => acc + v[i], 0) || 1;
            c.forEach((i) => {
              v[i] *= c.length / sum;
            });
          });
        };
        let x = new Float64Array(ids.length).fill(1);
        for (let iter = 0; iter < 5e3; iter++) {
          const y = Float64Array.from(x);
          edges.forEach(([a, b, w]) => {
            y[a] += w * x[b];
            y[b] += w * x[a];
          });
          normalise(y);
          let delta = 0;
          for (let i = 0; i < y.length; i++) delta = Math.max(delta, Math.abs(y[i] - x[i]));
          x = y;
          if (delta < 1e-13) break;
        }
        return Object.fromEntries(ids.map((id, i) => [id, x[i]]));
      },
      /** PageRank, damping 0.85; dangling rank spreads evenly. Scores sum to 1. */
      pageRank(opts = {}) {
        const directed = opts.directed !== false;
        const ids = liveNodes(opts.all);
        const n = ids.length;
        if (n === 0) return {};
        const idx = new Map(ids.map((id, i) => [id, i]));
        const out = Array.from({ length: n }, () => []);
        liveLinks(opts.all).forEach((l) => {
          if (l.id1 === l.id2) return;
          const a = idx.get(l.id1);
          const b = idx.get(l.id2);
          const w = valueOf(l, opts.value);
          const both = !directed || !l.a1 && !l.a2;
          if (both || l.a2) out[a].push([b, w]);
          if (both || l.a1) out[b].push([a, w]);
        });
        const total = out.map((list) => list.reduce((s, [, w]) => s + w, 0));
        const d = 0.85;
        let pr = new Float64Array(n).fill(1 / n);
        for (let iter = 0; iter < 1e3; iter++) {
          const next = new Float64Array(n);
          let dangling = 0;
          for (let i = 0; i < n; i++) {
            if (total[i] === 0) {
              dangling += pr[i];
              continue;
            }
            out[i].forEach(([j, w]) => {
              next[j] += d * pr[i] * w / total[i];
            });
          }
          let delta = 0;
          for (let i = 0; i < n; i++) {
            next[i] += (1 - d) / n + d * dangling / n;
            delta += Math.abs(next[i] - pr[i]);
          }
          pr = next;
          if (delta < 1e-12) break;
        }
        return Object.fromEntries(ids.map((id, i) => [id, pr[i]]));
      },
      /** k-core number per node, counting distinct neighbours (Batagelj–Zaversnik, bucket queue, O(m)). */
      kCores(opts = {}) {
        const adj = adjacency({ all: opts.all });
        const nbrs = new Map([...adj].map(([id, list]) => [id, new Set(list.map((e) => e.to).filter((t) => t !== id))]));
        const degree = new Map([...nbrs].map(([id, set]) => [id, set.size]));
        const buckets = [];
        degree.forEach((deg, id) => {
          (buckets[deg] = buckets[deg] || /* @__PURE__ */ new Set()).add(id);
        });
        const core = {};
        let d = 0;
        for (let done = 0; done < nbrs.size; done++) {
          while (!buckets[d] || buckets[d].size === 0) d++;
          const v = buckets[d].values().next().value;
          buckets[d].delete(v);
          core[v] = d;
          nbrs.get(v).forEach((u) => {
            if (u in core) return;
            const du = degree.get(u);
            if (du > d) {
              buckets[du].delete(u);
              degree.set(u, du - 1);
              (buckets[du - 1] = buckets[du - 1] || /* @__PURE__ */ new Set()).add(u);
            }
          });
        }
        const values = Object.values(core);
        return { maximumK: values.length ? Math.max(...values) : 0, values: core };
      },
      components(opts = {}) {
        const comps = componentsOf(opts.all);
        const live = liveLinks(opts.all);
        return comps.map((ids) => {
          const set = new Set(ids);
          return { nodes: ids, links: live.filter((l) => set.has(l.id1)).map((l) => l.id) };
        });
      },
      /**
       * Louvain clusters. `factor` 0-10 sets the modularity resolution
       * (factor / 5, so the default 5 is classic modularity); higher gives more,
       * smaller clusters. `consistent: false` shuffles the visiting order.
       */
      clusters(opts = {}) {
        const ids = liveNodes(opts.all);
        if (ids.length === 0) return [];
        const gamma = Math.max(0.01, (opts.factor ?? 5) / 5);
        const random = opts.consistent === false ? Math.random : rng(42);
        let n = ids.length;
        const idx = new Map(ids.map((id, i) => [id, i]));
        let w = Array.from({ length: n }, () => /* @__PURE__ */ new Map());
        liveLinks(opts.all).forEach((l) => {
          const a = idx.get(l.id1);
          const b = idx.get(l.id2);
          const v = valueOf(l, opts.value);
          w[a].set(b, (w[a].get(b) || 0) + v);
          if (a !== b) w[b].set(a, (w[b].get(a) || 0) + v);
        });
        let members = ids.map((id) => [id]);
        for (let level = 0; level < 20; level++) {
          const k = w.map((m, i) => [...m].reduce((sum, [j, v]) => sum + (j === i ? 2 * v : v), 0));
          const m2 = k.reduce((sum, v) => sum + v, 0);
          if (m2 === 0) break;
          const comm = Array.from({ length: n }, (_, i) => i);
          const tot = k.slice();
          let improved = false;
          const order = Array.from({ length: n }, (_, i) => i);
          for (let pass = 0; pass < 50; pass++) {
            for (let i = order.length - 1; i > 0; i--) {
              const j = Math.floor(random() * (i + 1));
              [order[i], order[j]] = [order[j], order[i]];
            }
            let moved = false;
            order.forEach((i) => {
              const ci = comm[i];
              const toComm = /* @__PURE__ */ new Map();
              w[i].forEach((v, j) => {
                if (j !== i) toComm.set(comm[j], (toComm.get(comm[j]) || 0) + v);
              });
              tot[ci] -= k[i];
              let best = ci;
              let bestGain = (toComm.get(ci) || 0) - gamma * tot[ci] * k[i] / m2;
              toComm.forEach((v, c) => {
                const gain = v - gamma * tot[c] * k[i] / m2;
                if (gain > bestGain + 1e-12) {
                  bestGain = gain;
                  best = c;
                }
              });
              tot[best] += k[i];
              if (best !== ci) {
                comm[i] = best;
                moved = true;
                improved = true;
              }
            });
            if (!moved) break;
          }
          if (!improved) break;
          const remap = /* @__PURE__ */ new Map();
          comm.forEach((c) => {
            if (!remap.has(c)) remap.set(c, remap.size);
          });
          const nn = remap.size;
          const nw = Array.from({ length: nn }, () => /* @__PURE__ */ new Map());
          const nm = Array.from({ length: nn }, () => []);
          for (let i = 0; i < n; i++) {
            const ci = remap.get(comm[i]);
            nm[ci].push(...members[i]);
            w[i].forEach((v, j) => {
              const cj = remap.get(comm[j]);
              const add = ci !== cj ? v : i === j ? v : v / 2;
              nw[ci].set(cj, (nw[ci].get(cj) || 0) + add);
            });
          }
          w = nw;
          members = nm;
          n = nn;
        }
        return members.sort((a, b) => b.length - a.length || (a[0] < b[0] ? -1 : 1));
      }
    };
    return api;
  }

  // src/engine/layouts.js
  var DEFAULT_NODE_RADIUS = 27;
  var DEFAULT_BORDER_WIDTH = 4;
  var radiusOf = (node) => (node.e || 1) * (DEFAULT_NODE_RADIUS + (node.b ? node.bw ?? DEFAULT_BORDER_WIDTH : 0));
  var footprintOf = (node) => {
    const r = radiusOf(node);
    const labels = [].concat(node.t || []).map((l) => typeof l === "string" ? { t: l } : l).filter((l) => l && l.t != null && typeof l.position === "string");
    if (!labels.length) return r;
    const size = (l) => l.fs > 0 ? l.fs : node.fs > 0 ? node.fs : 14;
    const wide = Math.max(...labels.map((l) => String(l.t).length * size(l) * 0.56 + 8));
    const tall = labels.reduce((sum, l) => sum + size(l) * 1.4, 0);
    return Math.max(r + tall, wide / 2);
  };
  function seededRandom(seed = 1) {
    let a = seed >>> 0;
    return () => {
      a = a + 1831565813 >>> 0;
      let t = a;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function visibleGraph(nodes, links) {
    const ids = Object.keys(nodes).filter((id) => !nodes[id].hi);
    const live = new Set(ids);
    const edges = Object.values(links).filter((l) => !l.hi && live.has(l.id1) && live.has(l.id2) && l.id1 !== l.id2).map((l) => [l.id1, l.id2, l]);
    const adj = new Map(ids.map((id) => [id, /* @__PURE__ */ new Set()]));
    edges.forEach(([a, b]) => {
      adj.get(a).add(b);
      adj.get(b).add(a);
    });
    return { ids, edges, adj };
  }
  function components(ids, adj) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    ids.forEach((start) => {
      if (seen.has(start)) return;
      const comp = [];
      const stack = [start];
      seen.add(start);
      while (stack.length) {
        const id = stack.pop();
        comp.push(id);
        adj.get(id).forEach((n) => {
          if (!seen.has(n)) {
            seen.add(n);
            stack.push(n);
          }
        });
      }
      out.push(comp);
    });
    return out.sort((p, q) => q.length - p.length);
  }
  function recentre(nodes, ids) {
    let cx = 0;
    let cy = 0;
    ids.forEach((id) => {
      cx += nodes[id].x;
      cy += nodes[id].y;
    });
    cx /= ids.length;
    cy /= ids.length;
    ids.forEach((id) => {
      nodes[id].x -= cx;
      nodes[id].y -= cy;
    });
  }
  function enclosingCircle(nodes, ids) {
    let cx = 0;
    let cy = 0;
    ids.forEach((id) => {
      cx += nodes[id].x;
      cy += nodes[id].y;
    });
    cx /= ids.length;
    cy /= ids.length;
    const reach = (id) => Math.hypot(nodes[id].x - cx, nodes[id].y - cy) + radiusOf(nodes[id]);
    for (let k = 1; k <= 400 && ids.length > 1; k++) {
      let far = ids[0];
      ids.forEach((id) => {
        if (reach(id) > reach(far)) far = id;
      });
      cx += (nodes[far].x - cx) / (k + 1);
      cy += (nodes[far].y - cy) / (k + 1);
    }
    return { cx, cy, r: Math.max(...ids.map(reach)) };
  }
  var packPadding = (r) => Math.min(200, Math.max(20, 0.12 * r));
  function packRect(nodes, comps, centre = { x: 0, y: 0 }, aligned = false) {
    if (comps.length === 0) return;
    const gap = DEFAULT_NODE_RADIUS * 2;
    const boxes = comps.map((ids) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      ids.forEach((id) => {
        const n = nodes[id];
        const r = radiusOf(n);
        minX = Math.min(minX, n.x - r);
        maxX = Math.max(maxX, n.x + r);
        minY = Math.min(minY, n.y - r);
        maxY = Math.max(maxY, n.y + r);
      });
      return { ids, minX, minY, w: maxX - minX, h: maxY - minY };
    }).sort((a, b) => b.w * b.h - a.w * a.h);
    const area = boxes.reduce((sum, b) => sum + (b.w + gap) * (b.h + gap), 0);
    const rowWidth = Math.max(boxes[0].w, Math.sqrt(area) * 1.2);
    let x = 0;
    let y = 0;
    let rowH = 0;
    const rows = [[]];
    boxes.forEach((b) => {
      if (x > 0 && x + b.w > rowWidth) {
        x = 0;
        y += rowH + gap;
        rowH = 0;
        rows.push([]);
      }
      b.tx = x;
      b.ty = y;
      rows[rows.length - 1].push(b);
      x += b.w + gap;
      rowH = Math.max(rowH, b.h);
    });
    rows.forEach((row) => {
      const h = Math.max(...row.map((b) => b.h));
      row.forEach((b) => {
        if (!aligned) b.ty += (h - b.h) / 2;
      });
    });
    const totalW = Math.max(...boxes.map((b) => b.tx + b.w));
    const totalH = Math.max(...boxes.map((b) => b.ty + b.h));
    boxes.forEach((b) => {
      const dx = centre.x - totalW / 2 + b.tx - b.minX;
      const dy = centre.y - totalH / 2 + b.ty - b.minY;
      b.ids.forEach((id) => {
        nodes[id].x += dx;
        nodes[id].y += dy;
      });
    });
  }
  function packComponents(nodes, comps, centre, packing) {
    if (packing === "none") return;
    if (packing === "rectangle" || packing === "aligned") packRect(nodes, comps, centre, packing === "aligned");
    else packOnArc(nodes, comps, centre);
  }
  function packOnArc(nodes, comps, centre = { x: 0, y: 0 }) {
    if (comps.length === 0) return;
    const circles = comps.map((ids) => ({ ids, ...enclosingCircle(nodes, ids) }));
    const moveTo = (c, x, y) => c.ids.forEach((id) => {
      nodes[id].x += x - c.cx;
      nodes[id].y += y - c.cy;
    });
    const [main, ...rest] = circles;
    moveTo(main, 0, 0);
    const ringR = main.r + packPadding(main.r);
    const last = {};
    let up = 0;
    let down = 0;
    rest.forEach((c, k) => {
      const rp = c.r + packPadding(c.r);
      const d = ringR + rp;
      let angle = 0;
      if (k === 0) last.up = last.down = { rp, d };
      else {
        const side = k % 2 === 1 ? "down" : "up";
        const prev = last[side];
        const want = rp + prev.rp;
        const cos = (d * d + prev.d * prev.d - want * want) / (2 * d * prev.d);
        const step = Math.acos(Math.max(-1, Math.min(1, cos)));
        if (side === "down") {
          down += step;
          angle = down;
        } else {
          up -= step;
          angle = up;
        }
        last[side] = { rp, d };
      }
      moveTo(c, Math.cos(angle) * d, Math.sin(angle) * d);
    });
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    comps.flat().forEach((id) => {
      const n = nodes[id];
      const r = radiusOf(n);
      minX = Math.min(minX, n.x - r);
      maxX = Math.max(maxX, n.x + r);
      minY = Math.min(minY, n.y - r);
      maxY = Math.max(maxY, n.y + r);
    });
    const dx = centre.x - (minX + maxX) / 2;
    const dy = centre.y - (minY + maxY) / 2;
    comps.flat().forEach((id) => {
      nodes[id].x += dx;
      nodes[id].y += dy;
    });
  }
  function boxCentre(nodes, ids) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    ids.forEach((id) => {
      const n = nodes[id];
      const x = n.x || 0;
      const y = n.y || 0;
      const r = radiusOf(n);
      minX = Math.min(minX, x - r);
      maxX = Math.max(maxX, x + r);
      minY = Math.min(minY, y - r);
      maxY = Math.max(maxY, y + r);
    });
    return ids.length ? { x: (minX + maxX) / 2, y: (minY + maxY) / 2 } : { x: 0, y: 0 };
  }
  var BH_THRESHOLD = 400;
  var BH_THETA = 0.9;
  function barnesHut(nodes, ids, radius, gap, disp, random) {
    const n = ids.length;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    const rad = new Float64Array(n);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = nodes[ids[i]];
      xs[i] = v.x;
      ys[i] = v.y;
      rad[i] = radius(ids[i]);
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }
    const cap = n * 8 + 16;
    let cx0 = new Float64Array(cap);
    let cy0 = new Float64Array(cap);
    let cs = new Float64Array(cap);
    let cnt = new Int32Array(cap);
    let mx = new Float64Array(cap);
    let my = new Float64Array(cap);
    let rs = new Float64Array(cap);
    let kid = new Int32Array(cap).fill(-1);
    let leaf = new Int32Array(cap).fill(-1);
    let cells = 1;
    const grow = () => {
      const more = (a, fill) => {
        const b = new a.constructor(a.length * 2);
        if (fill !== void 0) b.fill(fill);
        b.set(a);
        return b;
      };
      cx0 = more(cx0);
      cy0 = more(cy0);
      cs = more(cs);
      cnt = more(cnt);
      mx = more(mx);
      my = more(my);
      rs = more(rs);
      kid = more(kid, -1);
      leaf = more(leaf, -1);
    };
    cx0[0] = minX;
    cy0[0] = minY;
    cs[0] = Math.max(maxX - minX, maxY - minY, 1) * 1.0001;
    const childFor = (c, i) => {
      const h = cs[c] / 2;
      return kid[c] + (xs[i] >= cx0[c] + h ? 1 : 0) + (ys[i] >= cy0[c] + h ? 2 : 0);
    };
    const split = (c) => {
      if (cells + 4 > cx0.length) grow();
      kid[c] = cells;
      const h = cs[c] / 2;
      for (let q = 0; q < 4; q++) {
        const k = cells++;
        cx0[k] = cx0[c] + (q & 1) * h;
        cy0[k] = cy0[c] + (q >> 1) * h;
        cs[k] = h;
        cnt[k] = 0;
        mx[k] = 0;
        my[k] = 0;
        rs[k] = 0;
        kid[k] = -1;
        leaf[k] = -1;
      }
    };
    for (let i = 0; i < n; i++) {
      let c = 0;
      for (let depth = 0; ; depth++) {
        mx[c] = (mx[c] * cnt[c] + xs[i]) / (cnt[c] + 1);
        my[c] = (my[c] * cnt[c] + ys[i]) / (cnt[c] + 1);
        rs[c] += rad[i];
        cnt[c]++;
        if (cnt[c] === 1) {
          leaf[c] = i;
          break;
        }
        if (depth > 40) break;
        if (kid[c] < 0) {
          split(c);
          const old = leaf[c];
          if (old >= 0) {
            leaf[c] = -1;
            const k = childFor(c, old);
            mx[k] = xs[old];
            my[k] = ys[old];
            rs[k] = rad[old];
            cnt[k] = 1;
            leaf[k] = old;
          }
        }
        c = childFor(c, i);
      }
    }
    const theta2 = BH_THETA * BH_THETA;
    const stack = new Int32Array(cells + 8);
    for (let i = 0; i < n; i++) {
      const vx = xs[i];
      const vy = ys[i];
      const rv = rad[i];
      let fx = 0;
      let fy = 0;
      let top = 0;
      stack[top++] = 0;
      while (top > 0) {
        const c = stack[--top];
        const count = cnt[c];
        if (count === 0 || count === 1 && leaf[c] === i) continue;
        let dx = vx - mx[c];
        let dy = vy - my[c];
        let distSq = dx * dx + dy * dy;
        if (kid[c] >= 0 && cs[c] * cs[c] > theta2 * distSq) {
          const k = kid[c];
          stack[top++] = k;
          stack[top++] = k + 1;
          stack[top++] = k + 2;
          stack[top++] = k + 3;
          continue;
        }
        if (distSq < 0.01) {
          dx = random() - 0.5;
          dy = random() - 0.5;
          distSq = 0.01;
        }
        const dist = Math.sqrt(distSq);
        const kk = rv + rs[c] / count + gap;
        const force = kk * kk / dist * count;
        fx += dx / dist * force;
        fy += dy / dist * force;
      }
      const d = disp[ids[i]];
      d.x += fx;
      d.y += fy;
    }
  }
  function gridNeighbours(nodes, ids, cell) {
    const grid = /* @__PURE__ */ new Map();
    const key = (gx, gy) => `${gx},${gy}`;
    ids.forEach((id, i) => {
      const k = key(Math.floor(nodes[id].x / cell), Math.floor(nodes[id].y / cell));
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
    });
    return (i) => {
      const gx = Math.floor(nodes[ids[i]].x / cell);
      const gy = Math.floor(nodes[ids[i]].y / cell);
      const out = [];
      for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) out.push(...grid.get(key(x, y)) || []);
      return out;
    };
  }
  function forceLayout(nodes, links, opts = {}) {
    const { ids, edges, adj } = visibleGraph(nodes, links);
    if (ids.length === 0) return;
    const centre = boxCentre(nodes, ids);
    const comps = components(ids, adj);
    comps.forEach((comp) => {
      const set = new Set(comp);
      (opts.dimensions === 3 ? forceComponent3D : forceComponent)(nodes, comp, edges.filter(([a]) => set.has(a)), opts);
    });
    if (opts.fixed && opts.fixed.length) return;
    if (opts.packing === "none") return;
    if (opts.dimensions === 3) {
      packSphere(nodes, comps, centre);
      return;
    }
    if (opts.adaptive) comps.forEach((comp) => recentre(nodes, comp));
    packComponents(nodes, comps, centre, opts.packing === "adaptive" ? "circle" : opts.packing);
  }
  var LARGE_COMPONENT = 2e3;
  var LARGE_ITERATIONS = 100;
  function forceComponent(nodes, ids, edges, opts) {
    const n = ids.length;
    const random = opts.random || Math.random;
    const fixed = new Set(opts.fixed || []);
    const iterations = n > LARGE_COMPONENT ? Math.min(opts.iterations || 300, LARGE_ITERATIONS) : opts.iterations || 300;
    if (n === 1) {
      const only = nodes[ids[0]];
      const placed = Number.isFinite(only.x) && Number.isFinite(only.y);
      if (!fixed.has(ids[0]) && (!opts.adaptive || !placed)) {
        only.x = 0;
        only.y = 0;
      }
      return;
    }
    const tight = Math.min(10, Math.max(0, opts.tightness ?? 5));
    const gap = DEFAULT_NODE_RADIUS * (1 + (10 - tight) * 0.4);
    const k = DEFAULT_NODE_RADIUS * 2 + gap;
    const r = (id) => radiusOf(nodes[id]);
    const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
    const span = cols * k;
    ids.forEach((id, i) => {
      const node = nodes[id];
      const unplaced = !Number.isFinite(node.x) || !Number.isFinite(node.y) || node.x === 0 && node.y === 0;
      if (unplaced && (!opts.adaptive || !fixed.has(id))) {
        node.x = i % cols * k - span / 2 + (random() - 0.5) * k * 0.5;
        node.y = Math.floor(i / cols) * k - span / 2 + (random() - 0.5) * k * 0.5;
      }
    });
    const gravity = 75e-4;
    let temperature = span * (opts.adaptive ? 0.02 : 0.1);
    const minTemp = k * 0.01;
    const cooling = (temperature - minTemp) / (iterations + 1);
    let gx = 0;
    let gy = 0;
    if (opts.adaptive) {
      ids.forEach((id) => {
        gx += nodes[id].x;
        gy += nodes[id].y;
      });
      gx /= n;
      gy /= n;
    }
    const useTree = n > BH_THRESHOLD;
    for (let step = 0; step < iterations; step++) {
      const disp = {};
      ids.forEach((id) => {
        disp[id] = { x: 0, y: 0 };
      });
      if (useTree) barnesHut(nodes, ids, r, gap, disp, random);
      else for (let a = 0; a < n; a++) {
        const va = nodes[ids[a]];
        for (let b = a + 1; b < n; b++) {
          const vb = nodes[ids[b]];
          let dx = va.x - vb.x;
          let dy = va.y - vb.y;
          let distSq = dx * dx + dy * dy;
          if (distSq < 0.01) {
            dx = random() - 0.5;
            dy = random() - 0.5;
            distSq = 0.01;
          }
          const dist = Math.sqrt(distSq);
          const kk = r(ids[a]) + r(ids[b]) + gap;
          const force = kk * kk / dist;
          disp[ids[a]].x += dx / dist * force;
          disp[ids[a]].y += dy / dist * force;
          disp[ids[b]].x -= dx / dist * force;
          disp[ids[b]].y -= dy / dist * force;
        }
      }
      edges.forEach(([id1, id2]) => {
        const v1 = nodes[id1];
        const v2 = nodes[id2];
        const dx = v1.x - v2.x;
        const dy = v1.y - v2.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
        const force = dist * dist / (r(id1) + r(id2) + gap);
        disp[id1].x -= dx / dist * force;
        disp[id1].y -= dy / dist * force;
        disp[id2].x += dx / dist * force;
        disp[id2].y += dy / dist * force;
      });
      ids.forEach((id) => {
        if (fixed.has(id)) return;
        const node = nodes[id];
        const d = disp[id];
        d.x -= (node.x - gx) * gravity * k;
        d.y -= (node.y - gy) * gravity * k;
        const len = Math.sqrt(d.x * d.x + d.y * d.y) || 0.01;
        node.x += d.x / len * Math.min(len, temperature);
        node.y += d.y / len * Math.min(len, temperature);
      });
      temperature = Math.max(temperature - cooling, minTemp);
    }
    const maxR = Math.max(...ids.map(r));
    for (let pass = 0; pass < 20; pass++) {
      let moved = false;
      const near = useTree ? gridNeighbours(nodes, ids, maxR * 2 + DEFAULT_NODE_RADIUS * 0.4) : null;
      for (let a = 0; a < n; a++) {
        const va = nodes[ids[a]];
        const others = near ? near(a) : null;
        for (let bi = others ? 0 : a + 1, end = others ? others.length : n; bi < end; bi++) {
          const b = others ? others[bi] : bi;
          if (b <= a) continue;
          const vb = nodes[ids[b]];
          const min = r(ids[a]) + r(ids[b]) + DEFAULT_NODE_RADIUS * 0.4;
          const dx = vb.x - va.x;
          const dy = vb.y - va.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
          if (dist >= min) continue;
          const push = (min - dist) / 2;
          if (!fixed.has(ids[a])) {
            va.x -= dx / dist * push;
            va.y -= dy / dist * push;
          }
          if (!fixed.has(ids[b])) {
            vb.x += dx / dist * push;
            vb.y += dy / dist * push;
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
    if (!opts.adaptive && fixed.size === 0) recentre(nodes, ids);
  }
  function barnesHut3D(nodes, ids, radius, gap, disp, random) {
    const n = ids.length;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    const zs = new Float64Array(n);
    const rad = new Float64Array(n);
    let loX = Infinity;
    let loY = Infinity;
    let loZ = Infinity;
    let hiX = -Infinity;
    let hiY = -Infinity;
    let hiZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = nodes[ids[i]];
      xs[i] = v.x;
      ys[i] = v.y;
      zs[i] = v.z;
      rad[i] = radius(ids[i]);
      if (v.x < loX) loX = v.x;
      if (v.x > hiX) hiX = v.x;
      if (v.y < loY) loY = v.y;
      if (v.y > hiY) hiY = v.y;
      if (v.z < loZ) loZ = v.z;
      if (v.z > hiZ) hiZ = v.z;
    }
    let cap = 0;
    let used2 = 0;
    let ox;
    let oy;
    let oz;
    let cs;
    let cnt;
    let mx;
    let my;
    let mz;
    let rs;
    let kid;
    let leaf;
    const grow = (need) => {
      const next = Math.max(need, cap * 2, 64);
      const f = (old) => {
        const a = new Float64Array(next);
        if (old) a.set(old);
        return a;
      };
      const k = (old) => {
        const a = new Int32Array(next);
        if (old) a.set(old);
        return a;
      };
      ox = f(ox);
      oy = f(oy);
      oz = f(oz);
      cs = f(cs);
      cnt = f(cnt);
      mx = f(mx);
      my = f(my);
      mz = f(mz);
      rs = f(rs);
      kid = k(kid);
      leaf = k(leaf);
      cap = next;
    };
    grow(8 * n + 8);
    const cell = (x, y, z, size) => {
      if (used2 >= cap) grow(used2 + 1);
      const c = used2++;
      ox[c] = x;
      oy[c] = y;
      oz[c] = z;
      cs[c] = size;
      cnt[c] = 0;
      mx[c] = 0;
      my[c] = 0;
      mz[c] = 0;
      rs[c] = 0;
      kid[c] = -1;
      leaf[c] = -1;
      return c;
    };
    cell(loX, loY, loZ, Math.max(hiX - loX, hiY - loY, hiZ - loZ, 1) * 1.0001);
    const childFor = (c, i) => {
      const h = cs[c] / 2;
      return kid[c] + (xs[i] >= ox[c] + h ? 1 : 0) + (ys[i] >= oy[c] + h ? 2 : 0) + (zs[i] >= oz[c] + h ? 4 : 0);
    };
    const split = (c) => {
      const h = cs[c] / 2;
      const x = ox[c];
      const y = oy[c];
      const z = oz[c];
      kid[c] = used2;
      for (let q = 0; q < 8; q++) cell(x + (q & 1) * h, y + (q >> 1 & 1) * h, z + (q >> 2) * h, h);
    };
    for (let i = 0; i < n; i++) {
      let c = 0;
      for (let depth = 0; ; depth++) {
        const k = cnt[c];
        mx[c] = (mx[c] * k + xs[i]) / (k + 1);
        my[c] = (my[c] * k + ys[i]) / (k + 1);
        mz[c] = (mz[c] * k + zs[i]) / (k + 1);
        rs[c] += rad[i];
        cnt[c] = k + 1;
        if (k + 1 === 1) {
          leaf[c] = i;
          break;
        }
        if (depth > 40) break;
        if (kid[c] < 0) {
          split(c);
          const old = leaf[c];
          if (old >= 0) {
            leaf[c] = -1;
            const K = childFor(c, old);
            mx[K] = xs[old];
            my[K] = ys[old];
            mz[K] = zs[old];
            rs[K] = rad[old];
            cnt[K] = 1;
            leaf[K] = old;
          }
        }
        c = childFor(c, i);
      }
    }
    const theta2 = BH_THETA * BH_THETA;
    let stack = new Int32Array(64);
    for (let i = 0; i < n; i++) {
      let fx = 0;
      let fy = 0;
      let fz = 0;
      let top = 0;
      stack[top++] = 0;
      while (top) {
        const c = stack[--top];
        if (cnt[c] === 0 || cnt[c] === 1 && leaf[c] === i) continue;
        let dx = xs[i] - mx[c];
        let dy = ys[i] - my[c];
        let dz = zs[i] - mz[c];
        let distSq = dx * dx + dy * dy + dz * dz;
        if (kid[c] >= 0 && cs[c] * cs[c] > theta2 * distSq) {
          if (top + 8 > stack.length) {
            const next = new Int32Array(stack.length * 2);
            next.set(stack);
            stack = next;
          }
          for (let q = 0; q < 8; q++) stack[top++] = kid[c] + q;
          continue;
        }
        if (distSq < 0.01) {
          dx = random() - 0.5;
          dy = random() - 0.5;
          dz = random() - 0.5;
          distSq = 0.01;
        }
        const dist = Math.sqrt(distSq);
        const kk = rad[i] + rs[c] / cnt[c] + gap;
        const force = kk * kk / dist * cnt[c];
        fx += dx / dist * force;
        fy += dy / dist * force;
        fz += dz / dist * force;
      }
      const d = disp[ids[i]];
      d.x += fx;
      d.y += fy;
      d.z += fz;
    }
  }
  function forceComponent3D(nodes, ids, edges, opts) {
    const n = ids.length;
    const random = opts.random || Math.random;
    const fixed = new Set(opts.fixed || []);
    const iterations = n > LARGE_COMPONENT ? Math.min(opts.iterations || 300, LARGE_ITERATIONS) : opts.iterations || 300;
    if (n === 1) {
      const only = nodes[ids[0]];
      const placed = Number.isFinite(only.x) && Number.isFinite(only.y);
      if (!fixed.has(ids[0]) && (!opts.adaptive || !placed)) {
        only.x = 0;
        only.y = 0;
        only.z = 0;
      } else if (!Number.isFinite(only.z)) only.z = 0;
      return;
    }
    const tight = Math.min(10, Math.max(0, opts.tightness ?? 5));
    const gap = DEFAULT_NODE_RADIUS * (1 + (10 - tight) * 0.4);
    const k = DEFAULT_NODE_RADIUS * 2 + gap;
    const r = (id) => radiusOf(nodes[id]);
    const cols = Math.max(1, Math.ceil(Math.cbrt(n)));
    const span = cols * k;
    ids.forEach((id, i) => {
      const node = node3(nodes[id]);
      const unplaced = !Number.isFinite(node.x) || !Number.isFinite(node.y) || node.x === 0 && node.y === 0 && node.z === 0;
      if (unplaced && (!opts.adaptive || !fixed.has(id))) {
        node.x = i % cols * k - span / 2 + (random() - 0.5) * k * 0.5;
        node.y = Math.floor(i / cols) % cols * k - span / 2 + (random() - 0.5) * k * 0.5;
        node.z = Math.floor(i / (cols * cols)) * k - span / 2 + (random() - 0.5) * k * 0.5;
      } else if (node.flat && !fixed.has(id)) node.z = (random() - 0.5) * k;
      delete node.flat;
    });
    const gravity = 75e-4;
    let temperature = span * (opts.adaptive ? 0.02 : 0.1);
    const minTemp = k * 0.01;
    const cooling = (temperature - minTemp) / (iterations + 1);
    let gx = 0;
    let gy = 0;
    let gz = 0;
    if (opts.adaptive) {
      ids.forEach((id) => {
        gx += nodes[id].x;
        gy += nodes[id].y;
        gz += nodes[id].z;
      });
      gx /= n;
      gy /= n;
      gz /= n;
    }
    const useTree = n > BH_THRESHOLD;
    for (let step = 0; step < iterations; step++) {
      const disp = {};
      ids.forEach((id) => {
        disp[id] = { x: 0, y: 0, z: 0 };
      });
      if (useTree) barnesHut3D(nodes, ids, r, gap, disp, random);
      else for (let a = 0; a < n; a++) {
        const va = nodes[ids[a]];
        for (let b = a + 1; b < n; b++) {
          const vb = nodes[ids[b]];
          let dx = va.x - vb.x;
          let dy = va.y - vb.y;
          let dz = va.z - vb.z;
          let distSq = dx * dx + dy * dy + dz * dz;
          if (distSq < 0.01) {
            dx = random() - 0.5;
            dy = random() - 0.5;
            dz = random() - 0.5;
            distSq = 0.01;
          }
          const dist = Math.sqrt(distSq);
          const kk = r(ids[a]) + r(ids[b]) + gap;
          const f = kk * kk / dist / dist;
          const da = disp[ids[a]];
          const db = disp[ids[b]];
          da.x += dx * f;
          da.y += dy * f;
          da.z += dz * f;
          db.x -= dx * f;
          db.y -= dy * f;
          db.z -= dz * f;
        }
      }
      edges.forEach(([id1, id2]) => {
        const v1 = nodes[id1];
        const v2 = nodes[id2];
        const dx = v1.x - v2.x;
        const dy = v1.y - v2.y;
        const dz = v1.z - v2.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.01;
        const f = dist / (r(id1) + r(id2) + gap);
        const d1 = disp[id1];
        const d2 = disp[id2];
        d1.x -= dx * f;
        d1.y -= dy * f;
        d1.z -= dz * f;
        d2.x += dx * f;
        d2.y += dy * f;
        d2.z += dz * f;
      });
      ids.forEach((id) => {
        if (fixed.has(id)) return;
        const node = nodes[id];
        const d = disp[id];
        d.x -= (node.x - gx) * gravity * k;
        d.y -= (node.y - gy) * gravity * k;
        d.z -= (node.z - gz) * gravity * k;
        const len = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z) || 0.01;
        const move = Math.min(len, temperature) / len;
        node.x += d.x * move;
        node.y += d.y * move;
        node.z += d.z * move;
      });
      temperature = Math.max(temperature - cooling, minTemp);
    }
    const maxR = Math.max(...ids.map(r));
    for (let pass = 0; pass < 20; pass++) {
      let moved = false;
      const near = useTree ? gridNeighbours3D(nodes, ids, maxR * 2 + DEFAULT_NODE_RADIUS * 0.4) : null;
      for (let a = 0; a < n; a++) {
        const va = nodes[ids[a]];
        const others = near ? near(a) : null;
        for (let bi = others ? 0 : a + 1, end = others ? others.length : n; bi < end; bi++) {
          const b = others ? others[bi] : bi;
          if (b <= a) continue;
          const vb = nodes[ids[b]];
          const min = r(ids[a]) + r(ids[b]) + DEFAULT_NODE_RADIUS * 0.4;
          const dx = vb.x - va.x;
          const dy = vb.y - va.y;
          const dz = vb.z - va.z;
          const distSq = dx * dx + dy * dy + dz * dz;
          if (distSq >= min * min) continue;
          const dist = Math.sqrt(distSq) || 0.01;
          const push = (min - dist) / 2 / dist;
          if (!fixed.has(ids[a])) {
            va.x -= dx * push;
            va.y -= dy * push;
            va.z -= dz * push;
          }
          if (!fixed.has(ids[b])) {
            vb.x += dx * push;
            vb.y += dy * push;
            vb.z += dz * push;
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
    if (!opts.adaptive && fixed.size === 0) {
      recentre(nodes, ids);
      let cz = 0;
      ids.forEach((id) => {
        cz += nodes[id].z;
      });
      cz /= n;
      ids.forEach((id) => {
        nodes[id].z -= cz;
      });
    }
  }
  function gridNeighbours3D(nodes, ids, cell) {
    const grid = /* @__PURE__ */ new Map();
    ids.forEach((id, i) => {
      const v = nodes[id];
      const k = `${Math.floor(v.x / cell)},${Math.floor(v.y / cell)},${Math.floor(v.z / cell)}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
    });
    return (i) => {
      const v = nodes[ids[i]];
      const gx = Math.floor(v.x / cell);
      const gy = Math.floor(v.y / cell);
      const gz = Math.floor(v.z / cell);
      const out = [];
      for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) for (let z = gz - 1; z <= gz + 1; z++) {
        const list = grid.get(`${x},${y},${z}`);
        if (list) out.push(...list);
      }
      return out;
    };
  }
  function packSphere(nodes, comps, centre) {
    if (!comps.length) return;
    const ball = (ids) => {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      ids.forEach((id) => {
        cx += nodes[id].x;
        cy += nodes[id].y;
        cz += nodes[id].z || 0;
      });
      cx /= ids.length;
      cy /= ids.length;
      cz /= ids.length;
      let r = 0;
      ids.forEach((id) => {
        const n = nodes[id];
        r = Math.max(r, Math.hypot(n.x - cx, n.y - cy, (n.z || 0) - cz) + radiusOf(n));
      });
      return { cx, cy, cz, r };
    };
    const move = (ids, b, x, y, z) => ids.forEach((id) => {
      const n = nodes[id];
      n.x += x - b.cx;
      n.y += y - b.cy;
      n.z = (n.z || 0) + z - b.cz;
    });
    const [main, ...rest] = comps;
    const core = ball(main);
    move(main, core, centre.x, centre.y, 0);
    if (!rest.length) return;
    const balls = rest.map(ball);
    const pad2 = DEFAULT_NODE_RADIUS * 2;
    const biggest = Math.max(...balls.map((b) => b.r));
    const shell = Math.max(core.r + pad2 + biggest, Math.sqrt(rest.length) * (2 * biggest + pad2) * 0.6);
    const golden = Math.PI * (3 - Math.sqrt(5));
    rest.forEach((comp, i) => {
      const y = 1 - 2 * (i + 0.5) / rest.length;
      const ring = Math.sqrt(1 - y * y);
      const a = i * golden;
      move(comp, balls[i], centre.x + Math.cos(a) * ring * shell, centre.y + y * shell, Math.sin(a) * ring * shell);
    });
  }
  function node3(node) {
    if (!Number.isFinite(node.z)) {
      node.z = 0;
      node.flat = true;
    }
    return node;
  }
  function bfsLevels(comp, adj, roots) {
    const level = /* @__PURE__ */ new Map();
    const parent = /* @__PURE__ */ new Map();
    const queue = [];
    const seed = (id) => {
      level.set(id, 0);
      parent.set(id, null);
      queue.push(id);
    };
    roots.forEach(seed);
    const drain = () => {
      while (queue.length) {
        const id = queue.shift();
        adj.get(id).forEach((n) => {
          if (level.has(n)) return;
          level.set(n, level.get(id) + 1);
          parent.set(n, id);
          queue.push(n);
        });
      }
    };
    drain();
    return { level, parent };
  }
  function directedLevels(comp, edges) {
    const set = new Set(comp);
    const out = new Map(comp.map((id) => [id, []]));
    const indeg = new Map(comp.map((id) => [id, 0]));
    edges.forEach(([a, b, link]) => {
      if (!set.has(a)) return;
      const [from, to] = link && link.a1 && !link.a2 ? [b, a] : [a, b];
      out.get(from).push(to);
    });
    const state = /* @__PURE__ */ new Map();
    const dag = new Map(comp.map((id) => [id, []]));
    const visit = (id) => {
      state.set(id, 1);
      out.get(id).forEach((n) => {
        if (state.get(n) === 1) return;
        dag.get(id).push(n);
        if (!state.has(n)) visit(n);
      });
      state.set(id, 2);
    };
    comp.forEach((id) => {
      if (!state.has(id)) visit(id);
    });
    dag.forEach((targets) => targets.forEach((t) => indeg.set(t, indeg.get(t) + 1)));
    const level = /* @__PURE__ */ new Map();
    const queue = comp.filter((id) => indeg.get(id) === 0);
    queue.forEach((id) => level.set(id, 0));
    while (queue.length) {
      const id = queue.shift();
      dag.get(id).forEach((n) => {
        level.set(n, Math.max(level.get(n) ?? 0, level.get(id) + 1));
        indeg.set(n, indeg.get(n) - 1);
        if (indeg.get(n) === 0) queue.push(n);
      });
    }
    comp.forEach((id) => {
      const targets = dag.get(id);
      if (!targets.length || [...dag.values()].some((t) => t.includes(id))) return;
      level.set(id, Math.min(...targets.map((t) => level.get(t))) - 1);
    });
    return level;
  }
  function pickRoots(comp, adj, top) {
    const wanted = comp.filter((id) => top.has(id));
    if (wanted.length) return wanted;
    return [comp.reduce((best, id) => adj.get(id).size > adj.get(best).size ? id : best, comp[0])];
  }
  function orderLayers(layers, adj) {
    const pos = /* @__PURE__ */ new Map();
    layers.forEach((layer) => layer.forEach((id, i) => pos.set(id, i)));
    const sweep = (from, to, step) => {
      for (let l = from; l !== to; l += step) {
        const prev = new Set(layers[l - step] || []);
        const bary = (id) => {
          const ns = [...adj.get(id)].filter((n) => prev.has(n));
          return ns.length ? ns.reduce((s, n) => s + pos.get(n), 0) / ns.length : pos.get(id);
        };
        layers[l].sort((p, q) => bary(p) - bary(q));
        layers[l].forEach((id, i) => pos.set(id, i));
      }
    };
    for (let i = 0; i < 2; i++) {
      sweep(1, layers.length, 1);
      sweep(layers.length - 2, -1, -1);
    }
  }
  function settleLayer(slots, want) {
    if (!slots.length) return;
    const left = [];
    slots.forEach((slot, i) => {
      const min = i ? left[i - 1] + slots[i - 1].w / 2 + slot.w / 2 : -Infinity;
      left.push(Math.max(want[i], min));
    });
    const right = [];
    for (let i = slots.length - 1; i >= 0; i--) {
      const max = i < slots.length - 1 ? right[i + 1] - slots[i + 1].w / 2 - slots[i].w / 2 : Infinity;
      right[i] = Math.min(want[i], max);
    }
    slots.forEach((slot, i) => {
      slot.c = (left[i] + right[i]) / 2;
    });
    for (let i = 1; i < slots.length; i++) {
      const min = slots[i - 1].c + slots[i - 1].w / 2 + slots[i].w / 2;
      if (slots[i].c < min) slots[i].c = min;
    }
  }
  function alignMedians(slotLayers, nbrs) {
    const median = (list) => {
      const xs = list.map((t) => t.c).sort((a, b) => a - b);
      const m = Math.floor(xs.length / 2);
      return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
    };
    for (let pass = 0; pass < 6; pass++) {
      const down = pass % 2 === 0;
      const order = down ? slotLayers.map((_, l) => l) : slotLayers.map((_, l) => slotLayers.length - 1 - l);
      order.forEach((l) => {
        const slots = slotLayers[l];
        const side = l + (down ? -1 : 1);
        const want = slots.map((slot) => {
          const near = nbrs(slot).filter((t) => t.l === side);
          return near.length ? median(near) : slot.c;
        });
        settleLayer(slots, want);
      });
    }
  }
  function tidyTree(slotLayers, nbrs) {
    const all = slotLayers.flat();
    const parent = /* @__PURE__ */ new Map();
    const kids = new Map(all.map((slot) => [slot, []]));
    all.forEach((slot) => {
      const up = nbrs(slot).filter((t) => t.l < slot.l).sort((a, b) => b.l - a.l || a.c - b.c)[0];
      if (up) {
        parent.set(slot, up);
        kids.get(up).push(slot);
      }
    });
    kids.forEach((list) => list.sort((a, b) => a.c - b.c));
    const edge = /* @__PURE__ */ new Map();
    const place = (slot) => {
      const children = kids.get(slot);
      if (children.length) {
        children.forEach(place);
        slot.c = (children[0].c + children[children.length - 1].c) / 2;
        const min = (edge.get(slot.l) ?? -Infinity) + slot.w / 2;
        if (slot.c < min) shift(slot, min - slot.c);
      } else {
        slot.c = (edge.get(slot.l) ?? -Infinity) === -Infinity ? slot.w / 2 : edge.get(slot.l) + slot.w / 2;
      }
      edge.set(slot.l, Math.max(edge.get(slot.l) ?? -Infinity, slot.c + slot.w / 2));
    };
    const shift = (slot, dx) => {
      slot.c += dx;
      edge.set(slot.l, Math.max(edge.get(slot.l) ?? -Infinity, slot.c + slot.w / 2));
      kids.get(slot).forEach((k) => shift(k, dx));
    };
    slotLayers.flat().filter((slot) => !parent.has(slot)).sort((a, b) => a.l - b.l || a.c - b.c).forEach(place);
  }
  function layeredLayout(nodes, links, opts = {}) {
    const { ids, edges, adj } = visibleGraph(nodes, links);
    if (ids.length === 0) return;
    const top = new Set([].concat(opts.top || []));
    const tight = Math.min(10, Math.max(0, opts.tightness ?? 5));
    const across = DEFAULT_NODE_RADIUS * (2.4 + (10 - tight) * 0.12);
    const baseDown = DEFAULT_NODE_RADIUS * (3 + (10 - tight) * 0.4) * (opts.stretch > 0 ? opts.stretch : 1);
    const orientation = opts.orientation || "down";
    const order = typeof opts.orderBy === "string" ? { property: opts.orderBy } : opts.orderBy;
    const spacing = opts.spacing || "auto";
    const stackGrid = opts.stacking && opts.stacking.arrange === "grid";
    const centre = boxCentre(nodes, ids);
    const comps = components(ids, adj);
    let offset = 0;
    comps.forEach((comp) => {
      let level;
      if (opts.level) {
        const read = (id) => Number((nodes[id].d || {})[opts.level]);
        level = new Map(comp.map((id) => [id, Number.isFinite(read(id)) ? read(id) : 0]));
      } else if (opts.directed) {
        level = directedLevels(comp, edges);
        if (top.size) {
          const min = Math.min(...comp.map((id) => level.get(id)));
          comp.forEach((id) => {
            if (top.has(id)) level.set(id, min - 1);
          });
        }
      } else {
        level = bfsLevels(comp, adj, pickRoots(comp, adj, top)).level;
      }
      const distinct = [...new Set(comp.map((id) => level.get(id) ?? 0))].sort((a, b) => a - b);
      const rank = new Map(distinct.map((v, i) => [v, i]));
      const layers = distinct.map(() => []);
      comp.forEach((id) => layers[rank.get(level.get(id) ?? 0)].push(id));
      let order2 = adj;
      const dummy = /* @__PURE__ */ new Set();
      if (opts.directed) {
        order2 = new Map([...adj].map(([k, v]) => [k, new Set(v)]));
        const compSet = new Set(comp);
        const seenPair = /* @__PURE__ */ new Set();
        edges.forEach(([a0, b0]) => {
          if (!compSet.has(a0) || !compSet.has(b0)) return;
          let ra = rank.get(level.get(a0) ?? 0);
          let rb = rank.get(level.get(b0) ?? 0);
          let [u, v] = [a0, b0];
          if (ra > rb) {
            [u, v] = [b0, a0];
            [ra, rb] = [rb, ra];
          }
          const key = `${u}\0${v}`;
          if (rb - ra < 2 || seenPair.has(key)) return;
          seenPair.add(key);
          order2.get(u).delete(v);
          order2.get(v).delete(u);
          let prev = u;
          for (let r = ra + 1; r < rb; r++) {
            const d = `\0d${dummy.size}`;
            dummy.add(d);
            order2.set(d, /* @__PURE__ */ new Set([prev]));
            order2.get(prev).add(d);
            layers[r].push(d);
            prev = d;
          }
          order2.get(prev).add(v);
          order2.get(v).add(prev);
        });
      }
      orderLayers(layers, order2);
      if (order && order.property) {
        const dir = order.sortBy === "ascending" ? 1 : -1;
        const key = (id) => (nodes[id].d || {})[order.property];
        layers.forEach((layer) => layer.sort((p, q) => {
          const a = key(p);
          const b = key(q);
          if (a === b) return 0;
          if (a === void 0) return 1;
          if (b === void 0) return -1;
          return (a < b ? -1 : 1) * dir;
        }));
      }
      const slotsOf = (layer) => {
        if (!stackGrid) return layer.map((id) => ({ ids: [id], dummy: dummy.has(id) }));
        const groups = /* @__PURE__ */ new Map();
        layer.forEach((id) => {
          if (dummy.has(id)) return;
          const key = [...adj.get(id)].sort().join("\0") + (order && order.property ? `|${(nodes[id].d || {})[order.property]}` : "");
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(id);
        });
        const seen = /* @__PURE__ */ new Set();
        const slots = [];
        layer.forEach((id) => {
          if (seen.has(id)) return;
          if (dummy.has(id)) {
            seen.add(id);
            slots.push({ ids: [id], dummy: true });
            return;
          }
          const key = [...groups.entries()].find(([, members]) => members.includes(id))[1];
          if (key.length >= 4) {
            key.forEach((m) => seen.add(m));
            slots.push({ ids: key });
          } else {
            seen.add(id);
            slots.push({ ids: [id] });
          }
        });
        return slots;
      };
      const maxSize = Math.max(...comp.map((id) => radiusOf(nodes[id]) * 2));
      const nodeStep = (id) => dummy.has(id) ? across * 0.5 : (spacing === "equal" ? maxSize : radiusOf(nodes[id]) * 2) + across - DEFAULT_NODE_RADIUS * 2;
      const sizeOf = (id) => dummy.has(id) ? 0 : radiusOf(nodes[id]) * 2;
      const slotLayers = layers.map(slotsOf);
      slotLayers.forEach((slots) => slots.forEach((slot) => {
        const cols = Math.ceil(Math.sqrt(slot.ids.length));
        slot.cols = cols;
        slot.rows = Math.ceil(slot.ids.length / cols);
        const cell = Math.max(...slot.ids.map(nodeStep));
        slot.cell = cell;
        slot.w = cols * cell;
        slot.depth = slot.rows * cell;
      }));
      const layerWidth = (slots) => slots.reduce((sum, slot) => sum + slot.w, 0);
      const width = Math.max(...slotLayers.map(layerWidth));
      const depthOf = (slots) => Math.max(...slots.map((slot) => (slot.rows - 1) * slot.cell + Math.max(...slot.ids.map(sizeOf))));
      const levelPos = [];
      let pos = 0;
      slotLayers.forEach((slots, l) => {
        if (l > 0) {
          const prev = slotLayers[l - 1];
          let gap = baseDown;
          if (opts.flatten) gap = (depthOf(prev) + depthOf(slots)) / 2 + DEFAULT_NODE_RADIUS * (0.6 + (10 - tight) * 0.08);
          else if (opts.stretchType === "auto") gap = Math.max(baseDown, (depthOf(prev) + depthOf(slots)) / 2 + DEFAULT_NODE_RADIUS);
          pos += gap;
        }
        levelPos.push(pos);
        pos += depthOf(slots) - Math.max(...slots.map((slot) => Math.max(...slot.ids.map(sizeOf))));
      });
      slotLayers.forEach((slots) => {
        const w = layerWidth(slots);
        const stretchGap = spacing === "stretched" && slots.length > 1 ? (width - w) / (slots.length - 1) : 0;
        let cursor = spacing === "stretched" && slots.length > 1 ? 0 : (width - w) / 2;
        slots.forEach((slot) => {
          slot.c = cursor + slot.w / 2;
          cursor += slot.w + stretchGap;
        });
      });
      if (spacing !== "stretched") {
        const slotOf = /* @__PURE__ */ new Map();
        slotLayers.forEach((slots, l) => slots.forEach((slot) => {
          slot.l = l;
          slot.ids.forEach((id) => slotOf.set(id, slot));
        }));
        const nbrs = (slot) => {
          const out = /* @__PURE__ */ new Set();
          slot.ids.forEach((id) => order2.get(id).forEach((n) => {
            const t = slotOf.get(n);
            if (t && t !== slot) out.add(t);
          }));
          return [...out];
        };
        if (opts.directed) alignMedians(slotLayers, nbrs);
        else tidyTree(slotLayers, nbrs);
      }
      const minC = Math.min(...slotLayers.flat().map((slot) => slot.c - slot.w / 2));
      const usedW = Math.max(...slotLayers.flat().map((slot) => slot.c + slot.w / 2)) - minC;
      slotLayers.forEach((slots, l) => {
        slots.forEach((slot) => {
          if (slot.dummy) return;
          const cursor = offset + slot.c - slot.w / 2 - minC;
          slot.ids.forEach((id, i) => {
            const a = cursor + (i % slot.cols + 0.5) * slot.cell;
            const b = levelPos[l] + Math.floor(i / slot.cols) * slot.cell;
            const node = nodes[id];
            if (orientation === "down") {
              node.x = a;
              node.y = b;
            } else if (orientation === "up") {
              node.x = a;
              node.y = -b;
            } else if (orientation === "right") {
              node.x = b;
              node.y = a;
            } else {
              node.x = -b;
              node.y = a;
            }
          });
        });
      });
      offset += usedW + across;
    });
    if (opts.packing && opts.packing !== "aligned") {
      comps.forEach((comp) => recentre(nodes, comp));
      packComponents(nodes, comps, centre, opts.packing);
    }
  }
  var ringAngle = (r, gap, radius) => 2 * Math.asin(Math.min(1, (r + gap / 2) / radius));
  function ringRadiusFor(rs, gap, from) {
    let radius = Math.max(from, 1);
    const need = (rad) => rs.reduce((sum, r) => sum + ringAngle(r, gap, rad), 0);
    while (rs.length > 1 && need(radius) > Math.PI * 2) radius *= 1.04;
    return radius;
  }
  function radialLayout(nodes, links, opts = {}) {
    const { ids, adj } = visibleGraph(nodes, links);
    if (ids.length === 0) return;
    const top = new Set([].concat(opts.top || []));
    const tight = Math.min(10, Math.max(0, opts.tightness ?? 5));
    const gap = DEFAULT_NODE_RADIUS * (0.8 + (10 - tight) * 0.12);
    const comps = components(ids, adj);
    comps.forEach((comp) => {
      const roots = pickRoots(comp, adj, top).slice(0, 1);
      const { level, parent } = bfsLevels(comp, adj, roots);
      const children = new Map(comp.map((id) => [id, []]));
      comp.forEach((id) => {
        const p = parent.get(id);
        if (p != null) children.get(p).push(id);
      });
      const leaves = /* @__PURE__ */ new Map();
      const count = (id) => {
        if (leaves.has(id)) return leaves.get(id);
        const c = children.get(id);
        const v = c.length ? c.reduce((s, k) => s + count(k), 0) : 1;
        leaves.set(id, v);
        return v;
      };
      const angle = /* @__PURE__ */ new Map();
      const spread = (id, a0, a1) => {
        angle.set(id, (a0 + a1) / 2);
        let a = a0;
        children.get(id).forEach((c) => {
          const span = (a1 - a0) * count(c) / count(id);
          spread(c, a, a + span);
          a += span;
        });
      };
      spread(roots[0], 0, Math.PI * 2);
      const byLevel = [];
      comp.forEach((id) => {
        const l = level.get(id);
        (byLevel[l] = byLevel[l] || []).push(id);
      });
      nodes[roots[0]].x = 0;
      nodes[roots[0]].y = 0;
      let outer = footprintOf(nodes[roots[0]]);
      for (let l = 1; l < byLevel.length; l++) {
        const ring = (byLevel[l] || []).slice().sort((a, b) => angle.get(a) - angle.get(b));
        if (!ring.length) continue;
        const rs = ring.map((id) => footprintOf(nodes[id]));
        const radius = ringRadiusFor(rs, gap, outer + gap + Math.max(...rs));
        const want = ring.map((id) => angle.get(id));
        const got = want.slice();
        for (let k = 1; k < ring.length; k++) {
          const min = got[k - 1] + (ringAngle(rs[k - 1], gap, radius) + ringAngle(rs[k], gap, radius)) / 2;
          if (got[k] < min) got[k] = min;
        }
        const n = ring.length;
        const half = (k) => ringAngle(rs[k], gap, radius) / 2;
        if (n > 1 && got[n - 1] - got[0] + half(n - 1) + half(0) > Math.PI * 2) {
          const total = rs.reduce((sum, r) => sum + ringAngle(r, gap, radius), 0);
          const spare = (Math.PI * 2 - total) / n;
          let a = want[0] - half(0);
          for (let k = 0; k < n; k++) {
            a += half(k);
            got[k] = a;
            a += half(k) + spare;
          }
        }
        const drift = got.reduce((sum, a, k) => sum + (a - want[k]), 0) / ring.length;
        ring.forEach((id, k) => {
          const a = got[k] - drift;
          nodes[id].x = Math.cos(a) * radius;
          nodes[id].y = Math.sin(a) * radius;
        });
        outer = radius + Math.max(...rs);
      }
    });
    packOnArc(nodes, comps);
  }
  function lensLayout(nodes, links, opts = {}) {
    const { ids, adj } = visibleGraph(nodes, links);
    if (ids.length === 0) return;
    const tight = Math.min(10, Math.max(0, opts.tightness ?? 5));
    const gap = DEFAULT_NODE_RADIUS * (0.6 + (10 - tight) * 0.1);
    const comps = components(ids, adj);
    comps.forEach((comp) => {
      const sorted = comp.slice().sort((p, q) => adj.get(q).size - adj.get(p).size);
      const first = sorted[0];
      nodes[first].x = 0;
      nodes[first].y = 0;
      let outer = footprintOf(nodes[first]);
      let i = 1;
      let ring = 1;
      while (i < sorted.length) {
        const start = outer + gap + footprintOf(nodes[sorted[i]]);
        const members = [];
        let used2 = 0;
        while (i < sorted.length) {
          const a2 = ringAngle(footprintOf(nodes[sorted[i]]), gap, start);
          if (members.length && used2 + a2 > Math.PI * 2) break;
          members.push(sorted[i++]);
          used2 += a2;
        }
        const rs = members.map((id) => footprintOf(nodes[id]));
        const radius = ringRadiusFor(rs, gap, start);
        const angles = rs.map((r) => ringAngle(r, gap, radius));
        const spare = (Math.PI * 2 - angles.reduce((a2, b) => a2 + b, 0)) / members.length;
        let a = ring * 0.5;
        members.forEach((id, k) => {
          a += angles[k] / 2;
          nodes[id].x = Math.cos(a) * radius;
          nodes[id].y = Math.sin(a) * radius;
          a += angles[k] / 2 + spare;
        });
        outer = radius + Math.max(...rs);
        ring++;
      }
    });
    packOnArc(nodes, comps);
  }
  function structuralLayout(nodes, links, opts = {}) {
    const { ids, adj } = visibleGraph(nodes, links);
    if (ids.length === 0) return;
    const groups = /* @__PURE__ */ new Map();
    ids.forEach((id) => {
      const key = [...adj.get(id)].sort().join("\0");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(id);
    });
    const groupOf = /* @__PURE__ */ new Map();
    const supers = {};
    [...groups.values()].forEach((members, g) => {
      members.forEach((id) => groupOf.set(id, `g${g}`));
      supers[`g${g}`] = { id: `g${g}`, e: Math.sqrt(members.length) * 1.2, members };
    });
    const superLinks = {};
    ids.forEach((id) => adj.get(id).forEach((n) => {
      const a = groupOf.get(id);
      const b = groupOf.get(n);
      if (a !== b) superLinks[a < b ? `${a}|${b}` : `${b}|${a}`] = { id1: a, id2: b };
    }));
    forceLayout(supers, superLinks, opts);
    const step = DEFAULT_NODE_RADIUS * 2.4;
    Object.values(supers).forEach((s) => {
      const cols = Math.ceil(Math.sqrt(s.members.length));
      s.members.forEach((id, i) => {
        nodes[id].x = s.x + (i % cols - (cols - 1) / 2) * step;
        nodes[id].y = s.y + (Math.floor(i / cols) - (Math.ceil(s.members.length / cols) - 1) / 2) * step;
        if (opts.dimensions === 3) nodes[id].z = s.z || 0;
      });
    });
  }
  function spherePoints(n) {
    const pts = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = n === 1 ? 0 : 1 - 2 * (i + 0.5) / n;
      const r = Math.sqrt(1 - y * y);
      pts.push({ x: Math.cos(golden * i) * r, y, z: Math.sin(golden * i) * r });
    }
    return pts;
  }
  function liftRings(nodes, links) {
    const { ids, adj } = visibleGraph(nodes, links);
    components(ids, adj).forEach((comp) => {
      const xs = comp.map((id) => nodes[id].x);
      const ys = comp.map((id) => nodes[id].y);
      const bx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const by = (Math.min(...ys) + Math.max(...ys)) / 2;
      const root = comp.reduce((best, id) => Math.hypot(nodes[id].x - bx, nodes[id].y - by) < Math.hypot(nodes[best].x - bx, nodes[best].y - by) ? id : best, comp[0]);
      const cx = nodes[root].x;
      const cy = nodes[root].y;
      const shells = /* @__PURE__ */ new Map();
      comp.forEach((id) => {
        const n = nodes[id];
        const key = Math.round(Math.hypot(n.x - cx, n.y - cy) / 4) * 4;
        if (!shells.has(key)) shells.set(key, []);
        shells.get(key).push(id);
      });
      shells.forEach((members, radius) => {
        if (radius === 0) {
          members.forEach((id) => {
            nodes[id].x = cx;
            nodes[id].y = cy;
            nodes[id].z = 0;
          });
          return;
        }
        const byAngle = members.slice().sort((a, b) => Math.atan2(nodes[a].y - cy, nodes[a].x - cx) - Math.atan2(nodes[b].y - cy, nodes[b].x - cx));
        const pts = spherePoints(byAngle.length).sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x));
        byAngle.forEach((id, i) => {
          nodes[id].x = cx + pts[i].x * radius;
          nodes[id].y = cy + pts[i].y * radius;
          nodes[id].z = pts[i].z * radius;
        });
      });
    });
  }
  function liftLayers(nodes, links, orientation = "down") {
    const { ids, adj } = visibleGraph(nodes, links);
    const vertical = orientation === "down" || orientation === "up";
    const lev = (id) => vertical ? nodes[id].y : nodes[id].x;
    const across = (id, v) => {
      if (v === void 0) return vertical ? nodes[id].x : nodes[id].y;
      if (vertical) nodes[id].x = v;
      else nodes[id].y = v;
    };
    components(ids, adj).forEach((comp) => {
      const values = comp.map((id) => across(id));
      const axis = (Math.min(...values) + Math.max(...values)) / 2;
      const rows = /* @__PURE__ */ new Map();
      comp.forEach((id) => {
        const key = Math.round(lev(id));
        if (!rows.has(key)) rows.set(key, []);
        rows.get(key).push(id);
      });
      rows.forEach((row) => {
        if (row.length === 1) {
          across(row[0], axis);
          nodes[row[0]].z = 0;
          return;
        }
        row.sort((a, b) => across(a) - across(b));
        const steps = row.slice(1).map((id, i) => across(id) - across(row[i]));
        const step = Math.max(...steps, DEFAULT_NODE_RADIUS * 2);
        const width = across(row[row.length - 1]) - across(row[0]) + step;
        const radius = width / (2 * Math.PI);
        const first = across(row[0]);
        row.forEach((id) => {
          const a = 2 * Math.PI * (across(id) - first + step / 2) / width;
          across(id, axis + Math.cos(a) * radius);
          nodes[id].z = Math.sin(a) * radius;
        });
      });
    });
  }
  function runLayout(name = "organic", nodes, links, opts = {}) {
    const random = opts.consistent ? seededRandom(1) : Math.random;
    const common = { tightness: opts.tightness, random, fixed: opts.fixed, top: opts.top, packing: opts.packing };
    const d3 = opts.dimensions === 3;
    const force3D = d3 && ["organic", "tweak", "structural"].includes(name);
    if (!force3D) Object.values(nodes).forEach((n) => {
      if (!n.hi && n.z) n.z = 0;
    });
    if (force3D) common.dimensions = 3;
    const result = runFlat(name, nodes, links, opts, common);
    if (d3 && (name === "radial" || name === "lens")) liftRings(nodes, links);
    if (d3 && (name === "hierarchy" || name === "sequential") && opts.mode !== "adaptive") liftLayers(nodes, links, opts.orientation);
    return result;
  }
  function runFlat(name, nodes, links, opts, common) {
    const layered = {
      level: opts.level,
      orientation: opts.orientation,
      orderBy: opts.orderBy,
      spacing: opts.spacing,
      stacking: opts.stacking,
      stretch: opts.stretch,
      stretchType: opts.stretchType
    };
    switch (name) {
      case "organic": {
        const adaptive = opts.mode === "adaptive" || opts.packing === "adaptive" || opts.packing === "none";
        return forceLayout(nodes, links, { ...common, packing: opts.packing === "adaptive" ? void 0 : opts.packing, adaptive, iterations: adaptive ? 120 : 300 });
      }
      case "tweak":
        return forceLayout(nodes, links, { ...common, adaptive: true, iterations: 60 });
      case "hierarchy":
        return layeredLayout(nodes, links, { ...common, ...layered, flatten: opts.flatten });
      case "sequential":
        if (opts.mode === "adaptive") return forceLayout(nodes, links, { ...common, adaptive: true, iterations: 60 });
        return layeredLayout(nodes, links, { ...common, ...layered, directed: !opts.level });
      case "radial":
        return radialLayout(nodes, links, common);
      case "lens":
        return lensLayout(nodes, links, common);
      case "structural":
        return structuralLayout(nodes, links, common);
      default:
        throw new Error(`Unknown layout name: ${name}`);
    }
  }
  function arrangeNodes(name, nodes, links, ids, opts = {}) {
    const list = ids.filter((id) => nodes[id] && !nodes[id].hi);
    if (list.length === 0) return;
    let cx = 0;
    let cy = 0;
    if (opts.position === "absolute") {
      cx = opts.x || 0;
      cy = opts.y || 0;
    } else {
      list.forEach((id) => {
        cx += nodes[id].x || 0;
        cy += nodes[id].y || 0;
      });
      cx /= list.length;
      cy /= list.length;
    }
    const tight = Math.min(10, Math.max(0, opts.tightness ?? 5));
    const step = DEFAULT_NODE_RADIUS * (2.2 + (10 - tight) * 0.15) * Math.max(...list.map((id) => nodes[id].e || 1));
    const viaLayout = (fn) => {
      const subset = {};
      list.forEach((id) => {
        subset[id] = { ...nodes[id] };
      });
      fn(subset);
      let sx = 0;
      let sy = 0;
      list.forEach((id) => {
        sx += subset[id].x;
        sy += subset[id].y;
      });
      sx /= list.length;
      sy /= list.length;
      list.forEach((id) => {
        nodes[id].x = cx + subset[id].x - sx;
        nodes[id].y = cy + subset[id].y - sy;
      });
    };
    if (name === "grid") {
      const shape = opts.gridShape;
      let cols = Math.ceil(Math.sqrt(list.length));
      if (shape && shape.columns) cols = Math.max(1, Math.min(list.length, shape.columns));
      else if (shape && shape.rows) cols = Math.max(1, Math.ceil(list.length / shape.rows));
      const rows = Math.ceil(list.length / cols);
      list.forEach((id, i) => {
        nodes[id].x = cx + (i % cols - (cols - 1) / 2) * step;
        nodes[id].y = cy + (Math.floor(i / cols) - (rows - 1) / 2) * step;
      });
    } else if (name === "circle") {
      const radius = list.length === 1 ? 0 : step * list.length / (2 * Math.PI);
      list.forEach((id, i) => {
        const a = i / list.length * Math.PI * 2;
        nodes[id].x = cx + Math.cos(a) * radius;
        nodes[id].y = cy + Math.sin(a) * radius;
      });
    } else if (name === "concentric") {
      const sorted = list.slice().sort((p, q) => (nodes[q].e || 1) - (nodes[p].e || 1));
      let i = 0;
      let ring = 0;
      while (i < sorted.length) {
        const radius = ring * step;
        const capacity = ring === 0 ? 1 : Math.max(1, Math.floor(2 * Math.PI * radius / step));
        const members = sorted.slice(i, i + capacity);
        members.forEach((id, j) => {
          const a = j / members.length * Math.PI * 2;
          nodes[id].x = cx + Math.cos(a) * radius;
          nodes[id].y = cy + Math.sin(a) * radius;
        });
        i += capacity;
        ring++;
      }
    } else if (name === "lens") {
      viaLayout((subset) => lensLayout(subset, links, opts));
    } else if (name === "sequential") {
      viaLayout((subset) => layeredLayout(subset, links, { ...opts, directed: !opts.top && !opts.level }));
    } else if (name === "radial") {
      viaLayout((subset) => radialLayout(subset, links, opts));
    } else {
      throw new Error(`Unknown arrangement: ${name}`);
    }
  }

  // src/engine/events.js
  var LEGACY_NAMES = {
    click: "click",
    dblclick: "double-click",
    contextmenu: "context-menu",
    mousedown: "pointer-down",
    touchdown: "pointer-down",
    hover: "hover",
    mousewheel: "wheel",
    dragstart: "drag-start",
    dragend: "drag-end",
    dragcomplete: "drag-end",
    dragover: "drag-over",
    keydown: "key-down",
    selectionchange: "selection-change",
    viewchange: "view-change",
    prechange: "prechange",
    progress: "progress",
    map: "map",
    change: "change",
    play: "play",
    pause: "pause",
    start: "start",
    end: "end",
    overview: "overview"
  };
  function legacyArgs(props) {
    if (!props || typeof props !== "object") return [];
    if ("id" in props || "x" in props) return [props.id ?? null, props.x, props.y, props.button, props.subItem];
    if ("type" in props) return [props.type];
    return [];
  }
  function createEmitter({ allowDuplicates = false } = {}) {
    const handlers = /* @__PURE__ */ new Map();
    const legacy = /* @__PURE__ */ new Map();
    function on(name, fn) {
      if (typeof fn !== "function") throw new TypeError(`on('${name}'): handler must be a function`);
      if (!handlers.has(name)) handlers.set(name, allowDuplicates ? [] : /* @__PURE__ */ new Set());
      if (allowDuplicates) handlers.get(name).push(fn);
      else handlers.get(name).add(fn);
    }
    function off(name, fn) {
      if (name === void 0) {
        handlers.clear();
        return;
      }
      if (fn === void 0) handlers.delete(name);
      else if (handlers.has(name)) {
        if (allowDuplicates) handlers.set(name, handlers.get(name).filter((handler) => handler !== fn));
        else handlers.get(name).delete(fn);
      }
    }
    function bind(name, fn) {
      const modern = name === "all" ? "all" : LEGACY_NAMES[name] || name;
      const wrapper = name === "all" ? ({ name: n, event }) => fn(n, ...legacyArgs(event)) : (props) => fn(...legacyArgs(props));
      if (!legacy.has(name)) legacy.set(name, /* @__PURE__ */ new Map());
      if (legacy.get(name).has(fn)) return;
      legacy.get(name).set(fn, wrapper);
      on(modern, wrapper);
    }
    function unbind(name, fn) {
      if (name === void 0) {
        legacy.forEach((m, n) => unbind(n));
        return;
      }
      const modern = name === "all" ? "all" : LEGACY_NAMES[name] || name;
      const map = legacy.get(name);
      if (!map) return;
      const fns = fn === void 0 ? [...map.keys()] : [fn];
      fns.forEach((f) => {
        off(modern, map.get(f));
        map.delete(f);
      });
    }
    function emit(name, props) {
      let prevented = !!(props && typeof props === "object" && props.defaultPrevented);
      let event = props;
      if (props && typeof props === "object") {
        event = { ...props, preventDefault: () => {
          prevented = true;
        } };
        Object.defineProperty(event, "defaultPrevented", {
          enumerable: true,
          get: () => prevented
        });
      }
      const call = (fn, arg, hasArgument = true) => {
        try {
          if (hasArgument) fn(arg);
          else fn();
        } catch (err) {
          setTimeout(() => {
            throw err;
          });
        }
      };
      [...handlers.get(name) || []].forEach((fn) => call(fn, event, props !== void 0));
      [...handlers.get("all") || []].forEach((fn) => call(fn, { name, event }));
      return prevented;
    }
    const count = (collection) => allowDuplicates ? collection?.length || 0 : collection?.size || 0;
    const has = (name) => count(handlers.get(name)) + count(handlers.get("all")) > 0;
    return { on, off, bind, unbind, emit, has, clear: () => {
      handlers.clear();
      legacy.clear();
    } };
  }

  // src/engine/exporters.js
  var esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  var num = (v) => Math.round(v * 100) / 100;
  var IDENTITY = [1, 0, 0, 1, 0, 0];
  var multiply = (m, n) => [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5]
  ];
  var apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  function arcToCubics(cx, cy, r, a0, a1) {
    const out = [];
    let sweep = a1 - a0;
    if (Math.abs(sweep) > Math.PI * 2) sweep = Math.sign(sweep) * Math.PI * 2;
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
    const step = sweep / n;
    const k = 4 / 3 * Math.tan(step / 4);
    let a = a0;
    for (let i = 0; i < n; i++) {
      const b = a + step;
      const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
      out.push([cx + r * (ca - k * sa), cy + r * (sa + k * ca), cx + r * (cb + k * sb), cy + r * (sb - k * cb), cx + r * cb, cy + r * sb]);
      a = b;
    }
    return { start: [cx + r * Math.cos(a0), cy + r * Math.sin(a0)], segments: out };
  }
  function createRecorder(measurer) {
    let path = [];
    let cur = [0, 0];
    let lineDash = [];
    const stack = [];
    const state = {
      fillStyle: "#000",
      strokeStyle: "#000",
      lineWidth: 1,
      globalAlpha: 1,
      lineDashOffset: 0,
      font: "10px sans-serif",
      textAlign: "start",
      textBaseline: "alphabetic",
      matrix: IDENTITY.slice()
    };
    const ctx = state;
    const pt = (x, y) => apply(state.matrix, x, y);
    Object.assign(ctx, {
      setTransform(a = 1, b = 0, c = 0, d = 1, e = 0, f = 0) {
        state.matrix = typeof a === "object" ? [a.a, a.b, a.c, a.d, a.e, a.f] : [a, b, c, d, e, f];
      },
      translate(x, y) {
        state.matrix = multiply(state.matrix, [1, 0, 0, 1, x, y]);
      },
      rotate(t) {
        state.matrix = multiply(state.matrix, [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0]);
      },
      scale(x, y) {
        state.matrix = multiply(state.matrix, [x, 0, 0, y, 0, 0]);
      },
      save() {
        stack.push({ ...state, matrix: state.matrix.slice(), lineDash: lineDash.slice() });
        ctx._onSave && ctx._onSave();
      },
      restore() {
        const s = stack.pop();
        if (!s) return;
        const { lineDash: ld, ...rest } = s;
        Object.assign(state, rest);
        lineDash = ld;
        ctx._onRestore && ctx._onRestore();
      },
      setLineDash(d) {
        lineDash = (d || []).slice();
      },
      getLineDash() {
        return lineDash.slice();
      },
      beginPath() {
        path = [];
      },
      moveTo(x, y) {
        cur = pt(x, y);
        path.push(["M", ...cur]);
      },
      lineTo(x, y) {
        cur = pt(x, y);
        path.push(["L", ...cur]);
      },
      quadraticCurveTo(cx, cy, x, y) {
        const [qx, qy] = pt(cx, cy);
        const [ex, ey] = pt(x, y);
        const [sx, sy] = cur;
        path.push(["C", sx + 2 / 3 * (qx - sx), sy + 2 / 3 * (qy - sy), ex + 2 / 3 * (qx - ex), ey + 2 / 3 * (qy - ey), ex, ey]);
        cur = [ex, ey];
      },
      bezierCurveTo(x1, y1, x2, y2, x, y) {
        const a = pt(x1, y1);
        const b = pt(x2, y2);
        const c = pt(x, y);
        path.push(["C", ...a, ...b, ...c]);
        cur = c;
      },
      closePath() {
        path.push(["Z"]);
      },
      rect(x, y, w, h) {
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y);
        ctx.lineTo(x + w, y + h);
        ctx.lineTo(x, y + h);
        ctx.closePath();
      },
      arc(x, y, r, a0, a1, ccw) {
        let end = a1;
        if (ccw && end > a0) end -= Math.PI * 2;
        if (!ccw && end < a0) end += Math.PI * 2;
        const { start, segments } = arcToCubics(x, y, r, a0, end);
        const s = pt(...start);
        path.push([path.length ? "L" : "M", ...s]);
        segments.forEach((seg) => {
          const a = pt(seg[0], seg[1]);
          const b = pt(seg[2], seg[3]);
          const c = pt(seg[4], seg[5]);
          path.push(["C", ...a, ...b, ...c]);
          cur = c;
        });
      },
      measureText(text) {
        measurer.font = state.font;
        return measurer.measureText(text);
      },
      createLinearGradient(x0, y0, x1, y1) {
        const [ax, ay] = pt(x0, y0);
        const [bx, by] = pt(x1, y1);
        const grad = { gradient: true, x0: ax, y0: ay, x1: bx, y1: by, stops: [], addColorStop(o, c) {
          grad.stops.push([o, c]);
        } };
        return grad;
      }
    });
    return { ctx, state, getPath: () => path, getDash: () => lineDash, pt };
  }
  function rgba(measurer, css) {
    measurer.fillStyle = "#000000";
    measurer.fillStyle = css;
    const v = measurer.fillStyle;
    if (v[0] === "#") return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16), 1];
    const m = v.match(/[\d.]+/g).map(Number);
    return [m[0], m[1], m[2], m[3] ?? 1];
  }
  function imageDataUrl(img, type = "image/png") {
    try {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth || img.width;
      c.height = img.naturalHeight || img.height;
      c.getContext("2d").drawImage(img, 0, 0);
      return c.toDataURL(type, 0.92);
    } catch {
      return null;
    }
  }
  function createSvgContext(width, height, measurer) {
    const { ctx, state, getPath, getDash } = createRecorder(measurer);
    const parts = [];
    const defs = [];
    const warnings = [];
    let clipId = null;
    const clipStack = [];
    let idSeq = 0;
    const d = () => getPath().map(([op, ...v]) => op + v.map(num).join(" ")).join("");
    const paint = (style) => {
      if (style && style.gradient) {
        const id = `g${++idSeq}`;
        defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${num(style.x0)}" y1="${num(style.y0)}" x2="${num(style.x1)}" y2="${num(style.y1)}">${style.stops.map(([o, c]) => `<stop offset="${num(o)}" stop-color="${esc(c)}"/>`).join("")}</linearGradient>`);
        return `url(#${id})`;
      }
      return esc(style);
    };
    const common = () => `${state.globalAlpha < 1 ? ` opacity="${num(state.globalAlpha)}"` : ""}${clipId ? ` clip-path="url(#${clipId})"` : ""}`;
    ctx._onSave = () => clipStack.push(clipId);
    ctx._onRestore = () => {
      clipId = clipStack.pop() ?? null;
    };
    Object.assign(ctx, {
      clearRect() {
      },
      fillRect(x, y, w, h) {
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.fill();
      },
      strokeRect(x, y, w, h) {
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.stroke();
      },
      fill() {
        parts.push(`<path d="${d()}" fill="${paint(state.fillStyle)}"${common()}/>`);
      },
      stroke() {
        const dash = getDash().length ? ` stroke-dasharray="${getDash().map(num).join(" ")}"` : "";
        parts.push(`<path d="${d()}" fill="none" stroke="${paint(state.strokeStyle)}" stroke-width="${num(state.lineWidth)}"${dash}${common()}/>`);
      },
      clip() {
        const id = `c${++idSeq}`;
        defs.push(`<clipPath id="${id}"><path d="${d()}"/></clipPath>`);
        clipId = id;
      },
      fillText(text, x, y) {
        const anchor = { center: "middle", centre: "middle", right: "end", end: "end" }[state.textAlign] || "start";
        const baseline = { middle: "central", top: "hanging", bottom: "text-after-edge" }[state.textBaseline] || "auto";
        const m = state.matrix;
        const transform = m.every((v, i) => v === IDENTITY[i]) ? "" : ` transform="matrix(${m.map(num).join(" ")})"`;
        parts.push(`<text x="${num(x)}" y="${num(y)}" fill="${paint(state.fillStyle)}" style="font:${esc(state.font)}" text-anchor="${anchor}" dominant-baseline="${baseline}"${transform}${common()}>${esc(text)}</text>`);
      },
      drawImage(img, x, y, w, h) {
        const url = img && img.src && img.src.startsWith("data:") ? img.src : img && imageDataUrl(img);
        if (!url) {
          warnings.push({ type: "image", message: `Image could not be embedded (cross-origin): ${img && img.src}` });
          return;
        }
        const [ax, ay] = apply(state.matrix, x, y);
        parts.push(`<image href="${esc(url)}" x="${num(ax)}" y="${num(ay)}" width="${num(w * state.matrix[0])}" height="${num(h * state.matrix[3])}" preserveAspectRatio="none"${common()}/>`);
      },
      toSvg() {
        return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${defs.length ? `<defs>${defs.join("")}</defs>` : ""}${parts.join("")}</svg>`;
      },
      warnings
    });
    return ctx;
  }
  var latin1 = (str) => Uint8Array.from(str, (c) => c.charCodeAt(0) & 255);
  var pdfString = (text) => `(${String(text).replace(/[^\x20-\xff]/g, "?").replace(/([\\()])/g, "\\$1")})`;
  function createPdfContext(width, height, measurer) {
    const { ctx, state, getPath, getDash } = createRecorder(measurer);
    const ops = [];
    const alphas = /* @__PURE__ */ new Map();
    const images = [];
    const warnings = [];
    const f = (v) => num(v);
    ops.push(`1 0 0 -1 0 ${height} cm`);
    const pathOps = () => getPath().map(([op, ...v]) => {
      if (op === "M") return `${f(v[0])} ${f(v[1])} m`;
      if (op === "L") return `${f(v[0])} ${f(v[1])} l`;
      if (op === "C") return `${v.map(f).join(" ")} c`;
      return "h";
    }).join("\n");
    const alphaOp = (a) => {
      const key = Math.round(Math.min(1, Math.max(0, a)) * 1e3) / 1e3;
      if (!alphas.has(key)) alphas.set(key, `GS${alphas.size}`);
      return `/${alphas.get(key)} gs`;
    };
    const colourOp = (style, stroke) => {
      let css = style;
      if (style && style.gradient) css = (style.stops[Math.floor(style.stops.length / 2)] || style.stops[0] || [0, "#000"])[1];
      const [r, g, b, a] = rgba(measurer, css);
      return { op: `${f(r / 255)} ${f(g / 255)} ${f(b / 255)} ${stroke ? "RG" : "rg"}`, a };
    };
    ctx._onSave = () => ops.push("q");
    ctx._onRestore = () => ops.push("Q");
    Object.assign(ctx, {
      clearRect() {
      },
      fillRect(x, y, w, h) {
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.fill();
      },
      strokeRect(x, y, w, h) {
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.stroke();
      },
      fill() {
        if (!getPath().length) return;
        const { op, a } = colourOp(state.fillStyle, false);
        ops.push(`q ${alphaOp(a * state.globalAlpha)} ${op}
${pathOps()}
f Q`);
      },
      stroke() {
        if (!getPath().length) return;
        const { op, a } = colourOp(state.strokeStyle, true);
        const dash = getDash().length ? `[${getDash().map(f).join(" ")}] 0 d` : "[] 0 d";
        ops.push(`q ${alphaOp(a * state.globalAlpha)} ${op} ${f(state.lineWidth)} w ${dash} 1 J 1 j
${pathOps()}
S Q`);
      },
      clip() {
        ops.push(`${pathOps()}
W n`);
      },
      fillText(text, x, y) {
        const size = parseFloat((state.font.match(/([\d.]+)px/) || [0, 10])[1]);
        const bold = /\bbold\b/.test(state.font);
        measurer.font = state.font;
        const w = measurer.measureText(text).width;
        let dx = 0;
        if (state.textAlign === "center" || state.textAlign === "centre") dx = -w / 2;
        else if (state.textAlign === "right" || state.textAlign === "end") dx = -w;
        let dy = 0;
        if (state.textBaseline === "middle") dy = size * 0.35;
        else if (state.textBaseline === "top" || state.textBaseline === "hanging") dy = size * 0.8;
        else if (state.textBaseline === "bottom") dy = -size * 0.2;
        const [px, py] = apply(state.matrix, x + dx, y + dy);
        const m = state.matrix;
        const { op, a } = colourOp(state.fillStyle, false);
        ops.push(`q ${alphaOp(a * state.globalAlpha)} ${op} BT /${bold ? "F2" : "F1"} ${f(size)} Tf ${f(m[0])} ${f(m[1])} ${f(-m[2])} ${f(-m[3])} ${f(px)} ${f(py)} Tm ${pdfString(text)} Tj ET Q`);
      },
      drawImage(img, x, y, w, h) {
        const name = `Im${images.length}`;
        images.push({ name, img });
        const [ax, ay] = apply(state.matrix, x, y);
        const sw = w * state.matrix[0];
        const sh = h * state.matrix[3];
        ops.push(`q ${alphaOp(state.globalAlpha)} ${f(sw)} 0 0 ${f(-sh)} ${f(ax)} ${f(ay + sh)} cm /${name} Do Q`);
      },
      warnings,
      /** Assembles the PDF. Images are re-encoded as JPEG (DCTDecode). */
      async toPdf() {
        const enc = new TextEncoder();
        const imageObjs = [];
        for (const { name, img } of images) {
          const url = imageDataUrl(img, "image/jpeg");
          if (!url) {
            warnings.push({ type: "image", message: `Image could not be embedded (cross-origin): ${img && img.src}` });
            continue;
          }
          const bytes = Uint8Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0));
          imageObjs.push({ name, bytes, w: img.naturalWidth || img.width, h: img.naturalHeight || img.height });
        }
        const content = ops.filter((o) => !imageObjs.length || !/\/Im\d+ Do/.test(o) || imageObjs.some((io) => o.includes(`/${io.name} Do`))).join("\n");
        const objects = [];
        objects.push(enc.encode("<< /Type /Catalog /Pages 2 0 R >>"));
        objects.push(enc.encode("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"));
        const gs = [...alphas].map(([a, n]) => `/${n} << /Type /ExtGState /ca ${a} /CA ${a} >>`).join(" ");
        const xobj = imageObjs.map((io, i) => `/${io.name} ${7 + i} 0 R`).join(" ");
        objects.push(enc.encode(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> /ExtGState << ${gs} >> /XObject << ${xobj} >> >> >>`));
        const contentBytes = latin1(content);
        objects.push({ head: enc.encode(`<< /Length ${contentBytes.length} >>
stream
`), body: contentBytes });
        objects.push(enc.encode("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"));
        objects.push(enc.encode("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"));
        imageObjs.forEach((io) => objects.push({
          head: enc.encode(`<< /Type /XObject /Subtype /Image /Width ${io.w} /Height ${io.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${io.bytes.length} >>
stream
`),
          body: io.bytes
        }));
        const chunks = [latin1("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")];
        let offset = chunks[0].length;
        const offsets = [];
        objects.forEach((obj, i) => {
          offsets.push(offset);
          const parts = obj.head ? [enc.encode(`${i + 1} 0 obj
`), obj.head, obj.body, enc.encode("\nendstream\nendobj\n")] : [enc.encode(`${i + 1} 0 obj
`), obj, enc.encode("\nendobj\n")];
          parts.forEach((p) => {
            chunks.push(p);
            offset += p.length;
          });
        });
        const xref = `xref
0 ${objects.length + 1}
0000000000 65535 f 
${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n 
`).join("")}`;
        chunks.push(enc.encode(`${xref}trailer
<< /Size ${objects.length + 1} /Root 1 0 R >>
startxref
${offset}
%%EOF
`));
        const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
        let at = 0;
        chunks.forEach((c) => {
          out.set(c, at);
          at += c.length;
        });
        return out;
      }
    });
    return ctx;
  }

  // src/engine/combos.js
  var asList2 = (v) => Array.isArray(v) ? v : v == null ? [] : [v];
  var isComboNode = (node) => !!(node && node._combo);
  function ancestors(nodes, id) {
    const out = [];
    let node = nodes[id];
    while (node && node.parentId != null && isComboNode(nodes[node.parentId])) {
      out.push(node.parentId);
      node = nodes[node.parentId];
    }
    return out;
  }
  function isNodeVisible(nodes, id) {
    const node = nodes[id];
    if (!node || node.hi) return false;
    return ancestors(nodes, id).every((p) => nodes[p]._combo.open && !nodes[p].hi);
  }
  function visibleEnd(nodes, id) {
    const chain = ancestors(nodes, id);
    for (let i = chain.length - 1; i >= 0; i--) {
      if (!nodes[chain[i]]._combo.open) return chain[i];
    }
    return id;
  }
  function descendants(nodes, comboId) {
    const out = [];
    Object.values(nodes).forEach((node) => {
      if (node.parentId === comboId) {
        out.push(node.id);
        if (isComboNode(node)) out.push(...descendants(nodes, node.id));
      }
    });
    return out;
  }
  function openRadius(nodes, combo) {
    let r = DEFAULT_NODE_RADIUS * (combo.e || 1);
    Object.values(combo._combo.offsets).forEach((o) => {
      const child = nodes[o.id];
      if (!child || child.hi) return;
      const cr = isComboNode(child) && child._combo.open ? openRadius(nodes, child) : DEFAULT_NODE_RADIUS * (child.e || 1);
      const labelPad = asList2(child.t).some((l) => l && typeof l.position === "string") ? DEFAULT_NODE_RADIUS * 0.6 : 0;
      r = Math.max(r, Math.hypot(o.dx, o.dy, o.dz || 0) + cr + labelPad + DEFAULT_NODE_RADIUS * 0.5);
    });
    return r;
  }
  function comboOffset(combo, child) {
    const o = { id: child.id, dx: (child.x || 0) - combo.x, dy: (child.y || 0) - combo.y };
    if (Number.isFinite(child.z) || Number.isFinite(combo.z)) o.dz = (child.z || 0) - (combo.z || 0);
    return o;
  }
  function syncChildren(nodes, comboId) {
    const combo = nodes[comboId];
    if (!isComboNode(combo)) return;
    Object.values(combo._combo.offsets).forEach((o) => {
      const child = nodes[o.id];
      if (!child) return;
      child.x = combo.x + o.dx;
      child.y = combo.y + o.dy;
      if (o.dz !== void 0 || Number.isFinite(combo.z)) child.z = (combo.z || 0) + (o.dz || 0);
      if (isComboNode(child)) syncChildren(nodes, child.id);
    });
  }
  function createComboApi(host) {
    let counter = 0;
    let revealed = [];
    function addChild(combo, child) {
      child.parentId = combo.id;
      combo._combo.offsets[child.id] = comboOffset(combo, child);
    }
    function removeChild(combo, child) {
      delete combo._combo.offsets[child.id];
      const parent = host.nodes()[combo.parentId];
      if (parent && isComboNode(parent)) addChild(parent, child);
      else delete child.parentId;
    }
    const api = {
      combine(definitions, options = {}) {
        const nodes = host.nodes();
        const created = asList2(definitions).map((def) => {
          const ids = asList2(def.ids).filter((id2) => nodes[id2]);
          if (ids.length === 0) return null;
          let id;
          do {
            id = `_combo_${++counter}`;
          } while (nodes[id]);
          const first = nodes[ids[0]];
          const avg = ids.reduce((acc, i) => ({ x: acc.x + (nodes[i].x || 0) / ids.length, y: acc.y + (nodes[i].y || 0) / ids.length }), { x: 0, y: 0 });
          const at = def.position === "first" ? { x: first.x || 0, y: first.y || 0 } : avg;
          const deep = ids.filter((i) => Number.isFinite(nodes[i].z));
          if (deep.length) at.z = def.position === "first" ? first.z || 0 : deep.reduce((sum, i) => sum + nodes[i].z, 0) / ids.length;
          const commonParent = ids.every((i) => nodes[i].parentId === first.parentId) ? first.parentId : void 0;
          const combo = {
            type: "node",
            id,
            x: at.x + (def.dx || 0),
            y: at.y + (def.dy || 0),
            ...at.z !== void 0 ? { z: at.z } : {},
            c: "#cfd8dc",
            b: "#90a4ae",
            e: Math.min(4, 1 + Math.sqrt(ids.length) * 0.35),
            t: def.label ?? "",
            d: def.d,
            ...def.style || {},
            // `glyph` replaces the counter glyph (null removes it); undefined keeps the default.
            _combo: { open: !!def.open, offsets: {}, openStyle: def.openStyle || {}, glyph: "glyph" in def ? def.glyph : void 0 }
          };
          nodes[id] = combo;
          if (commonParent != null && nodes[commonParent]) addChild(nodes[commonParent], combo);
          ids.forEach((childId) => {
            const child = nodes[childId];
            const oldParent = nodes[child.parentId];
            if (oldParent && isComboNode(oldParent)) delete oldParent._combo.offsets[childId];
            addChild(combo, child);
          });
          if (options.arrange !== "none") {
            const arrange = typeof options.arrange === "object" ? options.arrange : { name: options.arrange };
            arrangeChildren(combo, arrange.name, arrange);
          }
          return id;
        }).filter(Boolean);
        if (options.select) host.select(created);
        host.changed();
        return Promise.resolve(created);
      },
      uncombine(ids, options = {}) {
        const nodes = host.nodes();
        const run = (id) => {
          const combo = nodes[id];
          if (!isComboNode(combo)) return [];
          syncChildren(nodes, id);
          const children = Object.keys(combo._combo.offsets).map((c) => nodes[c]).filter(Boolean);
          children.forEach((child) => removeChild(combo, child));
          const parent = nodes[combo.parentId];
          if (parent && isComboNode(parent)) delete parent._combo.offsets[id];
          Object.values(host.links()).forEach((l) => {
            if (l.id1 === id || l.id2 === id) delete host.links()[l.id];
          });
          delete nodes[id];
          const freed2 = children.map((c) => c.id);
          if (options.full) children.filter(isComboNode).forEach((c) => freed2.push(...run(c.id)));
          return freed2;
        };
        const freed = asList2(ids).flatMap(run);
        if (options.select) host.select(freed.filter((id) => nodes[id]));
        host.changed();
        return Promise.resolve();
      },
      open(ids) {
        return setOpen(ids, true);
      },
      close(ids) {
        return setOpen(ids, false);
      },
      isOpen(id) {
        const node = host.nodes()[id];
        return isComboNode(node) && node._combo.open;
      },
      isCombo(ids, options = {}) {
        if (options.type === "link") return false;
        return asList2(ids).some((id) => isComboNode(host.nodes()[id]));
      },
      find(ids, options = {}) {
        const nodes = host.nodes();
        const one = (id) => {
          const chain = ancestors(nodes, id);
          if (chain.length === 0) return null;
          return options.parent === "first" ? chain[0] : chain[chain.length - 1];
        };
        return Array.isArray(ids) ? ids.map(one) : one(ids);
      },
      info(id) {
        const nodes = host.nodes();
        if (!isComboNode(nodes[id])) return null;
        const inside = new Set(descendants(nodes, id));
        return {
          nodes: [...inside].filter((c) => nodes[c].parentId === id).map((c) => nodes[c]),
          links: Object.values(host.links()).filter((l) => inside.has(l.id1) && inside.has(l.id2))
        };
      },
      reveal(ids) {
        if (ids !== void 0) {
          revealed = asList2(ids).filter((id) => host.links()[id]);
          host.render();
        }
        return revealed.slice();
      },
      transfer(ids, comboId, options = {}) {
        const nodes = host.nodes();
        const target = comboId == null ? null : nodes[comboId];
        if (comboId != null && !isComboNode(target)) return Promise.reject(new Error(`transfer: ${comboId} is not a combo`));
        asList2(ids).forEach((id) => {
          const node = nodes[id];
          if (!node || id === comboId || target && ancestors(nodes, comboId).includes(id)) return;
          const old = nodes[node.parentId];
          if (old && isComboNode(old)) {
            syncChildren(nodes, old.id);
            delete old._combo.offsets[id];
          }
          delete node.parentId;
          if (target) {
            if (!target._combo.open) {
              node.x = target.x;
              node.y = target.y;
            }
            addChild(target, node);
          }
        });
        if (target && options.arrange !== "none") {
          const arrange = typeof options.arrange === "object" ? options.arrange : { name: options.arrange };
          arrangeChildren(target, arrange.name, arrange);
        }
        host.changed();
        return Promise.resolve();
      },
      arrange(ids, options = {}) {
        asList2(ids).forEach((id) => {
          const combo = host.nodes()[id];
          if (isComboNode(combo)) arrangeChildren(combo, options.name, options);
        });
        host.render();
        return Promise.resolve();
      }
    };
    function arrangeChildren(combo, name, opts = {}) {
      const nodes = host.nodes();
      const ids = Object.keys(combo._combo.offsets);
      const arrangement = name || (host.comboShape && host.comboShape() === "rectangle" ? "grid" : "lens");
      if (arrangement === "none" || ids.length === 0) return;
      syncChildren(nodes, combo.id);
      arrangeNodes(arrangement, nodes, host.links(), ids, { ...opts, position: "absolute", x: combo.x, y: combo.y, tightness: opts.tightness ?? 8 });
      ids.forEach((id) => {
        const o = combo._combo.offsets[id];
        o.dx = nodes[id].x - combo.x;
        o.dy = nodes[id].y - combo.y;
        if (o.dz !== void 0) {
          o.dz = 0;
          nodes[id].z = combo.z || 0;
        }
      });
    }
    function setOpen(ids, open) {
      const nodes = host.nodes();
      asList2(ids).forEach((id) => {
        const combo = nodes[id];
        if (!isComboNode(combo)) return;
        combo._combo.open = open;
        syncChildren(nodes, id);
      });
      host.changed();
      return Promise.resolve();
    }
    return { api, revealed: () => revealed };
  }

  // src/engine/map.js
  var import_meta = {};
  function assetsBase(host) {
    const configured = host.assets && host.assets();
    if (configured) return configured.replace(/\/?$/, "/");
    try {
      return new URL("../../assets/", import_meta.url).href;
    } catch {
      return null;
    }
  }
  var bundledLeaflet = null;
  function loadBundledLeaflet(host) {
    if (bundledLeaflet) return bundledLeaflet;
    const base2 = assetsBase(host);
    if (!base2) return Promise.reject(new Error("map().show(): set GraphNexus.paths({ assets }) so the bundled Leaflet can be found, or supply Leaflet yourself"));
    const dir = `${base2}vendor/leaflet/`;
    if (!document.querySelector("link[data-graph-nexus-leaflet]")) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = `${dir}leaflet.css`;
      css.dataset.graphNexusLeaflet = "";
      document.head.appendChild(css);
    }
    const viaScript = () => new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = `${dir}leaflet.js`;
      tag.onload = () => window.L ? resolve(window.L) : reject(new Error("Leaflet script loaded without defining L"));
      tag.onerror = () => reject(new Error(`Could not load ${tag.src}`));
      document.head.appendChild(tag);
    });
    bundledLeaflet = import(
      /* webpackIgnore: true */
      `${dir}leaflet-src.esm.js`
    ).then((mod) => mod.default || mod, viaScript);
    bundledLeaflet.catch(() => {
      bundledLeaflet = null;
    });
    return bundledLeaflet;
  }
  var DEFAULT_TILES = {
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors"
  };
  function createMapMode(host) {
    let settings = { animate: true, padding: 20, tiles: DEFAULT_TILES, time: 800, transition: "restore" };
    let leafletMap = null;
    let mapDiv = null;
    let shown = false;
    let savedView = null;
    const L = () => settings.leaflet || (typeof window !== "undefined" ? window.L : void 0);
    function located() {
      return Object.values(host.nodes()).filter((n) => n.pos && Number.isFinite(n.pos.lat) && Number.isFinite(n.pos.lng));
    }
    const api = {
      isShown: () => shown,
      leafletMap: () => leafletMap,
      options(next) {
        if (next === void 0) return { ...settings };
        settings = { ...settings, ...next };
        if (shown && "tiles" in next) {
          api.hide();
          return api.show();
        }
        return Promise.resolve();
      },
      show() {
        if (shown) return Promise.resolve();
        const supplied = L();
        return (supplied ? Promise.resolve(supplied) : loadBundledLeaflet(host)).then((leaflet) => {
          if (shown || host.isDestroyed && host.isDestroyed()) return;
          savedView = host.saveView ? host.saveView() : null;
          host.emit("map", { type: "showstart" });
          if (getComputedStyle(host.container).position === "static") host.container.style.position = "relative";
          mapDiv = document.createElement("div");
          Object.assign(mapDiv.style, { position: "absolute", inset: "0", zIndex: "0" });
          host.container.insertBefore(mapDiv, host.canvas);
          Object.assign(host.canvas.style, { position: "relative", zIndex: "1" });
          leafletMap = leaflet.map(mapDiv, { zoomControl: false, attributionControl: !!settings.tiles, maxZoom: 19 });
          if (settings.tiles) {
            const tiles = typeof settings.tiles === "string" ? { url: settings.tiles } : settings.tiles;
            leaflet.tileLayer(tiles.url, tiles).addTo(leafletMap);
          }
          const pts = located().map((n) => [n.pos.lat, n.pos.lng]);
          if (pts.length) leafletMap.fitBounds(pts, { padding: [settings.padding, settings.padding], animate: false, maxZoom: 16 });
          else leafletMap.setView([0, 0], 2);
          leafletMap.on("move zoom", host.render);
          shown = true;
          host.render();
          host.emit("map", { type: "showend" });
        });
      },
      hide() {
        if (!shown) return Promise.resolve();
        host.emit("map", { type: "hidestart" });
        leafletMap.remove();
        mapDiv.remove();
        leafletMap = null;
        mapDiv = null;
        shown = false;
        const transition = { animate: settings.animate !== false, time: settings.time };
        if (settings.transition === "layout" || !savedView || !host.restoreView) host.fit(transition);
        else host.restoreView(savedView, transition);
        savedView = null;
        host.emit("map", { type: "hideend" });
        return Promise.resolve();
      },
      /** View (container pixel) coordinates -> { lat, lng }. */
      mapCoordinates(x, y) {
        if (!shown) return null;
        const ll = leafletMap.containerPointToLatLng([x, y]);
        return { lat: ll.lat, lng: ll.lng };
      },
      /** { lat, lng } -> view coordinates. */
      viewCoordinates(lat, lng) {
        if (!shown) return null;
        const p = leafletMap.latLngToContainerPoint([lat, lng]);
        return { x: p.x, y: p.y };
      }
    };
    return {
      api,
      isShown: () => shown,
      /** Screen position of a node, or null when it has no `pos`. */
      project(node) {
        if (!node.pos) return null;
        return api.viewCoordinates(node.pos.lat, node.pos.lng);
      },
      moveNodeTo(node, x, y) {
        node.pos = api.mapCoordinates(x, y);
      },
      panBy(dx, dy) {
        leafletMap.panBy([-dx, -dy], { animate: false });
      },
      /** Wheel zoom: fractional, proportional to the wheel delta, so trackpads stay smooth. */
      zoomAt(x, y, delta) {
        if (!delta) return;
        const step = Math.max(-1, Math.min(1, -delta / 200));
        leafletMap.setZoomAround([x, y], leafletMap.getZoom() + step, { animate: false });
      },
      zoomBy(step) {
        leafletMap.setZoom(leafletMap.getZoom() + step);
      },
      fit() {
        const pts = located().map((n) => [n.pos.lat, n.pos.lng]);
        if (pts.length) leafletMap.fitBounds(pts, { padding: [settings.padding, settings.padding], maxZoom: 16, animate: settings.animate !== false, duration: (settings.time ?? 800) / 1e3 });
      }
    };
  }

  // src/engine/decorations.js
  var COMPASS = { n: [0, -1], ne: [0.7071, -0.7071], e: [1, 0], se: [0.7071, 0.7071], s: [0, 1], sw: [-0.7071, 0.7071], w: [-1, 0], nw: [-0.7071, -0.7071] };
  var DONUT_COLOURS = ["#e53935", "#1e88e5", "#43a047", "#fdd835", "#8e24aa", "#fb8c00", "#00acc1", "#6d4c41"];
  var asList3 = (v) => Array.isArray(v) ? v : v == null ? [] : [v];
  function boxSpacing(value, fallback = 0) {
    if (value == null) return { top: fallback, right: fallback, bottom: fallback, left: fallback };
    if (typeof value === "number") return { top: value, right: value, bottom: value, left: value };
    const list = typeof value === "string" ? value.trim().split(/\s+/).map(Number) : Array.isArray(value) ? value : null;
    if (list) {
      const [a, b = a, c = a, d = b] = list.map((v) => v ?? 0);
      return { top: a, right: b, bottom: c, left: d };
    }
    return { top: value.top ?? fallback, right: value.right ?? fallback, bottom: value.bottom ?? fallback, left: value.left ?? fallback };
  }
  function cornerRadii(value) {
    if (value == null) return [0, 0, 0, 0];
    if (typeof value === "number") return [value, value, value, value];
    const list = typeof value === "string" ? value.trim().split(/\s+/).map(Number) : Array.isArray(value) ? value : null;
    if (list) {
      const [a, b = a, c = a, d = b] = list.map((v) => v ?? 0);
      return [a, b, c, d];
    }
    return [value.topLeft || 0, value.topRight || 0, value.bottomRight || 0, value.bottomLeft || 0];
  }
  function roundRectPath(g, x, y, w, h, radii = [0, 0, 0, 0]) {
    const max = Math.min(w, h) / 2;
    const [tl, tr, br, bl] = radii.map((r) => Math.max(0, Math.min(r, max)));
    const k = 0.5523;
    g.moveTo(x + tl, y);
    g.lineTo(x + w - tr, y);
    if (tr) g.bezierCurveTo(x + w - tr + tr * k, y, x + w, y + tr - tr * k, x + w, y + tr);
    g.lineTo(x + w, y + h - br);
    if (br) g.bezierCurveTo(x + w, y + h - br + br * k, x + w - br + br * k, y + h, x + w - br, y + h);
    g.lineTo(x + bl, y + h);
    if (bl) g.bezierCurveTo(x + bl - bl * k, y + h, x, y + h - bl + bl * k, x, y + h - bl);
    g.lineTo(x, y + tl);
    if (tl) g.bezierCurveTo(x, y + tl - tl * k, x + tl - tl * k, y, x + tl, y);
    g.closePath();
  }
  function truncate(text, opts) {
    const max = opts && opts.maxLength;
    if (!max || typeof text !== "string" || text.length <= max) return text;
    return `${text.slice(0, Math.max(0, max - 3))}...`;
  }
  var font = (px, family, bold) => `${bold ? "bold " : ""}${px}px ${family || "sans-serif"}`;
  function drawDonut(g, donut, p, r, scale) {
    const values = asList3(donut.v).filter((v) => v > 0);
    const total = values.reduce((s, v) => s + v, 0);
    if (!total) return 0;
    const width = (donut.w ?? 10) * scale;
    const gap = (donut.bw ?? 2) * scale;
    const ringR = r + gap + width / 2;
    let a = -Math.PI / 2;
    values.forEach((v, i) => {
      const span = v / total * Math.PI * 2;
      g.beginPath();
      g.arc(p.x, p.y, ringR, a, a + span);
      g.strokeStyle = donut.c && donut.c[i] || DONUT_COLOURS[i % DONUT_COLOURS.length];
      g.lineWidth = width;
      g.stroke();
      a += span;
    });
    if (gap > 0) {
      g.strokeStyle = donut.b || "#ffffff";
      g.lineWidth = gap;
      g.beginPath();
      g.arc(p.x, p.y, r + gap / 2, 0, Math.PI * 2);
      g.stroke();
      if (values.length > 1) {
        let s = -Math.PI / 2;
        values.forEach((v) => {
          g.beginPath();
          g.moveTo(p.x + Math.cos(s) * r, p.y + Math.sin(s) * r);
          g.lineTo(p.x + Math.cos(s) * (r + gap + width), p.y + Math.sin(s) * (r + gap + width));
          g.stroke();
          s += v / total * Math.PI * 2;
        });
      }
    }
    return gap + width;
  }
  function glyphPosition(glyph, i, p, r, scale) {
    if (typeof glyph.p === "number") {
      const a = (glyph.p - 90) * Math.PI / 180;
      const dist = glyph.r != null ? glyph.r * scale : r;
      return { x: p.x + Math.cos(a) * dist, y: p.y + Math.sin(a) * dist };
    }
    const dir = COMPASS[glyph.p] || [COMPASS.ne, COMPASS.se, COMPASS.sw, COMPASS.nw][i % 4];
    return { x: p.x + dir[0] * r, y: p.y + dir[1] * r };
  }
  function drawGlyph(g, glyph, x, y, gr, env) {
    if (!glyph) return;
    let radius = gr;
    if (glyph.a) {
      radius *= 1 + 0.15 * Math.sin((env.now || 0) / 180);
      if (env.onAnimated) env.onAnimated();
    }
    const text = glyph.t != null ? String(glyph.t).slice(0, glyph.w ? 25 : 4) : "";
    const fb = glyph.fb !== false;
    const fontPx = radius * (text.length > 2 && !glyph.w ? 0.9 : 1.2);
    const family = glyph.ff || env.fontFamily;
    const img = glyph.u ? env.imageFor(glyph.u) : null;
    const iconOnly = !glyph.c && (glyph.u || glyph.fi);
    let half = radius;
    if (glyph.w && text) {
      g.font = font(fontPx, family, fb);
      half = Math.max(radius, g.measureText(text).width / 2 + radius * 0.6);
    }
    if (!iconOnly) {
      g.beginPath();
      if (half > radius) roundRectPath(g, x - half, y - radius, half * 2, radius * 2, [radius, radius, radius, radius]);
      else g.arc(x, y, radius, 0, Math.PI * 2);
      g.fillStyle = glyph.c || "#e53935";
      g.fill();
      if (glyph.b) {
        g.strokeStyle = glyph.b;
        g.lineWidth = Math.max(1, radius * 0.15);
        g.stroke();
      }
    }
    const inner = iconOnly ? radius : radius * 0.7;
    if (img && typeof g.drawImage === "function") {
      g.drawImage(img, x - inner, y - inner, inner * 2, inner * 2);
    } else if (glyph.fi && glyph.fi.t != null) {
      const ch = typeof glyph.fi.t === "number" ? String.fromCodePoint(glyph.fi.t) : String(glyph.fi.t);
      g.fillStyle = glyph.fi.c || (iconOnly ? "#000" : "#fff");
      g.font = `${inner * 1.6}px ${glyph.fi.ff || env.iconFontFamily || "sans-serif"}`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(ch, x, y);
    } else if (text) {
      g.fillStyle = glyph.fc || "#ffffff";
      g.font = font(fontPx, family, fb);
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(text, x, y);
    }
  }
  function drawBubble(g, bubble, ax, ay, scale, env) {
    if (!bubble || bubble.t == null) return;
    const fs = (bubble.fs || 14) * scale;
    if (fs < 2) return;
    const text = String(bubble.t);
    g.font = font(fs, bubble.ff || env.fontFamily, bubble.fb);
    const pad2 = fs * 0.5;
    const glyphW = bubble.g ? fs * 1.2 : 0;
    const w = g.measureText(text).width + pad2 * 2 + glyphW;
    const h = fs * 1.6;
    const dir = bubble.p || "ne";
    const right = dir === "ne" || dir === "se";
    const up = dir === "ne" || dir === "nw";
    const tail = fs * 0.8;
    const bx = right ? ax + tail * 0.3 : ax - tail * 0.3 - w;
    const by = up ? ay - tail - h : ay + tail;
    g.beginPath();
    roundRectPath(g, bx, by, w, h, [h / 3, h / 3, h / 3, h / 3]);
    g.fillStyle = bubble.c || "#ffffff";
    g.fill();
    g.strokeStyle = bubble.b || "#9e9e9e";
    g.lineWidth = Math.max(1, scale);
    g.stroke();
    const tx = right ? bx + h / 3 : bx + w - h / 3;
    const ty = up ? by + h : by;
    g.beginPath();
    g.moveTo(tx - tail * 0.3, ty);
    g.lineTo(ax, ay);
    g.lineTo(tx + tail * 0.3, ty);
    g.fillStyle = bubble.c || "#ffffff";
    g.fill();
    g.stroke();
    if (bubble.g) drawGlyph(g, bubble.g, bx + pad2 + glyphW / 2 - fs * 0.1, by + h / 2, fs * 0.5, env);
    g.fillStyle = bubble.fc || "#000000";
    g.font = font(fs, bubble.ff || env.fontFamily, bubble.fb);
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.fillText(text, bx + pad2 + glyphW, by + h / 2);
  }
  function labelLines(g, text, maxWidth, wrap) {
    const hard = String(text).split(/\r\n|\r|\n/);
    if (wrap !== "normal" || !maxWidth) return hard;
    const out = [];
    hard.forEach((line) => {
      let cur = "";
      line.split(" ").forEach((word) => {
        const next = cur ? `${cur} ${word}` : word;
        if (cur && g.measureText(next).width > maxWidth) {
          out.push(cur);
          cur = word;
        } else cur = next;
      });
      out.push(cur);
    });
    return out;
  }
  function measureLabel(g, label, node, scale, env, nodeW, nodeH) {
    const fsWorld = label.fs === "auto" ? null : label.fs ?? node.fs ?? 14;
    const family = label.ff || node.ff || env.fontFamily;
    const bold = label.fb ?? node.fb;
    const pad2 = label.padding == null && (label.fi || label.t != null) ? { top: 2, right: 2, bottom: 0, left: 2 } : boxSpacing(label.padding, 0);
    const margin = boxSpacing(label.margin, 0);
    const maxW = label.maxWidth != null ? label.maxWidth : null;
    let fs;
    let lines;
    if (label.fi) {
      fs = (fsWorld ?? Math.min(nodeW, nodeH) * 0.5) * scale;
      lines = [typeof label.fi.t === "number" ? String.fromCodePoint(label.fi.t) : String(label.fi.t)];
    } else {
      const text = env.truncate(String(label.t ?? ""));
      if (fsWorld == null) {
        const boxW = (maxW ?? nodeW * 0.8) * scale;
        const boxH = (label.maxHeight ?? nodeH * 0.6) * scale;
        g.font = font(100, family, bold);
        const widest = Math.max(...text.split(/\n/).map((l) => g.measureText(l).width / 100), 0.01);
        const count = text.split(/\n/).length;
        fs = Math.max(1, Math.min(boxW / widest, boxH / (count * 1.2)));
      } else fs = fsWorld * scale;
      g.font = font(fs, family, bold);
      lines = labelLines(g, text, maxW != null ? maxW * scale : label.minWidth && label.minWidth !== "stretch" ? label.minWidth * scale : null, label.textWrap);
    }
    if (!label.fi) g.font = font(fs, family, bold);
    else g.font = `${fs}px ${label.fi.ff || env.iconFontFamily || "sans-serif"}`;
    const textW = Math.max(...lines.map((l) => g.measureText(l).width), 0);
    const textH = label.fi ? fs : lines.length * fs * 1.2;
    let w = textW + (pad2.left + pad2.right) * scale;
    let h = textH + (pad2.top + pad2.bottom) * scale;
    if (label.minWidth === "stretch") w = Math.max(w, nodeW * scale);
    else if (label.minWidth) w = Math.max(w, label.minWidth * scale);
    if (label.minHeight === "stretch") h = Math.max(h, nodeH * scale);
    else if (label.minHeight) h = Math.max(h, label.minHeight * scale);
    if (maxW != null) w = Math.min(w, maxW * scale);
    if (label.maxHeight != null) h = Math.min(h, label.maxHeight * scale);
    const draw = (x, y) => {
      const fbc = label.fbc ?? node.fbc;
      const bw = label.b ? (label.bw ?? 4) * scale : 0;
      if (fbc || label.b) {
        g.beginPath();
        roundRectPath(g, x, y, w, h, cornerRadii(label.borderRadius).map((r) => r * scale));
        if (fbc) {
          g.fillStyle = fbc;
          g.fill();
        }
        if (label.b) {
          g.strokeStyle = label.b;
          g.lineWidth = bw;
          g.stroke();
        }
      }
      const align = label.textAlignment && label.textAlignment.horizontal || "centre";
      const valign = label.textAlignment && label.textAlignment.vertical || "middle";
      const innerX = x + pad2.left * scale;
      const innerW = w - (pad2.left + pad2.right) * scale;
      const innerY = y + pad2.top * scale;
      const innerH = h - (pad2.top + pad2.bottom) * scale;
      let ty = valign === "top" ? innerY : valign === "bottom" ? innerY + innerH - textH : innerY + (innerH - textH) / 2;
      ty += (env.labelOffset || 0) * scale;
      g.fillStyle = label.fi ? label.fi.c || label.fc || node.fc || "#000" : label.fc || node.fc || "#000";
      g.textBaseline = "middle";
      g.textAlign = align === "left" ? "left" : align === "right" ? "right" : "center";
      const tx = align === "left" ? innerX : align === "right" ? innerX + innerW : innerX + innerW / 2;
      if (label.fi) g.font = `${fs}px ${label.fi.ff || env.iconFontFamily || "sans-serif"}`;
      else g.font = font(fs, family, bold);
      const lineH = label.fi ? fs : fs * 1.2;
      lines.forEach((line, i) => g.fillText(line, tx, ty + (i + 0.5) * lineH));
    };
    return { w, h, margin, draw, fs };
  }
  function insideRows(entries) {
    const rows = [];
    const byVertical = /* @__PURE__ */ new Map();
    let last = null;
    entries.forEach((e) => {
      const v = e.label.position && e.label.position.vertical;
      let row;
      if (v === "inherit" && last) row = last;
      else if (v != null && v !== "inherit" && byVertical.has(v)) row = byVertical.get(v);
      else {
        row = { v: v === "inherit" ? void 0 : v, items: [] };
        rows.push(row);
        if (row.v != null) byVertical.set(row.v, row);
      }
      row.items.push(e);
      last = row;
    });
    return rows;
  }
  var outerW = (m, scale) => m.w + (m.margin.left + m.margin.right) * scale;
  var outerH = (m, scale) => m.h + (m.margin.top + m.margin.bottom) * scale;
  var rowHeight = (row, scale) => Math.max(0, ...row.items.map((e) => outerH(e.m, scale)));
  function placeInside(entries, W, H, scale) {
    const out = [];
    const placeRow = (row, top2) => {
      const height = rowHeight(row, scale);
      const segments = [];
      row.items.forEach((e, i) => {
        const h = e.label.position && e.label.position.horizontal;
        if (i === 0 || h != null) segments.push({ h, items: [] });
        segments[segments.length - 1].items.push(e);
      });
      let bottom = top2 + height;
      segments.forEach((seg) => {
        const width = seg.items.reduce((sum, e) => sum + outerW(e.m, scale), 0);
        let x = seg.h === "left" ? 0 : seg.h === "right" ? W - width : typeof seg.h === "number" ? seg.h * scale : (W - width) / 2;
        seg.items.forEach((e) => {
          const { m } = e;
          const mg = m.margin;
          let y;
          if (row.v === "bottom") y = top2 + height - mg.bottom * scale - m.h;
          else if (row.v === "top" || typeof row.v === "number") y = top2 + mg.top * scale;
          else y = top2 + (height - m.h) / 2 + (mg.top - mg.bottom) * scale / 2;
          out.push({ e, x: x + mg.left * scale, y });
          x += outerW(m, scale);
          bottom = y + m.h + mg.bottom * scale;
        });
      });
      return bottom;
    };
    const lead = [];
    let cursor = null;
    insideRows(entries).forEach((row) => {
      const { v } = row;
      if (v === "top") cursor = placeRow(row, 0);
      else if (v === "bottom") placeRow(row, H - rowHeight(row, scale));
      else if (v === "middle") cursor = placeRow(row, (H - rowHeight(row, scale)) / 2);
      else if (typeof v === "number") cursor = placeRow(row, v * scale);
      else if (cursor != null) cursor = placeRow(row, cursor);
      else lead.push(row);
    });
    let top = (H - lead.reduce((sum, row) => sum + rowHeight(row, scale), 0)) / 2;
    lead.forEach((row) => {
      placeRow(row, top);
      top += rowHeight(row, scale);
    });
    return out;
  }
  function labelsSize(g, node, env) {
    const labels = asList3(node.t).map((l) => typeof l === "string" ? { t: l } : l).filter((l) => l && typeof l.position !== "string");
    const entries = labels.map((l) => ({ label: l, m: measureLabel(g, { ...l, fs: l.fs === "auto" ? 14 : l.fs }, node, 1, env, 56, 56) }));
    const rows = insideRows(entries).filter((row) => typeof row.v !== "number");
    const w = Math.max(0, ...rows.map((row) => row.items.reduce((sum, e) => sum + outerW(e.m, 1), 0)));
    const h = rows.reduce((sum, row) => sum + rowHeight(row, 1), 0);
    return { w: Math.max(node.minWidth ?? 56, w + 8), h: Math.max(node.minHeight ?? 56, h + 8) };
  }
  function drawLabelObjects(g, node, p, half, scale, env, edgePad = 0) {
    const nodeW = half.w * 2 / scale;
    const nodeH = half.h * 2 / scale;
    const measured = asList3(node.t).map((label, index) => ({ label, index })).filter(({ label }) => label && typeof label === "object").map((e) => ({ ...e, m: measureLabel(g, e.label, node, scale, env, nodeW, nodeH) }));
    const inside = measured.filter(({ label }) => typeof label.position !== "string");
    const outside = measured.filter(({ label }) => typeof label.position === "string");
    const readable = ({ label, m }) => !(label.t != null || label.fi) || m.fs >= env.minLabelPx;
    const boxes = [];
    const draw = (e, x, y) => {
      e.m.draw(x, y);
      boxes.push({ index: e.index, x, y, w: e.m.w, h: e.m.h });
    };
    placeInside(inside, half.w * 2, half.h * 2, scale).sort((a, b) => a.e.index - b.e.index).forEach(({ e, x, y }) => {
      if (readable(e)) draw(e, p.x - half.w + x, p.y - half.h + y);
    });
    const offsets = {};
    outside.forEach((e) => {
      const { label, m } = e;
      if (!readable(e)) return;
      const dir = COMPASS[label.position] || COMPASS.s;
      const key = label.position;
      const extra = offsets[key] || 0;
      const gapX = dir[0] * (m.margin.left + m.margin.right) * scale;
      const gapY = dir[1] * (m.margin.top + m.margin.bottom) * scale;
      let x = p.x + dir[0] * (half.w + edgePad) + gapX - m.w / 2 + dir[0] * m.w / 2;
      let y = p.y + dir[1] * (half.h + edgePad) + gapY - m.h / 2 + dir[1] * m.h / 2;
      if (dir[0] === 0) y += dir[1] * extra;
      else x += dir[0] * extra;
      draw(e, x, y);
      offsets[key] = extra + (dir[0] === 0 ? m.h : m.w);
    });
    return boxes;
  }
  function drawTextBox(g, text, x, y, style, scale, env, angle = 0) {
    const str = env.truncate(String(text));
    const fs = (style.fs || 14) * scale;
    if (!str || fs < env.minLabelPx) return;
    g.font = font(fs, style.ff || env.fontFamily, style.fb);
    const lines = str.split(/\r\n|\r|\n/);
    const w = Math.max(...lines.map((l) => g.measureText(l).width));
    const h = lines.length * fs * 1.2;
    const rotate = angle && typeof g.rotate === "function";
    if (rotate) {
      g.save();
      g.translate(x, y);
      g.rotate(angle);
      x = 0;
      y = 0;
    }
    g.fillStyle = style.fbc || "rgba(255,255,255,0.85)";
    g.fillRect(x - w / 2 - 2, y - h / 2, w + 4, h);
    g.fillStyle = style.fc || "#333";
    g.textAlign = "center";
    g.textBaseline = "middle";
    lines.forEach((line, i) => g.fillText(line, x, y - h / 2 + (i + 0.5) * fs * 1.2));
    if (rotate) g.restore();
  }
  function drawBackground(g, size, options) {
    const stops = options.gradient && asList3(options.gradient.stops);
    if (stops && stops.length) {
      const grad = typeof g.createLinearGradient === "function" ? g.createLinearGradient(0, 0, 0, size.h) : null;
      if (grad) {
        stops.forEach((s) => grad.addColorStop(Math.min(1, Math.max(0, s.r)), s.c));
        g.fillStyle = grad;
      } else g.fillStyle = stops[0].c;
    } else g.fillStyle = options.backColour || options.backgroundColour || "#ffffff";
    g.fillRect(0, 0, size.w, size.h);
  }
  function drawBands(g, size, options, worldToScreenX, scale, env) {
    const config = options.bands;
    if (!config || !config.bands) return;
    config.bands.forEach((band, i) => {
      const w = (band.w ?? 100) * scale;
      const x = worldToScreenX(band.x ?? 0) - w / 2;
      g.fillStyle = band.c || (i % 2 ? "#f0f0f0" : "#e6e6e6");
      g.fillRect(x, 0, w, size.h);
      if (!band.t) return;
      let fs = band.fs ?? 20;
      g.font = font(fs, band.ff || env.fontFamily, band.fb);
      const tw = g.measureText(band.t).width;
      if (tw > w * 0.9) {
        fs *= w * 0.9 / tw;
        g.font = font(fs, band.ff || env.fontFamily, band.fb);
      }
      g.fillStyle = band.fc || "#bdbdbd";
      g.textAlign = "center";
      g.textBaseline = "middle";
      if (config.top !== false) g.fillText(band.t, x + w / 2, fs);
      if (config.bottom) g.fillText(band.t, x + w / 2, size.h - fs);
    });
  }
  function drawWatermark(g, size, wm, env) {
    if (!wm || !wm.t && !wm.u) return;
    const valign = wm.a || "centre";
    if (wm.u) {
      const img = env.imageFor(wm.u);
      if (img && typeof g.drawImage === "function") {
        const s = Math.min(1, size.w * 0.8 / img.naturalWidth, size.h * 0.8 / img.naturalHeight);
        const w = img.naturalWidth * s;
        const h = img.naturalHeight * s;
        const y = valign === "top" ? 10 : valign === "bottom" ? size.h - h - 10 : (size.h - h) / 2;
        g.drawImage(img, (size.w - w) / 2, y, w, h);
      }
    }
    if (wm.t) {
      let fs = wm.fs ?? 80;
      g.font = font(fs, wm.ff || env.fontFamily, wm.fb);
      const tw = g.measureText(wm.t).width;
      if (tw > size.w * 0.9) {
        fs *= size.w * 0.9 / tw;
        g.font = font(fs, wm.ff || env.fontFamily, wm.fb);
      }
      const y = valign === "top" ? fs : valign === "bottom" ? size.h - fs : size.h / 2;
      if (wm.fbc) {
        const w = g.measureText(wm.t).width;
        g.fillStyle = wm.fbc;
        g.fillRect((size.w - w) / 2 - 8, y - fs * 0.6, w + 16, fs * 1.2);
      }
      g.fillStyle = wm.fc || "rgba(0,0,0,0.12)";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(wm.t, size.w / 2, y);
    }
  }
  function corner(size, p, w, h, x = 0, y = 0, margin = 10) {
    const right = p === "ne" || p === "se";
    const bottom = p === "se" || p === "sw";
    return { x: (right ? size.w - w - margin : margin) + x, y: (bottom ? size.h - h - margin : margin) + y };
  }
  function drawLogo(g, size, logo, env) {
    if (!logo || !logo.u) return;
    const ratio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const hi = ratio > 1 ? env.imageFor(logo.u.replace(/(\.\w+)$/, "@2x$1"), true) : null;
    const img = hi || env.imageFor(logo.u);
    if (!img || typeof g.drawImage !== "function") return;
    const w = img.naturalWidth / (hi ? 2 : 1);
    const h = img.naturalHeight / (hi ? 2 : 1);
    const at = corner(size, logo.p || "ne", w, h, logo.x, logo.y);
    g.drawImage(img, at.x, at.y, w, h);
  }
  var theme = (options) => {
    const dark = options.controlTheme === "dark";
    return {
      bg: dark ? "rgba(48,48,48,0.9)" : "rgba(255,255,255,0.9)",
      fg: options.controlColour || (dark ? "#e0e0e0" : "#455a64"),
      border: dark ? "#616161" : "#cfd8dc"
    };
  };
  function navigationLayout(size, options) {
    const nav = options.navigation || {};
    if (nav.shown === false) return [];
    const s = 26;
    const ids = ["up", "left", "right", "down", "in", "out", "fit"];
    const w = s * 3;
    const h = s * 3 + 8 + s * 3;
    const at = corner(size, nav.p || "nw", w, h, nav.x, nav.y);
    const rects = {
      up: [at.x + s, at.y],
      left: [at.x, at.y + s],
      right: [at.x + 2 * s, at.y + s],
      down: [at.x + s, at.y + 2 * s],
      in: [at.x + s, at.y + 3 * s + 8],
      out: [at.x + s, at.y + 4 * s + 8],
      fit: [at.x + s, at.y + 5 * s + 8]
    };
    return ids.map((id) => ({ id, x: rects[id][0], y: rects[id][1], w: s, h: s }));
  }
  function drawNavigation(g, size, options) {
    const buttons = navigationLayout(size, options);
    if (!buttons.length) return;
    const t = theme(options);
    const glyph = { up: "\u25B2", down: "\u25BC", left: "\u25C0", right: "\u25B6", in: "+", out: "\u2212", fit: "\u2922" };
    buttons.forEach((b) => {
      g.beginPath();
      roundRectPath(g, b.x + 1, b.y + 1, b.w - 2, b.h - 2, [5, 5, 5, 5]);
      g.fillStyle = t.bg;
      g.fill();
      g.strokeStyle = t.border;
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = t.fg;
      g.font = `${b.w * 0.5}px sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(glyph[b.id], b.x + b.w / 2, b.y + b.h / 2 + 1);
    });
  }
  var hitButton = (buttons, x, y) => buttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null;
  function overviewLayout(size, options, open) {
    const ov = options.overview || {};
    if (ov.icon === false && !open) return null;
    const s = open ? ov.size ?? 100 : 22;
    const at = corner(size, ov.p || "se", s, s);
    return { x: at.x, y: at.y, w: s, h: s, open };
  }
  function drawOverview(g, size, options, open, world, viewRect, points) {
    const box = overviewLayout(size, options, open);
    if (!box) return null;
    const ov = options.overview || {};
    const t = theme(options);
    g.beginPath();
    roundRectPath(g, box.x, box.y, box.w, box.h, [4, 4, 4, 4]);
    g.fillStyle = ov.backColour || options.backColour || "#ffffff";
    g.fill();
    g.strokeStyle = ov.borderColour || t.border;
    g.lineWidth = 1;
    g.stroke();
    if (!open) {
      g.fillStyle = t.fg;
      g.font = "13px sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("\u25A3", box.x + box.w / 2, box.y + box.h / 2 + 1);
      return box;
    }
    const pad2 = 6;
    const ww = Math.max(world.maxX - world.minX, viewRect.maxX - viewRect.minX, 1);
    const wh = Math.max(world.maxY - world.minY, viewRect.maxY - viewRect.minY, 1);
    const minX = Math.min(world.minX, viewRect.minX);
    const minY = Math.min(world.minY, viewRect.minY);
    const s = Math.min((box.w - pad2 * 2) / ww, (box.h - pad2 * 2) / wh);
    const toX = (x) => box.x + pad2 + (x - minX) * s;
    const toY = (y) => box.y + pad2 + (y - minY) * s;
    points.forEach((pt) => {
      g.fillStyle = pt.c || "#90a4ae";
      g.fillRect(toX(pt.x) - 1, toY(pt.y) - 1, 2, 2);
    });
    g.strokeStyle = ov.borderColour || t.fg;
    g.lineWidth = 1.5;
    g.beginPath();
    g.rect(toX(viewRect.minX), toY(viewRect.minY), (viewRect.maxX - viewRect.minX) * s, (viewRect.maxY - viewRect.minY) * s);
    g.stroke();
    box.toWorld = (x, y) => ({ x: (x - box.x - pad2) / s + minX, y: (y - box.y - pad2) / s + minY });
    return box;
  }

  // src/engine/timebar.js
  var SEC = 1e3;
  var UNITS = [
    ["sec", SEC],
    ["min", 60 * SEC],
    ["hour", 3600 * SEC],
    ["day", 86400 * SEC],
    ["week", 7 * 86400 * SEC],
    ["month", 30.44 * 86400 * SEC],
    ["year", 365.25 * 86400 * SEC]
  ];
  var UNIT_MS = Object.fromEntries(UNITS);
  var AXIS_H = 18;
  var CTRL_H = 26;
  var unitMs = (spec) => spec && UNIT_MS[spec.units] ? (spec.value ?? 1) * UNIT_MS[spec.units] : null;
  var HANDLE = 6;
  var asList4 = (v) => Array.isArray(v) ? v : v == null ? [] : [v];
  var toMs = (d) => d instanceof Date ? d.getTime() : Number(d);
  function floorTo(t, unit) {
    const d = new Date(t);
    switch (unit) {
      case "year":
        return new Date(d.getFullYear(), 0, 1).getTime();
      case "month":
        return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
      case "week":
        return new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay()).getTime();
      case "day":
        return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      default:
        return Math.floor(t / UNIT_MS[unit]) * UNIT_MS[unit];
    }
  }
  function nextOf(t, unit) {
    const d = new Date(t);
    if (unit === "year") return new Date(d.getFullYear() + 1, 0, 1).getTime();
    if (unit === "month") return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
    if (unit === "week") return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7).getTime();
    if (unit === "day") return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    return t + UNIT_MS[unit];
  }
  function labelFor(t, unit, locale) {
    const d = new Date(t);
    if (locale) {
      const short = locale.shortMonths || ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const pad2 = (n) => String(n).padStart(2, "0");
      if (unit === "year") return String(d.getFullYear());
      if (unit === "month") return `${locale.longMonths && unit === "month" && locale.longMonths[d.getMonth()] || short[d.getMonth()]} ${d.getFullYear()}`;
      if (unit === "day" || unit === "week") return locale.order === "mdy" ? `${short[d.getMonth()]} ${d.getDate()}` : `${d.getDate()} ${short[d.getMonth()]}`;
      let h = d.getHours();
      let suffix = "";
      if (locale.h12) {
        suffix = ` ${(locale.ampm || ["am", "pm"])[h < 12 ? 0 : 1]}`;
        h = h % 12 || 12;
      }
      return `${pad2(h)}:${pad2(d.getMinutes())}${unit === "sec" ? `:${pad2(d.getSeconds())}` : ""}${suffix}`;
    }
    if (unit === "year") return String(d.getFullYear());
    if (unit === "month") return d.toLocaleString(void 0, { month: "short", year: "numeric" });
    if (unit === "day" || unit === "week") return d.toLocaleString(void 0, { day: "numeric", month: "short" });
    return d.toLocaleTimeString(void 0, { hour: "2-digit", minute: "2-digit", second: unit === "sec" ? "2-digit" : void 0 });
  }
  function normaliseItem(item) {
    const dts = asList4(item.dt);
    const vs = asList4(item.v);
    return dts.map((dt, i) => {
      const period = dt && typeof dt === "object" && !(dt instanceof Date);
      const t1 = toMs(period ? dt.dt1 ?? dt.dt2 : dt);
      const t2 = toMs(period ? dt.dt2 ?? dt.dt1 : dt);
      return { t1, t2, v: Number.isFinite(vs[i]) ? vs[i] : Number.isFinite(vs[0]) && vs.length === 1 ? vs[0] : 1 };
    }).filter((e) => Number.isFinite(e.t1));
  }
  function createTimebar(container, initialOptions = {}) {
    const canvas = document.createElement("canvas");
    Object.assign(canvas.style, { width: "100%", height: "100%", display: "block", touchAction: "none" });
    container.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    const events = createEmitter();
    let options = {
      backColour: "#ffffff",
      fontColour: "#444",
      fontFamily: "sans-serif",
      fontSize: 11,
      histogram: { colour: "#8ba3c7", highlightColour: "#2f6db5", markColour: "#f5b041", markHiColour: "#d68910" },
      area: { colour: "#8ba3c7" },
      type: "histogram",
      playSpeed: 60,
      sliders: "fixed",
      sliderColour: "rgba(255,255,255,0.65)",
      sliderLineColour: "#666",
      ...initialOptions
    };
    const items = /* @__PURE__ */ new Map();
    let view = { t0: Date.now() - 86400 * SEC, t1: Date.now() };
    let range = { ...view };
    let marks = [];
    let selection = [];
    let hoverBin = -1;
    let playTimer = null;
    let destroyed = false;
    function extent() {
      let lo = Infinity;
      let hi = -Infinity;
      items.forEach((it) => it.entries.forEach((e) => {
        lo = Math.min(lo, e.t1);
        hi = Math.max(hi, e.t2);
      }));
      return lo <= hi ? { lo, hi: hi === lo ? lo + UNIT_MS.day : hi } : null;
    }
    function put(list) {
      asList4(list).forEach((item) => {
        if (!item || item.id == null) return;
        items.set(item.id, { id: item.id, d: item.d, entries: normaliseItem(item) });
      });
    }
    function size() {
      const rect = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    }
    const xOf = (t, w) => (t - view.t0) / (view.t1 - view.t0) * w;
    const tOf = (x, w) => view.t0 + x / w * (view.t1 - view.t0);
    function unit() {
      const span = view.t1 - view.t0;
      const floor = options.minScale && UNIT_MS[options.minScale.units] ? UNIT_MS[options.minScale.units] : 0;
      return (UNITS.find(([, ms]) => ms >= floor && span / ms <= 120) || UNITS[UNITS.length - 1])[0];
    }
    const showControls = () => options.showControlBar !== false;
    function controlButtons(w, h) {
      if (!showControls()) return [];
      const s = CTRL_H - 4;
      const y = h - CTRL_H + 2;
      const centre = ["back"];
      if (options.showPlay !== false) {
        centre.push("play");
        if (options.showExtend !== false) centre.push("extend");
      }
      centre.push("forward");
      const right = ["in", "out"];
      if (options.showFit !== false) right.push("fit");
      const out = [];
      let x = w / 2 - centre.length * (s + 4) / 2;
      centre.forEach((id) => {
        out.push({ id, x, y, w: s, h: s });
        x += s + 4;
      });
      x = w - right.length * (s + 4) - 4;
      right.forEach((id) => {
        out.push({ id, x, y, w: s, h: s });
        x += s + 4;
      });
      return out;
    }
    function drawControls(w, h) {
      if (!showControls()) return;
      const dark = options.controlBarTheme === "dark";
      ctx.fillStyle = dark ? "#303030" : "#f2f2f2";
      ctx.fillRect(0, h - CTRL_H, w, CTRL_H);
      const icon = { back: "\u25C0", forward: "\u25B6", play: playTimer ? "\u275A\u275A" : "\u25BA", extend: "\u25BA|", in: "+", out: "\u2212", fit: "\u2922" };
      controlButtons(w, h).forEach((b) => {
        ctx.fillStyle = dark ? "#474747" : "#ffffff";
        ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeStyle = dark ? "#5a5a5a" : "#cccccc";
        ctx.lineWidth = 1;
        ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
        ctx.fillStyle = dark ? "#e0e0e0" : "#444444";
        ctx.font = `${b.h * 0.55}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(icon[b.id], b.x + b.w / 2, b.y + b.h / 2 + 1);
      });
    }
    function runControl(id) {
      if (id === "back" || id === "forward") api.pan(id, { animate: true });
      else if (id === "play") {
        if (playTimer) api.pause();
        else api.play();
      } else if (id === "extend") {
        if (playTimer) api.pause();
        else api.play({ extend: true });
      } else api.zoom(id, { animate: true });
      render();
    }
    const shownHeights = /* @__PURE__ */ new Map();
    let lastFrame = 0;
    let heightRaf = null;
    function easedHeight(key, target, now) {
      const hc = options.heightChange || {};
      if (hc.animate === false || !shownHeights.has(key)) {
        shownHeights.set(key, target);
        return target;
      }
      const time = hc.time ?? 200;
      const k = Math.min(1, (now - lastFrame) / time * 3);
      const cur = shownHeights.get(key);
      const next = Math.abs(target - cur) < 0.5 ? target : cur + (target - cur) * k;
      shownHeights.set(key, next);
      if (next !== target && !heightRaf) heightRaf = requestAnimationFrame(() => {
        heightRaf = null;
        render();
      });
      return next;
    }
    function bins() {
      const u = unit();
      const out = [];
      for (let t = floorTo(view.t0, u); t < view.t1; t = nextOf(t, u)) out.push({ t1: t, t2: nextOf(t, u), total: 0, groups: [], lines: [] });
      const groupBy = options.groups && options.groups.groupBy;
      const categories = options.groups && options.groups.categories || [];
      const lineSets = selection.map((s) => new Set(asList4(s.id)));
      items.forEach((it) => it.entries.forEach((e) => {
        const idx = out.findIndex((b) => e.t1 >= b.t1 && e.t1 < b.t2);
        if (idx < 0) return;
        const bin = out[idx];
        bin.total += e.v;
        if (groupBy) {
          const g = categories.indexOf(it.d && it.d[groupBy]);
          if (g >= 0) bin.groups[g] = (bin.groups[g] || 0) + e.v;
        }
        lineSets.forEach((set, li) => {
          if (set.has(it.id)) bin.lines[li] = (bin.lines[li] || 0) + e.v;
        });
      }));
      return out;
    }
    function render() {
      if (destroyed) return;
      const { w, h } = size();
      const ctrlH = showControls() ? CTRL_H : 0;
      const plotH = h - AXIS_H - ctrlH;
      const now = performance.now();
      if (!lastFrame) lastFrame = now;
      ctx.fillStyle = options.backColour;
      ctx.fillRect(0, 0, w, h);
      const bs = bins();
      const max = Math.max(1, ...bs.map((b) => b.total), ...bs.flatMap((b) => b.lines.filter(Boolean)));
      const hist = options.histogram || {};
      const inMark = (b) => marks.some((m) => b.t1 < m.t2 && b.t2 > m.t1);
      const colours = options.groups && options.groups.colours || [];
      if (options.type === "area") {
        ctx.beginPath();
        ctx.moveTo(0, plotH);
        bs.forEach((b) => ctx.lineTo(xOf((b.t1 + b.t2) / 2, w), plotH - b.total / max * (plotH - 4)));
        ctx.lineTo(w, plotH);
        ctx.closePath();
        ctx.fillStyle = options.area && options.area.colour || hist.colour;
        ctx.fill();
      } else {
        bs.forEach((b, i) => {
          const x1 = xOf(b.t1, w) + 0.5;
          const bw = Math.max(1, xOf(b.t2, w) - xOf(b.t1, w) - 1);
          let base2 = plotH;
          if (b.groups.length) {
            b.groups.forEach((v, g) => {
              if (!v) return;
              const bh = v / max * (plotH - 4);
              ctx.fillStyle = colours[g] || hist.colour;
              ctx.fillRect(x1, base2 - bh, bw, bh);
              base2 -= bh;
            });
          } else {
            const bh = easedHeight(b.t1, b.total / max * (plotH - 4), now);
            const marked = inMark(b);
            ctx.fillStyle = i === hoverBin ? marked ? hist.markHiColour : hist.highlightColour : marked ? hist.markColour : hist.colour;
            ctx.fillRect(x1, plotH - bh, bw, bh);
          }
        });
      }
      const lineColours = ["#e53935", "#43a047", "#1e88e5"];
      selection.forEach((s, li) => {
        ctx.beginPath();
        bs.forEach((b, i) => {
          const x = xOf((b.t1 + b.t2) / 2, w);
          const y = plotH - (b.lines[li] || 0) / max * (plotH - 4);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = s.c || lineColours[li % 3];
        ctx.lineWidth = 2;
        ctx.stroke();
      });
      ctx.fillStyle = options.fontColour;
      ctx.font = `${options.fontSize}px ${options.fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      const u = unit();
      const labelUnit = UNITS[Math.min(UNITS.length - 1, UNITS.findIndex(([n]) => n === u) + 1)][0];
      let lastX = -Infinity;
      for (let t = floorTo(view.t0, labelUnit); t < view.t1; t = nextOf(t, labelUnit)) {
        const x = xOf(t, w);
        if (x < 0 || x - lastX < 60) continue;
        ctx.fillRect(x, plotH, 1, 4);
        ctx.fillText(labelFor(t, labelUnit, options.locale), x + 3, plotH + AXIS_H / 2 + 1);
        lastX = x;
      }
      if (options.sliders !== "none") {
        const a = xOf(range.t0, w);
        const b = xOf(range.t1, w);
        ctx.fillStyle = options.sliderColour;
        ctx.fillRect(0, 0, Math.max(0, a), plotH);
        ctx.fillRect(b, 0, Math.max(0, w - b), plotH);
        ctx.fillStyle = options.sliderLineColour;
        ctx.fillRect(a - 1, 0, 2, plotH);
        ctx.fillRect(b - 1, 0, 2, plotH);
        ctx.fillRect(a - HANDLE / 2, plotH / 2 - 10, HANDLE, 20);
        ctx.fillRect(b - HANDLE / 2, plotH / 2 - 10, HANDLE, 20);
      }
      drawControls(w, h);
      lastFrame = now;
    }
    function limitRange(t0, t1, anchor = "start") {
      const max = typeof options.maxRange === "object" ? unitMs(options.maxRange) : null;
      const min = unitMs(options.minScale);
      let width = t1 - t0;
      if (max && width > max) width = max;
      if (min && width < min) width = min;
      if (width === t1 - t0) return { t0, t1 };
      if (anchor === "end") return { t0: t1 - width, t1 };
      if (anchor === "mid") {
        const m = (t0 + t1) / 2;
        return { t0: m - width / 2, t1: m + width / 2 };
      }
      return { t0, t1: t0 + width };
    }
    function viewForRange() {
      const pad2 = options.sliders === "none" ? 0 : (range.t1 - range.t0) * 0.2;
      view = { t0: range.t0 - pad2, t1: range.t1 + pad2 };
    }
    let rangeToken = 0;
    function setRange(rawT0, rawT1, opts = {}, moveView = true) {
      if (!(rawT1 > rawT0)) return Promise.reject(new Error("range: dt2 must be after dt1"));
      const { t0, t1 } = limitRange(rawT0, rawT1, opts.anchor);
      const target = { t0, t1 };
      const finish = () => {
        range = target;
        if (moveView) viewForRange();
        render();
        events.emit("change", { type: "range" });
      };
      const token = ++rangeToken;
      if (!opts.animate) {
        finish();
        return Promise.resolve();
      }
      const from = { ...range };
      const time = opts.time ?? 200;
      const start = performance.now();
      return new Promise((resolve) => {
        const frame = (now) => {
          if (token !== rangeToken) {
            resolve();
            return;
          }
          const k = Math.min(1, Math.max(0, (now - start) / time));
          range = { t0: from.t0 + (t0 - from.t0) * k, t1: from.t1 + (t1 - from.t1) * k };
          if (moveView) viewForRange();
          render();
          if (k < 1) requestAnimationFrame(frame);
          else {
            finish();
            resolve();
          }
        };
        requestAnimationFrame(frame);
      });
    }
    function fitRange(opts) {
      const ext = extent();
      if (!ext) return Promise.resolve();
      return setRange(ext.lo, ext.hi, opts);
    }
    function hit(evt) {
      const rect = canvas.getBoundingClientRect();
      const x = evt.clientX - rect.left;
      const y = evt.clientY - rect.top;
      const { w, h } = { w: rect.width, h: rect.height };
      const bs = bins();
      const a = xOf(range.t0, w);
      const b = xOf(range.t1, w);
      let type = "none";
      let index;
      let bin;
      const ctrlH = showControls() ? CTRL_H : 0;
      if (ctrlH && y > h - ctrlH) type = "controlbar";
      else if (y > h - AXIS_H - ctrlH) type = "scale";
      else if (Math.abs(x - a) <= HANDLE) type = "left";
      else if (Math.abs(x - b) <= HANDLE) type = "right";
      else {
        index = bs.findIndex((bb) => x >= xOf(bb.t1, w) && x < xOf(bb.t2, w));
        bin = bs[index];
        if (bin && bin.total > 0) type = "bar";
      }
      return {
        x,
        y,
        w,
        type,
        index: bin ? index : void 0,
        value: bin ? bin.total : void 0,
        rangeStart: bin ? new Date(bin.t1) : void 0,
        rangeEnd: bin ? new Date(bin.t2) : void 0,
        tooltipX: x,
        tooltipY: y,
        button: evt.button
      };
    }
    let drag = null;
    canvas.addEventListener("pointerdown", (evt) => {
      const info = hit(evt);
      if (events.emit("pointer-down", info)) return;
      if (info.type === "controlbar") {
        const rect = canvas.getBoundingClientRect();
        const button = controlButtons(rect.width, rect.height).find((b) => info.x >= b.x && info.x <= b.x + b.w && info.y >= b.y && info.y <= b.y + b.h);
        if (button) runControl(button.id);
        return;
      }
      const mode = info.type === "left" || info.type === "right" ? info.type : info.x > xOf(range.t0, info.w) && info.x < xOf(range.t1, info.w) ? "move" : "pan";
      if (options.sliders === "none" && mode !== "pan") return;
      if (events.emit("drag-start", { ...info, type: mode })) return;
      drag = { mode, startX: info.x, range: { ...range }, view: { ...view }, w: info.w, moved: false };
      canvas.setPointerCapture(evt.pointerId);
    });
    canvas.addEventListener("pointermove", (evt) => {
      const info = hit(evt);
      if (!drag) {
        const idx = info.type === "bar" ? info.index : -1;
        if (idx !== hoverBin) {
          hoverBin = idx;
          render();
          events.emit("hover", info);
        }
        return;
      }
      drag.moved = true;
      const dt = (info.x - drag.startX) / drag.w * (drag.view.t1 - drag.view.t0);
      const min = (drag.view.t1 - drag.view.t0) / 200;
      if (drag.mode === "pan") {
        view = { t0: drag.view.t0 - dt, t1: drag.view.t1 - dt };
        range = { t0: drag.range.t0 - dt, t1: drag.range.t1 - dt };
        render();
        events.emit("change", { type: "range" });
        return;
      }
      let { t0, t1 } = drag.range;
      if (drag.mode === "left") t0 = Math.min(t0 + dt, t1 - min);
      else if (drag.mode === "right") t1 = Math.max(t1 + dt, t0 + min);
      else {
        t0 += dt;
        t1 += dt;
      }
      setRange(t0, t1, { anchor: drag.mode === "left" ? "end" : "start" }, false);
    });
    const endDrag = (evt) => {
      if (!drag) return;
      const info = hit(evt);
      const wasClick = !drag.moved;
      drag = null;
      events.emit("drag-end", info);
      if (wasClick) events.emit("click", info);
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("dblclick", (evt) => {
      const info = hit(evt);
      if (!events.emit("double-click", info)) api.zoom("in", { animate: true });
    });
    canvas.addEventListener("wheel", (evt) => {
      const info = hit(evt);
      if (events.emit("wheel", { ...info, deltaY: evt.deltaY })) return;
      evt.preventDefault();
      const factor = evt.deltaY > 0 ? 1.2 : 1 / 1.2;
      const at = tOf(info.x, info.w);
      view = { t0: at - (at - view.t0) * factor, t1: at + (view.t1 - at) * factor };
      render();
    }, { passive: false });
    const onResize = () => render();
    window.addEventListener("resize", onResize);
    const api = {
      load(data) {
        items.clear();
        put(data && data.items);
        events.emit("change", { type: "data" });
        return fitRange();
      },
      merge(list) {
        put(Array.isArray(list) ? list : list && list.items);
        render();
        events.emit("change", { type: "data" });
        return Promise.resolve();
      },
      removeItem(ids) {
        asList4(ids).forEach((id) => items.delete(id));
        render();
        events.emit("change", { type: "data" });
      },
      clear() {
        items.clear();
        marks = [];
        selection = [];
        render();
        events.emit("change", { type: "data" });
      },
      range(dt1, dt2, opts) {
        if (dt1 === void 0) return { dt1: new Date(range.t0), dt2: new Date(range.t1) };
        return setRange(toMs(dt1), toMs(dt2), opts);
      },
      getIds(dt1, dt2) {
        const a = toMs(dt1);
        const b = toMs(dt2);
        return [...items.values()].filter((it) => it.entries.some((e) => e.t1 <= b && e.t2 >= a)).map((it) => it.id);
      },
      inRange(item) {
        const it = typeof item === "string" ? items.get(item) : item && { entries: normaliseItem(item) };
        return !!it && it.entries.some((e) => e.t1 <= range.t1 && e.t2 >= range.t0);
      },
      zoom(how = "fit", opts = {}) {
        if (how === "fit") {
          if (opts.id !== void 0) {
            const ents = asList4(opts.id).flatMap((id) => (items.get(id) || { entries: [] }).entries);
            if (ents.length) return setRange(Math.min(...ents.map((e) => e.t1)), Math.max(...ents.map((e) => e.t2)) || Math.min(...ents.map((e) => e.t1)) + UNIT_MS.day, opts);
          }
          return fitRange(opts);
        }
        const mid = (range.t0 + range.t1) / 2;
        const half = (range.t1 - range.t0) / 2 * (how === "in" ? 0.5 : 2);
        return setRange(mid - half, mid + half, { ...opts, anchor: "mid" });
      },
      pan(direction = "forward", opts = {}) {
        const step = (range.t1 - range.t0) * (direction === "back" ? -1 : 1);
        return setRange(range.t0 + step, range.t1 + step, opts);
      },
      play(opts = {}) {
        if (playTimer) return;
        const ext = extent();
        if (!ext) return;
        if (range.t1 >= ext.hi) {
          const width = Math.min(range.t1 - range.t0, (ext.hi - ext.lo) / 10);
          setRange(ext.lo, ext.lo + width);
        }
        events.emit("play", { extend: !!opts.extend });
        events.emit("start", {});
        const tick = 50;
        playTimer = setInterval(() => {
          const width = range.t1 - range.t0;
          const step = width / Math.max(1, options.playSpeed) * (tick / 50);
          if (range.t1 >= ext.hi) {
            api.pause();
            events.emit("end", {});
            return;
          }
          if (opts.extend) setRange(range.t0, Math.min(ext.hi, range.t1 + step), {}, true);
          else setRange(range.t0 + step, range.t1 + step, {}, true);
        }, tick);
      },
      pause() {
        if (!playTimer) return;
        clearInterval(playTimer);
        playTimer = null;
        events.emit("pause", {});
      },
      mark(list) {
        if (list === void 0) return marks.map((m) => m.t1 === m.t2 ? new Date(m.t1) : { dt1: new Date(m.t1), dt2: new Date(m.t2) });
        marks = asList4(list).flatMap((m) => normaliseItem({ dt: m })).map(({ t1, t2 }) => ({ t1, t2 }));
        render();
        return marks.length;
      },
      selection(lines) {
        if (lines !== void 0) {
          const list = asList4(lines);
          const next = [];
          list.forEach((line, i) => {
            if (line == null) return;
            next[line.index ?? i] = { id: asList4(line.id), c: line.c };
          });
          selection = next.slice(0, 3).filter(Boolean);
          render();
        }
        return [0, 1, 2].map((i) => selection[i] ? selection[i].id.slice() : null);
      },
      options(next) {
        if (next === void 0) return { ...options };
        options = { ...options, ...next, histogram: { ...options.histogram, ...next.histogram || {} } };
        if ("sliders" in next) viewForRange();
        render();
        return Promise.resolve();
      },
      setContainer(element) {
        const target = typeof element === "string" ? document.getElementById(element) : element;
        if (!target) {
          canvas.remove();
          return;
        }
        container = target;
        container.appendChild(canvas);
        render();
      },
      destroy() {
        api.pause();
        window.removeEventListener("resize", onResize);
        canvas.remove();
        events.clear();
        destroyed = true;
        Object.keys(api).forEach((k) => {
          api[k] = () => {
            throw new Error("This time bar has been destroyed");
          };
        });
      },
      on: events.on,
      off: events.off,
      bind: events.bind,
      unbind: events.unbind,
      toString: () => "[GraphNexus timebar]"
    };
    render();
    return api;
  }

  // src/engine/timeline/defaults.js
  var deepFreeze = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.freeze(value);
      Object.values(value).forEach(deepFreeze);
    }
    return value;
  };
  var ALLOWED_VALUES = deepFreeze({
    dateOrder: ["dmy", "mdy"],
    eventColor: ["from", "to", "entity", "inverse"],
    glyphPosition: ["left", "right"],
    heatmapDirection: ["any", "from", "to"],
    joinStyle: ["auto", "horizontal"],
    lineStyle: ["solid", "dashed"],
    ordering: ["firstevent", "lastevent", "keyorder", "alphabetical", "shorteneventlines"],
    panDirection: ["left", "right"],
    panLimit: ["auto", "off"],
    scaleWrapping: ["off", "day", "week", "month", "year"],
    timeSeriesChartPosition: ["top", "bottom"],
    timeSeriesChartType: ["linear", "step"],
    zoomDirection: ["in", "out"],
    zoomUnit: ["year", "month", "week", "day", "hour", "minute", "second", "millisecond", "microsecond", "nanosecond"]
  });
  var SUPPORTED_EVENTS = deepFreeze([
    "click",
    "context-menu",
    "double-click",
    "drag-start",
    "drag-move",
    "drag-end",
    "draw",
    "focus",
    "highlight",
    "hover",
    "lens",
    "key-down",
    "key-up",
    "pin",
    "pointer-down",
    "pointer-up",
    "pointer-move",
    "range",
    "wheel"
  ]);
  var DATE_TIME_FORMAT_SLOTS = deepFreeze([
    "centiseconds",
    "date",
    "dateNoYear",
    "dateNoYearTime",
    "dateNoYearTimeSeconds",
    "dateTimeSeconds",
    "dayOfMonth",
    "dayOfMonthTime",
    "dayOfMonthTimeSeconds",
    "fullDayOfWeek",
    "fullDayOfWeekTime",
    "fullDayOfWeekTimeSeconds",
    "fullMonth",
    "fullMonthYear",
    "hundredMicroseconds",
    "hundredNanoseconds",
    "microseconds",
    "milliseconds",
    "nanoseconds",
    "shortDayOfWeek",
    "shortMonth",
    "tenMicroseconds",
    "tenNanoseconds",
    "time",
    "timeSeconds",
    "timeSecondsTenths",
    "timeMilliseconds",
    "timeMicroseconds",
    "timeNanoseconds",
    "year"
  ]);
  var DATE_TIME_NAMES = deepFreeze({
    ampmNames: ["AM", "PM"],
    fullDayOfWeekNames: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    fullMonthNames: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    fullMonthNamesInDate: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    shortDayOfWeekNames: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    shortMonthNames: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  });
  var DATE_TIME_FORMATS = deepFreeze({
    centiseconds: ".ff",
    date: "MMMM d, yyyy",
    dateNoYear: "MMMM d",
    dateNoYearTime: "MMMM d  HH:mm",
    dateNoYearTimeSeconds: "MMMM d  HH:mm:ss",
    dateTimeSeconds: "MMMM d, yyyy  HH:mm:ss",
    dayOfMonth: "d",
    dayOfMonthTime: "d  HH:mm",
    dayOfMonthTimeSeconds: "d  HH:mm:ss",
    fullDayOfWeek: "dddd",
    fullDayOfWeekTime: "dddd  HH:mm",
    fullDayOfWeekTimeSeconds: "dddd  HH:mm:ss",
    fullMonth: "MMMM",
    fullMonthYear: "MMMM yyyy",
    hundredMicroseconds: ".ffff",
    hundredNanoseconds: ".fffffff",
    microseconds: ".ffffff",
    milliseconds: ".fff",
    nanoseconds: ".fffffffff",
    shortDayOfWeek: "ddd",
    shortMonth: "MMM",
    tenMicroseconds: ".fffff",
    tenNanoseconds: ".ffffffff",
    time: "HH:mm",
    timeSeconds: "HH:mm:ss",
    timeSecondsTenths: "HH:mm:ss.f",
    timeMilliseconds: "HH:mm:ss.fff",
    timeMicroseconds: "HH:mm:ss.ffffff",
    timeNanoseconds: "HH:mm:ss.fffffffff",
    year: "yyyy"
  });
  var NS = 1;
  var INTERVAL_CANDIDATES = deepFreeze([
    { unit: "nanosecond", value: 1, nanoseconds: NS },
    { unit: "nanosecond", value: 10, nanoseconds: 10 * NS },
    { unit: "nanosecond", value: 100, nanoseconds: 100 * NS },
    { unit: "microsecond", value: 1, nanoseconds: 1e3 },
    { unit: "microsecond", value: 10, nanoseconds: 1e4 },
    { unit: "microsecond", value: 100, nanoseconds: 1e5 },
    { unit: "millisecond", value: 1, nanoseconds: 1e6 },
    { unit: "millisecond", value: 10, nanoseconds: 1e7 },
    { unit: "millisecond", value: 100, nanoseconds: 1e8 },
    { unit: "second", value: 1, nanoseconds: 1e9 },
    { unit: "second", value: 5, nanoseconds: 5e9 },
    { unit: "second", value: 15, nanoseconds: 15e9 },
    { unit: "minute", value: 1, nanoseconds: 6e10 },
    { unit: "minute", value: 5, nanoseconds: 3e11 },
    { unit: "minute", value: 15, nanoseconds: 9e11 },
    { unit: "hour", value: 1, nanoseconds: 36e11 },
    { unit: "hour", value: 6, nanoseconds: 216e11 },
    { unit: "day", value: 1, nanoseconds: 864e11 },
    { unit: "week", value: 1, nanoseconds: 6048e11 },
    { unit: "month", value: 1, nanoseconds: 26298e11 },
    { unit: "year", value: 1, nanoseconds: 315576e11 },
    { unit: "year", value: 10, nanoseconds: 315576e12 },
    { unit: "year", value: 100, nanoseconds: 315576e13 },
    { unit: "year", value: 1e3, nanoseconds: 315576e14 }
  ]);
  var DEFAULT_ENTITY_TYPE = deepFreeze({
    color: "#3ebd93",
    fadeOutsideRange: false,
    labelColor: "#e5e8eb",
    lineWidth: 1
  });
  var DEFAULT_EVENT_TYPE = deepFreeze({ color: "entity", lineWidth: 1.5, showArrows: true });
  var DEFAULT_CHART = deepFreeze({
    color: "#e5e8eb",
    fillAreaAlpha: 0.3,
    lineStyle: "solid",
    type: "linear"
  });
  var DEFAULT_MARKER = deepFreeze({ showAtBottom: true, showAtTop: true, showLine: true });
  var DEFAULT_OPTIONS = deepFreeze({
    backgroundColor: "#242c32",
    controls: { focus: { show: true }, pin: { show: true } },
    scaleGuide: {
      lineColor: "#e5e8eb",
      textColor: "#e5e8eb",
      textFormat: "auto",
      width: 1,
      snapDistance: 10,
      showAtBottom: false,
      showAtTop: false
    },
    entities: {
      glyphPosition: "left",
      labelBackgroundColor: null,
      showCircles: false,
      showLines: "individualEvents",
      standardRowHeight: 24,
      truncateLabelsAt: 40
    },
    events: {
      heatmapColor: null,
      heatmapDirection: "any",
      heatmapPadding: true,
      heatmapThreshold: 100,
      heatmapValue: null,
      joinStyle: "auto",
      revealHeatmapAlpha: 1,
      showEventFolds: true,
      showLines: "all"
    },
    focus: { backgroundColor: "#8b041b", reorder: true, showEventsOnNeighbors: false },
    fontFamily: "sans-serif",
    highlightColor: "#515f6c",
    hover: 150,
    scales: {
      backgroundColor: null,
      borderColor: "#e5e8eb",
      dateOrder: "mdy",
      dateTimeFormats: {},
      dateTimeNames: {},
      panLimit: "auto",
      showAtBottom: true,
      showAtTop: true,
      textColor: "#e5e8eb",
      textSize: 14,
      twelveHourClock: true,
      wrapping: "off",
      zoomOutLimit: "auto"
    },
    showLensHighlight: true,
    showWarnings: true,
    timeSeriesCharts: { position: "top", sizePercent: 25 }
  });
  function cloneDefaults() {
    return structuredClone(DEFAULT_OPTIONS);
  }

  // src/engine/timeline/validation.js
  var ChronoGraphValidationError = class extends Error {
    constructor(message, context = []) {
      const lines = Array.isArray(message) ? message : [...context, message];
      super(lines.join("\n"));
      this.name = "ChronoGraphValidationError";
    }
  };
  var ChronoGraphValidationWarning = class extends Error {
    constructor(message) {
      super(message);
      this.name = "ChronoGraphValidationWarning";
    }
  };
  var NAMED_COLORS = Object.freeze({
    aliceblue: "#f0f8ff",
    antiquewhite: "#faebd7",
    aqua: "#00ffff",
    aquamarine: "#7fffd4",
    azure: "#f0ffff",
    beige: "#f5f5dc",
    bisque: "#ffe4c4",
    black: "#000000",
    blanchedalmond: "#ffebcd",
    blue: "#0000ff",
    blueviolet: "#8a2be2",
    brown: "#a52a2a",
    burlywood: "#deb887",
    cadetblue: "#5f9ea0",
    chartreuse: "#7fff00",
    chocolate: "#d2691e",
    coral: "#ff7f50",
    cornflowerblue: "#6495ed",
    cornsilk: "#fff8dc",
    crimson: "#dc143c",
    cyan: "#00ffff",
    darkblue: "#00008b",
    darkcyan: "#008b8b",
    darkgoldenrod: "#b8860b",
    darkgray: "#a9a9a9",
    darkgreen: "#006400",
    darkgrey: "#a9a9a9",
    darkkhaki: "#bdb76b",
    darkmagenta: "#8b008b",
    darkolivegreen: "#556b2f",
    darkorange: "#ff8c00",
    darkorchid: "#9932cc",
    darkred: "#8b0000",
    darksalmon: "#e9967a",
    darkseagreen: "#8fbc8f",
    darkslateblue: "#483d8b",
    darkslategray: "#2f4f4f",
    darkslategrey: "#2f4f4f",
    darkturquoise: "#00ced1",
    darkviolet: "#9400d3",
    deeppink: "#ff1493",
    deepskyblue: "#00bfff",
    dimgray: "#696969",
    dimgrey: "#696969",
    dodgerblue: "#1e90ff",
    firebrick: "#b22222",
    floralwhite: "#fffaf0",
    forestgreen: "#228b22",
    fuchsia: "#ff00ff",
    gainsboro: "#dcdcdc",
    ghostwhite: "#f8f8ff",
    gold: "#ffd700",
    goldenrod: "#daa520",
    gray: "#808080",
    green: "#008000",
    greenyellow: "#adff2f",
    grey: "#808080",
    honeydew: "#f0fff0",
    hotpink: "#ff69b4",
    indianred: "#cd5c5c",
    indigo: "#4b0082",
    ivory: "#fffff0",
    khaki: "#f0e68c",
    lavender: "#e6e6fa",
    lavenderblush: "#fff0f5",
    lawngreen: "#7cfc00",
    lemonchiffon: "#fffacd",
    lightblue: "#add8e6",
    lightcoral: "#f08080",
    lightcyan: "#e0ffff",
    lightgoldenrodyellow: "#fafad2",
    lightgray: "#d3d3d3",
    lightgreen: "#90ee90",
    lightgrey: "#d3d3d3",
    lightpink: "#ffb6c1",
    lightsalmon: "#ffa07a",
    lightseagreen: "#20b2aa",
    lightskyblue: "#87cefa",
    lightslategray: "#778899",
    lightslategrey: "#778899",
    lightsteelblue: "#b0c4de",
    lightyellow: "#ffffe0",
    lime: "#00ff00",
    limegreen: "#32cd32",
    linen: "#faf0e6",
    magenta: "#ff00ff",
    maroon: "#800000",
    mediumaquamarine: "#66cdaa",
    mediumblue: "#0000cd",
    mediumorchid: "#ba55d3",
    mediumpurple: "#9370db",
    mediumseagreen: "#3cb371",
    mediumslateblue: "#7b68ee",
    mediumspringgreen: "#00fa9a",
    mediumturquoise: "#48d1cc",
    mediumvioletred: "#c71585",
    midnightblue: "#191970",
    mintcream: "#f5fffa",
    mistyrose: "#ffe4e1",
    moccasin: "#ffe4b5",
    navajowhite: "#ffdead",
    navy: "#000080",
    oldlace: "#fdf5e6",
    olive: "#808000",
    olivedrab: "#6b8e23",
    orange: "#ffa500",
    orangered: "#ff4500",
    orchid: "#da70d6",
    palegoldenrod: "#eee8aa",
    palegreen: "#98fb98",
    paleturquoise: "#afeeee",
    palevioletred: "#db7093",
    papayawhip: "#ffefd5",
    peachpuff: "#ffdab9",
    peru: "#cd853f",
    pink: "#ffc0cb",
    plum: "#dda0dd",
    powderblue: "#b0e0e6",
    purple: "#800080",
    rebeccapurple: "#663399",
    red: "#ff0000",
    rosybrown: "#bc8f8f",
    royalblue: "#4169e1",
    saddlebrown: "#8b4513",
    salmon: "#fa8072",
    sandybrown: "#f4a460",
    seagreen: "#2e8b57",
    seashell: "#fff5ee",
    sienna: "#a0522d",
    silver: "#c0c0c0",
    skyblue: "#87ceeb",
    slateblue: "#6a5acd",
    slategray: "#708090",
    slategrey: "#708090",
    snow: "#fffafa",
    springgreen: "#00ff7f",
    steelblue: "#4682b4",
    tan: "#d2b48c",
    teal: "#008080",
    thistle: "#d8bfd8",
    tomato: "#ff6347",
    turquoise: "#40e0d0",
    violet: "#ee82ee",
    wheat: "#f5deb3",
    white: "#ffffff",
    whitesmoke: "#f5f5f5",
    yellow: "#ffff00",
    yellowgreen: "#9acd32"
  });
  var own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  var isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
  function fail(context, message) {
    throw new ChronoGraphValidationError(message, context ? [context] : []);
  }
  function assertPlainObject(value, context) {
    if (!isPlainObject(value)) fail(context, `${context} must be a plain object`);
    return value;
  }
  function assertAllowedProperties(value, allowed, context) {
    assertPlainObject(value, context);
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) fail(context, `${context} has an unrecognized property '${key}'`);
    }
  }
  function assertString(value, context) {
    if (typeof value !== "string") fail(context, `${context} must be a string`);
  }
  function assertBoolean(value, context) {
    if (typeof value !== "boolean") fail(context, `${context} must be a boolean`);
  }
  function assertFiniteNumber(value, context, { min = -Infinity, max = Infinity, positive = false } = {}) {
    if (typeof value !== "number" || !Number.isFinite(value)) fail(context, `${context} must be a finite number`);
    if (positive ? value <= 0 : value < min) fail(context, `${context} is outside its allowed range`);
    if (value > max) fail(context, `${context} is outside its allowed range`);
  }
  function assertOneOf(value, allowed, context) {
    if (!allowed.includes(value)) fail(context, `${context} must be one of: ${allowed.join(", ")}`);
  }
  function assertValidTime(value, context) {
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) fail(context, `${context} is an invalid Date`);
    } else if (typeof value !== "number" || !Number.isFinite(value)) {
      fail(context, `${context} must be a valid Date or finite UTC millisecond number`);
    }
  }
  function assertUniqueStringArray(value, context, { nonEmpty = false } = {}) {
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) fail(context, `${context} must be an array of strings`);
    if (nonEmpty && value.length === 0) fail(context, `${context} must not be empty`);
    if (new Set(value).size !== value.length) fail(context, `${context} contains duplicate values`);
  }
  function parseColor(value) {
    if (typeof value !== "string") fail("color", "color must be a string");
    const color2 = value.toLowerCase();
    const source = NAMED_COLORS[color2] || color2;
    let match = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(source);
    if (match) match = match.slice(1).map((part) => parseInt(part + part, 16));
    else {
      const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(source);
      if (hex) match = hex.slice(1).map((part) => parseInt(part, 16));
    }
    if (!match) {
      const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(source);
      const rgba2 = /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0\.\d{1,20}|1\.0)\s*\)$/i.exec(source);
      match = rgb || rgba2;
      if (match) match = match.slice(1).map(Number);
    }
    if (!match || match.slice(0, 3).some((channel) => channel < 0 || channel > 255)) {
      fail("color", `Invalid color string "${value}"`);
    }
    return { red: match[0], green: match[1], blue: match[2], alpha: match[3] ?? 1 };
  }
  function colorToString({ red, green, blue, alpha = 1 }) {
    const channels = [red, green, blue].map((value) => Math.round(value));
    const safeAlpha = Math.max(0, Math.min(1, alpha));
    return safeAlpha === 1 ? `rgb(${channels.join(",")})` : `rgba(${channels.join(",")},${safeAlpha > 0 && safeAlpha < 1e-4 ? 0 : safeAlpha})`;
  }
  function multiplyColorAlpha(color2, multiplier) {
    assertFiniteNumber(multiplier, "alpha multiplier", { min: 0 });
    const parsed = parseColor(color2);
    return colorToString({ ...parsed, alpha: parsed.alpha * multiplier });
  }
  function interpolateColor(start, end, amount) {
    assertFiniteNumber(amount, "gradient amount", { min: 0, max: 1 });
    const a = parseColor(start);
    const b = parseColor(end);
    const mix = (key) => a[key] + (b[key] - a[key]) * amount;
    return colorToString({ red: mix("red"), green: mix("green"), blue: mix("blue"), alpha: mix("alpha") });
  }
  function averageColors(colors) {
    if (!Array.isArray(colors) || colors.length === 0) fail("colors", "averageColors requires at least one color");
    const parsed = colors.map(parseColor);
    const rms = (key) => Math.sqrt(parsed.reduce((sum, color2) => sum + color2[key] ** 2, 0) / parsed.length);
    return colorToString({ red: rms("red"), green: rms("green"), blue: rms("blue"), alpha: rms("alpha") });
  }
  function warn(message, showWarnings = false) {
    const warning = new ChronoGraphValidationWarning(message);
    if (showWarnings) console.warn(warning);
    return warning;
  }
  var OPTION_KEYS = {
    root: ["backgroundColor", "controls", "scaleGuide", "entities", "events", "focus", "fontFamily", "highlightColor", "hover", "scales", "showLensHighlight", "showWarnings", "timeSeriesCharts"],
    controls: ["focus", "pin"],
    control: ["show"],
    scaleGuide: ["lineColor", "textColor", "textFormat", "width", "snapDistance", "showAtBottom", "showAtTop"],
    entities: ["glyphPosition", "labelBackgroundColor", "showCircles", "showLines", "standardRowHeight", "truncateLabelsAt"],
    events: ["heatmapColor", "heatmapDirection", "heatmapPadding", "heatmapThreshold", "heatmapValue", "joinStyle", "revealHeatmapAlpha", "showEventFolds", "showLines"],
    focus: ["backgroundColor", "reorder", "showEventsOnNeighbors"],
    scales: ["backgroundColor", "borderColor", "dateOrder", "dateTimeFormats", "dateTimeNames", "panLimit", "showAtBottom", "showAtTop", "textColor", "textSize", "twelveHourClock", "wrapping", "zoomOutLimit"],
    timeSeriesCharts: ["position", "sizePercent"],
    zoomOutLimit: ["unit", "value"]
  };
  var optionalColor = (value, context) => {
    if (value !== null) {
      try {
        parseColor(value);
      } catch {
        fail(context, `${context} must be a supported CSS color or null`);
      }
    }
  };
  var color = (value, context) => {
    try {
      parseColor(value);
    } catch {
      fail(context, `${context} must be a supported CSS color`);
    }
  };
  function validateHeatmapColor(value, context) {
    if (value === null || typeof value === "string") {
      if (value !== null) color(value, context);
      return;
    }
    if (!Array.isArray(value)) fail(context, `${context} must be a color, array, or null`);
    const modes = new Set(value.map((entry) => typeof entry === "string" ? "palette" : isPlainObject(entry) && own(entry, "eventType") ? "eventType" : "value"));
    if (modes.size > 1) fail(context, `${context} entries must all use the same heatmap color mode`);
    value.forEach((entry, index) => {
      if (typeof entry === "string") return color(entry, `${context}[${index}]`);
      assertAllowedProperties(entry, own(entry, "eventType") ? ["eventType", "color"] : ["value", "color"], `${context}[${index}]`);
      if (!own(entry, "color")) fail(context, `${context}[${index}] is missing 'color'`);
      color(entry.color, `${context}[${index}].color`);
      if (own(entry, "eventType")) assertString(entry.eventType, `${context}[${index}].eventType`);
      else {
        if (!own(entry, "value")) fail(context, `${context}[${index}] is missing 'value'`);
        assertFiniteNumber(entry.value, `${context}[${index}].value`);
      }
    });
  }
  function validateOptions(options, context = "Timeline options") {
    assertAllowedProperties(options, OPTION_KEYS.root, context);
    const bool = ["showLensHighlight", "showWarnings"];
    bool.forEach((key) => {
      if (own(options, key)) assertBoolean(options[key], `${context}.${key}`);
    });
    ["backgroundColor", "highlightColor"].forEach((key) => {
      if (own(options, key)) color(options[key], `${context}.${key}`);
    });
    if (own(options, "fontFamily")) assertString(options.fontFamily, `${context}.fontFamily`);
    if (own(options, "hover")) assertFiniteNumber(options.hover, `${context}.hover`, { min: 0 });
    if (own(options, "controls")) {
      assertAllowedProperties(options.controls, OPTION_KEYS.controls, `${context}.controls`);
      for (const key of Object.keys(options.controls)) {
        assertAllowedProperties(options.controls[key], OPTION_KEYS.control, `${context}.controls.${key}`);
        if (own(options.controls[key], "show")) assertBoolean(options.controls[key].show, `${context}.controls.${key}.show`);
      }
    }
    if (own(options, "scaleGuide")) {
      const item = options.scaleGuide;
      assertAllowedProperties(item, OPTION_KEYS.scaleGuide, `${context}.scaleGuide`);
      ["lineColor", "textColor"].forEach((key) => {
        if (own(item, key)) color(item[key], `${context}.scaleGuide.${key}`);
      });
      if (own(item, "textFormat")) assertString(item.textFormat, `${context}.scaleGuide.textFormat`);
      ["width", "snapDistance"].forEach((key) => {
        if (own(item, key)) assertFiniteNumber(item[key], `${context}.scaleGuide.${key}`, { min: 0 });
      });
      ["showAtBottom", "showAtTop"].forEach((key) => {
        if (own(item, key)) assertBoolean(item[key], `${context}.scaleGuide.${key}`);
      });
    }
    if (own(options, "entities")) {
      const item = options.entities;
      assertAllowedProperties(item, OPTION_KEYS.entities, `${context}.entities`);
      if (own(item, "glyphPosition")) assertOneOf(item.glyphPosition, ALLOWED_VALUES.glyphPosition, `${context}.entities.glyphPosition`);
      if (own(item, "labelBackgroundColor")) optionalColor(item.labelBackgroundColor, `${context}.entities.labelBackgroundColor`);
      ["showCircles"].forEach((key) => {
        if (own(item, key)) assertBoolean(item[key], `${context}.entities.${key}`);
      });
      if (own(item, "showLines")) assertOneOf(item.showLines, ["always", "individualEvents", "never"], `${context}.entities.showLines`);
      ["standardRowHeight", "truncateLabelsAt"].forEach((key) => {
        if (own(item, key)) assertFiniteNumber(item[key], `${context}.entities.${key}`, { min: 0 });
      });
    }
    if (own(options, "events")) {
      const item = options.events;
      assertAllowedProperties(item, OPTION_KEYS.events, `${context}.events`);
      if (own(item, "heatmapColor")) validateHeatmapColor(item.heatmapColor, `${context}.events.heatmapColor`);
      if (own(item, "heatmapDirection")) assertOneOf(item.heatmapDirection, ALLOWED_VALUES.heatmapDirection, `${context}.events.heatmapDirection`);
      ["heatmapPadding", "showEventFolds"].forEach((key) => {
        if (own(item, key)) assertBoolean(item[key], `${context}.events.${key}`);
      });
      ["heatmapThreshold"].forEach((key) => {
        if (own(item, key)) assertFiniteNumber(item[key], `${context}.events.${key}`, { min: 0 });
      });
      if (own(item, "heatmapValue") && item.heatmapValue !== null) assertString(item.heatmapValue, `${context}.events.heatmapValue`);
      if (own(item, "joinStyle")) assertOneOf(item.joinStyle, ALLOWED_VALUES.joinStyle, `${context}.events.joinStyle`);
      if (own(item, "revealHeatmapAlpha")) assertFiniteNumber(item.revealHeatmapAlpha, `${context}.events.revealHeatmapAlpha`, { min: 0, max: 1 });
      if (own(item, "showLines")) assertOneOf(item.showLines, ["all", "focus"], `${context}.events.showLines`);
    }
    if (own(options, "focus")) {
      const item = options.focus;
      assertAllowedProperties(item, OPTION_KEYS.focus, `${context}.focus`);
      if (own(item, "backgroundColor")) color(item.backgroundColor, `${context}.focus.backgroundColor`);
      ["reorder", "showEventsOnNeighbors"].forEach((key) => {
        if (own(item, key)) assertBoolean(item[key], `${context}.focus.${key}`);
      });
    }
    if (own(options, "scales")) validateScaleOptions(options.scales, `${context}.scales`);
    if (own(options, "timeSeriesCharts")) {
      const item = options.timeSeriesCharts;
      assertAllowedProperties(item, OPTION_KEYS.timeSeriesCharts, `${context}.timeSeriesCharts`);
      if (own(item, "position")) assertOneOf(item.position, ALLOWED_VALUES.timeSeriesChartPosition, `${context}.timeSeriesCharts.position`);
      if (own(item, "sizePercent")) assertFiniteNumber(item.sizePercent, `${context}.timeSeriesCharts.sizePercent`, { min: 0 });
    }
    return options;
  }
  function validateScaleOptions(item, context) {
    assertAllowedProperties(item, OPTION_KEYS.scales, context);
    ["backgroundColor", "borderColor"].forEach((key) => {
      if (own(item, key)) optionalColor(item[key], `${context}.${key}`);
    });
    if (own(item, "textColor")) color(item.textColor, `${context}.textColor`);
    ["showAtBottom", "showAtTop", "twelveHourClock"].forEach((key) => {
      if (own(item, key)) assertBoolean(item[key], `${context}.${key}`);
    });
    if (own(item, "textSize")) assertFiniteNumber(item.textSize, `${context}.textSize`, { positive: true });
    if (own(item, "dateOrder")) assertOneOf(item.dateOrder, ALLOWED_VALUES.dateOrder, `${context}.dateOrder`);
    if (own(item, "panLimit")) assertOneOf(item.panLimit, ALLOWED_VALUES.panLimit, `${context}.panLimit`);
    if (own(item, "wrapping")) assertOneOf(item.wrapping, ALLOWED_VALUES.scaleWrapping, `${context}.wrapping`);
    if (own(item, "dateTimeFormats")) {
      assertAllowedProperties(item.dateTimeFormats, DATE_TIME_FORMAT_SLOTS, `${context}.dateTimeFormats`);
      Object.entries(item.dateTimeFormats).forEach(([key, value]) => assertString(value, `${context}.dateTimeFormats.${key}`));
    }
    if (own(item, "dateTimeNames")) {
      const keys = Object.keys(DATE_TIME_NAMES);
      assertAllowedProperties(item.dateTimeNames, keys, `${context}.dateTimeNames`);
      Object.entries(item.dateTimeNames).forEach(([key, value]) => {
        assertUniqueStringArray(value, `${context}.dateTimeNames.${key}`);
        const expected = key === "ampmNames" ? 2 : key.includes("Month") ? 12 : 7;
        if (value.length !== expected) fail(context, `${context}.dateTimeNames.${key} must contain ${expected} names`);
      });
    }
    if (own(item, "zoomOutLimit") && item.zoomOutLimit !== "auto") {
      assertAllowedProperties(item.zoomOutLimit, OPTION_KEYS.zoomOutLimit, `${context}.zoomOutLimit`);
      if (!own(item.zoomOutLimit, "unit")) fail(context, `${context}.zoomOutLimit is missing 'unit'`);
      assertOneOf(item.zoomOutLimit.unit, ALLOWED_VALUES.zoomUnit, `${context}.zoomOutLimit.unit`);
      if (own(item.zoomOutLimit, "value")) assertFiniteNumber(item.zoomOutLimit.value, `${context}.zoomOutLimit.value`, { positive: true });
    }
  }
  function validateEventName(name, context = "Timeline event name") {
    assertString(name, context);
    assertOneOf(name, SUPPORTED_EVENTS, context);
  }
  function validateTimeRange(value, context) {
    assertAllowedProperties(value, ["start", "end", "startNanoseconds", "endNanoseconds"], context);
    if (!own(value, "start") || !own(value, "end")) fail(context, `${context} requires start and end`);
    assertValidTime(value.start, `${context}.start`);
    assertValidTime(value.end, `${context}.end`);
    ["startNanoseconds", "endNanoseconds"].forEach((key) => {
      if (own(value, key)) assertFiniteNumber(value[key], `${context}.${key}`);
    });
  }

  // src/engine/timeline/time.js
  var RESOLUTIONS = Object.freeze({
    millisecond: 1e6,
    microsecond: 1e3,
    nanosecond: 1
  });
  var NS_PER_MS = 1000000n;
  var MS_PER_DAY = 864e5;
  var SAFE_INTEGER_SPAN = BigInt(Number.MAX_SAFE_INTEGER) - BigInt(Number.MIN_SAFE_INTEGER);
  var SAFE_SPAN_NANOSECONDS = Object.freeze({
    nanosecond: SAFE_INTEGER_SPAN / 1000000n * 1000000n,
    microsecond: SAFE_INTEGER_SPAN / 1000n * 1000000n
  });
  function utcFromComponents(year, month, day, hours, minutes, seconds, milliseconds) {
    const date = /* @__PURE__ */ new Date(0);
    date.setUTCFullYear(year, month, day);
    date.setUTCHours(hours, minutes, seconds, milliseconds);
    return date.getTime();
  }
  function toWallMilliseconds(value) {
    assertValidTime(value, "time");
    if (typeof value === "number") return value;
    return utcFromComponents(
      value.getFullYear(),
      value.getMonth(),
      value.getDate(),
      value.getHours(),
      value.getMinutes(),
      value.getSeconds(),
      value.getMilliseconds()
    );
  }
  function fromWallMilliseconds(value) {
    assertFiniteNumber(value, "wall-clock milliseconds");
    const utc = new Date(value);
    const local = /* @__PURE__ */ new Date(0);
    local.setFullYear(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
    local.setHours(utc.getUTCHours(), utc.getUTCMinutes(), utc.getUTCSeconds(), utc.getUTCMilliseconds());
    return local;
  }
  function toEpochNanoseconds(time, nanoseconds = 0) {
    assertValidTime(time, "time");
    assertFiniteNumber(nanoseconds, "nanoseconds");
    const milliseconds = toWallMilliseconds(time);
    const wholeMilliseconds = Math.floor(milliseconds);
    const fractionalNanoseconds = Math.round((milliseconds - wholeMilliseconds) * 1e6);
    return BigInt(wholeMilliseconds) * NS_PER_MS + BigInt(fractionalNanoseconds) + BigInt(Math.round(nanoseconds));
  }
  function floorDiv(value, divisor) {
    let result = value / divisor;
    if (value < 0n && value % divisor !== 0n) result -= 1n;
    return result;
  }
  function fromEpochNanoseconds(value) {
    const epochNanoseconds = typeof value === "bigint" ? value : BigInt(value);
    const milliseconds = floorDiv(epochNanoseconds, NS_PER_MS);
    const nanoseconds = Number(epochNanoseconds - milliseconds * NS_PER_MS);
    return { time: fromWallMilliseconds(Number(milliseconds)), timeNanoseconds: nanoseconds };
  }
  function normalizeTime(time, nanoseconds = 0) {
    const epochNanoseconds = toEpochNanoseconds(time, nanoseconds);
    const output = fromEpochNanoseconds(epochNanoseconds);
    return { epochNanoseconds, ...output };
  }
  function normalizeTimeRange(value, context = "time range") {
    if (value?.start?.epochNanoseconds !== void 0 && value?.end?.epochNanoseconds !== void 0) {
      const start2 = normalizeTime(value.start.time, value.start.timeNanoseconds || 0);
      const end2 = normalizeTime(value.end.time, value.end.timeNanoseconds || 0);
      return start2.epochNanoseconds <= end2.epochNanoseconds ? { start: start2, end: end2 } : { start: end2, end: start2 };
    }
    const isRange = value && typeof value === "object" && !(value instanceof Date) && "start" in value;
    const start = isRange ? normalizeTime(value.start, value.startNanoseconds || 0) : normalizeTime(value, 0);
    const end = isRange ? normalizeTime(value.end, value.endNanoseconds || 0) : start;
    return start.epochNanoseconds <= end.epochNanoseconds ? { start, end } : { start: end, end: start };
  }
  function exportTimeRange(range) {
    return {
      start: new Date(range.start.time.getTime()),
      end: new Date(range.end.time.getTime()),
      startNanoseconds: range.start.timeNanoseconds,
      endNanoseconds: range.end.timeNanoseconds
    };
  }
  function chooseResolution(times, showWarnings = false) {
    if (!Array.isArray(times)) fail("times", "times must be an array");
    if (times.length === 0) return { resolution: "millisecond", unitNanoseconds: RESOLUTIONS.millisecond, origin: 0n };
    const values = times.map((value) => typeof value === "bigint" ? value : toEpochNanoseconds(value.time ?? value, value.timeNanoseconds ?? value.nanoseconds ?? 0));
    const minimum = values.reduce((a, b) => a < b ? a : b);
    const maximum = values.reduce((a, b) => a > b ? a : b);
    const requiresNanoseconds = values.some((value) => value % 1000n !== 0n);
    const requiresMicroseconds = requiresNanoseconds || values.some((value) => value % NS_PER_MS !== 0n);
    const requested = requiresNanoseconds ? "nanosecond" : requiresMicroseconds ? "microsecond" : "millisecond";
    const candidates = requested === "nanosecond" ? ["nanosecond", "microsecond", "millisecond"] : requested === "microsecond" ? ["microsecond", "millisecond"] : ["millisecond"];
    const midpoint = (minimum + maximum) / 2n;
    const resolution = candidates.find((name) => {
      const divisor2 = BigInt(RESOLUTIONS[name]);
      const origin2 = floorDiv(midpoint, divisor2) * divisor2;
      const encodedMinimum = (minimum - origin2) / divisor2;
      const encodedMaximum = (maximum - origin2) / divisor2;
      const safeSpan = SAFE_SPAN_NANOSECONDS[name];
      return (!safeSpan || maximum - minimum < safeSpan) && encodedMinimum >= BigInt(Number.MIN_SAFE_INTEGER) && encodedMaximum <= BigInt(Number.MAX_SAFE_INTEGER);
    }) || "millisecond";
    if (resolution !== requested) {
      warn(`Timeline ${requested} precision is unsafe for this time span; using ${resolution} precision.`, showWarnings);
    }
    const divisor = BigInt(RESOLUTIONS[resolution]);
    const origin = floorDiv(midpoint, divisor) * divisor;
    return { resolution, unitNanoseconds: RESOLUTIONS[resolution], origin };
  }
  function encodeTime(epochNanoseconds, resolution) {
    const value = typeof epochNanoseconds === "bigint" ? epochNanoseconds : BigInt(epochNanoseconds);
    const divisor = BigInt(resolution.unitNanoseconds);
    const encoded = Number((value - resolution.origin) / divisor);
    if (!Number.isSafeInteger(encoded)) fail("time", "time exceeds safe integer range");
    return encoded;
  }
  function decodeTime(value, resolution) {
    if (!Number.isSafeInteger(value)) fail("time", "encoded time must be a safe integer");
    return resolution.origin + BigInt(value) * BigInt(resolution.unitNanoseconds);
  }
  var AGGREGATION_INTERVALS = Object.freeze([
    ...["nanosecond", "microsecond", "millisecond"].flatMap((unit, unitIndex) => [1, 2, 5, 10, 20, 50, 100, 200, 500].map((value) => ({ unit, value, nanoseconds: value * 1e3 ** unitIndex }))),
    ...[1, 2, 5, 10, 15, 30].map((value) => ({ unit: "second", value, nanoseconds: value * 1e9 })),
    ...[1, 2, 5, 10, 15, 30].map((value) => ({ unit: "minute", value, nanoseconds: value * 6e10 })),
    ...[1, 2, 6, 12].map((value) => ({ unit: "hour", value, nanoseconds: value * 36e11 })),
    ...[1, 2].map((value) => ({ unit: "day", value, nanoseconds: value * 864e11 })),
    { unit: "week", value: 1, nanoseconds: 6048e11 },
    ...[1, 3, 6].map((value) => ({ unit: "month", value, nanoseconds: value * 26298e11 })),
    ...[1, 2, 5, 10, 20, 50, 100, 200, 500, 1e3].map((value) => ({ unit: "year", value, nanoseconds: value * 315576e11 }))
  ]);
  function selectAggregationInterval(startNanoseconds, endNanoseconds, pixels) {
    const start = typeof startNanoseconds === "bigint" ? startNanoseconds : BigInt(startNanoseconds);
    const end = typeof endNanoseconds === "bigint" ? endNanoseconds : BigInt(endNanoseconds);
    assertFiniteNumber(pixels, "pixels", { positive: true });
    const desired = Number(end - start) * 8 / pixels;
    return AGGREGATION_INTERVALS.find((interval) => interval.nanoseconds >= desired) || AGGREGATION_INTERVALS[AGGREGATION_INTERVALS.length - 1];
  }
  var FIXED_INTERVAL_MS = {
    nanosecond: 1e-6,
    microsecond: 1e-3,
    millisecond: 1,
    second: 1e3,
    minute: 6e4,
    hour: 36e5,
    day: MS_PER_DAY,
    week: 7 * MS_PER_DAY
  };
  function addInterval(time, interval, count = 1) {
    assertValidTime(time, "time");
    assertFiniteNumber(count, "interval count");
    const milliseconds = toWallMilliseconds(time);
    const date = new Date(milliseconds);
    const amount = (interval.value ?? interval.count ?? 1) * count;
    if (interval.unit === "year") date.setUTCFullYear(date.getUTCFullYear() + amount);
    else if (interval.unit === "month") date.setUTCMonth(date.getUTCMonth() + amount);
    else if (interval.unit === "week") date.setUTCDate(date.getUTCDate() + 7 * amount);
    else if (interval.unit === "day") date.setUTCDate(date.getUTCDate() + amount);
    else return fromWallMilliseconds(milliseconds + FIXED_INTERVAL_MS[interval.unit] * amount);
    return fromWallMilliseconds(date.getTime());
  }
  function roundCalendarDown(milliseconds, interval) {
    const date = new Date(milliseconds);
    const multiple = interval.value ?? interval.count ?? 1;
    if (interval.unit === "year") return utcFromComponents(Math.floor(date.getUTCFullYear() / multiple) * multiple, 0, 1, 0, 0, 0, 0);
    if (interval.unit === "month") return utcFromComponents(date.getUTCFullYear(), Math.floor(date.getUTCMonth() / multiple) * multiple, 1, 0, 0, 0, 0);
    if (interval.unit === "day") return utcFromComponents(date.getUTCFullYear(), date.getUTCMonth(), Math.floor(date.getUTCDate() / multiple) * multiple, 0, 0, 0, 0);
    if (interval.unit === "week") {
      const mondayAnchor = utcFromComponents(2e3, 0, 3, 0, 0, 0, 0);
      const day = utcFromComponents(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0, 0);
      return mondayAnchor + Math.floor((day - mondayAnchor) / (multiple * 7 * MS_PER_DAY)) * multiple * 7 * MS_PER_DAY;
    }
    return null;
  }
  function roundToInterval(time, interval, direction = "floor") {
    assertOneOf(direction, ["floor", "ceil"], "rounding direction");
    assertValidTime(time, "time");
    const milliseconds = toWallMilliseconds(time);
    if (["year", "month", "week", "day"].includes(interval.unit)) {
      const floor = roundCalendarDown(milliseconds, interval);
      if (direction === "floor" || floor === milliseconds) return fromWallMilliseconds(floor);
      return addInterval(fromWallMilliseconds(floor), interval);
    }
    const size = FIXED_INTERVAL_MS[interval.unit] * (interval.value ?? interval.count ?? 1);
    const operation = direction === "ceil" ? Math.ceil : Math.floor;
    return fromWallMilliseconds(operation(milliseconds / size) * size);
  }
  function pad(value, width = 2) {
    return String(value).padStart(width, "0");
  }
  function formatTime(time, nanoseconds = 0, format = DATE_TIME_FORMATS.dateTimeSeconds, options = {}) {
    const normalized = normalizeTime(time, nanoseconds);
    const date = new Date(toWallMilliseconds(normalized.time));
    const names = { ...DATE_TIME_NAMES, ...options.dateTimeNames || {} };
    const hour24 = date.getUTCHours();
    const hour12 = hour24 % 12 || 12;
    const fraction = `${pad(date.getUTCMilliseconds(), 3)}${pad(normalized.timeNanoseconds, 6)}`;
    const values = {
      yyyy: pad(date.getUTCFullYear(), 4),
      yy: pad(date.getUTCFullYear() % 100, 2),
      MMMMM: names.fullMonthNames[date.getUTCMonth()],
      MMMM: names.fullMonthNamesInDate[date.getUTCMonth()],
      MMM: names.shortMonthNames[date.getUTCMonth()],
      MM: pad(date.getUTCMonth() + 1),
      M: date.getUTCMonth() + 1,
      EEEE: names.fullDayOfWeekNames[date.getUTCDay()],
      EEE: names.shortDayOfWeekNames[date.getUTCDay()],
      dddd: names.fullDayOfWeekNames[date.getUTCDay()],
      ddd: names.shortDayOfWeekNames[date.getUTCDay()],
      dd: pad(date.getUTCDate()),
      d: date.getUTCDate(),
      HH: pad(hour24),
      H: hour24,
      hh: pad(hour12),
      h: hour12,
      mm: pad(date.getUTCMinutes()),
      m: date.getUTCMinutes(),
      ss: pad(date.getUTCSeconds()),
      s: date.getUTCSeconds(),
      tt: names.ampmNames[hour24 < 12 ? 0 : 1],
      t: names.ampmNames[hour24 < 12 ? 0 : 1].charAt(0)
    };
    let effective = options.twelveHourClock ? format.replace(/HH/g, "hh").replace(/\bH\b/g, "h") : format;
    if (options.twelveHourClock && /(?:hh|\bh\b)/.test(effective) && !/(^|[^A-Za-z])tt?([^A-Za-z]|$)/.test(effective)) effective += " tt";
    return effective.replace(/f{1,9}|yyyy|MMMMM|MMMM|dddd|MMM|ddd|yy|MM|dd|HH|hh|mm|ss|tt|M|d|H|h|m|s|t/g, (token) => {
      if (token[0] === "f") return fraction.slice(0, token.length);
      return String(values[token]);
    });
  }
  var WRAP_BASE_RANGES = Object.freeze({
    day: { start: utcFromComponents(2e3, 0, 1, 0, 0, 0, 0), end: utcFromComponents(2e3, 0, 2, 0, 0, 0, 0) },
    week: { start: utcFromComponents(2e3, 0, 3, 0, 0, 0, 0), end: utcFromComponents(2e3, 0, 10, 0, 0, 0, 0) },
    month: { start: utcFromComponents(2e3, 0, 1, 0, 0, 0, 0), end: utcFromComponents(2e3, 1, 1, 0, 0, 0, 0) },
    year: { start: utcFromComponents(2e3, 0, 1, 0, 0, 0, 0), end: utcFromComponents(2001, 0, 1, 0, 0, 0, 0) }
  });
  function wrapTime(time, nanoseconds = 0, wrapping = "off") {
    assertOneOf(wrapping, ["off", "day", "week", "month", "year"], "scale wrapping");
    const normalized = normalizeTime(time, nanoseconds);
    if (wrapping === "off") return normalized;
    const date = new Date(toWallMilliseconds(normalized.time));
    const parts = [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds()];
    let milliseconds;
    if (wrapping === "day") milliseconds = utcFromComponents(2e3, 0, 1, ...parts);
    if (wrapping === "week") {
      const mondayIndex = (date.getUTCDay() + 6) % 7;
      milliseconds = utcFromComponents(2e3, 0, 3 + mondayIndex, ...parts);
    }
    if (wrapping === "month") milliseconds = utcFromComponents(2e3, 0, date.getUTCDate(), ...parts);
    if (wrapping === "year") milliseconds = utcFromComponents(2e3, date.getUTCMonth(), date.getUTCDate(), ...parts);
    return normalizeTime(milliseconds, normalized.timeNanoseconds);
  }
  function nextBoundary(milliseconds, wrapping) {
    const date = new Date(milliseconds);
    if (wrapping === "day") return utcFromComponents(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1, 0, 0, 0, 0);
    if (wrapping === "week") {
      const days = 7 - (date.getUTCDay() + 6) % 7;
      return utcFromComponents(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days, 0, 0, 0, 0);
    }
    if (wrapping === "month") return utcFromComponents(date.getUTCFullYear(), date.getUTCMonth() + 1, 1, 0, 0, 0, 0);
    return utcFromComponents(date.getUTCFullYear() + 1, 0, 1, 0, 0, 0, 0);
  }
  function splitWrappedRange(range, wrapping) {
    const normalized = normalizeTimeRange(range);
    if (wrapping === "off") return [normalized];
    assertOneOf(wrapping, ["day", "week", "month", "year"], "scale wrapping");
    const result = [];
    let cursor = normalized.start;
    while (cursor.epochNanoseconds < normalized.end.epochNanoseconds) {
      const cursorMs = toWallMilliseconds(cursor.time);
      const boundary = normalizeTime(nextBoundary(cursorMs, wrapping));
      const segmentEnd = boundary.epochNanoseconds < normalized.end.epochNanoseconds ? boundary : normalized.end;
      let start = wrapTime(cursor.time, cursor.timeNanoseconds, wrapping);
      let end;
      if (segmentEnd === boundary) {
        const base2 = WRAP_BASE_RANGES[wrapping];
        end = normalizeTime(base2.end);
      } else end = wrapTime(segmentEnd.time, segmentEnd.timeNanoseconds, wrapping);
      result.push({ start, end });
      cursor = segmentEnd;
    }
    if (result.length === 0) {
      const point = wrapTime(normalized.start.time, normalized.start.timeNanoseconds, wrapping);
      result.push({ start: point, end: point });
    }
    return result;
  }
  function wrappedIntersects(itemRange, visibleRange, wrapping = "off") {
    const items = splitWrappedRange(itemRange, wrapping);
    const visible = normalizeTimeRange(visibleRange);
    return items.some((item) => item.end.epochNanoseconds >= visible.start.epochNanoseconds && item.start.epochNanoseconds <= visible.end.epochNanoseconds);
  }

  // src/engine/timeline/aggregation.js
  var DENSITY_TRANSITION_TIME = 300;
  var REVEAL_TRANSITION_TIME = 150;
  var FOLD_TRANSITION_TIME = 150;
  var MAX_REVEALED_CELL_FADE = 0.5;
  var SUMMARY_JOIN_DISTANCE = 8;
  function eventValue(event, key) {
    if (key === null) return 1;
    const value = event.input.data?.[key];
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  }
  function contributes(event, entityId, direction) {
    if (direction === "any") return event.endpoints.all.includes(entityId);
    return event.endpoints[direction].includes(entityId);
  }
  function entityColor(model, id) {
    return model.normalized.entities[id]?.style.color || "#3ebd93";
  }
  function resolveEventColor(model, event, rowEntityId) {
    const mode = event.style.color;
    if (!["from", "to", "entity", "inverse"].includes(mode)) return mode;
    const from = event.endpoints.from.map((id) => entityColor(model, id));
    const to = event.endpoints.to.map((id) => entityColor(model, id));
    if (mode === "entity") return entityColor(model, rowEntityId || event.endpoints.all[0]);
    if (mode === "from") return averageColors(from);
    if (mode === "to") return averageColors(to.length ? to : from);
    const inTarget = event.endpoints.to.includes(rowEntityId);
    return averageColors(inTarget && from.length ? from : to.length ? to : from);
  }
  function percentile(values, value) {
    if (values.length < 2) return 1;
    const sorted = [...values].sort((a, b) => a - b);
    const index = sorted.findLastIndex((item) => item <= value);
    return Math.max(0, index) / (sorted.length - 1);
  }
  function heatmapColor(option, model, entries, value, values) {
    if (typeof option === "string") return option;
    if (option === null) return averageColors(entries.map(({ event, entityId }) => resolveEventColor(model, event, entityId)));
    if (option.length === 0) return "#3ebd93";
    if (typeof option[0] === "string") {
      const amount = percentile(values, value);
      const scaled = amount * (option.length - 1);
      const index = Math.min(option.length - 2, Math.floor(scaled));
      return option.length === 1 ? option[0] : interpolateColor(option[index], option[index + 1], scaled - index);
    }
    if (Object.prototype.hasOwnProperty.call(option[0], "value")) {
      const sorted = [...option].sort((a, b) => a.value - b.value);
      return (sorted.find((step) => value <= step.value) || sorted.at(-1)).color;
    }
    for (const priority of option) {
      if (entries.some(({ event }) => event.typeName === priority.eventType)) return priority.color;
    }
    return resolveEventColor(model, entries[0].event, entries[0].entityId);
  }
  function visibleEvents(model, rows) {
    const rowEntities = new Set(rows.rows.flatMap((row) => row.entityIds));
    return Object.values(model.normalized.events).filter((event) => model.inRange(event.id) && event.endpoints.all.some((id) => rowEntities.has(id)));
  }
  function transitionValue(transition, now, duration) {
    if (!transition) return 0;
    const amount = Math.max(0, Math.min(1, (now - transition.startedAt) / duration));
    return transition.from + (transition.target - transition.from) * amount;
  }
  var AggregationState = class {
    constructor() {
      this.density = null;
      this.reveals = /* @__PURE__ */ new Map();
    }
    reset() {
      this.density = null;
      this.reveals.clear();
    }
    densityAlpha(target, now) {
      if (!this.density) {
        this.density = { from: target, target, startedAt: now };
        return target;
      }
      const current = transitionValue(this.density, now, DENSITY_TRANSITION_TIME);
      if (target !== this.density.target) this.density = { from: current, target, startedAt: now };
      const value = transitionValue(this.density, now, DENSITY_TRANSITION_TIME);
      if (Math.abs(value - this.density.target) < 1e-9) this.density = { from: target, target, startedAt: now };
      return value;
    }
    revealAlphas(ids, now) {
      const active = new Set(ids);
      active.forEach((id) => {
        const prior = this.reveals.get(id);
        if (!prior) this.reveals.set(id, { from: 0, target: 1, startedAt: now });
        else if (prior.target !== 1) this.reveals.set(id, { from: transitionValue(prior, now, REVEAL_TRANSITION_TIME), target: 1, startedAt: now });
      });
      this.reveals.forEach((prior, id) => {
        if (!active.has(id) && prior.target !== 0) {
          this.reveals.set(id, { from: transitionValue(prior, now, REVEAL_TRANSITION_TIME), target: 0, startedAt: now });
        }
      });
      const values = /* @__PURE__ */ new Map();
      this.reveals.forEach((transition, id) => {
        const value = transitionValue(transition, now, REVEAL_TRANSITION_TIME);
        if (value > 0) values.set(id, value);
        if (transition.target === 0 && value <= 0) this.reveals.delete(id);
        else if (Math.abs(value - transition.target) < 1e-9) this.reveals.set(id, { from: transition.target, target: transition.target, startedAt: now });
      });
      return values;
    }
    isActive(now) {
      const densityActive = this.density && Math.abs(transitionValue(this.density, now, DENSITY_TRANSITION_TIME) - this.density.target) > 1e-9;
      const revealActive = [...this.reveals.values()].some((transition) => Math.abs(transitionValue(transition, now, REVEAL_TRANSITION_TIME) - transition.target) > 1e-9);
      return !!densityActive || revealActive;
    }
  };
  function fixedBucketRange(time, interval) {
    const size = BigInt(Math.round(interval.nanoseconds));
    let start = time.epochNanoseconds / size * size;
    if (time.epochNanoseconds < 0n && time.epochNanoseconds % size !== 0n) start -= size;
    return {
      start: normalizeTime(Number(start / 1000000n), Number(start % 1000000n)),
      end: normalizeTime(Number((start + size) / 1000000n), Number((start + size) % 1000000n))
    };
  }
  function bucketRange(time, interval) {
    if (interval.unit !== "month" && interval.unit !== "year") return fixedBucketRange(time, interval);
    const start = normalizeTime(roundToInterval(time.time, interval));
    return { start, end: normalizeTime(addInterval(start.time, interval)) };
  }
  function buildHeatmap(model, rows, events, xForTime, timelineBounds, range, alpha, revealAlphas) {
    if (alpha <= 0) return [];
    const options = model.options().events;
    const pixels = Math.max(1, timelineBounds.x2 - timelineBounds.x1);
    const interval = selectAggregationInterval(range.start.epochNanoseconds, range.end.epochNanoseconds, pixels);
    const buckets = /* @__PURE__ */ new Map();
    const eventRows = [...new Set(Object.values(rows.entityIndex))];
    events.forEach((event) => {
      eventRows.forEach((row) => row.entityIds.forEach((entityId) => {
        if (!contributes(event, entityId, options.heatmapDirection)) return;
        splitWrappedRange(event.range, model.options().scales.wrapping).forEach((segment) => {
          const visibleStart = segment.start.epochNanoseconds < range.start.epochNanoseconds ? range.start : segment.start;
          const visibleEnd2 = segment.end.epochNanoseconds > range.end.epochNanoseconds ? range.end : segment.end;
          if (visibleStart.epochNanoseconds > visibleEnd2.epochNanoseconds) return;
          let bucket = bucketRange(visibleStart, interval);
          while (bucket.start.epochNanoseconds <= visibleEnd2.epochNanoseconds) {
            const key = `${row.id}|${bucket.start.epochNanoseconds}`;
            if (!buckets.has(key)) buckets.set(key, { row, entries: [], value: 0, range: bucket });
            const item = buckets.get(key);
            item.entries.push({ event, entityId });
            item.value += eventValue(event, options.heatmapValue);
            if (bucket.end.epochNanoseconds > visibleEnd2.epochNanoseconds) break;
            bucket = bucketRange(bucket.end, interval);
          }
        });
      }));
    });
    const values = [...buckets.values()].map((item) => item.value);
    const maximum = Math.max(1, ...values.map(Math.abs));
    return [...buckets.values()].map((item) => {
      const padding = options.heatmapPadding ? 0.5 : 0;
      const x1 = xForTime(item.range.start);
      const x2 = xForTime(item.range.end);
      const color2 = heatmapColor(options.heatmapColor, model, item.entries, item.value, values);
      const revealAlpha = Math.max(0, ...item.entries.map(({ event }) => revealAlphas.get(event.id) || 0));
      const cellAlpha = alpha * (1 - revealAlpha * model.options().events.revealHeatmapAlpha * MAX_REVEALED_CELL_FADE);
      return {
        id: `_heatmap|${item.row.id}|${item.range.start.epochNanoseconds}`,
        rowId: item.row.id,
        eventIds: [...new Set(item.entries.map((entry) => entry.event.id))],
        x: Math.min(x1, x2) + padding,
        y: item.row.y1 + padding,
        width: Math.max(1, Math.abs(x2 - x1) - padding * 2),
        height: Math.max(1, item.row.height - padding * 2),
        value: item.value,
        range: item.range,
        color: multiplyColorAlpha(color2, Math.min(1, Math.abs(item.value) / maximum) * cellAlpha),
        alpha: cellAlpha,
        interval
      };
    });
  }
  function buildSummaries(model, rows, events, xForTime) {
    const byRow = /* @__PURE__ */ new Map();
    events.forEach((event) => {
      const eventRows = new Set(event.endpoints.all.map((entityId) => rows.entityIndex[entityId]).filter(Boolean));
      eventRows.forEach((row) => {
        if (!byRow.has(row.id)) byRow.set(row.id, { row, entries: [] });
        byRow.get(row.id).entries.push({ event, x: xForTime(event.range.start) });
      });
    });
    const summaries = [];
    byRow.forEach(({ row, entries }) => {
      entries.sort((left, right) => left.x - right.x || left.event.id.localeCompare(right.event.id));
      let chain = [];
      const flush = () => {
        if (chain.length < 2) {
          chain = [];
          return;
        }
        const chainEvents = chain.map((item) => item.event);
        const relatedRows = chainEvents.flatMap((event) => event.endpoints.all.map((id) => rows.entityIndex[id]).filter(Boolean));
        summaries.push({
          id: `_eventSummary|${row.id}|${chain[0].event.id}|${chain.at(-1).event.id}`,
          rowId: row.id,
          eventIds: [...new Set(chainEvents.map((event) => event.id))],
          range: {
            start: chainEvents.reduce((a, event) => event.range.start.epochNanoseconds < a.epochNanoseconds ? event.range.start : a, chainEvents[0].range.start),
            end: chainEvents.reduce((a, event) => event.range.end.epochNanoseconds > a.epochNanoseconds ? event.range.end : a, chainEvents[0].range.end)
          },
          x1: chain[0].x,
          x2: chain.at(-1).x,
          y: (row.y1 + row.y2) / 2,
          y1: Math.min(...relatedRows.map((item) => (item.y1 + item.y2) / 2)),
          y2: Math.max(...relatedRows.map((item) => (item.y1 + item.y2) / 2)),
          color: averageColors(chainEvents.map((event) => resolveEventColor(model, event, row.entityIds[0])))
        });
        chain = [];
      };
      entries.forEach((entry) => {
        if (chain.length && entry.x - chain.at(-1).x > SUMMARY_JOIN_DISTANCE) flush();
        chain.push(entry);
      });
      flush();
    });
    return summaries;
  }
  function buildFolds(model, events, revealAlphas, foldState, xForTime, now) {
    if (!model.options().events.showEventFolds || revealAlphas.size) return [];
    const distinctX = [...new Set(events.map((event) => Math.round(xForTime(event.range.start))))].sort((a, b) => a - b);
    const minimumGap = distinctX.length < 2 ? Infinity : Math.min(...distinctX.slice(1).map((value, index) => value - distinctX[index]));
    if (minimumGap < 8) return [];
    const groups = /* @__PURE__ */ new Map();
    events.forEach((event) => {
      if (event.range.start.epochNanoseconds !== event.range.end.epochNanoseconds) return;
      const key = event.range.start.epochNanoseconds.toString();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(event);
    });
    return [...groups.entries()].filter(([, items]) => items.length > 1).map(([time, items]) => {
      const progress = foldState.progress(time, now);
      return {
        id: `_fold|${time}`,
        time: BigInt(time),
        eventIds: items.map((item) => item.id),
        open: foldState.openTime === time,
        progress
      };
    });
  }
  var FoldState = class {
    constructor() {
      this.openTime = null;
      this.closingTime = null;
      this.changedAt = 0;
    }
    toggle(time, now = Date.now()) {
      const value = time === null ? null : String(time);
      if (this.openTime === value) {
        this.closingTime = this.openTime;
        this.openTime = null;
      } else {
        this.openTime = value;
        this.closingTime = null;
      }
      this.changedAt = now;
      return this.openTime;
    }
    progress(time, now) {
      const value = String(time);
      if (this.openTime === value) return Math.min(1, Math.max(0, (now - this.changedAt) / FOLD_TRANSITION_TIME));
      if (this.closingTime === value) {
        const progress = 1 - Math.min(1, Math.max(0, (now - this.changedAt) / FOLD_TRANSITION_TIME));
        if (progress <= 0) this.closingTime = null;
        return progress;
      }
      return 0;
    }
    isActive(now) {
      return (this.openTime !== null || this.closingTime !== null) && now - this.changedAt < FOLD_TRANSITION_TIME;
    }
    clearForReveal(revealIds) {
      if (revealIds.length) {
        this.openTime = null;
        this.closingTime = null;
        this.changedAt = 0;
      }
    }
  };
  function aggregateEvents(model, rows, {
    xForTime,
    timelineBounds,
    range,
    foldState = new FoldState(),
    aggregationState = new AggregationState(),
    now = Date.now()
  } = {}) {
    const events = visibleEvents(model, rows);
    const reveal = new Set(model.reveal());
    const revealAlphas = aggregationState.revealAlphas(reveal, now);
    foldState.clearForReveal([...reveal]);
    const threshold = model.options().events.heatmapThreshold;
    const heatmapTarget = threshold === 0 || events.length >= threshold ? 1 : 0;
    const heatmapAlpha = aggregationState.densityAlpha(heatmapTarget, now);
    const detailAlpha = 1 - heatmapAlpha;
    const folds = detailAlpha > 0 ? buildFolds(model, events, reveal, foldState, xForTime, now) : [];
    const foldEvents = new Set(folds.flatMap((fold) => fold.eventIds));
    const summaries = detailAlpha > 0 ? buildSummaries(model, rows, events.filter((event) => !revealAlphas.has(event.id) && !foldEvents.has(event.id)), xForTime) : [];
    const summarized = new Set(summaries.flatMap((summary) => summary.eventIds));
    const closedFoldEvents = new Set(folds.filter((fold) => fold.progress <= 0).flatMap((fold) => fold.eventIds));
    const movingFoldEvents = new Set(folds.filter((fold) => fold.progress > 0).flatMap((fold) => fold.eventIds));
    const individual = events.filter((event) => revealAlphas.has(event.id) || movingFoldEvents.has(event.id) || !summarized.has(event.id) && !closedFoldEvents.has(event.id));
    const publicRange = model.range();
    const visibleRange = range || {
      start: normalizeTime(publicRange.start, publicRange.startNanoseconds),
      end: normalizeTime(publicRange.end, publicRange.endNanoseconds)
    };
    const heatmap = buildHeatmap(model, rows, events, xForTime, timelineBounds, visibleRange, heatmapAlpha, revealAlphas);
    return {
      events,
      individual,
      summaries,
      folds,
      heatmap,
      detailAlpha,
      heatmapAlpha,
      revealAlphas,
      revealAlpha: Math.max(0, ...revealAlphas.values()),
      revealedEventIds: [...reveal],
      active: aggregationState.isActive(now) || foldState.isActive(now)
    };
  }

  // src/engine/timeline/interaction.js
  var DRAG_TYPES = /* @__PURE__ */ new Set(["lensScrollbar", "pan", "marqueeRange", "labelAreaWidth", null]);
  var CLICK_DISTANCE = 5;
  var DOUBLE_CLICK_MS = 320;
  var LONG_PRESS_MS = 500;
  var sameList = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);
  function modifiers(event = {}) {
    const ctrl = !!event.ctrlKey;
    const meta = !!event.metaKey;
    return {
      alt: !!event.altKey,
      ctrl,
      meta,
      shift: !!event.shiftKey,
      consistentCtrl: typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? meta : ctrl
    };
  }
  function publicTime(value) {
    if (!value) return { time: void 0, timeNanoseconds: void 0 };
    const result = value.epochNanoseconds === void 0 ? value : fromEpochNanoseconds(value.epochNanoseconds);
    return { time: new Date(result.time.getTime()), timeNanoseconds: result.timeNanoseconds };
  }
  function createTimelineInteraction({ canvas, emitter, model, getFrame, actions }) {
    const listeners = [];
    const activePointers = /* @__PURE__ */ new Map();
    let destroyed = false;
    let drag = null;
    let hoverTimer = null;
    let hoverKey = null;
    let longPressTimer = null;
    let suppressClick = false;
    let lastClick = null;
    let lastPointer = null;
    let pinch = null;
    let marquee = null;
    const listen = (target, name, handler, options) => {
      target.addEventListener(name, handler, options);
      listeners.push(() => target.removeEventListener(name, handler, options));
    };
    function point(event) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: (event.clientX - rect.left) * (canvas.clientWidth || rect.width || 1) / (rect.width || 1),
        y: (event.clientY - rect.top) * (canvas.clientHeight || rect.height || 1) / (rect.height || 1)
      };
    }
    function timeAt(x) {
      const frame = getFrame();
      const start = frame.range.start.epochNanoseconds;
      const end = frame.range.end.epochNanoseconds;
      const bounds = frame.geometry.timeline;
      const amount = Math.max(0, Math.min(1, (x - bounds.x1) / Math.max(1, bounds.x2 - bounds.x1)));
      const epochNanoseconds = start + BigInt(Math.round(Number(end - start) * amount));
      return { epochNanoseconds, ...fromEpochNanoseconds(epochNanoseconds) };
    }
    function payloadAt(x, y, event = {}, extra = {}) {
      const hit = actions.hitTest(x, y);
      const pointed = timeAt(x);
      const start = publicTime(hit.range?.start);
      const end = publicTime(hit.range?.end);
      const subItem = hit.subItem ? { ...hit.subItem } : void 0;
      if (subItem?.time instanceof Date) subItem.time = new Date(subItem.time.getTime());
      return {
        button: Number.isFinite(event.button) ? event.button : -1,
        pointerId: event.pointerId ?? 0,
        pointerType: event.pointerType || "mouse",
        modifierKeys: modifiers(event),
        x,
        y,
        id: hit.id ?? null,
        targetType: hit.targetType ?? null,
        time: pointed.time,
        endTime: hit.range ? end.time : void 0,
        startTime: hit.range ? start.time : void 0,
        eventIds: hit.eventIds ? [...hit.eventIds] : void 0,
        subItem,
        label: hit.label,
        timeNanoseconds: pointed.timeNanoseconds,
        startNanoseconds: hit.range ? start.timeNanoseconds : void 0,
        endNanoseconds: hit.range ? end.timeNanoseconds : void 0,
        ...extra
      };
    }
    function emit(name, payload) {
      return emitter.emit(name, payload);
    }
    function scheduleHover(payload) {
      if (hoverTimer !== null) clearTimeout(hoverTimer);
      const key = `${payload.targetType}|${payload.id}|${payload.subItem?.subId || ""}`;
      hoverTimer = setTimeout(() => {
        hoverTimer = null;
        if (key === hoverKey) return;
        hoverKey = key;
        emit("hover", payload);
      }, model.options().hover);
    }
    function targetEntityIds(payload) {
      if (["entityGroup", "entityRun"].includes(payload.targetType) && payload.id) return actions.getRowEntityIds?.(payload.id) || [];
      if (["entity", "glyph", "focus", "pin", "lensControl"].includes(payload.targetType) && payload.id && model.normalized.entities[payload.id]) return [payload.id];
      return [];
    }
    function applyPointerDefault(payload) {
      actions.setChartHighlight?.(payload.targetType === "timeSeriesChart" ? payload.subItem?.subId || null : null);
      const ids = targetEntityIds(payload);
      const next = ids.length ? ids : [];
      if (!sameList(model.highlight(), next)) actions.highlight(next, "user");
    }
    function clickDefault(payload) {
      if (payload.targetType === "focus" && payload.id) {
        const current = model.focus();
        actions.focus(current.length === 1 && current[0] === payload.id ? [] : [payload.id], "user");
      } else if (payload.targetType === "pin" && payload.id) {
        actions.pin(payload.id, !model.getPinnedEntityIds().includes(payload.id), "user");
      } else if (payload.targetType === "fold") {
        actions.toggleFold(payload.id);
      } else if (payload.targetType === "lensControl") {
        actions.lens(payload.id === "_lensClose" ? null : payload.id, "user");
      } else if (payload.targetType === "lensScrollbar") {
        actions.scrollLens(payload.y < (payload.subItem?.y || payload.y) ? -1 : 1, "user");
      }
    }
    function doubleClickDefault(payload) {
      if (payload.targetType === null) actions.focus([], "user");
      else if (["entity", "entityGroup", "entityRun", "glyph"].includes(payload.targetType) && payload.id) {
        const ids = targetEntityIds(payload);
        const focused = model.focus();
        actions.focus(ids.every((id) => focused.includes(id)) ? [] : ids, "user");
      } else if (payload.targetType === "scale" && payload.startTime && payload.endTime) {
        actions.range(
          toEpochNanoseconds(payload.startTime, payload.startNanoseconds),
          toEpochNanoseconds(payload.endTime, payload.endNanoseconds),
          "user",
          false
        );
      }
    }
    function fireClick(payload, event) {
      const now = performance.now();
      const repeated = lastClick && now - lastClick.time <= DOUBLE_CLICK_MS && lastClick.id === payload.id && lastClick.targetType === payload.targetType && Math.hypot(lastClick.x - payload.x, lastClick.y - payload.y) <= CLICK_DISTANCE;
      if (!emit("click", payload)) clickDefault(payload);
      if (repeated) {
        if (!emit("double-click", payload)) doubleClickDefault(payload);
        lastClick = null;
      } else lastClick = { time: now, x: payload.x, y: payload.y, id: payload.id, targetType: payload.targetType };
      if (event.pointerType === "touch") event.preventDefault();
    }
    function context(payload, event) {
      const prevented = emit("context-menu", payload);
      if (!prevented) suppressClick = true;
      event?.preventDefault();
      return prevented;
    }
    function dragTypeFor(payload, event) {
      if (event.shiftKey) return "marqueeRange";
      if (payload.targetType === "labelAreaBorder") return actions.labelAreaMode() === "fixed" ? "labelAreaWidth" : null;
      if (payload.targetType === "scale") return "marqueeRange";
      if (payload.targetType === "lensScrollbar") return "lensScrollbar";
      if (payload.x >= getFrame().geometry.timeline.x1) return "pan";
      return null;
    }
    function startDrag(event, current, payload) {
      let type = dragTypeFor(payload, event);
      const startRange = model.range();
      const startLabel = actions.labelAreaWidth();
      const startLensOffset = actions.lensOffset();
      const dragPayload = {
        ...payload,
        dragType: type,
        setDragOptions(options) {
          if (!options || typeof options !== "object" || !DRAG_TYPES.has(options.type)) throw new TypeError("setDragOptions: unsupported drag type");
          type = options.type;
        }
      };
      const prevented = emit("drag-start", dragPayload);
      drag = { type: prevented ? null : type, start: current, last: current, startRange, startLabel, startLensOffset, canceled: prevented };
      if (drag.type === "marqueeRange") {
        marquee = { x1: current.x, x2: current.x };
        actions.setMarquee(marquee);
      }
    }
    function moveDrag(event, current, payload) {
      const dragPayload = { ...payload, dragType: drag.type };
      const prevented = emit("drag-move", dragPayload);
      if (!prevented && drag.type) {
        if (drag.type === "pan") actions.panPixels(current.x - drag.last.x, "user", true);
        else if (drag.type === "labelAreaWidth") actions.setLabelAreaWidth(current.x, "user");
        else if (drag.type === "lensScrollbar") actions.scrollLens(current.y < drag.last.y ? -1 : 1, "user");
        else if (drag.type === "marqueeRange") {
          marquee = { x1: drag.start.x, x2: current.x };
          actions.setMarquee(marquee);
        }
      }
      drag.last = current;
    }
    function finishDrag(event, payload, canceled = false) {
      if (!drag) return;
      const current = drag;
      drag = null;
      if (canceled) actions.restoreDrag(current);
      const prevented = emit("drag-end", { ...payload, dragType: current.type, ...canceled ? { canceled: true } : {} });
      if (!canceled && !prevented && current.type === "marqueeRange") {
        const left = Math.min(current.start.x, current.last.x);
        const right = Math.max(current.start.x, current.last.x);
        if (right - left > CLICK_DISTANCE) {
          const start = timeAt(left);
          const end = timeAt(right);
          actions.range(start.epochNanoseconds, end.epochNanoseconds, "user", false);
        }
      }
      marquee = null;
      actions.setMarquee(null);
    }
    function beginLongPress(event, payload) {
      if (longPressTimer !== null) clearTimeout(longPressTimer);
      if (event.pointerType !== "touch") return;
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        context(payload, event);
      }, LONG_PRESS_MS);
    }
    function clearLongPress() {
      if (longPressTimer !== null) clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    function onPointerDown(event) {
      const current = point(event);
      const payload = payloadAt(current.x, current.y, event);
      lastPointer = { ...current, pointerId: event.pointerId, pointerType: event.pointerType || "mouse", button: event.button, ...modifiers(event) };
      activePointers.set(event.pointerId, { start: current, current });
      suppressClick = false;
      emit("pointer-down", payload);
      beginLongPress(event, payload);
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
      }
      if (activePointers.size === 2) {
        const [one, two] = [...activePointers.values()].map((pointer) => pointer.current);
        pinch = { distance: Math.hypot(two.x - one.x, two.y - one.y), centreX: (one.x + two.x) / 2 };
      }
    }
    function onPointerMove(event, synthetic = false) {
      const current = synthetic ? { x: lastPointer.x, y: lastPointer.y } : point(event);
      if (!synthetic) {
        lastPointer = { ...current, pointerId: event.pointerId, pointerType: event.pointerType || "mouse", button: event.button, ...modifiers(event) };
        const pointer = activePointers.get(event.pointerId);
        if (pointer) pointer.current = current;
      }
      const payload = payloadAt(current.x, current.y, event, synthetic ? { synthetic: true } : {});
      actions.setGuide?.({ ...current, time: timeAt(current.x) });
      const prevented = emit("pointer-move", payload);
      scheduleHover(payload);
      if (prevented) return;
      if (!synthetic && activePointers.size === 2) {
        clearLongPress();
        const [one, two] = [...activePointers.values()].map((pointer) => pointer.current);
        const distance = Math.hypot(two.x - one.x, two.y - one.y);
        const centreX = (one.x + two.x) / 2;
        if (pinch && distance !== pinch.distance) actions.zoomAt(centreX, distance > pinch.distance ? "in" : "out", "user", true);
        if (pinch) actions.panPixels(centreX - pinch.centreX, "user", true);
        pinch = { distance, centreX };
        return;
      }
      const down = activePointers.get(event.pointerId)?.start;
      if (down && !drag && Math.hypot(current.x - down.x, current.y - down.y) > CLICK_DISTANCE) {
        clearLongPress();
        startDrag(event, current, payload);
      }
      if (drag) moveDrag(event, current, payload);
      else applyPointerDefault(payload);
    }
    function onPointerUp(event) {
      const current = point(event);
      const payload = payloadAt(current.x, current.y, event);
      clearLongPress();
      const hadDrag = !!drag;
      if (drag) finishDrag(event, payload);
      activePointers.delete(event.pointerId);
      pinch = null;
      emit("pointer-up", payload);
      if (!hadDrag && !suppressClick && event.button === 0) fireClick(payload, event);
      suppressClick = false;
    }
    function onPointerCancel(event) {
      clearLongPress();
      const current = point(event);
      const payload = payloadAt(current.x, current.y, event);
      if (drag) finishDrag(event, payload, true);
      activePointers.delete(event.pointerId);
      pinch = null;
    }
    function onContextMenu(event) {
      const current = point(event);
      context(payloadAt(current.x, current.y, event), event);
    }
    function onWheel(event) {
      const current = point(event);
      const payload = payloadAt(current.x, current.y, event, { deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode });
      if (emit("wheel", payload)) return;
      event.preventDefault();
      const frame = getFrame();
      const inLens = !!frame.rows.lens && current.y >= frame.geometry.events.y1 && current.y <= frame.geometry.events.y2;
      if (inLens) actions.scrollLens(event.deltaY < 0 ? -1 : 1, "user");
      else if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) actions.panPixels(-event.deltaX, "user", true);
      else actions.zoomAt(current.x, event.deltaY < 0 ? "in" : "out", "user", true);
    }
    function keyPayload(event) {
      return { key: event.key, keyCode: event.keyCode, modifierKeys: modifiers(event), keyboardEvent: event };
    }
    function onKeyDown(event) {
      const payload = keyPayload(event);
      if (emit("key-down", payload)) return;
      if (event.key === "Escape" || event.keyCode === 27) {
        if (drag) finishDrag(event, lastPointer ? payloadAt(lastPointer.x, lastPointer.y, event) : payload, true);
        actions.lens(null, "user");
      }
    }
    function onKeyUp(event) {
      emit("key-up", keyPayload(event));
    }
    listen(canvas, "pointerdown", onPointerDown);
    listen(canvas, "pointermove", onPointerMove);
    listen(canvas, "pointerup", onPointerUp);
    listen(canvas, "pointercancel", onPointerCancel);
    listen(canvas, "pointerleave", () => {
      clearLongPress();
      actions.setGuide?.(null);
      actions.setChartHighlight?.(null);
      actions.highlight([], "user");
    });
    listen(canvas, "contextmenu", onContextMenu);
    listen(canvas, "wheel", onWheel, { passive: false });
    listen(canvas, "keydown", onKeyDown);
    listen(canvas, "keyup", onKeyUp);
    return {
      afterDraw() {
        if (!destroyed && lastPointer && !activePointers.size) {
          onPointerMove({
            pointerId: lastPointer.pointerId,
            pointerType: lastPointer.pointerType,
            button: lastPointer.button,
            altKey: lastPointer.alt,
            ctrlKey: lastPointer.ctrl,
            metaKey: lastPointer.meta,
            shiftKey: lastPointer.shift
          }, true);
        }
      },
      destroy() {
        destroyed = true;
        clearLongPress();
        if (hoverTimer !== null) clearTimeout(hoverTimer);
        listeners.splice(0).forEach((remove) => remove());
        activePointers.clear();
      }
    };
  }

  // src/engine/timeline/model.js
  var own2 = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  var floorDiv2 = (value, divisor) => {
    let result = value / divisor;
    if (value < 0n && value % divisor !== 0n) result -= 1n;
    return result;
  };
  var DATA_KEYS = ["entities", "events", "entityTypes", "eventTypes", "ordering", "timeSeriesCharts", "timeSeriesChartStacks"];
  var ENTITY_KEYS = ["color", "data", "fadeOutsideRange", "fontIcon", "glyph", "label", "labelColor", "lineWidth", "type"];
  var EVENT_KEYS = ["color", "data", "entityIds", "fontIcon", "lineWidth", "showArrows", "time", "timeNanoseconds", "type"];
  var ENTITY_TYPE_KEYS = ["baseType", "color", "fadeOutsideRange", "fontIcon", "glyph", "groupBy", "labelColor", "lineWidth", "order", "priority", "typeGlyph", "typeLabel"];
  var EVENT_TYPE_KEYS = ["baseType", "color", "fontIcon", "lineWidth", "showArrows"];
  var CHART_KEYS = ["color", "data", "fillAreaAlpha", "label", "labelColor", "lineStyle", "type"];
  var STACK_KEYS = ["chartIds", "label", "labelColor"];
  var POINT_KEYS = ["time", "timeNanoseconds", "value"];
  var MARKER_KEYS = ["color", "fontIcon", "label", "labelColor", "showAtBottom", "showAtTop", "showLine", "time", "timeNanoseconds"];
  var FONT_ICON_KEYS = ["color", "dx", "dy", "fontFamily", "fontWeight", "scale", "text"];
  var GLYPH_KEYS = ["color", "fontIcon"];
  function clone(value, seen = /* @__PURE__ */ new Map()) {
    if (value === null || typeof value !== "object") return value;
    if (value instanceof Date) return new Date(value.getTime());
    if (seen.has(value)) return seen.get(value);
    const result = Array.isArray(value) ? [] : {};
    seen.set(value, result);
    Object.entries(value).forEach(([key, item]) => {
      result[key] = clone(item, seen);
    });
    return result;
  }
  function merge(base2, patch) {
    const result = clone(base2);
    Object.entries(patch).forEach(([key, value]) => {
      result[key] = isPlainObject(value) && isPlainObject(result[key]) ? merge(result[key], value) : clone(value);
    });
    return result;
  }
  function validateDictionary(value, context) {
    assertPlainObject(value, context);
    for (const id of Object.keys(value)) {
      if (!id) fail(context, `${context} contains an empty id`);
      assertPlainObject(value[id], `${context}['${id}']`);
    }
  }
  function validateColor(value, context, eventColor = false) {
    if (eventColor && ALLOWED_VALUES.eventColor.includes(value)) return;
    try {
      parseColor(value);
    } catch {
      fail(context, `${context} must be a supported CSS color${eventColor ? " or event color mode" : ""}`);
    }
  }
  function validateFontIcon(value, context) {
    assertAllowedProperties(value, FONT_ICON_KEYS, context);
    if (own2(value, "color")) validateColor(value.color, `${context}.color`);
    ["dx", "dy"].forEach((key) => {
      if (own2(value, key)) assertFiniteNumber(value[key], `${context}.${key}`);
    });
    if (own2(value, "scale")) assertFiniteNumber(value.scale, `${context}.scale`, { min: 0 });
    ["fontFamily", "text"].forEach((key) => {
      if (own2(value, key)) assertString(value[key], `${context}.${key}`);
    });
    if (own2(value, "fontWeight") && typeof value.fontWeight !== "string") assertFiniteNumber(value.fontWeight, `${context}.fontWeight`, { min: 0 });
  }
  function validateGlyph(value, context) {
    if (typeof value === "boolean") return;
    assertAllowedProperties(value, GLYPH_KEYS, context);
    if (own2(value, "color")) validateColor(value.color, `${context}.color`);
    if (own2(value, "fontIcon")) validateFontIcon(value.fontIcon, `${context}.fontIcon`);
  }
  function validateEntity(value, context) {
    assertAllowedProperties(value, ENTITY_KEYS, context);
    ["color", "labelColor"].forEach((key) => {
      if (own2(value, key)) validateColor(value[key], `${context}.${key}`);
    });
    ["label", "type"].forEach((key) => {
      if (own2(value, key)) assertString(value[key], `${context}.${key}`);
    });
    if (own2(value, "fadeOutsideRange")) assertBoolean(value.fadeOutsideRange, `${context}.fadeOutsideRange`);
    if (own2(value, "lineWidth")) assertFiniteNumber(value.lineWidth, `${context}.lineWidth`, { min: 0 });
    if (own2(value, "fontIcon")) validateFontIcon(value.fontIcon, `${context}.fontIcon`);
    if (own2(value, "glyph")) validateGlyph(value.glyph, `${context}.glyph`);
  }
  function validateType(value, context, kind) {
    const entity = kind === "entity";
    assertAllowedProperties(value, entity ? ENTITY_TYPE_KEYS : EVENT_TYPE_KEYS, context);
    if (own2(value, "baseType")) assertString(value.baseType, `${context}.baseType`);
    if (own2(value, "color")) validateColor(value.color, `${context}.color`, !entity);
    if (own2(value, "lineWidth")) {
      if (!entity && typeof value.lineWidth === "string") assertString(value.lineWidth, `${context}.lineWidth`);
      else assertFiniteNumber(value.lineWidth, `${context}.lineWidth`, { min: 0 });
    }
    if (own2(value, "showArrows")) assertBoolean(value.showArrows, `${context}.showArrows`);
    if (own2(value, "fadeOutsideRange")) assertBoolean(value.fadeOutsideRange, `${context}.fadeOutsideRange`);
    if (own2(value, "fontIcon")) validateFontIcon(value.fontIcon, `${context}.fontIcon`);
    ["glyph", "typeGlyph"].forEach((key) => {
      if (own2(value, key)) validateGlyph(value[key], `${context}.${key}`);
    });
    if (own2(value, "groupBy")) assertUniqueStringArray(value.groupBy, `${context}.groupBy`);
    ["order", "priority"].forEach((key) => {
      if (own2(value, key)) assertFiniteNumber(value[key], `${context}.${key}`);
    });
    if (own2(value, "typeLabel") && value.typeLabel !== false) assertString(value.typeLabel, `${context}.typeLabel`);
  }
  function resolveTypes(input, defaults, kind) {
    const source = input || {};
    validateDictionary(source, `${kind}Types`);
    Object.entries(source).forEach(([id, value]) => validateType(value, `${kind}Types['${id}']`, kind));
    if (source.default?.baseType !== void 0) fail(`${kind}Types['default']`, "the default type cannot specify baseType");
    const resolved = /* @__PURE__ */ Object.create(null);
    const resolving = /* @__PURE__ */ new Set();
    function resolve(id) {
      if (resolved[id]) return resolved[id];
      if (resolving.has(id)) fail(`${kind}Types['${id}']`, `cyclic baseType chain involving '${id}'`);
      const value = source[id];
      if (!value) fail(`${kind}Types`, `missing referenced baseType '${id}'`);
      resolving.add(id);
      const base2 = id === "default" ? defaults : value.baseType === void 0 || value.baseType === "default" ? resolve("default") : resolve(value.baseType);
      resolved[id] = { ...base2, ...clone(value), id };
      resolving.delete(id);
      return resolved[id];
    }
    resolved.default = { ...defaults, ...source.default ? clone(source.default) : {}, id: "default" };
    Object.keys(source).forEach(resolve);
    return { source, resolved, resolve };
  }
  function normalizeEndpoints(value, context, entityIds) {
    let from;
    let to;
    if (Array.isArray(value)) {
      assertUniqueStringArray(value, context, { nonEmpty: true });
      [from, ...to] = value;
      from = [from];
    } else {
      assertAllowedProperties(value, ["from", "to"], context);
      if (!own2(value, "from")) fail(context, `${context} is missing 'from'`);
      from = Array.isArray(value.from) ? value.from : [value.from];
      to = own2(value, "to") ? Array.isArray(value.to) ? value.to : [value.to] : [];
      assertUniqueStringArray(from, `${context}.from`, { nonEmpty: true });
      assertUniqueStringArray(to, `${context}.to`);
    }
    [...from, ...to].forEach((id) => {
      if (!own2(entityIds, id)) fail(context, `${context} references missing entity '${id}'`);
    });
    return { from, to, all: [.../* @__PURE__ */ new Set([...from, ...to])] };
  }
  function normalizeEvent(value, id, entities, typeState) {
    const context = `events['${id}']`;
    assertAllowedProperties(value, EVENT_KEYS, context);
    if (!own2(value, "entityIds")) fail(context, `${context} is missing 'entityIds'`);
    if (!own2(value, "time")) fail(context, `${context} is missing 'time'`);
    const endpoints = normalizeEndpoints(value.entityIds, `${context}.entityIds`, entities);
    const isRange = isPlainObject(value.time);
    if (isRange) validateTimeRange(value.time, `${context}.time`);
    else assertValidTime(value.time, `${context}.time`);
    if (own2(value, "timeNanoseconds")) assertFiniteNumber(value.timeNanoseconds, `${context}.timeNanoseconds`);
    if (isRange && own2(value, "timeNanoseconds")) fail(context, `${context}.timeNanoseconds cannot accompany a time range`);
    if (own2(value, "type")) assertString(value.type, `${context}.type`);
    if (own2(value, "color")) validateColor(value.color, `${context}.color`, true);
    if (own2(value, "lineWidth") && typeof value.lineWidth !== "string") assertFiniteNumber(value.lineWidth, `${context}.lineWidth`, { min: 0 });
    if (own2(value, "showArrows")) assertBoolean(value.showArrows, `${context}.showArrows`);
    if (own2(value, "fontIcon")) validateFontIcon(value.fontIcon, `${context}.fontIcon`);
    const typeName = value.type || "default";
    const type = typeState.resolved[typeName] || { ...typeState.resolved.default, id: typeName, implicit: true };
    const range = isRange ? normalizeTimeRange(value.time, context) : (() => {
      const point = normalizeTime(value.time, value.timeNanoseconds || 0);
      return { start: point, end: point };
    })();
    return { id, input: value, typeName, style: { ...type, ...clone(value) }, endpoints, range };
  }
  function normalizeChart(value, id) {
    const context = `timeSeriesCharts['${id}']`;
    assertAllowedProperties(value, CHART_KEYS, context);
    if (!Array.isArray(value.data)) fail(context, `${context}.data must be an array`);
    if (own2(value, "color")) validateColor(value.color, `${context}.color`);
    if (own2(value, "labelColor")) validateColor(value.labelColor, `${context}.labelColor`);
    if (own2(value, "label")) assertString(value.label, `${context}.label`);
    if (own2(value, "fillAreaAlpha")) assertFiniteNumber(value.fillAreaAlpha, `${context}.fillAreaAlpha`, { min: 0, max: 1 });
    if (own2(value, "lineStyle")) assertOneOf(value.lineStyle, ALLOWED_VALUES.lineStyle, `${context}.lineStyle`);
    if (own2(value, "type")) assertOneOf(value.type, ALLOWED_VALUES.timeSeriesChartType, `${context}.type`);
    const data = value.data.map((point, index) => {
      const pointContext = `${context}.data[${index}]`;
      assertAllowedProperties(point, POINT_KEYS, pointContext);
      if (!own2(point, "time") || !own2(point, "value")) fail(pointContext, `${pointContext} requires time and value`);
      assertValidTime(point.time, `${pointContext}.time`);
      assertFiniteNumber(point.value, `${pointContext}.value`);
      if (own2(point, "timeNanoseconds")) assertFiniteNumber(point.timeNanoseconds, `${pointContext}.timeNanoseconds`);
      return { input: point, ...normalizeTime(point.time, point.timeNanoseconds || 0), value: point.value, originalIndex: index };
    }).sort((a, b) => a.epochNanoseconds < b.epochNanoseconds ? -1 : a.epochNanoseconds > b.epochNanoseconds ? 1 : a.originalIndex - b.originalIndex).map((point, index) => ({ ...point, id: `${id}-${index}`, index }));
    return { id, input: value, style: { ...DEFAULT_CHART, label: id, labelColor: value.color || DEFAULT_CHART.color, ...clone(value), data: void 0 }, data };
  }
  function normalizeStack(value, id, charts, assignedCharts) {
    const context = `timeSeriesChartStacks['${id}']`;
    assertAllowedProperties(value, STACK_KEYS, context);
    if (!own2(value, "chartIds")) fail(context, `${context} is missing 'chartIds'`);
    assertUniqueStringArray(value.chartIds, `${context}.chartIds`, { nonEmpty: true });
    value.chartIds.forEach((chartId) => {
      if (!charts[chartId]) fail(context, `${context} references missing chart '${chartId}'`);
      if (assignedCharts.has(chartId)) fail(context, `chart '${chartId}' belongs to more than one stack`);
      assignedCharts.add(chartId);
    });
    if (own2(value, "label")) assertString(value.label, `${context}.label`);
    if (own2(value, "labelColor")) validateColor(value.labelColor, `${context}.labelColor`);
    return { id, input: value, chartIds: [...value.chartIds], label: value.label || id, labelColor: value.labelColor || "#e5e8eb" };
  }
  function normalizeMarker(value, index) {
    const context = `markers[${index}]`;
    assertAllowedProperties(value, MARKER_KEYS, context);
    if (!own2(value, "label") || !own2(value, "time")) fail(context, `${context} requires label and time`);
    assertString(value.label, `${context}.label`);
    const isRange = isPlainObject(value.time);
    if (isRange) validateTimeRange(value.time, `${context}.time`);
    else assertValidTime(value.time, `${context}.time`);
    if (own2(value, "timeNanoseconds")) assertFiniteNumber(value.timeNanoseconds, `${context}.timeNanoseconds`);
    if (isRange && own2(value, "timeNanoseconds")) fail(context, `${context}.timeNanoseconds cannot accompany a time range`);
    ["color", "labelColor"].forEach((key) => {
      if (own2(value, key)) validateColor(value[key], `${context}.${key}`);
    });
    ["showAtBottom", "showAtTop", "showLine"].forEach((key) => {
      if (own2(value, key)) assertBoolean(value[key], `${context}.${key}`);
    });
    if (own2(value, "fontIcon")) validateFontIcon(value.fontIcon, `${context}.fontIcon`);
    const range = isRange ? normalizeTimeRange(value.time) : (() => {
      const point = normalizeTime(value.time, value.timeNanoseconds || 0);
      return { start: point, end: point };
    })();
    return { input: clone(value), style: { ...DEFAULT_MARKER, ...clone(value) }, range };
  }
  function buildCandidate(data, options, previous) {
    assertAllowedProperties(data, DATA_KEYS, "Timeline data");
    if (!own2(data, "entities") || !own2(data, "events")) fail("Timeline data", "Timeline data requires entities and events");
    validateDictionary(data.entities, "entities");
    validateDictionary(data.events, "events");
    const entityTypes = previous && data.entityTypes === previous.references.entityTypes ? previous.entityTypes : resolveTypes(data.entityTypes, DEFAULT_ENTITY_TYPE, "entity");
    const eventTypes = previous && data.eventTypes === previous.references.eventTypes ? previous.eventTypes : resolveTypes(data.eventTypes, DEFAULT_EVENT_TYPE, "event");
    const entities = previous && data.entities === previous.references.entities && data.entityTypes === previous.references.entityTypes ? previous.entities : Object.fromEntries(Object.entries(data.entities).map(([id, value]) => {
      validateEntity(value, `entities['${id}']`);
      if (own2(data.events, id)) fail("Timeline data", `id '${id}' is shared between an Entity and an Event`);
      const typeName = value.type || "default";
      const type = entityTypes.resolved[typeName] || { ...entityTypes.resolved.default, id: typeName, implicit: true };
      for (const groupBy of type.groupBy || []) {
        const groupValue = value.data?.[groupBy];
        if (groupValue !== void 0 && typeof groupValue !== "string") {
          warn(`entity with id '${id}' has a non-string data.${groupBy} grouping value`, options.showWarnings);
        }
      }
      return [id, { id, input: value, typeName, style: { ...type, label: id, ...clone(value) } }];
    }));
    let events = previous && data.events === previous.references.events && data.entities === previous.references.entities && data.eventTypes === previous.references.eventTypes ? previous.events : Object.fromEntries(Object.entries(data.events).map(([id, value]) => [id, normalizeEvent(value, id, data.entities, eventTypes)]));
    let charts = previous && data.timeSeriesCharts === previous.references.timeSeriesCharts ? previous.charts : (() => {
      validateDictionary(data.timeSeriesCharts || {}, "timeSeriesCharts");
      return Object.fromEntries(Object.entries(data.timeSeriesCharts || {}).map(([id, value]) => [id, normalizeChart(value, id)]));
    })();
    const stacks = previous && data.timeSeriesChartStacks === previous.references.timeSeriesChartStacks && data.timeSeriesCharts === previous.references.timeSeriesCharts ? previous.stacks : (() => {
      validateDictionary(data.timeSeriesChartStacks || {}, "timeSeriesChartStacks");
      const assigned = /* @__PURE__ */ new Set();
      return Object.fromEntries(Object.entries(data.timeSeriesChartStacks || {}).map(([id, value]) => [id, normalizeStack(value, id, charts, assigned)]));
    })();
    const ordering = data.ordering || "shorteneventlines";
    assertOneOf(ordering, ALLOWED_VALUES.ordering, "Timeline data.ordering");
    const times = [];
    Object.values(events).forEach((event) => times.push(event.range.start.epochNanoseconds, event.range.end.epochNanoseconds));
    Object.values(charts).forEach((chart) => chart.data.forEach((point) => times.push(point.epochNanoseconds)));
    const resolution = chooseResolution(times, options.showWarnings);
    const quantize = (point) => {
      const epochNanoseconds = decodeTime(encodeTime(point.epochNanoseconds, resolution), resolution);
      return normalizeTime(...fromEpochInput(epochNanoseconds));
    };
    const resolutionChanged = !previous || previous.resolution.resolution !== resolution.resolution || previous.resolution.origin !== resolution.origin;
    if (resolution.unitNanoseconds > 1 || resolutionChanged) {
      events = Object.fromEntries(Object.entries(events).map(([id, event]) => [id, {
        ...event,
        range: { start: quantize(event.range.start), end: quantize(event.range.end) }
      }]));
      charts = Object.fromEntries(Object.entries(charts).map(([id, chart]) => [id, {
        ...chart,
        data: chart.data.map((point) => ({ ...point, ...quantize(point) }))
      }]));
    }
    let bounds = null;
    const quantizedTimes = [];
    Object.values(events).forEach((event) => quantizedTimes.push(event.range.start.epochNanoseconds, event.range.end.epochNanoseconds));
    Object.values(charts).forEach((chart) => chart.data.forEach((point) => quantizedTimes.push(point.epochNanoseconds)));
    if (quantizedTimes.length) {
      const minimum = quantizedTimes.reduce((a, b) => a < b ? a : b);
      const maximum = quantizedTimes.reduce((a, b) => a > b ? a : b);
      bounds = { start: normalizeTime(...fromEpochInput(minimum)), end: normalizeTime(...fromEpochInput(maximum)) };
    }
    return {
      references: Object.fromEntries(DATA_KEYS.map((key) => [key, data[key]])),
      input: data,
      entityTypes,
      eventTypes,
      entities,
      events,
      charts,
      stacks,
      ordering,
      resolution,
      bounds
    };
  }
  function fromEpochInput(value) {
    const milliseconds = value / 1000000n;
    const nanoseconds = Number(value - milliseconds * 1000000n);
    return [Number(milliseconds), nanoseconds];
  }
  function defaultRange(now) {
    return normalizeTimeRange({ start: Date.UTC(2011, 4, 6), end: now });
  }
  var ZOOM_UNITS_NS = {
    nanosecond: 1n,
    microsecond: 1000n,
    millisecond: 1000000n,
    second: 1000000000n,
    minute: 60000000000n,
    hour: 3600000000000n,
    day: 86400000000000n,
    week: 604800000000000n,
    month: 2629800000000000n,
    year: 31557600000000000n
  };
  function idList(value, context) {
    const values = Array.isArray(value) ? value : [value];
    assertUniqueStringArray(values, context);
    return values;
  }
  var TimelineModel = class {
    constructor(options = {}, { now = () => Date.now() } = {}) {
      validateOptions(options);
      this._options = merge(cloneDefaults(), options);
      this._options.entities.standardRowHeight = Math.max(14, this._options.entities.standardRowHeight);
      this._model = buildCandidate({ entities: {}, events: {} }, this._options, null);
      this._now = now;
      this._range = defaultRange(now());
      this._markers = [];
      this._focus = [];
      this._focusRoots = [];
      this._highlight = [];
      this._pinned = [];
      this._reveal = [];
      this._lens = null;
    }
    options(patch) {
      if (patch === void 0) return clone(this._options);
      validateOptions(patch);
      const candidateOptions = merge(this._options, patch);
      candidateOptions.entities.standardRowHeight = Math.max(14, candidateOptions.entities.standardRowHeight);
      const candidateModel = buildCandidate(this._model.input, candidateOptions, this._model);
      const wrappingChanged = candidateOptions.scales.wrapping !== this._options.scales.wrapping;
      this._options = candidateOptions;
      this._model = candidateModel;
      if (wrappingChanged) this.fit();
      return clone(this._options);
    }
    set(data) {
      const candidate = buildCandidate(data, this._options, this._model);
      this._model = candidate;
      this._focusRoots = this._focusRoots.filter((id) => candidate.entities[id] || candidate.events[id]);
      this._focus = this._focus.filter((id) => candidate.entities[id] || candidate.events[id]);
      this._highlight = this._highlight.filter((id) => candidate.entities[id] || /^_(?:group|run)\|/.test(id));
      this._pinned = this._pinned.filter((id) => candidate.entities[id]);
      this._reveal = this._reveal.filter((id) => candidate.events[id]);
      if (this._lens && !candidate.entities[this._lens]) this._lens = null;
    }
    _dataBounds() {
      const ranges = [this._model.bounds, ...this._markers.map((marker) => marker.range)].filter(Boolean);
      if (!ranges.length) return null;
      const start = ranges.reduce((minimum, range) => range.start.epochNanoseconds < minimum ? range.start.epochNanoseconds : minimum, ranges[0].start.epochNanoseconds);
      const end = ranges.reduce((maximum, range) => range.end.epochNanoseconds > maximum ? range.end.epochNanoseconds : maximum, ranges[0].end.epochNanoseconds);
      return { start: normalizeTime(...fromEpochInput(start)), end: normalizeTime(...fromEpochInput(end)) };
    }
    fit() {
      const wrapping = this._options.scales.wrapping;
      if (wrapping !== "off") {
        const base2 = WRAP_BASE_RANGES[wrapping];
        this._range = normalizeTimeRange(base2);
        return this.range();
      }
      const bounds = this._dataBounds();
      let start;
      let end;
      if (!bounds) {
        const center = toEpochNanoseconds(this._now());
        start = center - 43200000000000n;
        end = center + 43200000000000n;
      } else {
        start = bounds.start.epochNanoseconds;
        end = bounds.end.epochNanoseconds;
        if (start === end) {
          start -= 43200000000000n;
          end += 43200000000000n;
        }
      }
      const padding = (end - start) / 20n;
      start -= padding;
      end += padding;
      if (bounds) ({ start, end } = this._includeNearestItem(start, end));
      this._range = this._constrainRange({
        start: normalizeTime(...fromEpochInput(start)),
        end: normalizeTime(...fromEpochInput(end))
      });
      return this.range();
    }
    /** Chronograph keeps time items inside the central 90% of a view; an empty view grows to the closer item. */
    _includeNearestItem(start, end) {
      const width = end - start;
      let innerStart = start + width / 20n;
      let innerEnd = start + width * 19n / 20n;
      const times = [
        ...Object.values(this._model.events).flatMap((event) => [event.range.start.epochNanoseconds, event.range.end.epochNanoseconds]),
        ...Object.values(this._model.charts).flatMap((chart) => chart.data.map((point) => point.epochNanoseconds)),
        ...this._markers.flatMap((marker) => [marker.range.start.epochNanoseconds, marker.range.end.epochNanoseconds])
      ].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
      if (times.length && !times.some((time) => time >= innerStart && time <= innerEnd)) {
        const before = [...times].reverse().find((time) => time <= innerStart);
        const after = times.find((time) => time >= innerEnd);
        if (before !== void 0 || after !== void 0) {
          if (after === void 0 || before !== void 0 && after - innerEnd > innerStart - before) innerStart = before;
          else innerEnd = after;
          const fittedWidth = (innerEnd - innerStart) * 10n / 9n;
          start = innerStart - fittedWidth / 20n;
          end = start + fittedWidth;
        }
      }
      return { start, end };
    }
    _constrainRange(candidate) {
      const wrapping = this._options.scales.wrapping;
      let start = candidate.start.epochNanoseconds;
      let end = candidate.end.epochNanoseconds;
      const resolution = this._model.resolution;
      const unit = BigInt(resolution.unitNanoseconds);
      start = floorDiv2(start, unit) * unit;
      end = floorDiv2(end, unit) * unit;
      if (end <= start) end = start + BigInt(resolution.unitNanoseconds);
      if (wrapping !== "off") {
        const base2 = normalizeTimeRange(WRAP_BASE_RANGES[wrapping]);
        const minimum = base2.start.epochNanoseconds;
        const maximum = base2.end.epochNanoseconds;
        const width = end - start;
        if (width >= maximum - minimum) return base2;
        if (start < minimum) {
          end += minimum - start;
          start = minimum;
        }
        if (end > maximum) {
          start -= end - maximum;
          end = maximum;
        }
      } else {
        const limit = this._options.scales.zoomOutLimit;
        let maximumWidth = null;
        const dataBounds = this._dataBounds();
        if (limit !== "auto") maximumWidth = ZOOM_UNITS_NS[limit.unit] * BigInt(Math.round((limit.value ?? 1) * 1e6)) / 1000000n;
        else if (dataBounds) {
          const dataWidth = dataBounds.end.epochNanoseconds - dataBounds.start.epochNanoseconds;
          if (dataWidth > 0n) maximumWidth = dataWidth * 20n / 9n;
        }
        if (maximumWidth && end - start > maximumWidth) {
          end = start + maximumWidth;
        }
        if (this._options.scales.panLimit === "auto" && dataBounds) {
          const minimum = dataBounds.start.epochNanoseconds;
          const maximum = dataBounds.end.epochNanoseconds;
          if (maximum > minimum) {
            const centre = (start + end) / 2n;
            const shift = (centre < minimum ? minimum : centre > maximum ? maximum : centre) - centre;
            start += shift;
            end += shift;
          }
        }
      }
      return { start: normalizeTime(...fromEpochInput(start)), end: normalizeTime(...fromEpochInput(end)) };
    }
    range(start, end, startNanoseconds = 0, endNanoseconds = 0) {
      if (start === void 0) return exportTimeRange(this._range);
      assertValidTime(start, "range start");
      assertValidTime(end, "range end");
      assertFiniteNumber(startNanoseconds, "range startNanoseconds");
      assertFiniteNumber(endNanoseconds, "range endNanoseconds");
      let candidate = { start: normalizeTime(start, startNanoseconds), end: normalizeTime(end, endNanoseconds) };
      if (candidate.start.epochNanoseconds >= candidate.end.epochNanoseconds) fail("range", "range start must be before range end");
      const grown = this._includeNearestItem(candidate.start.epochNanoseconds, candidate.end.epochNanoseconds);
      candidate = { start: normalizeTime(...fromEpochInput(grown.start)), end: normalizeTime(...fromEpochInput(grown.end)) };
      this._range = this._constrainRange(candidate);
      return this.range();
    }
    getEntity(id) {
      assertString(id, "entity id");
      return this._model.entities[id] ? clone(this._model.entities[id].input) : null;
    }
    getEvent(id) {
      assertString(id, "event id");
      const event = this._model.events[id];
      if (!event) return null;
      const result = clone(event.input);
      if (isPlainObject(result.time)) result.time = exportTimeRange(event.range);
      else {
        result.time = new Date(event.range.start.time.getTime());
        result.timeNanoseconds = event.range.start.timeNanoseconds;
      }
      return result;
    }
    focus(ids) {
      if (ids === void 0) return [...this._focus];
      this._focusRoots = idList(ids, "focus ids").filter((id) => this._model.entities[id] || this._model.events[id]);
      this._focus = [...this._focusRoots];
      for (const id of [...this._focus]) {
        const event = this._model.events[id];
        if (event) event.endpoints.all.forEach((entityId) => {
          if (!this._focus.includes(entityId)) this._focus.push(entityId);
        });
      }
      return [...this._focus];
    }
    highlight(ids) {
      if (ids === void 0) return [...this._highlight];
      this._highlight = idList(ids, "highlight ids").filter((id) => this._model.entities[id] || /^_(?:group|run)\|/.test(id));
      return [...this._highlight];
    }
    pin(ids, pinned = true) {
      assertBoolean(pinned, "pinned");
      const known = idList(ids, "entity ids").filter((id) => this._model.entities[id]);
      const current = new Set(this._pinned);
      known.forEach((id) => pinned ? current.add(id) : current.delete(id));
      this._pinned = Object.keys(this._model.entities).filter((id) => current.has(id));
    }
    getPinnedEntityIds() {
      return [...this._pinned];
    }
    reveal(ids) {
      if (ids === void 0) return [...this._reveal];
      this._reveal = idList(ids, "reveal ids").filter((id) => this._model.events[id]);
      return [...this._reveal];
    }
    lens(id) {
      if (id === void 0) return this._lens;
      if (id !== null) assertString(id, "lens entity id");
      this._lens = id !== null && this._model.entities[id] ? id : null;
      return this._lens;
    }
    setOrdering(ordering) {
      assertOneOf(ordering, ALLOWED_VALUES.ordering, "ordering");
      this._model.ordering = ordering;
    }
    markers(markers) {
      if (markers === void 0) return this._markers.map((marker) => {
        const result = clone(marker.input);
        if (isPlainObject(result.time)) result.time = exportTimeRange(marker.range);
        else {
          result.time = new Date(marker.range.start.time.getTime());
          result.timeNanoseconds = marker.range.start.timeNanoseconds;
        }
        return result;
      });
      if (!Array.isArray(markers)) fail("markers", "markers must be an array");
      const candidate = markers.map(normalizeMarker).map((marker) => {
        const divisor = BigInt(this._model.resolution.unitNanoseconds);
        const quantize = (point) => {
          const relative = point.epochNanoseconds - this._model.resolution.origin;
          const epochNanoseconds = this._model.resolution.origin + relative / divisor * divisor;
          return normalizeTime(...fromEpochInput(epochNanoseconds));
        };
        return { ...marker, range: { start: quantize(marker.range.start), end: quantize(marker.range.end) } };
      });
      this._markers = candidate;
      return this.markers();
    }
    inRange(item, nanoseconds = 0) {
      let range;
      if (typeof item === "string") {
        const event = this._model.events[item];
        if (!event) return false;
        range = event.range;
      } else if (isPlainObject(item)) {
        validateTimeRange(item, "range item");
        range = normalizeTimeRange(item);
      } else {
        assertValidTime(item, "range item");
        assertFiniteNumber(nanoseconds, "nanoseconds");
        const point = normalizeTime(item, nanoseconds);
        range = { start: point, end: point };
      }
      return wrappedIntersects(range, this._range, this._options.scales.wrapping);
    }
    getInRangeItems({ focus = true } = {}) {
      assertBoolean(focus, "getInRangeItems focus");
      const events = /* @__PURE__ */ Object.create(null);
      const entities = /* @__PURE__ */ Object.create(null);
      const focused = new Set(this._focus);
      const focusRoots = new Set(this._focusRoots);
      Object.values(this._model.events).forEach((event) => {
        if (!this.inRange(event.id)) return;
        if (focus && focused.size) {
          const directlyConnected = focusRoots.has(event.id) || event.endpoints.all.some((id) => focusRoots.has(id));
          const neighborConnected = this._options.focus.showEventsOnNeighbors && event.endpoints.all.some((id) => focused.has(id));
          if (!directlyConnected && !neighborConnected) return;
        }
        events[event.id] = true;
        event.endpoints.all.forEach((id) => {
          if (!focus || !focused.size || focused.has(id) || focused.has(event.id)) entities[id] = true;
        });
      });
      return { entities, events };
    }
    get normalized() {
      return this._model;
    }
  };

  // src/engine/timeline/rows.js
  var compareText = (a, b) => a.localeCompare(b, void 0, { numeric: true, sensitivity: "base" });
  function eventTimes(normalized) {
    const times = Object.fromEntries(Object.keys(normalized.entities).map((id) => [id, { first: null, last: null, count: 0 }]));
    Object.values(normalized.events).forEach((event) => {
      event.endpoints.all.forEach((id) => {
        const entry = times[id];
        if (!entry) return;
        const start = event.range.start.epochNanoseconds;
        const end = event.range.end.epochNanoseconds;
        entry.first = entry.first === null || start < entry.first ? start : entry.first;
        entry.last = entry.last === null || end > entry.last ? end : entry.last;
        entry.count += 1;
      });
    });
    return times;
  }
  function compareEntities(a, b, ordering, times, keyOrder) {
    if (ordering === "keyorder") return keyOrder.get(a.id) - keyOrder.get(b.id);
    if (ordering === "alphabetical") return compareText(a.style.label, b.style.label) || compareText(a.id, b.id);
    if (ordering === "firstevent") {
      const left = times[a.id].first ?? 2n ** 126n;
      const right = times[b.id].first ?? 2n ** 126n;
      return left < right ? -1 : left > right ? 1 : compareText(a.id, b.id);
    }
    if (ordering === "lastevent") {
      const left = times[a.id].last ?? -(2n ** 126n);
      const right = times[b.id].last ?? -(2n ** 126n);
      return left > right ? -1 : left < right ? 1 : compareText(a.id, b.id);
    }
    return keyOrder.get(a.id) - keyOrder.get(b.id);
  }
  function groupPath(entity) {
    const values = (entity.style.groupBy || []).map((key) => String(entity.input.data?.[key] ?? "")).reverse();
    return [entity.typeName, ...values];
  }
  function rowId(kind, parts) {
    return `_${kind}|${parts.map(encodeURIComponent).join("|")}`;
  }
  function makeGroups(entities) {
    const roots = /* @__PURE__ */ new Map();
    entities.forEach((entity) => {
      const path = groupPath(entity);
      let level = roots;
      path.forEach((part, index) => {
        if (!level.has(part)) level.set(part, { key: part, path: path.slice(0, index + 1), entities: [], children: /* @__PURE__ */ new Map() });
        const group = level.get(part);
        group.entities.push(entity);
        level = group.children;
      });
    });
    return roots;
  }
  var SelectionList = class {
    constructor(info, nodes) {
      this.info = info;
      this.lists = /* @__PURE__ */ new Map();
      this.minimum = Infinity;
      this.set = new Set(nodes);
      this.set.forEach((node) => {
        const factor = info.factors.get(node);
        if (factor < this.minimum) this.minimum = factor;
        this.nodesAt(factor).add(node);
      });
    }
    nodesAt(factor) {
      let list = this.lists.get(factor);
      if (!list) {
        list = /* @__PURE__ */ new Set();
        this.lists.set(factor, list);
      }
      return list;
    }
    remove(node, factor, list) {
      if (!this.set.has(node)) return;
      this.set.delete(node);
      list.delete(node);
      if (factor !== this.minimum) return;
      if (this.set.size === 0) {
        this.minimum = Infinity;
        return;
      }
      let current = this.nodesAt(factor);
      while (current.size === 0) {
        this.minimum++;
        current = this.nodesAt(this.minimum);
      }
    }
    update(node, from, to) {
      this.nodesAt(from).delete(node);
      this.nodesAt(to).add(node);
      this.minimum = Math.min(this.minimum, to);
    }
  };
  var SelectionClass = class {
    constructor(nodes, info) {
      this.info = info;
      this.front = new SelectionList(info, []);
      this.all = new SelectionList(info, nodes);
    }
    initial() {
      const factor = this.all.minimum;
      return [this.all.nodesAt(factor).values().next().value, factor];
    }
    remove(node, factor, list) {
      const at = factor ?? this.info.factors.get(node);
      this.all.remove(node, at, this.all.nodesAt(at));
      this.front.remove(node, at, list || this.front.nodesAt(at));
    }
    update(node, from, to) {
      this.front.update(node, from, to);
      this.all.update(node, from, to);
    }
  };
  function orderTopologyGroups(roots, normalized, keyOrder, allEntities) {
    const present = /* @__PURE__ */ new Map();
    const root = { key: "", children: roots, entities: [], parent: null };
    const parentOf = /* @__PURE__ */ new Map();
    const visit = (group) => {
      if (group.children.size) group.children.forEach((child) => {
        parentOf.set(child, group);
        visit(child);
      });
      else group.entities.forEach((entity) => {
        parentOf.set(entity, group);
        present.set(entity.id, entity);
      });
    };
    visit(root);
    const chain = (node) => {
      const list = [node];
      while (parentOf.get(list.at(-1))) list.push(parentOf.get(list.at(-1)));
      return list;
    };
    const states = /* @__PURE__ */ new Map();
    const stateOf = (group) => {
      let state = states.get(group);
      if (!state) {
        state = { internal: /* @__PURE__ */ new Map(), external: /* @__PURE__ */ new Map(), factors: /* @__PURE__ */ new Map(), weighted: /* @__PURE__ */ new Map(), degree: 0, internalDegree: /* @__PURE__ */ new Map(), pullup: /* @__PURE__ */ new Map(), ordered: [] };
        states.set(group, state);
      }
      return state;
    };
    const bump = (map, key, amount) => map.set(key, (map.get(key) || 0) + amount);
    const nested = (map, key) => {
      let inner = map.get(key);
      if (!inner) {
        inner = /* @__PURE__ */ new Map();
        map.set(key, inner);
      }
      return inner;
    };
    const links = /* @__PURE__ */ new Map();
    const link = (left, right) => {
      if (left !== right) {
        bump(nested(links, left), right, 1);
        bump(nested(links, right), left, 1);
      }
    };
    Object.values(normalized.events).forEach((event) => {
      const from = event.endpoints.from.map((id) => present.get(id)).filter(Boolean);
      const to = event.endpoints.to.map((id) => present.get(id)).filter(Boolean);
      if (!from.length || !to.length) return;
      if (from.length === 1) to.forEach((target) => link(from[0], target));
      else if (to.length === 1) from.forEach((source) => link(source, to[0]));
      else {
        const all = from.concat(to);
        all.forEach((node, index) => link(node, index === 0 ? all.at(-1) : all[index - 1]));
      }
    });
    const addInternal = (node, other, reference, weight, state) => {
      const inner = nested(state.internal, other);
      const previous = inner.get(reference) || 0;
      if (previous === 0) {
        bump(state.internalDegree, node, 1);
        state.degree += 1;
      }
      inner.set(reference, previous + weight);
    };
    const addExternal = (node, other, reference, weight, group) => {
      const state = stateOf(group);
      const inner = nested(state.external, node);
      const previous = inner.get(other);
      inner.set(other, previous ? { weight: previous.weight + weight, reference } : { weight, reference });
    };
    const walk = (path, near, far, weight, state) => {
      for (let index = 0; index < path.length - 1; index++) {
        const node = path[index];
        if (node === near) {
          addInternal(node, far, near, weight, state);
          return;
        }
        addExternal(node, far, near, weight, parentOf.get(node));
      }
    };
    const seen = /* @__PURE__ */ new Set();
    [...present.values()].forEach((entity) => {
      const neighbours = links.get(entity);
      if (neighbours) neighbours.forEach((weight, other) => {
        if (!seen.has(other)) return;
        const left = chain(entity);
        const right = chain(other);
        let li = 0;
        let ri = 0;
        const gap = left.length - right.length;
        if (gap > 0) li = gap;
        else ri = -gap;
        while (left[li] !== right[ri]) {
          li++;
          ri++;
        }
        const common = left[li];
        const nearA = left[li - 1];
        const nearB = right[ri - 1];
        const state = stateOf(common);
        bump(state.weighted, nearA, weight);
        bump(state.weighted, nearB, weight);
        walk(left, nearA, nearB, weight, state);
        walk(right, nearB, nearA, weight, state);
      });
      seen.add(entity);
    });
    const created = /* @__PURE__ */ new Map();
    allEntities.forEach((entity, index) => {
      const path = groupPath(entity);
      path.forEach((_, depth) => {
        const id = path.slice(0, depth + 1).join("\0");
        if (!created.has(id)) created.set(id, index);
      });
    });
    const createdAt = (group) => created.get(group.path.join("\0")) ?? Infinity;
    const childrenOf = (group) => group.children.size ? [...group.children.values()].sort((a, b) => createdAt(a) - createdAt(b)) : [...group.entities];
    const typeOrder = (group) => normalized.entityTypes.resolved[group.key]?.order ?? 0;
    const orderChildren = (group, classes2) => {
      const info = stateOf(group);
      const children = classes2.flat();
      if (children.length < 2) return children;
      children.forEach((child) => {
        let adjustment = 0;
        const outside = info.external.get(child);
        if (outside) outside.forEach(({ weight, reference }, node) => {
          const siblings = stateOf(parentOf.get(node)).ordered;
          adjustment += siblings.indexOf(node) > siblings.indexOf(reference) ? -weight : weight;
        });
        info.factors.set(child, (info.weighted.get(child) || 0) - adjustment);
      });
      const lists = classes2.map((nodes) => new SelectionClass(nodes, info));
      let pivot = null;
      const output = [];
      const neighbours = (node) => new Set((info.internal.get(node) || /* @__PURE__ */ new Map()).keys());
      const pull = (node, other, list) => {
        const factor = info.factors.get(other);
        const next = factor - 2 * info.internal.get(node).get(other);
        info.factors.set(other, next);
        if (list) {
          list.update(other, factor, next);
          if (!list.front.set.has(other)) list.front.set.add(other);
        }
        bump(info.pullup, other, 1);
      };
      const scan = (node) => {
        const around = neighbours(node);
        if (pivot && around.has(pivot)) pull(node, pivot);
        lists.forEach((list) => {
          const [small, large] = around.size < list.all.set.size ? [around, list.all.set] : [list.all.set, around];
          [...small].filter((other) => large.has(other)).forEach((other) => pull(node, other, list));
        });
      };
      const release = (list) => {
        if (pivot && (list.front.set.size === 0 || info.factors.get(pivot) <= 0)) {
          output.push(pivot);
          pivot = null;
        }
      };
      const shouldPivot = (node, list) => {
        const degree = info.internalDegree.get(node) || 0;
        const hub = degree > Math.ceil(info.degree / children.length);
        const pulled = info.pullup.get(node) || 0;
        return list.front.minimum > 0 && hub && degree - pulled > 1 && (!pivot || list.front.minimum >= info.factors.get(pivot));
      };
      lists.forEach((list) => {
        while (list.all.set.size) {
          const [start, factor] = list.initial();
          output.push(start);
          list.remove(start, factor, void 0);
          let current = start;
          for (; ; ) {
            scan(current);
            release(list);
            if (list.front.set.size === 0) break;
            const minimum = list.front.minimum;
            const bucket = list.front.nodesAt(minimum);
            current = bucket.values().next().value;
            if (shouldPivot(current, list)) {
              if (pivot) output.push(pivot);
              pivot = current;
              list.remove(current, minimum, bucket);
            } else {
              output.push(current);
              list.remove(current, minimum, bucket);
            }
          }
        }
      });
      return output;
    };
    const place = (group, ordered) => {
      stateOf(group).ordered = ordered;
      if (group.children.size) {
        group.children.clear();
        ordered.forEach((child) => group.children.set(child.key, child));
        ordered.forEach((child) => place(child, orderChildren(child, [childrenOf(child)])));
      } else group.entities = ordered;
    };
    const topLevel = [...roots.values()].sort((left, right) => typeOrder(left) - typeOrder(right) || createdAt(left) - createdAt(right));
    const classes = [];
    topLevel.forEach((group, index) => {
      if (index === 0 || typeOrder(group) !== typeOrder(topLevel[index - 1])) classes.push([]);
      classes.at(-1).push(group);
    });
    const rootOrdered = classes.length ? orderChildren(root, classes) : [];
    stateOf(root).ordered = rootOrdered;
    roots.clear();
    rootOrdered.forEach((group) => roots.set(group.key, group));
    rootOrdered.forEach((group) => place(group, orderChildren(group, [childrenOf(group)])));
  }
  function pruneGroups(groups, keep) {
    [...groups].forEach(([key, group]) => {
      if (group.children.size) pruneGroups(group.children, keep);
      else group.entities = group.entities.filter((entity) => keep.has(entity.id));
      group.entities = group.entities.filter((entity) => keep.has(entity.id));
      if (!group.entities.length) groups.delete(key);
    });
  }
  function flattenGroups(groups, output, typeState) {
    [...groups.values()].forEach((group) => {
      const type = typeState.resolved[group.path[0]] || typeState.resolved.default;
      const isType = group.path.length === 1;
      const label = isType ? type.typeLabel === false ? "" : type.typeLabel || group.key : group.key;
      const implicit = isType && group.key === "default" && type.typeLabel === void 0;
      if (!implicit && (label || group.children.size)) {
        output.push({
          id: rowId("group", group.path),
          type: "group",
          label,
          entityIds: group.entities.map((entity) => entity.id),
          depth: group.path.length - 1,
          groupPath: [...group.path],
          style: type
        });
      }
      if (group.children.size) flattenGroups(group.children, output, typeState);
      else group.entities.forEach((entity) => output.push({
        id: entity.id,
        type: "entity",
        label: entity.style.label,
        entityIds: [entity.id],
        entity,
        depth: group.path.length - (implicit ? 1 : 0),
        groupPath: [...group.path]
      }));
    });
  }
  function runRow(members) {
    const first = members[0];
    if (members.length === 1) return first;
    return {
      id: rowId("run", [first.id, members.at(-1).id]),
      type: "run",
      label: `${first.label} \u2013 ${members.at(-1).label}`,
      entityIds: members.flatMap((row) => row.entityIds),
      depth: Math.min(...members.map((row) => row.depth)),
      groupPath: first.groupPath
    };
  }
  function compressRows(rows, capacity, pinned) {
    const fixed = rows.filter((row) => row.type === "entity" && pinned.has(row.id));
    const body = rows.filter((row) => row.type !== "entity" || !pinned.has(row.id)).map((row) => row.type === "group" ? { ...row, entityIds: row.entityIds.filter((id) => !pinned.has(id)) } : row);
    const entityCount = body.filter((row) => row.type === "entity").length;
    if (fixed.length + body.length <= capacity) return [...fixed, ...body];
    const groups = [];
    body.forEach((row, index) => {
      if (row.type !== "entity") return;
      const key = row.groupPath.join("\0");
      let group = groups.at(-1);
      if (!group || group.key !== key) {
        group = { key, indexes: [], rows: [] };
        groups.push(group);
      }
      group.indexes.push(index);
      group.rows.push(row);
    });
    const groupSlots = Math.max(groups.length, capacity - fixed.length - (body.length - entityCount));
    const slots = new Map(groups.map((group) => [group.key, 1]));
    let remaining = Math.max(0, groupSlots - groups.length);
    while (remaining > 0) {
      const group = groups.filter((item) => slots.get(item.key) < item.rows.length).sort((a, b) => b.rows.length / slots.get(b.key) - a.rows.length / slots.get(a.key))[0];
      if (!group) break;
      slots.set(group.key, slots.get(group.key) + 1);
      remaining -= 1;
    }
    const replacements = /* @__PURE__ */ new Map();
    groups.forEach((group) => {
      const count = slots.get(group.key);
      const size = Math.ceil(group.rows.length / count);
      const compressed = [];
      for (let index = 0; index < group.rows.length; index += size) compressed.push(runRow(group.rows.slice(index, index + size)));
      replacements.set(group.indexes[0], { indexes: new Set(group.indexes), rows: compressed });
    });
    const output = [];
    body.forEach((row, index) => {
      const replacement = replacements.get(index);
      if (replacement) output.push(...replacement.rows);
      else if (row.type !== "entity" || !groups.some((group) => group.indexes.includes(index))) output.push(row);
    });
    return [...fixed, ...output];
  }
  function applyLens(rows, entityRows, lensId, height, standardHeight, offset = 0) {
    if (!lensId) return { rows, lens: null };
    const centerIndex = entityRows.findIndex((row) => row.id === lensId);
    if (centerIndex < 0) return { rows, lens: null };
    const detailCount = Math.max(1, Math.min(entityRows.length, Math.floor(height / standardHeight) - 2));
    const half = Math.floor(detailCount / 2);
    const maximumStart = Math.max(0, entityRows.length - detailCount);
    const startEntity = Math.max(0, Math.min(maximumStart, centerIndex - half + offset));
    const detail = entityRows.slice(startEntity, startEntity + detailCount);
    const detailIds = new Set(detail.map((row) => row.id));
    let insertion = rows.findIndex((row) => row.type !== "group" && row.entityIds.some((id) => detailIds.has(id)));
    if (insertion < 0) insertion = rows.length;
    const compact = [];
    rows.forEach((row, index) => {
      if (index === insertion) compact.push(...detail);
      if (row.type === "group") {
        compact.push(row);
        return;
      }
      const remaining = row.entityIds.filter((id) => !detailIds.has(id));
      if (!remaining.length) return;
      if (remaining.length === row.entityIds.length) compact.push(row);
      else {
        const members = remaining.map((id) => entityRows.find((item) => item.id === id)).filter(Boolean);
        compact.push(runRow(members));
      }
    });
    if (insertion === rows.length) compact.push(...detail);
    const start = compact.findIndex((row) => row.id === detail[0]?.id);
    const end = start + detail.length;
    return {
      rows: compact,
      lens: {
        entityId: lensId,
        rowIndex: compact.findIndex((row) => row.id === lensId),
        start,
        end,
        entityStart: startEntity,
        entityCount: entityRows.length,
        firstEntityId: detail[0]?.id || null,
        lastEntityId: detail.at(-1)?.id || null,
        previousEntityId: entityRows[centerIndex - 1]?.id || null,
        nextEntityId: entityRows[centerIndex + 1]?.id || null,
        canScrollUp: centerIndex > 0,
        canScrollDown: centerIndex + 1 < entityRows.length
      }
    };
  }
  function deriveRows(model, { y1 = 0, y2 = 100, lensOffset = 0 } = {}) {
    const normalized = model.normalized;
    const options = model.options();
    const focus = new Set(model.focus());
    const pinned = new Set(model.getPinnedEntityIds());
    const relevant = new Set(Object.keys(model.getInRangeItems({ focus: true }).entities));
    pinned.forEach((id) => relevant.add(id));
    focus.forEach((id) => {
      if (normalized.entities[id]) relevant.add(id);
    });
    const allEntities = Object.values(normalized.entities);
    let entities = relevant.size ? allEntities.filter((entity) => relevant.has(entity.id)) : allEntities.filter(() => Object.keys(normalized.events).length === 0);
    const times = eventTimes(normalized);
    const keyOrder = new Map(Object.keys(normalized.entities).map((id, index) => [id, index]));
    entities.sort((a, b) => compareEntities(a, b, normalized.ordering, times, keyOrder));
    if (focus.size && options.focus.reorder) entities.sort((a, b) => Number(!focus.has(a.id)) - Number(!focus.has(b.id)));
    const natural = [];
    let groups;
    if (normalized.ordering === "shorteneventlines") {
      const everyone = [...allEntities].sort((a, b) => keyOrder.get(a.id) - keyOrder.get(b.id));
      groups = makeGroups(everyone);
      orderTopologyGroups(groups, normalized, keyOrder, everyone);
      pruneGroups(groups, new Set(entities.map((entity) => entity.id)));
    } else groups = makeGroups(entities);
    flattenGroups(groups, natural, normalized.entityTypes);
    const height = Math.max(0, y2 - y1);
    const standardHeight = options.entities.standardRowHeight;
    const entityRows = natural.filter((row) => row.type === "entity");
    const compressed = entityRows.length * standardHeight > height;
    let rows = compressed || pinned.size ? compressRows(natural, compressed ? Math.max(1, Math.floor(height / Math.max(3, standardHeight / 3))) : natural.length, pinned) : natural;
    const lensed = applyLens(rows, entityRows, model.lens(), height, standardHeight, lensOffset);
    rows = lensed.rows;
    const compactHeight = compressed ? Math.max(3, Math.min(standardHeight, height / Math.max(1, rows.length))) : standardHeight;
    const spaced = !compressed && !lensed.lens && rows.length > 0;
    const slotFor = (row) => (row.type === "group" ? 1.5 : 2) * standardHeight;
    const total = spaced ? rows.reduce((sum, row) => sum + slotFor(row), 0) : 0;
    const fit = spaced ? Math.min(1, (height - 10) / total) : 1;
    let cursor = spaced ? y1 + Math.max(0, (height - total * fit) / 2) : y1;
    rows.forEach((row, index) => {
      let rowHeight2 = compactHeight;
      if (lensed.lens && index >= lensed.lens.start && index < lensed.lens.end) rowHeight2 = standardHeight;
      if (spaced) {
        const slot = Math.max(standardHeight, slotFor(row) * fit);
        row.y1 = cursor + (slot - standardHeight) / 2;
        row.y2 = row.y1 + standardHeight;
        row.height = standardHeight;
        cursor += slot;
        return;
      }
      row.y1 = cursor;
      row.y2 = Math.min(y2, cursor + rowHeight2);
      row.height = row.y2 - row.y1;
      cursor = row.y2;
    });
    const visibleRows = rows.filter((row) => row.y1 < y2 && row.y2 > y1 && row.height > 0);
    const rowIndex = Object.fromEntries(rows.map((row) => [row.id, row]));
    const entityIndex = /* @__PURE__ */ Object.create(null);
    rows.forEach((row) => row.entityIds.forEach((id) => {
      entityIndex[id] = row;
    }));
    return { rows, visibleRows, rowIndex, entityIndex, compressed, lens: lensed.lens, bounds: { y1, y2 }, standardRowHeight: standardHeight };
  }
  function getRowEntityIds(snapshot, id) {
    const row = snapshot?.rowIndex[id];
    return row ? [...row.entityIds] : null;
  }
  function lensScrollOffset(snapshot, direction) {
    if (!snapshot?.lens) return 0;
    if (direction < 0) return snapshot.lens.previousEntityId ? -1 : 0;
    return snapshot.lens.nextEntityId ? 1 : 0;
  }
  function lensScrollTarget(snapshot, direction) {
    if (!snapshot?.lens) return null;
    return direction < 0 ? snapshot.lens.previousEntityId : snapshot.lens.nextEntityId;
  }

  // src/engine/timeline/render.js
  var SCALE_ROWS = 3;
  var LABEL_X = 35;
  var LABEL_PAD = 48;
  var GLYPH_RADIUS = 4;
  var CONTROL_SIZE = 12;
  function unionBounds(current, next) {
    if (!current) return { ...next };
    return {
      x1: Math.min(current.x1, next.x1),
      x2: Math.max(current.x2, next.x2),
      y1: Math.min(current.y1, next.y1),
      y2: Math.max(current.y2, next.y2)
    };
  }
  function truncate2(ctx, label, maximumWidth, maximumCharacters) {
    let value = label.length > maximumCharacters ? `${label.slice(0, Math.max(0, maximumCharacters))}\u2026` : label;
    while (value.length && ctx.measureText(value).width > maximumWidth) value = value.length < 2 ? "" : `${value.slice(0, -2)}\u2026`;
    return value;
  }
  function eventStroke(ctx, model, event, entityId, x1, y1, x2, y2) {
    const mode = event.style.color;
    if (["from", "to", "entity", "inverse"].includes(mode) && event.endpoints.all.length > 1) {
      const from = averageColors(event.endpoints.from.map((id) => model.normalized.entities[id]?.style.color || "#3ebd93"));
      const toIds = event.endpoints.to.length ? event.endpoints.to : event.endpoints.from;
      const to = averageColors(toIds.map((id) => model.normalized.entities[id]?.style.color || "#3ebd93"));
      if (from !== to && ctx.createLinearGradient) {
        const gradient = ctx.createLinearGradient(x1, y1, x2, y2);
        gradient.addColorStop(0, from);
        gradient.addColorStop(1, to);
        return gradient;
      }
    }
    return resolveEventColor(model, event, entityId);
  }
  function eventLineWidth(event) {
    if (typeof event.style.lineWidth === "number") return event.style.lineWidth;
    const value = event.input.data?.[event.style.lineWidth];
    return typeof value === "number" && Number.isFinite(value) ? Math.max(0.5, Math.min(12, Math.sqrt(Math.abs(value)))) : 1.5;
  }
  function drawGlyph2(ctx, row, x, y, options, hitRegions) {
    const entity = row.entity;
    if (!entity) return;
    const glyph = entity.style.glyph;
    if (!glyph) return;
    const color2 = typeof glyph === "object" && glyph.color ? glyph.color : entity.style.color;
    const icon = typeof glyph === "object" && glyph.fontIcon || entity.style.fontIcon;
    if (icon) {
      ctx.fillStyle = icon.color || color2;
      ctx.font = `${icon.fontWeight || "normal"} ${Math.max(8, row.height * 0.55 * (icon.scale ?? 1))}px ${icon.fontFamily || options.fontFamily}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(icon.text || "", x + (icon.dx || 0), y + (icon.dy || 0));
    } else {
      ctx.fillStyle = color2;
      ctx.beginPath();
      ctx.arc(x, y, GLYPH_RADIUS, 0, Math.PI * 2);
      ctx.fill();
    }
    hitRegions.push({ targetType: "glyph", id: entity.id, x1: x - 7, x2: x + 7, y1: y - 7, y2: y + 7 });
  }
  function drawRows(ctx, model, rows, geometry, aggregation, hitRegions, entityPositions, xForTime) {
    const options = model.options();
    const focus = new Set(model.focus());
    const highlight = new Set(model.highlight());
    const reveal = new Set(aggregation.revealAlphas.keys());
    const revealedEntities = new Set([...reveal].flatMap((id) => model.normalized.events[id]?.endpoints.all || []));
    rows.visibleRows.forEach((row) => {
      ctx.save();
      if (reveal.size && !row.entityIds.some((id) => revealedEntities.has(id))) {
        ctx.globalAlpha = Math.max(0.15, 1 - aggregation.revealAlpha * options.events.revealHeatmapAlpha * 0.75);
      }
      const centre = (row.y1 + row.y2) / 2;
      const active = row.entityIds.some((id) => focus.has(id));
      const highlighted = highlight.has(row.id) || row.entityIds.some((id) => highlight.has(id));
      if (active) {
        ctx.fillStyle = options.focus.backgroundColor;
        ctx.fillRect(0, row.y1, geometry.width, row.height);
      }
      if (highlighted) {
        ctx.fillStyle = options.highlightColor;
        ctx.fillRect(0, row.y1, geometry.width, row.height);
      }
      if (row.type === "group" || row.type === "run") {
        ctx.fillStyle = multiplyColorAlpha(options.highlightColor, row.type === "group" ? 0.45 : 0.25);
        ctx.fillRect(0, row.y1, geometry.width, Math.max(1, row.height));
      }
      const representative = row.entity || model.normalized.entities[row.entityIds[0]];
      hitRegions.push({
        targetType: row.type === "group" ? "entityGroup" : row.type === "run" ? "entityRun" : row.type,
        id: row.id,
        label: row.label,
        entityIds: [...row.entityIds],
        x1: 0,
        x2: geometry.timeline.x2,
        y1: row.y1,
        y2: row.y2
      });
      const lineColor = representative?.style.color || "#3ebd93";
      const showLine = options.entities.showLines === "always" || options.entities.showLines === "individualEvents" && row.type === "entity";
      if (showLine) {
        ctx.strokeStyle = multiplyColorAlpha(lineColor, 0.3);
        ctx.lineWidth = Math.max(0.5, representative?.style.lineWidth || 1);
        const drawLine = (x1, x2, alpha = 1) => {
          ctx.save();
          ctx.globalAlpha *= alpha;
          ctx.beginPath();
          ctx.moveTo(x1, centre);
          ctx.lineTo(x2, centre);
          ctx.stroke();
          ctx.restore();
        };
        if (representative?.style.fadeOutsideRange && row.type === "entity") {
          const related = Object.values(model.normalized.events).filter((event) => event.endpoints.all.includes(row.id));
          drawLine(geometry.timeline.x1, geometry.timeline.x2, 0.2);
          if (related.length) {
            const first = related.reduce((value, event) => event.range.start.epochNanoseconds < value.epochNanoseconds ? event.range.start : value, related[0].range.start);
            const last = related.reduce((value, event) => event.range.end.epochNanoseconds > value.epochNanoseconds ? event.range.end : value, related[0].range.end);
            drawLine(Math.max(geometry.timeline.x1, xForTime(first)), Math.min(geometry.timeline.x2, xForTime(last)));
          }
        } else drawLine(geometry.timeline.x1, geometry.timeline.x2);
      }
      if (options.entities.showCircles && row.type === "entity") {
        ctx.fillStyle = lineColor;
        ctx.beginPath();
        ctx.arc(geometry.timeline.x1, centre, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      const glyphX = options.entities.glyphPosition === "left" ? 12 + row.depth * 8 : geometry.label.x2 - 12;
      if (row.type === "group" && row.style?.typeGlyph !== false && row.style?.typeGlyph) {
        const glyph = row.style.typeGlyph;
        const icon = typeof glyph === "object" ? glyph.fontIcon : null;
        ctx.fillStyle = typeof glyph === "object" && glyph.color ? glyph.color : lineColor;
        if (icon) {
          ctx.font = `${icon.fontWeight || "normal"} ${Math.max(8, row.height * 0.55 * (icon.scale ?? 1))}px ${icon.fontFamily || options.fontFamily}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(icon.text || "", glyphX + (icon.dx || 0), centre + (icon.dy || 0));
        } else {
          ctx.beginPath();
          ctx.arc(glyphX, centre, GLYPH_RADIUS, 0, Math.PI * 2);
          ctx.fill();
        }
        hitRegions.push({ targetType: "glyph", id: row.id, entityIds: [...row.entityIds], x1: glyphX - 7, x2: glyphX + 7, y1: centre - 7, y2: centre + 7 });
      } else drawGlyph2(ctx, row, glyphX, centre, options, hitRegions);
      const hasGlyph = row.type === "group" ? !!row.style?.typeGlyph : !!row.entity?.style.glyph;
      const textX = !hasGlyph ? LABEL_X + row.depth * 8 : options.entities.glyphPosition === "left" ? glyphX + 10 : 8 + row.depth * 8;
      if (options.entities.labelBackgroundColor) {
        ctx.fillStyle = options.entities.labelBackgroundColor;
        ctx.fillRect(textX - 2, row.y1, Math.max(0, geometry.label.x2 - textX), row.height);
      }
      ctx.font = `${Math.max(8, row.height * 0.65)}px ${options.fontFamily}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = representative?.style.labelColor || "#e5e8eb";
      ctx.fillText(truncate2(ctx, row.label || "", Math.max(0, geometry.label.x2 - textX - 34), options.entities.truncateLabelsAt), textX, centre);
      const pinnedRow = model.getPinnedEntityIds().includes(row.id);
      if (row.type === "entity" && (highlighted || active || pinnedRow || model.lens() === row.id)) {
        let right = geometry.label.x2 - 4;
        if (options.controls.pin.show) {
          ctx.strokeStyle = model.getPinnedEntityIds().includes(row.id) ? "#ffffff" : "#9aa5b1";
          ctx.strokeRect(right - CONTROL_SIZE, centre - CONTROL_SIZE / 2, CONTROL_SIZE, CONTROL_SIZE);
          hitRegions.push({ targetType: "pin", id: row.id, label: row.label, x1: right - CONTROL_SIZE, x2: right, y1: centre - CONTROL_SIZE / 2, y2: centre + CONTROL_SIZE / 2 });
          right -= CONTROL_SIZE + 4;
        }
        if (options.controls.focus.show) {
          ctx.strokeStyle = focus.has(row.id) ? "#ffffff" : "#9aa5b1";
          ctx.beginPath();
          ctx.arc(right - CONTROL_SIZE / 2, centre, CONTROL_SIZE / 2, 0, Math.PI * 2);
          ctx.stroke();
          hitRegions.push({ targetType: "focus", id: row.id, label: row.label, x1: right - CONTROL_SIZE, x2: right, y1: centre - CONTROL_SIZE / 2, y2: centre + CONTROL_SIZE / 2 });
          right -= CONTROL_SIZE + 4;
        }
        ctx.strokeStyle = model.lens() === row.id ? "#ffffff" : "#9aa5b1";
        ctx.beginPath();
        ctx.moveTo(right - CONTROL_SIZE / 2, centre - 5);
        ctx.lineTo(right, centre);
        ctx.lineTo(right - CONTROL_SIZE / 2, centre + 5);
        ctx.lineTo(right - CONTROL_SIZE, centre);
        ctx.closePath();
        ctx.stroke();
        hitRegions.push({ targetType: "lensControl", action: "open", id: row.id, label: row.label, x1: right - CONTROL_SIZE, x2: right, y1: centre - CONTROL_SIZE / 2, y2: centre + CONTROL_SIZE / 2 });
      }
      row.entityIds.forEach((id) => {
        entityPositions[id] = { x1: 23, x2: geometry.timeline.x2, y1: row.y1, y2: row.y2 };
      });
      ctx.restore();
    });
  }
  function arrow(ctx, x, y, fromX, fromY, color2) {
    const dx = x - fromX;
    const dy = y - fromY;
    const length = Math.hypot(dx, dy) || 1;
    const ux = dx / length;
    const uy = dy / length;
    const px = -uy;
    const py = ux;
    ctx.fillStyle = color2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - ux * 7 + px * 4, y - uy * 7 + py * 4);
    ctx.lineTo(x - ux * 7 - px * 4, y - uy * 7 - py * 4);
    ctx.closePath();
    ctx.fill();
  }
  function drawIndividualEvents(ctx, model, rows, aggregation, xForTime, hitRegions, eventPositions) {
    const options = model.options();
    aggregation.individual.forEach((event) => {
      const eventAlpha = Math.max(aggregation.detailAlpha, aggregation.revealAlphas.get(event.id) || 0);
      if (eventAlpha <= 0) return;
      ctx.save();
      ctx.globalAlpha *= eventAlpha;
      const segments = splitWrappedRange(event.range, options.scales.wrapping);
      const eventBounds = [];
      segments.forEach((segment) => {
        let x1 = xForTime(segment.start);
        let x2 = xForTime(segment.end);
        const fold = aggregation.folds.find((item) => item.progress > 0 && item.eventIds.includes(event.id));
        if (fold) {
          const index = fold.eventIds.indexOf(event.id) - (fold.eventIds.length - 1) / 2;
          const offset = index * 12 * fold.progress;
          x1 += offset;
          x2 += offset;
        }
        const sources = event.endpoints.from.map((id) => ({ id, row: rows.entityIndex[id] })).filter((item) => item.row);
        const targets = event.endpoints.to.map((id) => ({ id, row: rows.entityIndex[id] })).filter((item) => item.row);
        const sourceRoles = sources.map((item) => ({ ...item, role: "from", x: x1 }));
        const targetRoles = targets.map((item) => ({ ...item, role: "to", x: x2 }));
        const terminalRoles = Math.abs(x2 - x1) >= 1 && !targets.length ? sources.map((item) => ({ ...item, role: "end", x: x2 })) : [];
        const roles = [...sourceRoles, ...targetRoles, ...terminalRoles];
        if (!roles.length) return;
        roles.forEach((item) => {
          item.y = (item.row.y1 + item.row.y2) / 2;
        });
        const centres = roles.map((item) => item.y);
        const top = Math.min(...centres);
        const bottom = Math.max(...centres);
        const sourceCentre = sources.length ? sources.reduce((sum, item) => sum + (item.row.y1 + item.row.y2) / 2, 0) / sources.length : top;
        const targetCentre = targets.length ? targets.reduce((sum, item) => sum + (item.row.y1 + item.row.y2) / 2, 0) / targets.length : sourceCentre;
        const lineWidth = eventLineWidth(event);
        const color2 = eventStroke(ctx, model, event, event.endpoints.from[0], x1, sourceCentre, x2, targetCentre);
        ctx.strokeStyle = color2;
        ctx.fillStyle = color2;
        ctx.lineWidth = lineWidth;
        const showConnections = options.events.showLines === "all" || model.focus().includes(event.id) || event.endpoints.all.some((id) => model.focus().includes(id));
        const duration = Math.abs(x2 - x1) >= 1;
        if (duration) {
          ctx.lineWidth = Math.max(lineWidth, 8);
          ctx.beginPath();
          [...sources, ...targets].forEach((item) => {
            ctx.moveTo(x1, item.y ?? (item.row.y1 + item.row.y2) / 2);
            ctx.lineTo(x2, item.y ?? (item.row.y1 + item.row.y2) / 2);
          });
          ctx.stroke();
          ctx.lineWidth = lineWidth;
        }
        if (showConnections || duration && targets.length) {
          ctx.beginPath();
          if (!duration) {
            if (options.events.joinStyle === "horizontal") {
              ctx.moveTo(x1, top);
              ctx.lineTo(x1 + 8, top);
              ctx.lineTo(x1 + 8, bottom);
              ctx.lineTo(x1, bottom);
            } else if (bottom > top) {
              ctx.moveTo(x1, top);
              ctx.lineTo(x1, bottom);
            }
          } else if (targets.length) {
            ctx.moveTo(x1, top);
            ctx.lineTo(x1, bottom);
          }
          ctx.stroke();
        }
        roles.forEach((item) => {
          const itemColor = resolveEventColor(model, event, item.id);
          ctx.fillStyle = itemColor;
          if (!duration) {
            ctx.beginPath();
            ctx.arc(item.x, item.y, Math.max(4, lineWidth + 1), 0, Math.PI * 2);
            ctx.fill();
          }
          if (event.style.showArrows && item.role === "to") arrow(ctx, duration ? x1 : item.x, item.y, x1, sourceCentre, itemColor);
          else if (event.style.showArrows && item.role === "from" && targets.length) arrow(ctx, item.x - 1, item.y, item.x - 2, item.y, itemColor);
          if (event.style.fontIcon) {
            const icon = event.style.fontIcon;
            ctx.fillStyle = icon.color || itemColor;
            ctx.font = `${icon.fontWeight || "normal"} ${Math.max(8, 10 * (icon.scale ?? 1))}px ${icon.fontFamily || options.fontFamily}`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(icon.text || "", item.x + (icon.dx || 0), item.y + (icon.dy || 0));
          }
        });
        const bounds = { x1: Math.min(x1, x2) - 7, x2: Math.max(x1, x2) + 7, y1: top - 7, y2: bottom + 7 };
        eventBounds.push(bounds);
        hitRegions.push({ targetType: "event", id: event.id, eventIds: [event.id], ...bounds });
      });
      if (eventBounds.length) {
        const combined = eventBounds.reduce(unionBounds, null);
        eventPositions[event.id] = eventBounds.length > 1 ? { ...combined, wrappedSegments: eventBounds.map((item) => ({ ...item })) } : combined;
      }
      ctx.restore();
    });
  }
  function drawSummaries(ctx, aggregation, hitRegions, eventPositions) {
    if (aggregation.detailAlpha <= 0) return;
    ctx.save();
    ctx.globalAlpha *= aggregation.detailAlpha;
    aggregation.summaries.forEach((summary) => {
      ctx.strokeStyle = summary.color;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(summary.x1, summary.y);
      ctx.lineTo(summary.x2, summary.y);
      ctx.stroke();
      if (summary.y2 > summary.y1) {
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(summary.x1, summary.y1);
        ctx.lineTo(summary.x1, summary.y2);
        ctx.stroke();
      }
      const bounds = {
        x1: Math.min(summary.x1, summary.x2) - 4,
        x2: Math.max(summary.x1, summary.x2) + 4,
        y1: Math.min(summary.y - 4, summary.y1),
        y2: Math.max(summary.y + 4, summary.y2)
      };
      hitRegions.push({ targetType: "eventSummary", id: summary.id, eventIds: [...summary.eventIds], range: summary.range, ...bounds });
      summary.eventIds.forEach((id) => {
        eventPositions[id] = bounds;
      });
    });
    ctx.restore();
  }
  function drawFolds(ctx, model, rows, aggregation, xForTime, hitRegions, eventPositions) {
    if (aggregation.detailAlpha <= 0) return;
    ctx.save();
    ctx.globalAlpha *= aggregation.detailAlpha;
    aggregation.folds.forEach((fold) => {
      const x = xForTime(normalizeTime(Number(fold.time / 1000000n), Number(fold.time % 1000000n)));
      const relatedRows = /* @__PURE__ */ new Set();
      fold.eventIds.forEach((id) => model.normalized.events[id].endpoints.all.forEach((entityId) => {
        const row = rows.entityIndex[entityId];
        if (row) relatedRows.add(row);
      }));
      const rowList = [...relatedRows];
      if (!rowList.length) return;
      const y1 = Math.min(...rowList.map((row) => row.y1));
      const y2 = Math.max(...rowList.map((row) => row.y2));
      ctx.strokeStyle = "#e5e8eb";
      ctx.lineWidth = fold.open ? 3 : 1;
      ctx.beginPath();
      ctx.moveTo(x, y1);
      ctx.lineTo(x, y2);
      ctx.stroke();
      const bounds = { x1: x - 5, x2: x + 5, y1, y2 };
      hitRegions.push({ targetType: "fold", id: fold.id, eventIds: [...fold.eventIds], ...bounds });
      fold.eventIds.forEach((id) => {
        eventPositions[id] = bounds;
      });
    });
    ctx.restore();
  }
  function drawHeatmap(ctx, aggregation, hitRegions, eventPositions) {
    aggregation.heatmap.forEach((cell) => {
      ctx.fillStyle = cell.color;
      ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
      const bounds = { x1: cell.x, x2: cell.x + cell.width, y1: cell.y, y2: cell.y + cell.height };
      hitRegions.push({ targetType: "cell", id: cell.rowId, eventIds: [...cell.eventIds], range: cell.range, subItem: { subId: cell.id, x: cell.x + cell.width / 2, y: cell.y + cell.height / 2, width: cell.width, height: cell.height, value: cell.value }, ...bounds });
      cell.eventIds.forEach((id) => {
        eventPositions[id] = unionBounds(eventPositions[id], bounds);
      });
    });
  }
  function chartRows(model) {
    const assigned = /* @__PURE__ */ new Set();
    const rows = [];
    Object.values(model.normalized.stacks).forEach((stack) => {
      const charts = stack.chartIds.map((id) => model.normalized.charts[id]);
      charts.forEach((chart) => assigned.add(chart.id));
      rows.push({ id: stack.id, label: stack.label, labelColor: stack.labelColor, charts });
    });
    Object.values(model.normalized.charts).forEach((chart) => {
      if (!assigned.has(chart.id)) rows.push({ id: chart.id, label: chart.style.label, labelColor: chart.style.labelColor, charts: [chart] });
    });
    return rows;
  }
  function drawCharts(ctx, model, geometry, xForTime, hitRegions, highlightedPointId) {
    if (model.options().scales.wrapping !== "off" || geometry.chart.y2 <= geometry.chart.y1) return [];
    const rows = chartRows(model);
    const height = (geometry.chart.y2 - geometry.chart.y1) / Math.max(1, rows.length);
    rows.forEach((row, rowIndex) => {
      const y1 = geometry.chart.y1 + rowIndex * height;
      const y2 = y1 + height;
      ctx.fillStyle = row.labelColor;
      ctx.font = `11px ${model.options().fontFamily}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(truncate2(ctx, row.label, geometry.label.x2 - 8, 40), 8, (y1 + y2) / 2);
      hitRegions.push({ targetType: "timeSeriesChart", id: row.id, label: row.label, x1: 0, x2: geometry.label.x2, y1, y2 });
      const values = row.charts.flatMap((chart) => chart.data.map((point) => point.value));
      const minimum = Math.min(...values);
      const maximum = Math.max(...values);
      const span = maximum - minimum || 1;
      const nearestPoints = [];
      row.charts.forEach((chart) => {
        const points = chart.data.map((point) => ({ point, x: xForTime(point), y: y2 - 4 - (point.value - minimum) / span * Math.max(1, height - 8) })).filter((point) => point.x >= geometry.timeline.x1 - 2 && point.x <= geometry.timeline.x2 + 2);
        if (!points.length) return;
        ctx.save();
        ctx.strokeStyle = chart.style.color;
        ctx.fillStyle = chart.style.color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(chart.style.lineStyle === "dashed" ? [4, 4] : []);
        ctx.beginPath();
        points.forEach(({ x, y }, index) => {
          if (index === 0) ctx.moveTo(x, y);
          else if (chart.style.type === "step") {
            ctx.lineTo(x, points[index - 1].y);
            ctx.lineTo(x, y);
          } else ctx.lineTo(x, y);
        });
        ctx.stroke();
        if (chart.style.fillAreaAlpha > 0) {
          ctx.lineTo(points.at(-1).x, y2 - 3);
          ctx.lineTo(points[0].x, y2 - 3);
          ctx.closePath();
          ctx.fillStyle = multiplyColorAlpha(chart.style.color, chart.style.fillAreaAlpha);
          ctx.fill();
        }
        ctx.restore();
        points.forEach(({ point, x, y }) => {
          const subItem = { index: point.index, subId: point.id, time: new Date(point.time.getTime()), timeNanoseconds: point.timeNanoseconds, value: point.value, x, y };
          nearestPoints.push({ chartId: chart.id, subItem, x, y });
          if (highlightedPointId === point.id) {
            ctx.save();
            ctx.fillStyle = chart.style.color;
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(x, y, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }
        });
      });
      if (nearestPoints.length) hitRegions.push({
        targetType: "timeSeriesChart",
        id: row.id,
        label: row.label,
        nearestPoints,
        x1: geometry.timeline.x1,
        x2: geometry.timeline.x2,
        y1,
        y2
      });
    });
    return rows;
  }
  function drawMarkers(ctx, model, geometry, xForTime) {
    const markers = model._markers || [];
    const options = model.options();
    const labels = { top: [], bottom: [] };
    const left = geometry.timeline.x1;
    const right = geometry.timeline.x2;
    [...markers].reverse().forEach((marker) => {
      const style = marker.style;
      const color2 = style.color || options.scales.borderColor || options.scales.textColor;
      const labelColor = style.labelColor || options.scales.textColor;
      const segments = splitWrappedRange(marker.range, options.scales.wrapping).map((segment) => ({
        segment,
        x1: xForTime(segment.start),
        x2: xForTime(segment.end)
      }));
      const visible = segments.filter((item) => Math.max(item.x1, item.x2) >= left && Math.min(item.x1, item.x2) <= right);
      if (!visible.length) return;
      visible.forEach(({ x1, x2 }) => {
        if (Math.abs(x2 - x1) >= 1) {
          const bandX = Math.max(left, Math.min(x1, x2));
          const bandRight = Math.min(right, Math.max(x1, x2));
          ctx.fillStyle = multiplyColorAlpha(color2, 0.2);
          ctx.fillRect(bandX, geometry.timeline.y1, Math.max(0, bandRight - bandX), geometry.timeline.y2 - geometry.timeline.y1);
        }
      });
      const markerX = xForTime(options.scales.wrapping === "off" ? marker.range.start : wrapTime(marker.range.start.time, marker.range.start.timeNanoseconds, options.scales.wrapping));
      if (markerX < left || markerX > right) return;
      if (style.showLine) {
        ctx.strokeStyle = color2;
        ctx.beginPath();
        ctx.moveTo(markerX, geometry.timeline.y1);
        ctx.lineTo(markerX, geometry.timeline.y2);
        ctx.stroke();
      }
      ["top", "bottom"].forEach((position) => {
        const suffix = `${position[0].toUpperCase()}${position.slice(1)}`;
        if (!style[`showAt${suffix}`]) return;
        const edgeY = position === "top" ? geometry.timeline.y1 : geometry.timeline.y2;
        const direction = position === "top" ? -1 : 1;
        const icon = style.fontIcon;
        if (icon) {
          ctx.fillStyle = icon.color || color2;
          ctx.font = `${icon.fontWeight || "normal"} ${Math.max(8, options.scales.textSize * (icon.scale ?? 1))}px ${icon.fontFamily || options.fontFamily}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(icon.text || "", markerX + (icon.dx || 0), edgeY + direction * 9 + (icon.dy || 0));
        } else {
          ctx.fillStyle = color2;
          ctx.beginPath();
          ctx.arc(markerX, edgeY + direction * 9, 4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.font = `${options.scales.textSize}px ${options.fontFamily}`;
        const text = style.label;
        if (!text) return;
        const labelX = markerX + 6;
        const placed = labels[position];
        if (placed.some((item) => item.x1 < labelX && item.x2 > labelX)) return;
        const nextX = Math.min(Infinity, ...placed.filter((item) => item.x1 >= labelX).map((item) => item.x1));
        const shown = truncate2(ctx, text, nextX - labelX - 2, Infinity);
        const bounds = { x1: labelX, x2: labelX + ctx.measureText(shown).width };
        ctx.fillStyle = labelColor;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(shown, labelX, edgeY + direction * 9);
        labels[position].push(bounds);
      });
    });
  }
  var SCALE_INTERVALS = (() => {
    const list = [];
    const add = (unit, values, nanoseconds) => values.forEach((value) => list.push({ unit, value, nanoseconds: value * nanoseconds }));
    const decades = [1, 2, 5, 10, 20, 50, 100, 200, 500];
    add("nanosecond", decades, 1);
    add("microsecond", decades, 1e3);
    add("millisecond", decades, 1e6);
    add("second", [1, 2, 5, 10, 30], 1e9);
    add("minute", [1, 2, 5, 10, 15, 30], 6e10);
    add("hour", [1, 2, 3, 6, 12], 36e11);
    add("day", [1], 864e11);
    add("week", [1], 6048e11);
    add("month", [1, 2, 3, 6], 26298e11);
    add("year", [1, 2, 5, 10, 20, 50, 100, 200, 500, 1e3], 315576e11);
    return list;
  })();
  var FRACTION_SLOTS = { 2: "centiseconds", 3: "milliseconds", 4: "hundredMicroseconds", 5: "tenMicroseconds", 6: "microseconds", 7: "hundredNanoseconds", 8: "tenNanoseconds", 9: "nanoseconds" };
  var SCALE_LABEL_FACTOR = 1.55;
  function scaleFormatSlot(interval, upper) {
    if (upper) {
      if (interval.unit === "second") return "dateTimeSeconds";
      if (interval.unit === "day") return "date";
      if (interval.unit === "month") return "fullMonthYear";
      return "year";
    }
    if (interval.nanoseconds < 1e8) return FRACTION_SLOTS[Math.min(9, Math.max(2, Math.ceil(-Math.log10(interval.nanoseconds / 1e9) - 1e-9)))];
    if (interval.nanoseconds < 1e9) return "timeSecondsTenths";
    if (interval.unit === "second") return "timeSeconds";
    if (interval.unit === "minute" || interval.unit === "hour") return "time";
    if (interval.unit === "day" || interval.unit === "week") return "dayOfMonth";
    if (interval.unit === "month") return "fullMonth";
    return "year";
  }
  function upperScaleInterval(lower) {
    if (lower.nanoseconds < 1e8) return { unit: "second", value: 1, nanoseconds: 1e9 };
    if (["day", "week"].includes(lower.unit)) return { unit: "month", value: 1, nanoseconds: 26298e11 };
    if (lower.unit === "month") return { unit: "year", value: 1, nanoseconds: 315576e11 };
    if (lower.unit === "year") return null;
    return { unit: "day", value: 1, nanoseconds: 864e11 };
  }
  function scaleTierStart(range, interval) {
    const calendar = ["day", "week", "month", "year"].includes(interval.unit);
    if (calendar) return normalizeTime(roundToInterval(range.start.time, interval, "floor")).epochNanoseconds;
    const step = BigInt(Math.max(1, Math.round(interval.nanoseconds)));
    const start = range.start.epochNanoseconds;
    return start - (start % step + step) % step;
  }
  function selectScaleInterval(ctx, options, range, pixels) {
    const span = Number(range.end.epochNanoseconds - range.start.epochNanoseconds) || 1;
    const widest = (interval, slot) => {
      const builtIn = { ...options.scales, dateTimeFormats: void 0 };
      const format = defaultScaleFormat(slot, builtIn);
      let width = 0;
      let tick = scaleTierStart(range, interval);
      for (let index = 0; index < 4; index++) {
        const time = normalizeTime(Number(tick / 1000000n), Number(tick % 1000000n));
        width = Math.max(width, ctx.measureText(formatTime(time.time, time.timeNanoseconds, format, builtIn)).width);
        tick += BigInt(Math.max(1, Math.round(interval.nanoseconds)));
      }
      return width;
    };
    for (const interval of SCALE_INTERVALS) {
      const spacing = interval.nanoseconds / span * pixels;
      if (interval.nanoseconds < 1e8) {
        const slot2 = scaleFormatSlot(interval, false);
        if (spacing >= widest(interval, slot2) * 2.4 + 20) return { interval, slot: slot2 };
        continue;
      }
      if (interval.unit === "month") {
        if (interval.value === 1 && spacing >= 100) return { interval, slot: "fullMonth" };
        if (spacing >= 62) return { interval, slot: "shortMonth" };
        continue;
      }
      const slot = scaleFormatSlot(interval, false);
      const floor = interval.unit === "day" ? 22 : interval.unit === "week" ? 32 : interval.unit === "year" ? 52 : 0;
      if (spacing >= Math.max(floor, widest(interval, slot) * SCALE_LABEL_FACTOR)) return { interval, slot };
    }
    return { interval: SCALE_INTERVALS.at(-1), slot: "year" };
  }
  function defaultScaleFormat(slot, options) {
    let format = DATE_TIME_FORMATS[slot] || DATE_TIME_FORMATS.dateTimeSeconds;
    if ((slot === "fullMonth" || slot === "fullMonthYear") && !options.dateTimeFormats?.[slot]) format = format.replace("MMMM", "MMMMM");
    if (options.dateOrder === "dmy") {
      format = format.replace(/^MMMM d, yyyy/, "d MMMM yyyy").replace(/^MMMM d/, "d MMMM");
    }
    if (options.dateTimeFormats?.[slot]) return options.dateTimeFormats[slot];
    return options.twelveHourClock ? format.replace(/HH/g, "h") : format;
  }
  function drawScaleTier(ctx, model, geometry, position, xForTime, range, hitRegions, interval, slot, upper, y1, y2) {
    const options = model.options();
    const calendar = ["day", "week", "month", "year"].includes(interval.unit);
    const step = BigInt(Math.max(1, Math.round(interval.nanoseconds)));
    const lead = BigInt(Math.round(Number(range.end.epochNanoseconds - range.start.epochNanoseconds) * geometry.timeline.x1 / Math.max(1, geometry.timeline.x2 - geometry.timeline.x1)));
    let tick = scaleTierStart({ start: normalizeTime(Number((range.start.epochNanoseconds - lead) / 1000000n), Number((range.start.epochNanoseconds - lead) % 1000000n)) }, interval);
    const format = defaultScaleFormat(slot, options.scales);
    const direction = position === "top" ? -1 : 1;
    const baseline = position === "top" ? y2 : y1;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    let count = 0;
    while (tick <= range.end.epochNanoseconds && count++ < 1e3) {
      const time = normalizeTime(Number(tick / 1000000n), Number(tick % 1000000n));
      const intervalEnd = calendar ? normalizeTime(addInterval(time.time, interval)) : normalizeTime(Number((tick + step) / 1000000n), Number((tick + step) % 1000000n));
      const endTick = intervalEnd.epochNanoseconds;
      const x = xForTime(time);
      const nextX = xForTime(intervalEnd);
      if (nextX >= 0) {
        ctx.beginPath();
        ctx.moveTo(x, baseline);
        ctx.lineTo(x, baseline + direction * 4);
        ctx.stroke();
        const label = formatTime(time.time, time.timeNanoseconds, format, options.scales);
        ctx.fillText(label, x + 4, y2 - 1);
        hitRegions.push({
          targetType: "scale",
          id: `_scale-${position}-${upper ? "upper" : "lower"}-${tick}-${endTick}`,
          range: { start: time, end: intervalEnd },
          subItem: { tier: upper ? "upper" : "lower", position, formatSlot: slot, label },
          x1: Math.max(geometry.timeline.x1, x),
          x2: Math.min(geometry.timeline.x2, nextX),
          y1,
          y2
        });
      }
      tick = endTick;
    }
  }
  function drawScale(ctx, model, geometry, position, xForTime, range, hitRegions) {
    const options = model.options();
    if (!options.scales[`showAt${position === "top" ? "Top" : "Bottom"}`]) return;
    const y1 = position === "top" ? 0 : geometry.height - geometry.scaleHeight;
    const y2 = y1 + geometry.scaleHeight;
    if (options.scales.backgroundColor) {
      ctx.fillStyle = options.scales.backgroundColor;
      ctx.fillRect(0, y1, geometry.width, geometry.scaleHeight);
    }
    if (options.scales.borderColor) {
      ctx.strokeStyle = options.scales.borderColor;
      ctx.beginPath();
      ctx.moveTo(0, position === "top" ? y2 - 0.5 : y1 + 0.5);
      ctx.lineTo(geometry.width, position === "top" ? y2 - 0.5 : y1 + 0.5);
      ctx.stroke();
    }
    const pixels = Math.max(1, geometry.timeline.x2 - geometry.timeline.x1);
    ctx.font = `${options.scales.textSize}px ${options.fontFamily}`;
    ctx.fillStyle = options.scales.textColor;
    ctx.strokeStyle = options.scales.borderColor || options.scales.textColor;
    const middle = y1 + geometry.scaleHeight / 2;
    const { interval: lower, slot: lowerSlot } = selectScaleInterval(ctx, options, range, pixels);
    const upper = upperScaleInterval(lower);
    const [upperY1, upperY2, lowerY1, lowerY2] = position === "top" ? [y1, middle, middle, y2] : [middle, y2, y1, middle];
    if (upper) drawScaleTier(ctx, model, geometry, position, xForTime, range, hitRegions, upper, scaleFormatSlot(upper, true), true, upperY1, upperY2);
    drawScaleTier(ctx, model, geometry, position, xForTime, range, hitRegions, lower, lowerSlot, false, lowerY1, lowerY2);
  }
  function drawScaleGuide(ctx, model, geometry, state, xForTime) {
    if (!state.guide || state.guide.x < geometry.timeline.x1 || state.guide.x > geometry.timeline.x2) return null;
    const options = model.options();
    let x = state.guide.x;
    let time = state.guide.time;
    const candidates = Object.values(model.normalized.events).map((event) => ({ x: xForTime(event.range.start), time: event.range.start }));
    const nearest = candidates.sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
    if (nearest && Math.abs(nearest.x - x) <= options.scaleGuide.snapDistance) {
      x = nearest.x;
      time = nearest.time;
    }
    ctx.save();
    ctx.strokeStyle = options.scaleGuide.lineColor;
    ctx.lineWidth = options.scaleGuide.width;
    ctx.beginPath();
    ctx.moveTo(x, geometry.timeline.y1);
    ctx.lineTo(x, geometry.timeline.y2);
    ctx.stroke();
    const slot = options.scaleGuide.textFormat === "auto" ? "dateTimeSeconds" : null;
    const format = slot ? defaultScaleFormat(slot, options.scales) : options.scaleGuide.textFormat;
    const label = formatTime(time.time, time.timeNanoseconds, format, options.scales);
    ctx.font = `${options.scales.textSize}px ${options.fontFamily}`;
    ctx.fillStyle = options.scaleGuide.textColor;
    ctx.textAlign = "center";
    if (options.scaleGuide.showAtTop) {
      ctx.textBaseline = "top";
      ctx.fillText(label, x, 1);
    }
    if (options.scaleGuide.showAtBottom) {
      ctx.textBaseline = "bottom";
      ctx.fillText(label, x, geometry.height - 1);
    }
    ctx.restore();
    return { x, time, label };
  }
  function drawPings(ctx, model, rows, pings, xForTime, now) {
    const paintedBounds = [];
    pings.forEach((ping) => {
      const elapsed = now - ping.start;
      const cycle = elapsed / ping.options.time;
      if (cycle >= ping.options.repeat) return;
      const amount = Math.max(0, cycle % 1);
      const sineOut = Math.sin(amount * Math.PI / 2);
      const alpha = Math.cos(amount * Math.PI / 2);
      const spread = 0.1 + (ping.options.spread - 0.1) * sineOut;
      const strokeWidth = 0.1 + (ping.options.strokeWidth - 0.1) * sineOut;
      const bounds = ping.ids.map((id) => {
        const event = model.normalized.events[id];
        if (!event) return null;
        const eventRows = event.endpoints.all.map((entityId) => rows.entityIndex[entityId]).filter(Boolean);
        if (!eventRows.length) return null;
        const centers = eventRows.map((row) => (row.y1 + row.y2) / 2);
        return {
          id,
          x1: xForTime(event.range.start),
          x2: xForTime(event.range.end),
          y1: Math.min(...centers),
          y2: Math.max(...centers)
        };
      }).filter(Boolean);
      const painted = ping.options.mode === "grouped" && bounds.length ? [{
        id: ping.ids.join("|"),
        x1: Math.min(...bounds.map((item) => item.x1)),
        x2: Math.max(...bounds.map((item) => item.x2)),
        y1: Math.min(...bounds.map((item) => item.y1)),
        y2: Math.max(...bounds.map((item) => item.y2))
      }] : bounds;
      painted.forEach((bound) => {
        const point = bound.x1 === bound.x2 && bound.y1 === bound.y2;
        const output = { ...bound, x: (bound.x1 + bound.x2) / 2, y: (bound.y1 + bound.y2) / 2, mode: ping.options.mode, alpha, spread, strokeWidth };
        paintedBounds.push(output);
        ctx.strokeStyle = multiplyColorAlpha(ping.options.color, alpha);
        ctx.lineWidth = strokeWidth;
        ctx.beginPath();
        if (point) ctx.arc(bound.x1, bound.y1, spread, 0, Math.PI * 2);
        else {
          const margin = spread / Math.SQRT2;
          const x1 = bound.x1 - margin;
          const x2 = bound.x2 + margin;
          const y1 = bound.y1 - margin;
          const y2 = bound.y2 + margin;
          const radius = bound.x1 === bound.x2 && bound.y1 !== bound.y2 ? margin : Math.min(4, (x2 - x1) / 2, (y2 - y1) / 2);
          ctx.moveTo(x1 + radius, y1);
          ctx.lineTo(x2 - radius, y1);
          ctx.arcTo(x2, y1, x2, y1 + radius, radius);
          ctx.lineTo(x2, y2 - radius);
          ctx.arcTo(x2, y2, x2 - radius, y2, radius);
          ctx.lineTo(x1 + radius, y2);
          ctx.arcTo(x1, y2, x1, y2 - radius, radius);
          ctx.lineTo(x1, y1 + radius);
          ctx.arcTo(x1, y1, x1 + radius, y1, radius);
          ctx.closePath();
        }
        ctx.stroke();
      });
    });
    return paintedBounds;
  }
  function markerMargins(model) {
    const markers = model._markers || [];
    return {
      top: markers.some((marker) => marker.style.showAtTop) ? 28 : 0,
      bottom: markers.some((marker) => marker.style.showAtBottom) ? 28 : 0
    };
  }
  function renderTimeline(ctx, size, model, state = {}) {
    const options = model.options();
    const width = Math.max(1, size.width);
    const height = Math.max(1, size.height);
    const scaleHeight = Math.round(options.scales.textSize * SCALE_ROWS);
    const margins = markerMargins(model);
    const top = (options.scales.showAtTop ? scaleHeight : 0) + margins.top;
    const bottom = (options.scales.showAtBottom ? scaleHeight : 0) + margins.bottom;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = options.backgroundColor;
    ctx.fillRect(0, 0, width, height);
    ctx.font = `12px ${options.fontFamily}`;
    const allLabels = Object.values(model.normalized.entities).map((entity) => entity.style.label);
    ctx.font = `${options.entities.standardRowHeight * 0.65}px ${options.fontFamily}`;
    const autoWidth = Math.min(width * 0.95, LABEL_X + LABEL_PAD + Math.max(0, ...allLabels.map((label) => ctx.measureText(truncate2(ctx, label, Infinity, options.entities.truncateLabelsAt)).width)));
    const labelWidth = state.labelAreaMode === "fixed" ? Math.max(40, Math.min(width - 40, state.labelAreaWidth)) : autoWidth;
    const chartAvailable = options.scales.wrapping === "off" && Object.keys(model.normalized.charts).length > 0;
    const contentHeight = Math.max(0, height - top - bottom);
    const chartHeight = chartAvailable ? contentHeight * Math.min(100, options.timeSeriesCharts.sizePercent) / 100 : 0;
    const chartAtTop = options.timeSeriesCharts.position === "top";
    const chart = chartAtTop ? { y1: top, y2: top + chartHeight } : { y1: height - bottom - chartHeight, y2: height - bottom };
    const events = chartAtTop ? { y1: chart.y2, y2: height - bottom } : { y1: top, y2: chart.y1 };
    const geometry = {
      width,
      height,
      scaleHeight,
      label: { x1: 0, x2: labelWidth },
      timeline: { x1: labelWidth, x2: width, y1: top, y2: height - bottom },
      chart,
      events
    };
    const publicRange = model.range();
    const range = { start: normalizeTime(publicRange.start, publicRange.startNanoseconds), end: normalizeTime(publicRange.end, publicRange.endNanoseconds) };
    const xForTime = (value) => {
      const raw = value.epochNanoseconds === void 0 ? normalizeTime(value.time, value.timeNanoseconds || 0) : value;
      const wrapped = options.scales.wrapping === "off" ? raw : wrapTime(raw.time, raw.timeNanoseconds, options.scales.wrapping);
      return geometry.timeline.x1 + Number(wrapped.epochNanoseconds - range.start.epochNanoseconds) / Number(range.end.epochNanoseconds - range.start.epochNanoseconds) * (geometry.timeline.x2 - geometry.timeline.x1);
    };
    const rows = deriveRows(model, { y1: events.y1, y2: events.y2, lensOffset: state.lensOffset || 0 });
    const hitRegions = [];
    const entityPositions = /* @__PURE__ */ Object.create(null);
    const eventPositions = /* @__PURE__ */ Object.create(null);
    const now = state.now ?? Date.now();
    const aggregation = aggregateEvents(model, rows, {
      xForTime,
      timelineBounds: geometry.timeline,
      range,
      foldState: state.foldState,
      aggregationState: state.aggregationState,
      now
    });
    drawRows(ctx, model, rows, geometry, aggregation, hitRegions, entityPositions, xForTime);
    drawHeatmap(ctx, aggregation, hitRegions, eventPositions);
    drawSummaries(ctx, aggregation, hitRegions, eventPositions);
    drawFolds(ctx, model, rows, aggregation, xForTime, hitRegions, eventPositions);
    drawIndividualEvents(ctx, model, rows, aggregation, xForTime, hitRegions, eventPositions);
    const charts = drawCharts(ctx, model, geometry, xForTime, hitRegions, state.chartHighlight || null);
    drawMarkers(ctx, model, geometry, xForTime);
    const pingPoints = drawPings(ctx, model, rows, state.pings || [], xForTime, now);
    drawScale(ctx, model, geometry, "top", xForTime, range, hitRegions);
    drawScale(ctx, model, geometry, "bottom", xForTime, range, hitRegions);
    const scaleGuide = drawScaleGuide(ctx, model, geometry, state, xForTime);
    hitRegions.push({ targetType: "labelAreaBorder", id: "_labelAreaBorder", x1: labelWidth - 4, x2: labelWidth + 4, y1: top, y2: height - bottom });
    if (rows.lens) {
      const lensY1 = rows.rows[rows.lens.start]?.y1 || events.y1;
      const lensY2 = rows.rows[rows.lens.end - 1]?.y2 || events.y2;
      ctx.strokeStyle = options.showLensHighlight ? "#ffffff" : "#9aa5b1";
      ctx.strokeRect(1, lensY1, width - 2, Math.max(1, lensY2 - lensY1));
      ctx.strokeRect(2, events.y1 + 2, 16, 16);
      ctx.beginPath();
      ctx.moveTo(6, events.y1 + 6);
      ctx.lineTo(14, events.y1 + 14);
      ctx.moveTo(14, events.y1 + 6);
      ctx.lineTo(6, events.y1 + 14);
      ctx.stroke();
      hitRegions.push({ targetType: "lensControl", action: "close", id: "_lensClose", x1: 2, x2: 18, y1: events.y1 + 2, y2: events.y1 + 18 });
      const track = { x1: 20, x2: 28, y1: events.y1 + 2, y2: events.y2 - 2 };
      ctx.strokeRect(track.x1, track.y1, track.x2 - track.x1, Math.max(1, track.y2 - track.y1));
      const rowCount = Math.max(1, rows.lens.entityCount);
      const visibleCount = Math.max(1, rows.lens.end - rows.lens.start);
      const thumbHeight = Math.max(10, (track.y2 - track.y1) * visibleCount / rowCount);
      const travel = Math.max(0, track.y2 - track.y1 - thumbHeight);
      const thumbY = track.y1 + travel * rows.lens.entityStart / Math.max(1, rowCount - visibleCount);
      ctx.fillStyle = "#9aa5b1";
      ctx.fillRect(track.x1 + 1, thumbY, track.x2 - track.x1 - 2, thumbHeight);
      hitRegions.push({ targetType: "lensScrollbar", id: "_lensScrollbar", subItem: { x: track.x1, y: thumbY, width: track.x2 - track.x1, height: thumbHeight }, ...track });
    }
    if (state.marquee) {
      ctx.fillStyle = "rgba(229,232,235,0.2)";
      ctx.fillRect(state.marquee.x1, events.y1, state.marquee.x2 - state.marquee.x1, events.y2 - events.y1);
    }
    return { geometry, rows, aggregation, charts, pingPoints, scaleGuide, hitRegions, entityPositions, eventPositions, xForTime, range };
  }

  // src/engine/timeline.js
  var nextCanvasId = 1;
  var raf = (callback) => typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : setTimeout(() => callback(Date.now()), 16);
  var caf = (token) => typeof cancelAnimationFrame === "function" ? cancelAnimationFrame(token) : clearTimeout(token);
  function resolveContainer(value, context = "Timeline container") {
    if (value === null) return null;
    const element = typeof value === "string" ? document.getElementById(value) : value;
    const isElement = typeof HTMLElement !== "undefined" && element instanceof HTMLElement;
    if (!isElement) fail(context, typeof value === "string" ? `Could not find an element in the DOM with the id '${value}'` : `${context} must be an HTMLElement or element id`);
    if (!element.isConnected) fail(context, "The container element is not mounted in the document");
    return element;
  }
  function parseDefinition(definition) {
    if (typeof definition === "string") return { container: resolveContainer(definition), options: {} };
    assertAllowedProperties(definition, ["container", "options"], "Timeline component definition");
    if (!Object.prototype.hasOwnProperty.call(definition, "container")) fail("Timeline component definition", "Timeline component definition is missing 'container'");
    return { container: resolveContainer(definition.container), options: definition.options || {} };
  }
  function toRangeArguments(start, end) {
    const first = fromEpochNanoseconds(start);
    const last = fromEpochNanoseconds(end);
    return [first.time, last.time, first.timeNanoseconds, last.timeNanoseconds];
  }
  var ZOOM_UNITS_NS2 = {
    nanosecond: 1n,
    microsecond: 1000n,
    millisecond: 1000000n,
    second: 1000000000n,
    minute: 60000000000n,
    hour: 3600000000000n,
    day: 86400000000000n,
    week: 604800000000000n,
    month: 2629800000000000n,
    year: 31557600000000000n
  };
  var SCALE_RESOLUTION = { millisecond: 0, microsecond: 1, nanosecond: 2 };
  var WRAPPING_SCALE_INFO = {
    day: { baseRanges: [{ start: 9466848e5, end: 9467712e5 }, { start: 0, end: 864e8 }, { start: 0, end: 864e11 }], intervalStep: { unit: "day", count: 1 }, wrappedZeroTime: 9466848e5 },
    week: { baseRanges: [{ start: 9468576e5, end: 9474624e5 }, { start: 0, end: 6048e8 }, { start: 0, end: 6048e11 }], intervalStep: { unit: "week", count: 1 }, wrappedZeroTime: 9468576e5 },
    month: { baseRanges: [{ start: 9466848e5, end: 9493632e5 }, { start: 0, end: 26784e8 }, { start: 0, end: 26784e11 }], intervalStep: { unit: "month", count: 1 }, wrappedZeroTime: 9466848e5 },
    year: { baseRanges: [{ start: 9466848e5, end: 9783072e5 }, { start: -157248e8, end: 158976e8 }, { start: -157248e11, end: 158976e11 }], intervalStep: { unit: "year", count: 1 }, wrappedZeroTime: 9624096e5 }
  };
  function publicScaleInfo(model) {
    const source = model.normalized.resolution;
    const resolution = SCALE_RESOLUTION[source.resolution];
    const originMilliseconds = source.origin / 1000000n - (source.origin < 0n && source.origin % 1000000n !== 0n ? 1n : 0n);
    const zeroTime = resolution === 0 ? 0 : Number(originMilliseconds);
    const scaleWrapping = model.options().scales.wrapping;
    const wrapping = WRAPPING_SCALE_INFO[scaleWrapping];
    return {
      resolution,
      zeroTime,
      scaleWrapping,
      wrappingInfo: wrapping ? { baseRanges: wrapping.baseRanges.map((range) => ({ ...range })), intervalStep: { ...wrapping.intervalStep } } : void 0,
      wrappedZeroTime: scaleWrapping === "off" || resolution === 0 ? zeroTime : wrapping.wrappedZeroTime
    };
  }
  function createController(container, options) {
    const model = new TimelineModel(options);
    const emitter = createEmitter({ allowDuplicates: true });
    const canvas = document.createElement("canvas");
    canvas.id = `graph-nexus-timeline-${nextCanvasId++}`;
    canvas.tabIndex = 8888;
    Object.assign(canvas.style, { width: "100%", height: "100%", display: "block", outline: "none", touchAction: "none" });
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Timeline requires a Canvas 2D rendering context.");
    let host = container;
    let priorOverflow = host.style.overflow;
    host.style.overflow = "hidden";
    host.appendChild(canvas);
    let destroyed = false;
    let drawToken = null;
    let monitorToken = null;
    let observer = null;
    let frame = null;
    let width = 100;
    let height = 100;
    let dpr = 1;
    let labelAreaMode = "auto";
    let labelAreaWidth = 125;
    let lensOffset = 0;
    let chartHighlight = null;
    let marquee = null;
    let guide = null;
    let interaction = null;
    let rangeEventTimer = null;
    let pings = [];
    const objectUrls = /* @__PURE__ */ new Set();
    const pendingExports = /* @__PURE__ */ new Set();
    const foldState = new FoldState();
    const aggregationState = new AggregationState();
    function measure() {
      const rect = host?.getBoundingClientRect();
      const nextWidth = rect && rect.width > 0 ? rect.width : 100;
      const nextHeight = rect && rect.height > 0 ? rect.height : 100;
      const nextDpr = window.devicePixelRatio || 1;
      const changed = nextWidth !== width || nextHeight !== height || nextDpr !== dpr;
      width = nextWidth;
      height = nextHeight;
      dpr = nextDpr;
      if (changed) requestDraw();
    }
    function drawNow(now = Date.now()) {
      if (destroyed) return frame;
      measure();
      const backingWidth = Math.max(1, Math.round(width * dpr));
      const backingHeight = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== backingWidth) canvas.width = backingWidth;
      if (canvas.height !== backingHeight) canvas.height = backingHeight;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      pings = pings.filter((ping) => now < ping.start + ping.options.time * ping.options.repeat);
      frame = renderTimeline(context, { width, height }, model, {
        aggregationState,
        foldState,
        labelAreaMode,
        labelAreaWidth,
        lensOffset,
        chartHighlight,
        marquee,
        guide,
        pings,
        now
      });
      interaction?.afterDraw();
      emitter.emit("draw");
      if (pings.length || frame.aggregation.active) requestDraw();
      return frame;
    }
    function requestDraw() {
      if (destroyed || drawToken !== null) return;
      drawToken = raf(() => {
        drawToken = null;
        drawNow(Date.now());
      });
    }
    function monitor() {
      if (destroyed) return;
      measure();
      monitorToken = raf(monitor);
    }
    function handleWindowResize() {
      measure();
      requestDraw();
    }
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => {
        measure();
        requestDraw();
      });
      observer.observe(host);
    } else monitorToken = raf(monitor);
    window.addEventListener("resize", handleWindowResize);
    requestDraw();
    function currentFrame() {
      return frame || drawNow();
    }
    function emitRange(why = "auto", debounced = false) {
      if (why === "direct") return;
      const fire = () => {
        rangeEventTimer = null;
        emitter.emit("range", { ...model.range(), why });
      };
      if (!debounced) {
        if (rangeEventTimer !== null) clearTimeout(rangeEventTimer);
        fire();
        return;
      }
      if (rangeEventTimer !== null) clearTimeout(rangeEventTimer);
      rangeEventTimer = setTimeout(fire, 40);
    }
    function setRangeNanoseconds(start, end, why = "auto", debounced = false) {
      if (start >= end) return model.range();
      model.range(...toRangeArguments(start, end));
      requestDraw();
      emitRange(why, debounced);
      return model.range();
    }
    function setFocus(ids, why = "auto") {
      const before = model.focus();
      const result = model.focus(ids);
      if (before.join("\0") !== result.join("\0")) {
        requestDraw();
        if (why !== "direct") emitter.emit("focus", { focus: result, why });
      }
      return result;
    }
    function setHighlight(ids, why = "auto") {
      const before = model.highlight();
      const values = Array.isArray(ids) ? ids : [ids];
      const known = values.filter((id) => model.normalized.entities[id] || currentFrame().rows.rowIndex[id]);
      const result = model.highlight(known);
      if (before.join("\0") !== result.join("\0")) {
        requestDraw();
        if (why !== "direct") emitter.emit("highlight", { highlight: result, why });
      }
      return result;
    }
    function setPin(ids, pinned = true, why = "auto") {
      const before = model.getPinnedEntityIds();
      model.pin(ids, pinned);
      const result = model.getPinnedEntityIds();
      if (before.join("\0") !== result.join("\0")) {
        lensOffset = 0;
        requestDraw();
        if (why !== "direct") emitter.emit("pin", { pin: result, why });
      }
      return result;
    }
    function setLens(id, why = "auto") {
      const before = model.lens();
      const result = model.lens(id);
      if (before !== result) {
        lensOffset = 0;
        requestDraw();
        if (why !== "direct") emitter.emit("lens", { lens: result, why });
      }
      return result;
    }
    function panByPixels(delta, why = "user", debounced = true) {
      const value = model.range();
      const start = toEpochNanoseconds(value.start, value.startNanoseconds);
      const end = toEpochNanoseconds(value.end, value.endNanoseconds);
      const pixels = Math.max(1, currentFrame().geometry.timeline.x2 - currentFrame().geometry.timeline.x1);
      const shift = BigInt(Math.round(Number(end - start) * -delta / pixels));
      return setRangeNanoseconds(start + shift, end + shift, why, debounced);
    }
    function zoomAt(x, direction, why = "user", debounced = true) {
      const value = model.range();
      const start = toEpochNanoseconds(value.start, value.startNanoseconds);
      const end = toEpochNanoseconds(value.end, value.endNanoseconds);
      const bounds = currentFrame().geometry.timeline;
      const amount = Math.max(0, Math.min(1, (x - bounds.x1) / Math.max(1, bounds.x2 - bounds.x1)));
      const anchor = start + BigInt(Math.round(Number(end - start) * amount));
      const numerator = direction === "in" ? 5n : 6n;
      const denominator = direction === "in" ? 6n : 5n;
      const nextStart = anchor - (anchor - start) * numerator / denominator;
      const nextEnd = anchor + (end - anchor) * numerator / denominator;
      return setRangeNanoseconds(nextStart, nextEnd, why, debounced);
    }
    const controller = {
      canvas,
      model,
      emitter,
      foldState,
      get frame() {
        return currentFrame();
      },
      requestDraw,
      drawNow,
      set(data) {
        const focus = model.focus();
        const highlight = model.highlight();
        const pin = model.getPinnedEntityIds();
        const lens = model.lens();
        model.set(data);
        chartHighlight = null;
        aggregationState.reset();
        requestDraw();
        if (focus.join("\0") !== model.focus().join("\0")) emitter.emit("focus", { focus: model.focus(), why: "auto" });
        if (highlight.join("\0") !== model.highlight().join("\0")) emitter.emit("highlight", { highlight: model.highlight(), why: "auto" });
        if (pin.join("\0") !== model.getPinnedEntityIds().join("\0")) emitter.emit("pin", { pin: model.getPinnedEntityIds(), why: "auto" });
        if (lens !== model.lens()) emitter.emit("lens", { lens: model.lens(), why: "auto" });
      },
      fit() {
        model.fit();
        requestDraw();
        emitRange("auto");
      },
      range(...args) {
        const result = model.range(...args);
        if (args.length) {
          requestDraw();
          emitRange("direct");
        }
        return result;
      },
      pan(direction, amount = 0.3) {
        assertOneOf(direction, ["left", "right"], "pan direction");
        assertFiniteNumber(amount, "pan amount", { min: 0 });
        const value = model.range();
        const start = toEpochNanoseconds(value.start, value.startNanoseconds);
        const end = toEpochNanoseconds(value.end, value.endNanoseconds);
        const widthNs = end - start;
        let shift = BigInt(Math.round(Number(widthNs) * amount)) * (direction === "left" ? -1n : 1n);
        let nextStart = start + shift;
        let nextEnd = end + shift;
        if (model.options().scales.panLimit === "auto" && model.normalized.bounds) {
          const minimum = model.normalized.bounds.start.epochNanoseconds;
          const maximum = model.normalized.bounds.end.epochNanoseconds;
          if (nextStart < minimum) {
            nextEnd += minimum - nextStart;
            nextStart = minimum;
          }
          if (nextEnd > maximum) {
            nextStart -= nextEnd - maximum;
            nextEnd = maximum;
          }
          if (nextStart >= nextEnd) return;
        }
        setRangeNanoseconds(nextStart, nextEnd, "auto", false);
      },
      zoom(direction) {
        assertOneOf(direction, ["in", "out"], "zoom direction");
        const value = model.range();
        const start = toEpochNanoseconds(value.start, value.startNanoseconds);
        const end = toEpochNanoseconds(value.end, value.endNanoseconds);
        const center = (start + end) / 2n;
        let widthNs = end - start;
        widthNs = direction === "in" ? widthNs * 5n / 6n : widthNs * 6n / 5n;
        const zoomLimit = model.options().scales.zoomOutLimit;
        if (zoomLimit !== "auto") {
          const maximum = ZOOM_UNITS_NS2[zoomLimit.unit] * BigInt(Math.round((zoomLimit.value ?? 1) * 1e6)) / 1000000n;
          if (widthNs > maximum) widthNs = maximum;
        } else if (model.normalized.bounds && direction === "out") {
          const dataWidth = model.normalized.bounds.end.epochNanoseconds - model.normalized.bounds.start.epochNanoseconds;
          widthNs = widthNs > dataWidth * 20n / 9n ? dataWidth * 20n / 9n : widthNs;
        }
        if (widthNs < 2n) widthNs = 2n;
        setRangeNanoseconds(center - widthNs / 2n, center + widthNs / 2n, "auto", false);
      },
      focus(ids) {
        return ids === void 0 ? model.focus() : setFocus(ids, "direct");
      },
      highlight(ids) {
        return ids === void 0 ? model.highlight() : setHighlight(ids, "direct");
      },
      pin(ids, pinned = true) {
        setPin(ids, pinned, "direct");
      },
      getPinnedEntityIds() {
        return model.getPinnedEntityIds();
      },
      lens(id) {
        return id === void 0 ? model.lens() : setLens(id, "direct");
      },
      labelAreaWidth(mode, value) {
        if (mode === void 0) return { mode: labelAreaMode, width: currentFrame().geometry.label.x2 };
        assertOneOf(mode, ["auto", "fixed"], "label area width mode");
        if (mode === "fixed") {
          if (value === void 0) value = currentFrame().geometry.label.x2;
          assertFiniteNumber(value, "label area width", { positive: true });
          labelAreaWidth = Math.max(40, Math.min(width - 40, value));
        }
        labelAreaMode = mode;
        requestDraw();
        return { mode: labelAreaMode, width: labelAreaMode === "fixed" ? labelAreaWidth : currentFrame().geometry.label.x2 };
      },
      markers(value) {
        const result = model.markers(value);
        if (value !== void 0) requestDraw();
        return result;
      },
      reveal(ids) {
        const result = model.reveal(ids);
        if (ids !== void 0) {
          foldState.clearForReveal(result);
          requestDraw();
        }
        return result;
      },
      ping(ids, pingOptions = {}) {
        const list = Array.isArray(ids) ? ids : [ids];
        if (list.some((id) => typeof id !== "string") || new Set(list).size !== list.length) fail("ping ids", "ping ids must be unique strings");
        assertAllowedProperties(pingOptions, ["color", "mode", "repeat", "spread", "strokeWidth", "time"], "ping options");
        const next = { color: "#909090", mode: "individual", repeat: 1, spread: 42, strokeWidth: 12, time: 800, ...pingOptions };
        parseColor(next.color);
        assertOneOf(next.mode, ["individual", "grouped"], "ping mode");
        ["repeat", "spread", "strokeWidth", "time"].forEach((key) => assertFiniteNumber(next[key], `ping ${key}`, { positive: true }));
        const known = list.filter((id) => model.normalized.events[id]);
        if (known.length) {
          pings.push({ ids: known, options: next, start: Date.now() });
          requestDraw();
        }
      },
      setOrdering(value) {
        model.setOrdering(value);
        requestDraw();
      },
      getScaleInfo() {
        return publicScaleInfo(model);
      },
      getEntity(id) {
        return model.getEntity(id);
      },
      getEvent(id) {
        return model.getEvent(id);
      },
      getEntityPosition(id) {
        assertString(id, "entity id");
        return currentFrame().entityPositions[id] ? { ...currentFrame().entityPositions[id] } : null;
      },
      getEventPosition(id) {
        assertString(id, "event id");
        const result = currentFrame().eventPositions[id];
        return result ? { ...result, ...result.wrappedSegments ? { wrappedSegments: result.wrappedSegments.map((item) => ({ ...item })) } : {} } : null;
      },
      getRowEntityIds(id) {
        assertString(id, "row id");
        return getRowEntityIds(currentFrame().rows, id);
      },
      getInRangeItems(optionsValue) {
        if (optionsValue !== void 0) {
          assertAllowedProperties(optionsValue, ["focus"], "getInRangeItems options");
          if (Object.prototype.hasOwnProperty.call(optionsValue, "focus")) assertBoolean(optionsValue.focus, "getInRangeItems focus");
        }
        return model.getInRangeItems(optionsValue);
      },
      inRange(item, nanoseconds) {
        if (nanoseconds !== void 0) assertFiniteNumber(nanoseconds, "nanoseconds");
        return model.inRange(item, nanoseconds);
      },
      options(value) {
        const result = model.options(value);
        if (value !== void 0) requestDraw();
        return result;
      },
      on(name, handler) {
        validateEventName(name);
        if (typeof handler !== "function") fail("Timeline event handler", "Timeline event handler must be a function");
        emitter.on(name, handler);
      },
      off(name, handler) {
        validateEventName(name);
        if (typeof handler !== "function") fail("Timeline event handler", "Timeline event handler must be a function");
        emitter.off(name, handler);
      },
      export(optionsValue) {
        assertAllowedProperties(optionsValue, ["type"], "export options");
        if (!Object.prototype.hasOwnProperty.call(optionsValue, "type")) fail("export options", "export options is missing 'type'");
        assertOneOf(optionsValue.type, ["png"], "export type");
        drawNow();
        return new Promise((resolve, reject) => {
          const pending = { reject };
          pendingExports.add(pending);
          try {
            canvas.toBlob((blob) => {
              if (!pendingExports.delete(pending)) return;
              if (!blob) {
                reject(new Error("Failed to export timeline to blob."));
                return;
              }
              try {
                const url = URL.createObjectURL(blob);
                if (destroyed) {
                  URL.revokeObjectURL(url);
                  reject(new Error("Timeline has been destroyed."));
                  return;
                }
                objectUrls.add(url);
                resolve({ url });
              } catch (error) {
                reject(error);
              }
            }, "image/png");
          } catch (error) {
            pendingExports.delete(pending);
            reject(error);
          }
        });
      },
      setContainer(value) {
        const target = value === null ? null : resolveContainer(value);
        if (host) {
          if (host.style.overflow === "hidden") host.style.overflow = priorOverflow;
        }
        canvas.remove();
        host = target;
        if (host) {
          priorOverflow = host.style.overflow;
          host.style.overflow = "hidden";
          host.appendChild(canvas);
          if (observer) {
            observer.disconnect();
            observer.observe(host);
          }
          measure();
          requestDraw();
        } else if (observer) observer.disconnect();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        if (drawToken !== null) caf(drawToken);
        if (monitorToken !== null) caf(monitorToken);
        if (rangeEventTimer !== null) clearTimeout(rangeEventTimer);
        window.removeEventListener("resize", handleWindowResize);
        interaction?.destroy();
        observer?.disconnect();
        pendingExports.forEach((pending) => pending.reject(new Error("Timeline has been destroyed.")));
        pendingExports.clear();
        if (host && host.style.overflow === "hidden") host.style.overflow = priorOverflow;
        canvas.remove();
        emitter.clear();
        objectUrls.forEach((url) => URL.revokeObjectURL(url));
        objectUrls.clear();
      },
      hitTest(x, y) {
        const hit = [...currentFrame().hitRegions].reverse().find((item) => x >= item.x1 && x <= item.x2 && y >= item.y1 && y <= item.y2);
        if (!hit) return { targetType: null, id: null };
        if (!hit.nearestPoints) return hit;
        const nearestByChart = /* @__PURE__ */ new Map();
        hit.nearestPoints.forEach((point) => {
          const previous = nearestByChart.get(point.chartId);
          if (!previous || Math.abs(point.x - x) < Math.abs(previous.x - x)) nearestByChart.set(point.chartId, point);
        });
        const nearest = [...nearestByChart.values()].sort((left, right) => Math.hypot(left.x - x, left.y - y) - Math.hypot(right.x - x, right.y - y))[0];
        const { nearestPoints, ...publicHit } = hit;
        return nearest ? { ...publicHit, subItem: nearest.subItem } : publicHit;
      }
    };
    interaction = createTimelineInteraction({
      canvas,
      emitter,
      model,
      getFrame: currentFrame,
      actions: {
        hitTest: controller.hitTest,
        getRowEntityIds: controller.getRowEntityIds,
        focus: setFocus,
        highlight: setHighlight,
        pin: setPin,
        lens: setLens,
        range: setRangeNanoseconds,
        panPixels: panByPixels,
        zoomAt,
        labelAreaMode: () => labelAreaMode,
        labelAreaWidth: () => ({ mode: labelAreaMode, width: labelAreaWidth }),
        lensOffset: () => lensOffset,
        setLabelAreaWidth(value) {
          labelAreaWidth = Math.max(40, Math.min(width - 40, value));
          labelAreaMode = "fixed";
          requestDraw();
        },
        scrollLens(direction, why = "user") {
          const snapshot = currentFrame().rows;
          const delta = lensScrollOffset(snapshot, direction);
          const target = lensScrollTarget(snapshot, direction);
          if (delta && target) setLens(target, why);
        },
        toggleFold(id) {
          const fold = currentFrame().aggregation.folds.find((item) => item.id === id);
          if (fold) {
            const opened = foldState.toggle(fold.time);
            if (opened) {
              const value = model.range();
              const start = toEpochNanoseconds(value.start, value.startNanoseconds);
              const end = toEpochNanoseconds(value.end, value.endNanoseconds);
              const widthNs = end - start;
              setRangeNanoseconds(fold.time - widthNs / 2n, fold.time + widthNs / 2n, "user", false);
            }
            requestDraw();
          }
        },
        setGuide(value) {
          const same = guide === value || guide && value && guide.x === value.x && guide.y === value.y && guide.time.epochNanoseconds === value.time.epochNanoseconds;
          guide = value;
          if (!same) requestDraw();
        },
        setChartHighlight(value) {
          if (chartHighlight === value) return;
          chartHighlight = value;
          requestDraw();
        },
        setMarquee(value) {
          marquee = value;
          requestDraw();
        },
        restoreDrag(state) {
          if (state.startRange) {
            model.range(state.startRange.start, state.startRange.end, state.startRange.startNanoseconds, state.startRange.endNanoseconds);
            emitRange("user");
          }
          labelAreaMode = state.startLabel.mode;
          labelAreaWidth = state.startLabel.width;
          lensOffset = state.startLensOffset;
          requestDraw();
        }
      }
    });
    return controller;
  }
  function assertArity(name, args, allowed) {
    if (!allowed.includes(args.length)) fail(name, `${name} expects ${allowed.join(" or ")} argument${allowed.length === 1 && allowed[0] === 1 ? "" : "s"}; received ${args.length}`);
  }
  function validateIds(value, context) {
    const values = Array.isArray(value) ? value : [value];
    assertUniqueStringArray(values, context);
  }
  function validateFacadeCall(name, args, shadow) {
    const arities = {
      set: [1],
      fit: [0],
      range: [0, 2, 3, 4],
      pan: [1, 2],
      zoom: [1],
      focus: [0, 1],
      highlight: [0, 1],
      pin: [1, 2],
      getPinnedEntityIds: [0],
      lens: [0, 1],
      labelAreaWidth: [0, 1, 2],
      markers: [0, 1],
      reveal: [0, 1],
      ping: [1, 2],
      setOrdering: [1],
      getEntity: [1],
      getEvent: [1],
      getEntityPosition: [1],
      getEventPosition: [1],
      getRowEntityIds: [1],
      getInRangeItems: [0, 1],
      inRange: [1, 2],
      options: [0, 1],
      on: [2],
      off: [2],
      export: [1],
      setContainer: [1],
      destroy: [0]
    };
    assertArity(name, args, arities[name]);
    if (name === "set") shadow.set(args[0]);
    else if (name === "range" && args.length) {
      assertValidTime(args[0], "range start");
      assertValidTime(args[1], "range end");
      if (args.length > 2) assertFiniteNumber(args[2], "range startNanoseconds");
      if (args.length > 3) assertFiniteNumber(args[3], "range endNanoseconds");
      if (toEpochNanoseconds(args[0], args[2] || 0) >= toEpochNanoseconds(args[1], args[3] || 0)) fail("range", "range start must be before range end");
    } else if (name === "pan") {
      assertOneOf(args[0], ["left", "right"], "pan direction");
      if (args.length > 1) assertFiniteNumber(args[1], "pan amount", { min: 0 });
    } else if (name === "zoom") assertOneOf(args[0], ["in", "out"], "zoom direction");
    else if (name === "focus" || name === "highlight" || name === "reveal") {
      if (args.length) validateIds(args[0], `${name} ids`);
    } else if (name === "pin") {
      validateIds(args[0], "entity ids");
      if (args.length > 1) assertBoolean(args[1], "pinned");
    } else if (name === "lens" && args.length && args[0] !== null) assertString(args[0], "lens entity id");
    else if (name === "labelAreaWidth" && args.length) {
      assertOneOf(args[0], ["auto", "fixed"], "label area width mode");
      if (args[0] === "auto" && args.length !== 1) fail(name, "labelAreaWidth auto overload accepts no width");
      if (args.length > 1) assertFiniteNumber(args[1], "label area width", { positive: true });
    } else if (name === "markers" && args.length) shadow.markers(args[0]);
    else if (name === "ping") {
      validateIds(args[0], "ping ids");
      const value = args[1] || {};
      assertAllowedProperties(value, ["color", "mode", "repeat", "spread", "strokeWidth", "time"], "ping options");
      if (Object.prototype.hasOwnProperty.call(value, "color")) parseColor(value.color);
      if (Object.prototype.hasOwnProperty.call(value, "mode")) assertOneOf(value.mode, ["individual", "grouped"], "ping mode");
      ["repeat", "spread", "strokeWidth", "time"].forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(value, key)) assertFiniteNumber(value[key], `ping ${key}`, { positive: true });
      });
    } else if (name === "setOrdering") assertOneOf(args[0], ["firstevent", "lastevent", "keyorder", "alphabetical", "shorteneventlines"], "ordering");
    else if (["getEntity", "getEvent", "getEntityPosition", "getEventPosition", "getRowEntityIds"].includes(name)) assertString(args[0], `${name} id`);
    else if (name === "getInRangeItems" && args.length) {
      assertAllowedProperties(args[0], ["focus"], "getInRangeItems options");
      if (Object.prototype.hasOwnProperty.call(args[0], "focus")) assertBoolean(args[0].focus, "getInRangeItems focus");
    } else if (name === "inRange") {
      if (typeof args[0] !== "string") {
        if (args[0] && typeof args[0] === "object" && !(args[0] instanceof Date)) validateTimeRange(args[0], "range item");
        else assertValidTime(args[0], "range item");
      }
      if (args.length > 1) assertFiniteNumber(args[1], "nanoseconds");
    } else if (name === "options" && args.length) validateOptions(args[0]);
    else if (name === "on" || name === "off") {
      validateEventName(args[0]);
      if (typeof args[1] !== "function") fail("Timeline event handler", "Timeline event handler must be a function");
    } else if (name === "export") {
      assertAllowedProperties(args[0], ["type"], "export options");
      if (!Object.prototype.hasOwnProperty.call(args[0], "type")) fail("export options", "export options is missing 'type'");
      assertOneOf(args[0].type, ["png"], "export type");
    } else if (name === "setContainer" && args[0] !== null) resolveContainer(args[0]);
  }
  var timelineFacades = /* @__PURE__ */ new WeakSet();
  function isTimeline(value) {
    return !!(value && typeof value === "object" && timelineFacades.has(value));
  }
  function publicFacade(controller) {
    if (!controller || typeof controller !== "object") fail("Timeline controller", "Timeline controller must be an object");
    const shadow = new TimelineModel();
    let destroyed = false;
    const destroyedError = () => new Error("Timeline has been destroyed.");
    const assertAlive = () => {
      if (destroyed) throw destroyedError();
    };
    const method = (name) => (...args) => {
      if (name === "destroy") {
        validateFacadeCall(name, args, shadow);
        if (destroyed) return void 0;
        if (typeof controller.destroy !== "function") throw new TypeError("Timeline controller does not implement 'destroy'");
        const result2 = controller.destroy();
        destroyed = true;
        return result2;
      }
      if (name === "export") {
        return Promise.resolve().then(() => {
          assertAlive();
          if (typeof controller.export !== "function") throw new TypeError("Timeline controller does not implement 'export'");
          validateFacadeCall(name, args, shadow);
          return controller.export(...args);
        });
      }
      assertAlive();
      if (typeof controller[name] !== "function") throw new TypeError(`Timeline controller does not implement '${name}'`);
      validateFacadeCall(name, args, shadow);
      const result = controller[name](...args);
      return ["fit", "pan", "zoom"].includes(name) ? void 0 : result;
    };
    const privateSurface = Object.freeze({
      getScaleInfo() {
        assertAlive();
        if (typeof controller.getScaleInfo !== "function") throw new TypeError("Timeline controller does not implement 'getScaleInfo'");
        return controller.getScaleInfo();
      },
      options: method("options")
    });
    const facade = {
      set: method("set"),
      fit: method("fit"),
      range: method("range"),
      pan: method("pan"),
      zoom: method("zoom"),
      focus: method("focus"),
      highlight: method("highlight"),
      pin: method("pin"),
      getPinnedEntityIds: method("getPinnedEntityIds"),
      lens: method("lens"),
      labelAreaWidth: method("labelAreaWidth"),
      markers: method("markers"),
      reveal: method("reveal"),
      ping: method("ping"),
      setOrdering: method("setOrdering"),
      getEntity: method("getEntity"),
      getEvent: method("getEvent"),
      getEntityPosition: method("getEntityPosition"),
      getEventPosition: method("getEventPosition"),
      getRowEntityIds: method("getRowEntityIds"),
      getInRangeItems: method("getInRangeItems"),
      inRange: method("inRange"),
      options: method("options"),
      on: method("on"),
      off: method("off"),
      export: method("export"),
      setContainer: method("setContainer"),
      destroy: method("destroy"),
      private: privateSurface
    };
    timelineFacades.add(facade);
    return facade;
  }
  function createTimelineWithController(controller) {
    return publicFacade(controller);
  }
  function createTimeline(definition) {
    const { container, options } = parseDefinition(definition);
    return createTimelineWithController(createController(container, options));
  }

  // src/engine/webgl.js
  var VS = `
attribute vec4 a_corner; attribute vec4 a_a; attribute vec4 a_b; attribute vec4 a_c; attribute vec4 a_d;
uniform vec2 u_size;
varying vec2 v_local; varying vec2 v_half; varying vec4 v_fill; varying vec4 v_border; varying vec3 v_extra;
varying float v_line;
void main() {
  vec2 pos;
  if (a_d.w > 0.5) {
    vec2 d = a_a.zw - a_a.xy;
    float len = length(d);
    vec2 n = len > 0.0 ? vec2(-d.y, d.x) / len * (a_d.x / 2.0) : vec2(0.0);
    pos = mix(a_a.xy, a_a.zw, a_corner.z) + n * a_corner.w;
    v_fill = mix(a_b, a_c, a_corner.z);
    v_line = 1.0;
    v_local = vec2(0.0); v_half = vec2(0.0); v_border = vec4(0.0); v_extra = vec3(0.0);
  } else {
    vec2 grown = a_a.zw + 1.0;
    pos = a_a.xy + a_corner.xy * grown;
    v_local = a_corner.xy * grown; v_half = a_a.zw; v_fill = a_b; v_border = a_c; v_extra = a_d.xyz;
    v_line = 0.0;
  }
  gl_Position = vec4(pos / u_size * 2.0 - 1.0, 0.0, 1.0) * vec4(1.0, -1.0, 1.0, 1.0);
}`;
  var FS = `
precision mediump float;
uniform float u_shade; // 1: light round bodies like spheres (3D view)
varying vec2 v_local; varying vec2 v_half; varying vec4 v_fill; varying vec4 v_border; varying vec3 v_extra;
varying float v_line;
void main() {
  if (v_line > 0.5) { gl_FragColor = v_fill; return; }
  float outer = v_extra.y > 0.5
    ? max(abs(v_local.x) - v_half.x, abs(v_local.y) - v_half.y)
    : length(v_local) - v_half.x;
  float coverage = clamp(0.5 - outer, 0.0, 1.0);
  if (coverage <= 0.0) discard;
  bool border = v_extra.x > 0.0 && outer > -v_extra.x;
  vec4 col = border ? v_border : v_fill;
  if (u_shade > 0.5 && v_extra.y < 0.5 && !border) {
    // Same look as the canvas path: top-left highlight, darker rim.
    vec2 q = v_local / max(v_half.x - v_extra.x, 1.0);
    float glow = 1.0 - smoothstep(0.0, 0.95, length(q - vec2(-0.35, -0.4)));
    float rim = smoothstep(0.6, 1.0, length(q));
    col.rgb = mix(col.rgb, vec3(1.0), glow * 0.5) * (1.0 - rim * 0.38);
  }
  gl_FragColor = vec4(col.rgb, col.a * coverage * v_extra.z);
}`;
  function compile(gl, vs, fs) {
    const prog = gl.createProgram();
    [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(([type, src]) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    });
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    return prog;
  }
  var colourCache = /* @__PURE__ */ new Map();
  var probe = null;
  function parseColour(css) {
    if (css == null) return [0, 0, 0, 0];
    if (Array.isArray(css)) return css;
    if (colourCache.has(css)) return colourCache.get(css);
    if (!probe) probe = document.createElement("canvas").getContext("2d");
    probe.fillStyle = "#000000";
    probe.fillStyle = css;
    const v = probe.fillStyle;
    let out;
    if (v[0] === "#") out = [parseInt(v.slice(1, 3), 16) / 255, parseInt(v.slice(3, 5), 16) / 255, parseInt(v.slice(5, 7), 16) / 255, 1];
    else {
      const m = v.match(/[\d.]+/g).map(Number);
      out = [m[0] / 255, m[1] / 255, m[2] / 255, m[3] ?? 1];
    }
    colourCache.set(css, out);
    return out;
  }
  var stream = () => ({ a: new Float32Array(4096), n: 0 });
  function reserve(s, k) {
    if (s.n + k > s.a.length) {
      const next = new Float32Array(Math.max(s.a.length * 2, s.n + k));
      next.set(s.a.subarray(0, s.n));
      s.a = next;
    }
    return s.a;
  }
  var used = (s) => s.a.subarray(0, s.n);
  var NO_FILL = [0, 0, 0, 0];
  var CORNERS = new Float32Array([
    -1,
    -1,
    0,
    1,
    1,
    -1,
    0,
    -1,
    1,
    1,
    1,
    -1,
    -1,
    -1,
    0,
    1,
    1,
    1,
    1,
    -1,
    -1,
    1,
    1,
    1
  ]);
  var STRIDE = 16;
  function createGLLayer(container, overlay) {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl", { premultipliedAlpha: false, antialias: true, preserveDrawingBuffer: true });
    if (!gl) return null;
    const inst = gl.getExtension("ANGLE_instanced_arrays");
    if (!inst) return null;
    let prog;
    try {
      prog = compile(gl, VS, FS);
    } catch {
      return null;
    }
    if (getComputedStyle(container).position === "static") container.style.position = "relative";
    Object.assign(canvas.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", zIndex: "0", pointerEvents: "none" });
    container.insertBefore(canvas, overlay);
    Object.assign(overlay.style, { position: "relative", zIndex: "1" });
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, CORNERS, gl.STATIC_DRAW);
    const buffer = gl.createBuffer();
    const rings = stream();
    const discs = stream();
    const lines = stream();
    let size = { w: 1, h: 1 };
    let ordered = false;
    let shade = 0;
    const uSize = gl.getUniformLocation(prog, "u_size");
    const uShade = gl.getUniformLocation(prog, "u_shade");
    const aCorner = gl.getAttribLocation(prog, "a_corner");
    const aInst = ["a_a", "a_b", "a_c", "a_d"].map((name) => gl.getAttribLocation(prog, name));
    function put(out, a0, a1, a2, a3, b, c, d0, d1, d2, d3, alpha = 1) {
      const a = reserve(out, STRIDE);
      let i = out.n;
      a[i++] = a0;
      a[i++] = a1;
      a[i++] = a2;
      a[i++] = a3;
      a[i++] = b[0];
      a[i++] = b[1];
      a[i++] = b[2];
      a[i++] = b[3] * alpha;
      a[i++] = c[0];
      a[i++] = c[1];
      a[i++] = c[2];
      a[i++] = c[3] * alpha;
      a[i++] = d0;
      a[i++] = d1;
      a[i++] = d2;
      a[i++] = d3;
      out.n = i;
    }
    function draw(s) {
      if (!s.n) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, used(s), gl.STREAM_DRAW);
      aInst.forEach((loc, k) => {
        if (loc >= 0) gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, STRIDE * 4, k * 16);
      });
      inst.drawArraysInstancedANGLE(gl.TRIANGLES, 0, 6, s.n / STRIDE);
    }
    return {
      canvas,
      gl,
      /** `inOrder`: draw primitives in submission order (3D depth sort) rather than in passes. */
      begin(viewSize, background, inOrder = false, sphereShading = false) {
        size = viewSize;
        ordered = inOrder;
        shade = sphereShading ? 1 : 0;
        const dpr = window.devicePixelRatio || 1;
        const w = Math.round(viewSize.w * dpr);
        const h = Math.round(viewSize.h * dpr);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        gl.viewport(0, 0, w, h);
        const bg = parseColour(background || "#ffffff");
        gl.clearColor(bg[0], bg[1], bg[2], bg[3]);
        gl.clear(gl.COLOR_BUFFER_BIT);
        rings.n = 0;
        discs.n = 0;
        lines.n = 0;
      },
      /** A node body: centre, half extents (px), box?, fill, border colour, border width (px), alpha. */
      disc(x, y, hw, hh, box, fill, border, bw, alpha = 1) {
        put(discs, x, y, hw + bw, hh + bw, parseColour(fill), parseColour(border || fill), bw, box ? 1 : 0, alpha, 0);
      },
      /** A halo ring centred at (x, y): radius to the ring's centre line, width w (px). */
      ring(x, y, radius, w, colour, alpha = 1) {
        const half = radius + w / 2;
        put(ordered ? discs : rings, x, y, half, half, NO_FILL, parseColour(colour), w, 0, alpha, 0);
      },
      /** A straight segment of width `w` px, colour c1 at the start fading to c2 at the end. */
      line(x1, y1, x2, y2, w, c1, c2, alpha = 1) {
        put(ordered ? discs : lines, x1, y1, x2, y2, parseColour(c1), parseColour(c2 || c1), w, 0, 0, 1, alpha);
      },
      flush() {
        gl.useProgram(prog);
        gl.uniform1f(uShade, shade);
        gl.uniform2f(uSize, size.w, size.h);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindBuffer(gl.ARRAY_BUFFER, corners);
        gl.enableVertexAttribArray(aCorner);
        gl.vertexAttribPointer(aCorner, 4, gl.FLOAT, false, 0, 0);
        inst.vertexAttribDivisorANGLE(aCorner, 0);
        aInst.forEach((loc) => {
          if (loc >= 0) {
            gl.enableVertexAttribArray(loc);
            inst.vertexAttribDivisorANGLE(loc, 1);
          }
        });
        draw(rings);
        draw(lines);
        draw(discs);
      },
      /** Counts from the last frame, for tests (ordered mode counts links among discs). */
      stats: () => ({ rings: rings.n / STRIDE, discs: discs.n / STRIDE, segments: lines.n / STRIDE }),
      destroyed: false,
      destroy() {
        this.destroyed = true;
        canvas.remove();
        const lose = gl.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext();
      }
    };
  }

  // src/engine/camera3d.js
  var MAX_PITCH = Math.PI / 2 - 0.01;
  var ORBIT_SPEED = 5e-3;
  var KEYS = ["yaw", "pitch", "focal", "targetX", "targetY", "targetZ"];
  function createCamera3D(opts = {}) {
    const cam = { yaw: 0, pitch: 0, focal: 1500, targetX: 0, targetY: 0, targetZ: 0 };
    let cy = 1;
    let sy = 0;
    let cp = 1;
    let sp = 0;
    function rotate(x, y, z) {
      const x1 = x * cy + z * sy;
      const z1 = -x * sy + z * cy;
      return { x: x1, y: y * cp - z1 * sp, z: y * sp + z1 * cp };
    }
    function unrotate(x, y, z) {
      const y1 = y * cp + z * sp;
      const z1 = -y * sp + z * cp;
      return { x: x * cy - z1 * sy, y: y1, z: x * sy + z1 * cy };
    }
    const api = {
      /** A copy of { yaw, pitch, focal, targetX, targetY, targetZ }. */
      get state() {
        return { ...cam };
      },
      set(next = {}) {
        KEYS.forEach((k) => {
          if (Number.isFinite(next[k])) cam[k] = next[k];
        });
        cam.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, cam.pitch));
        cam.focal = Math.max(1, cam.focal);
        cy = Math.cos(cam.yaw);
        sy = Math.sin(cam.yaw);
        cp = Math.cos(cam.pitch);
        sp = Math.sin(cam.pitch);
      },
      /** Camera-space point: depth > 0 is behind the pivot plane, < 0 in front of it. */
      toCamera(x, y, z) {
        return rotate(x - cam.targetX, y - cam.targetY, (z || 0) - cam.targetZ);
      },
      project(x, y, z, view, size) {
        const c = api.toCamera(x, y, z);
        const d = cam.focal + c.z;
        if (d <= 1) return null;
        const s = cam.focal / d;
        return {
          x: (c.x * s + view.panX) * view.zoom + size.w / 2,
          y: (c.y * s + view.panY) * view.zoom + size.h / 2,
          depth: c.z,
          s
        };
      },
      unproject(sx, sy2, depth, view, size) {
        const s = cam.focal / (cam.focal + depth);
        const w = unrotate(
          ((sx - size.w / 2) / view.zoom - view.panX) / s,
          ((sy2 - size.h / 2) / view.zoom - view.panY) / s,
          depth
        );
        return { x: w.x + cam.targetX, y: w.y + cam.targetY, z: w.z + cam.targetZ };
      },
      orbit(dx, dy) {
        api.set({ yaw: cam.yaw + dx * ORBIT_SPEED, pitch: cam.pitch + dy * ORBIT_SPEED });
      }
    };
    api.set(opts);
    return api;
  }
  function convexHull(points) {
    const p = [...points].sort((m, n) => m.x - n.x || m.y - n.y);
    if (p.length < 3) return p;
    const turn = (o, q, r) => (q.x - o.x) * (r.y - o.y) - (q.y - o.y) * (r.x - o.x);
    const half = (list) => {
      const out = [];
      list.forEach((pt) => {
        while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], pt) <= 0) out.pop();
        out.push(pt);
      });
      out.pop();
      return out;
    };
    return [...half(p), ...half([...p].reverse())];
  }
  var RING_COS = Array.from({ length: 16 }, (_, k) => Math.cos(k / 16 * Math.PI * 2));
  var RING_SIN = Array.from({ length: 16 }, (_, k) => Math.sin(k / 16 * Math.PI * 2));
  function coneOutline(project, tip, dir, length, radius) {
    const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    const u0 = cross(dir, Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    const ul = Math.hypot(u0[0], u0[1], u0[2]);
    const u = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
    const v = cross(dir, u);
    const bx = tip[0] - dir[0] * length;
    const by = tip[1] - dir[1] * length;
    const bz = tip[2] - dir[2] * length;
    const tipScreen = project(tip[0], tip[1], tip[2]);
    const base2 = project(bx, by, bz);
    if (!tipScreen || !base2) return null;
    const pts = [tipScreen];
    for (let k = 0; k < 16; k++) {
      const c = RING_COS[k];
      const s = RING_SIN[k];
      const q = project(bx + radius * (c * u[0] + s * v[0]), by + radius * (c * u[1] + s * v[1]), bz + radius * (c * u[2] + s * v[2]));
      if (!q) return null;
      pts.push(q);
    }
    return { base: base2, outline: convexHull(pts) };
  }

  // src/graph-nexus.js
  var import_meta2 = {};
  var VERSION = "GraphNexus 1.0";
  var asList5 = (v) => Array.isArray(v) ? v : v == null ? [] : [v];
  var clone2 = (v) => v === void 0 ? v : JSON.parse(JSON.stringify(v));
  var globals = { corsAdapter: null, paths: {}, mode: "auto", renderers: /* @__PURE__ */ new Set() };
  var GL_AUTO_NODES = 3e3;
  var WORKER_MIN_ITEMS = 600;
  var LAYOUT_WORKER_MIN_NODES = 1e3;
  function runInWorker(message, onProgress = () => {
  }) {
    return new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker(new URL("./engine/graphWorker.js", import_meta2.url), { type: "module" });
      } catch (err) {
        reject(err);
        return;
      }
      worker.onmessage = ({ data }) => {
        if ("progress" in data) {
          onProgress(data.progress);
          return;
        }
        worker.terminate();
        if (data.error) reject(new Error(data.error));
        else resolve(data.result);
      };
      worker.onerror = (err) => {
        worker.terminate();
        reject(err);
      };
      try {
        worker.postMessage(message);
      } catch (err) {
        worker.terminate();
        reject(err);
      }
    });
  }
  function createGraphFacade(getItems, onProgress = () => {
  }, engineOptions = {}) {
    const engine = createGraphEngine(engineOptions);
    let stale = true;
    const reload = () => {
      stale = true;
    };
    const graph = () => {
      if (stale) {
        stale = false;
        engine.load({ items: getItems() });
      }
      return engine;
    };
    const heavy = (method) => (opts = {}) => {
      const report = (p) => {
        onProgress(method, p);
        if (typeof opts.onProgress === "function") opts.onProgress(p);
      };
      const local = () => graph()[method]({ ...opts, onProgress: report });
      const items = getItems();
      if (typeof Worker === "undefined" || items.length < WORKER_MIN_ITEMS) return local();
      const { onProgress: _ignored, ...plain } = opts;
      let message;
      try {
        message = { items: JSON.parse(JSON.stringify(items)), method, opts: plain };
      } catch {
        return local();
      }
      return runInWorker(message, report).catch(() => local());
    };
    return {
      reload,
      load: (data) => {
        stale = false;
        return engine.load(data);
      },
      clear: () => {
        stale = false;
        return engine.clear();
      },
      neighbours: (ids, opts) => graph().neighbours(ids, opts),
      degrees: (opts) => graph().degrees(opts),
      pageRank: (opts) => graph().pageRank(opts),
      eigenCentrality: (opts) => graph().eigenCentrality(opts),
      closeness: heavy("closeness"),
      betweenness: heavy("betweenness"),
      distances: (source, opts) => graph().distances(source, opts),
      components: (opts) => graph().components(opts),
      clusters: (opts) => graph().clusters(opts),
      kCores: (opts) => graph().kCores(opts),
      shortestPaths: (from, to, opts) => graph().shortestPaths(from, to, opts)
    };
  }
  var MIN_LABEL_PX = 3.8;
  var ZOOM_STEP = 1.4;
  var LABEL_BOX_WIDTH = 1.28;
  var LABEL_MAX_FONT = 1.24;
  var LABEL_LINE_ADVANCE = 1.08;
  var LABEL_BLOCK_LINE = 1.04;
  var LABEL_BASELINE = 0.84;
  var labelFits = /* @__PURE__ */ new Map();
  if (typeof document !== "undefined" && document.fonts) document.fonts.addEventListener("loadingdone", () => labelFits.clear());
  function fitLabel(g, text, r, family) {
    const key = `${family}\0${text}`;
    let fit = labelFits.get(key);
    if (!fit) {
      fit = searchLabelFit(g, text, family);
      if (labelFits.size >= 2e4) labelFits.clear();
      labelFits.set(key, fit);
    }
    if (!fit.widest) return { lines: [text], fontPx: 0 };
    return { lines: fit.lines, fontPx: Math.min(LABEL_BOX_WIDTH * r / fit.widest, LABEL_MAX_FONT * r / fit.lines.length) };
  }
  function searchLabelFit(g, text, family) {
    const words = text.split(/\s+/).filter(Boolean);
    g.font = `100px ${family}`;
    const width = (line) => g.measureText(line).width / 100;
    const r = 1;
    let best = { lines: [text], fontPx: 0, widest: 0 };
    const n = words.length;
    if (n === 0) return best;
    const splits = n <= 10 ? 1 << Math.max(0, n - 1) : 0;
    const consider = (lines) => {
      const widest = Math.max(...lines.map(width)) || 1;
      const fontPx = Math.min(LABEL_BOX_WIDTH * r / widest, LABEL_MAX_FONT * r / lines.length);
      if (fontPx > best.fontPx) best = { lines, fontPx, widest };
    };
    for (let mask = 0; mask < splits; mask++) {
      const lines = [];
      let cur = words[0];
      for (let i = 1; i < n; i++) {
        if (mask & 1 << i - 1) {
          lines.push(cur);
          cur = words[i];
        } else cur += ` ${words[i]}`;
      }
      lines.push(cur);
      consider(lines);
    }
    if (splits === 0) consider(words.length ? words : [text]);
    return best;
  }
  function labelText(node) {
    if (!node) return "";
    const t = node.t;
    if (t == null) return "";
    if (typeof t === "string") return t;
    if (Array.isArray(t)) return labelText({ t: t[0] });
    if (typeof t === "object") return typeof t.t === "string" ? t.t : typeof t.text === "string" ? t.text : "";
    return String(t);
  }
  var itemsOf = (data) => asList5(data && !Array.isArray(data) && data.items ? data.items : data);
  function indexItems(items) {
    const nodes = {};
    const links = {};
    itemsOf(items).forEach((item) => {
      if (!item || typeof item !== "object" || item.id == null) return;
      if (item.type === "link") links[item.id] = { ...item };
      else nodes[item.id] = { type: "node", ...item };
    });
    return { nodes, links };
  }
  var imageCache = /* @__PURE__ */ new Map();
  var NOOP = () => {
  };
  function imageSrc(url) {
    let src = url;
    if (globals.paths.images && !/^(data:|blob:|https?:|\/)/.test(src)) src = globals.paths.images.replace(/\/?$/, "/") + src;
    if (globals.corsAdapter) src = globals.corsAdapter(src);
    return src;
  }
  function waitForImages(urls, timeout = 3e3) {
    const unique = [...new Set(urls.filter(Boolean))];
    const waits = unique.map((url) => {
      imageFor(url, NOOP);
      const { img } = imageCache.get(imageSrc(url));
      if (img.complete) return Promise.resolve();
      return new Promise((resolve) => {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
      });
    });
    const limit = new Promise((resolve) => setTimeout(resolve, timeout));
    return Promise.race([Promise.all(waits), limit]).then(() => unique.filter((url) => {
      const { img } = imageCache.get(imageSrc(url));
      return !(img.complete && img.naturalWidth);
    }));
  }
  function imageFor(url, onLoad) {
    const src = imageSrc(url);
    if (!imageCache.has(src)) {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => imageCache.get(src).waiters.splice(0).forEach((fn) => fn());
      img.src = src;
      imageCache.set(src, { img, waiters: [] });
    }
    const entry = imageCache.get(src);
    if (entry.img.complete && entry.img.naturalWidth) return entry.img;
    if (!entry.waiters.includes(onLoad)) entry.waiters.push(onLoad);
    return null;
  }
  function createChart(container, initialOptions, onDestroy) {
    const canvas = document.createElement("canvas");
    Object.assign(canvas.style, { width: "100%", height: "100%", display: "block", touchAction: "none", outline: "none" });
    canvas.tabIndex = 0;
    container.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    const events = createEmitter();
    let chartOptions = { ...initialOptions };
    let nodes = {};
    let links = {};
    let selection = [];
    let locked = false;
    let destroyed = false;
    const view = { zoom: 1, panX: 0, panY: 0 };
    const camera = createCamera3D();
    let baseFocal = camera.state.focal;
    const is3D = () => !!chartOptions.view3d && !mapMode.isShown();
    const shading3D = () => is3D() && !!(chartOptions.view3d && chartOptions.view3d.shading);
    const labelMin3D = () => {
      const v = chartOptions.view3d && chartOptions.view3d.labelMinRadius;
      return Number.isFinite(v) ? v : 0;
    };
    let fogRange = null;
    function depthFog(depth) {
      if (!fogRange || !(chartOptions.view3d && chartOptions.view3d.fog)) return 1;
      const t = (depth - fogRange.min) / (fogRange.max - fogRange.min || 1);
      return 1 - 0.8 * Math.min(1, Math.max(0, t));
    }
    let pings = [];
    let gesture = null;
    let hoverId = null;
    let pendingLink = null;
    let aggregates = /* @__PURE__ */ new Map();
    const aggStyles = /* @__PURE__ */ new Map();
    const labelBoxes = /* @__PURE__ */ new Map();
    let holdRender = false;
    let heldRender = false;
    let animating = false;
    let animatedFlag = false;
    let animRaf = null;
    let overviewOpen = !!(initialOptions.overview && initialOptions.overview.shown);
    let overviewBox = null;
    let gl = null;
    let glFailed = false;
    let glBatch = null;
    const underlying = () => [
      ...Object.values(nodes).filter((n) => !isComboNode(n)),
      ...Object.values(links)
    ];
    const graphFacade = createGraphFacade(underlying, (task, progress) => events.emit("progress", { task, progress }), { selfLinks: !!initialOptions.selfLinks });
    let renderQueued = false;
    function changed() {
      graphFacade.reload();
      if (renderQueued) return;
      renderQueued = true;
      queueMicrotask(() => {
        if (renderQueued) render();
      });
    }
    const combos = createComboApi({
      nodes: () => nodes,
      links: () => links,
      render: () => render(),
      select: (ids) => {
        selection = ids.slice();
      },
      changed,
      comboShape: () => chartOptions.combos && chartOptions.combos.shape || "circle"
    });
    const mapMode = createMapMode({
      get container() {
        return container;
      },
      canvas,
      nodes: () => nodes,
      render: () => render(),
      emit: (name, props) => events.emit(name, props),
      fit: (transition = {}) => fitTo(Object.keys(nodes), transition),
      assets: () => globals.paths.assets,
      saveView: () => ({ ...view }),
      restoreView: (saved, transition = {}) => setView(saved, transition),
      isDestroyed: () => destroyed
    });
    function viewSize() {
      const rect = container.getBoundingClientRect();
      return { w: Math.max(1, rect.width), h: Math.max(1, rect.height) };
    }
    const baseRadius = (node) => (node.e || 1) * DEFAULT_NODE_RADIUS;
    const bgAlpha = () => chartOptions.backgroundAlpha ?? 0.2;
    const selColour = () => chartOptions.selectionColour || "rgb(114, 179, 0)";
    const selFont = () => chartOptions.selectionFontColour || "rgb(255, 255, 255)";
    const itemZoom = (z) => Math.min(z, chartOptions.maxItemZoom ?? Infinity);
    function decoEnv() {
      return {
        fontFamily: chartOptions.fontFamily || "sans-serif",
        iconFontFamily: chartOptions.iconFontFamily,
        imageFor: (url) => imageFor(url, render),
        truncate: (t) => truncate(t, chartOptions.truncateLabels),
        minLabelPx: MIN_LABEL_PX,
        labelOffset: chartOptions.labelOffset || 0,
        now: performance.now(),
        animated: false,
        onAnimated: () => {
          animatedFlag = true;
        }
      };
    }
    function styledNode(node, selected) {
      if (!selected) return node;
      const sel = chartOptions.selectedNode;
      if (sel) return { ...node, ...sel };
      return { ...node, b: selColour(), bw: node.bw ?? DEFAULT_BORDER_WIDTH, fbc: selColour(), fc: selFont() };
    }
    const isBox = (node) => !isComboNode(node) && (node.sh === "box" || node.sh !== "circle" && node.w != null && node.h != null);
    function worldHalf(node) {
      if (isComboNode(node) && node._combo.open) {
        const r2 = openRadius(nodes, node);
        return { w: r2, h: r2 };
      }
      let { w, h } = node;
      if (w === "auto" || h === "auto") {
        const m = labelsSize(ctx, node, decoEnv());
        if (w === "auto") w = m.w;
        if (h === "auto") h = m.h;
      }
      if (isBox(node) && typeof w === "number" && typeof h === "number") {
        return { w: Math.max(w, node.minWidth ?? 0) / 2, h: Math.max(h, node.minHeight ?? 0) / 2 };
      }
      if (typeof h === "number") return { w: h / 2, h: h / 2 };
      const r = baseRadius(node);
      return { w: r, h: r };
    }
    const worldRadius = (node) => {
      const half = worldHalf(node);
      return Math.max(half.w, half.h);
    };
    function toScreen(x, y, v = view, size = viewSize()) {
      return { x: (x + v.panX) * v.zoom + size.w / 2, y: (y + v.panY) * v.zoom + size.h / 2 };
    }
    function toWorld(sx, sy, v = view, size = viewSize()) {
      return { x: (sx - size.w / 2) / v.zoom - v.panX, y: (sy - size.h / 2) / v.zoom - v.panY };
    }
    function offFrame(size, a, b = a, pad2 = 0) {
      const m = Math.max(size.w, size.h) / 2 + pad2;
      const ra = 4 * Math.max(a.r || 0, a.hw || 0, a.hh || 0);
      const rb = 4 * Math.max(b.r || 0, b.hw || 0, b.hh || 0);
      return Math.max(a.x + ra, b.x + rb) < -m || Math.min(a.x - ra, b.x - rb) > size.w + m || Math.max(a.y + ra, b.y + rb) < -m || Math.min(a.y - ra, b.y - rb) > size.h + m;
    }
    function placeNode(node, v = view, size = viewSize()) {
      const half = worldHalf(node);
      let p;
      let s;
      let fog = 1;
      if (mapMode.isShown()) {
        p = mapMode.project(node);
        if (!p) return null;
        s = 1;
      } else if (is3D()) {
        p = camera.project(node.x || 0, node.y || 0, node.z || 0, v, size);
        if (!p) return null;
        s = itemZoom(v.zoom) * p.s;
        fog = depthFog(p.depth);
      } else {
        p = toScreen(node.x || 0, node.y || 0, v, size);
        s = itemZoom(v.zoom);
        const minPx = 1.5;
        if (!(chartOptions.zoom && chartOptions.zoom.adaptiveStyling === false) && Math.max(half.w, half.h) * s < minPx) {
          s = minPx / Math.max(half.w, half.h, 1e-6);
        }
      }
      return { x: p.x, y: p.y, r: Math.max(half.w, half.h) * s, hw: half.w * s, hh: half.h * s, s, depth: p.depth ?? 0, fog };
    }
    const visibleIds = () => Object.keys(nodes).filter((id) => isNodeVisible(nodes, id));
    function drawOrder(ids, v, size) {
      fogRange = null;
      if (!is3D()) return ids;
      const depth = new Map(ids.map((id) => [id, placeNode(nodes[id], v, size)?.depth ?? 0]));
      if (depth.size) {
        let min = Infinity;
        let max = -Infinity;
        depth.forEach((d) => {
          if (d < min) min = d;
          if (d > max) max = d;
        });
        fogRange = { min, max };
      }
      return [...ids].sort((a, b) => depth.get(b) - depth.get(a));
    }
    function boundsOf(ids) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      ids.forEach((id) => {
        const n = nodes[id];
        if (!n) return;
        const half = worldHalf(n);
        const border = n.b && !isComboNode(n) ? (n.bw ?? DEFAULT_BORDER_WIDTH) * (n.e || 1) : 0;
        minX = Math.min(minX, (n.x || 0) - half.w - border);
        maxX = Math.max(maxX, (n.x || 0) + half.w + border);
        minY = Math.min(minY, (n.y || 0) - half.h - border);
        maxY = Math.max(maxY, (n.y || 0) + half.h + border);
      });
      return minX <= maxX ? { minX, minY, maxX, maxY } : { minX: -100, minY: -100, maxX: 100, maxY: 100 };
    }
    function fitView(ids, size = viewSize(), heightOnly = false, retarget = false) {
      if (is3D()) return fitView3D(ids, size, heightOnly, retarget);
      const b = boundsOf(ids);
      const pad2 = 0.875;
      const zx = size.w / (b.maxX - b.minX || 1) * pad2;
      const zy = size.h / (b.maxY - b.minY || 1) * pad2;
      return { zoom: Math.min(heightOnly ? zy : Math.min(zx, zy), 1), panX: -(b.minX + b.maxX) / 2, panY: -(b.minY + b.maxY) / 2 };
    }
    function fitView3D(ids, size, heightOnly, retarget) {
      const list = ids.map((id) => nodes[id]).filter(Boolean);
      if (!list.length) return { zoom: view.zoom, panX: view.panX, panY: view.panY };
      let target;
      if (retarget) {
        const lo = [Infinity, Infinity, Infinity];
        const hi = [-Infinity, -Infinity, -Infinity];
        list.forEach((n) => [n.x || 0, n.y || 0, n.z || 0].forEach((c, i) => {
          lo[i] = Math.min(lo[i], c);
          hi[i] = Math.max(hi[i], c);
        }));
        target = { targetX: (lo[0] + hi[0]) / 2, targetY: (lo[1] + hi[1]) / 2, targetZ: (lo[2] + hi[2]) / 2 };
        let reach = 0;
        list.forEach((n) => {
          reach = Math.max(reach, Math.hypot((n.x || 0) - target.targetX, (n.y || 0) - target.targetY, (n.z || 0) - target.targetZ) + worldRadius(n));
        });
        target.focal = Math.max(baseFocal, reach * 2);
      }
      const probe2 = createCamera3D({ ...camera.state, ...target });
      const flat = { zoom: 1, panX: 0, panY: 0 };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      list.forEach((n) => {
        const p = probe2.project(n.x || 0, n.y || 0, n.z || 0, flat, { w: 0, h: 0 });
        if (!p) return;
        const r = (worldRadius(n) + (n.b && !isComboNode(n) ? (n.bw ?? DEFAULT_BORDER_WIDTH) * (n.e || 1) : 0)) * p.s;
        minX = Math.min(minX, p.x - r);
        maxX = Math.max(maxX, p.x + r);
        minY = Math.min(minY, p.y - r);
        maxY = Math.max(maxY, p.y + r);
      });
      if (!(minX <= maxX)) return { zoom: view.zoom, panX: view.panX, panY: view.panY, camera: target };
      const pad2 = 0.875;
      const zx = size.w / (maxX - minX || 1) * pad2;
      const zy = size.h / (maxY - minY || 1) * pad2;
      return { zoom: Math.min(heightOnly ? zy : Math.min(zx, zy), 1), panX: -(minX + maxX) / 2, panY: -(minY + maxY) / 2, camera: target };
    }
    function sizeCanvas() {
      const { w, h } = viewSize();
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    }
    function wantGL() {
      if (mapMode.isShown() || chartOptions.gradient || chartOptions.bands) return false;
      if (globals.mode === "webgl") return true;
      return globals.mode === "auto" && Object.keys(nodes).length > GL_AUTO_NODES;
    }
    function render() {
      renderQueued = false;
      if (destroyed) return;
      if (holdRender) {
        heldRender = true;
        return;
      }
      animating = false;
      if (wantGL() && !gl && !glFailed) {
        gl = createGLLayer(container, canvas);
        if (!gl) glFailed = true;
        else {
          const layer = gl;
          layer.canvas.addEventListener("webglcontextlost", () => {
            if (layer.destroyed || gl !== layer) return;
            layer.destroy();
            gl = null;
            glFailed = true;
            render();
          });
        }
      } else if (!wantGL() && gl) {
        gl.destroy();
        gl = null;
      }
      const size = sizeCanvas();
      if (gl) {
        gl.begin(size, chartOptions.backColour || chartOptions.backgroundColour || "#ffffff", is3D(), shading3D());
        glBatch = gl;
      }
      try {
        labelBoxes.clear();
        drawScene(ctx, size, view, { selection: true, overlays: true });
      } finally {
        glBatch = null;
      }
      if (gl) gl.flush();
      if (animating && !animRaf) animRaf = requestAnimationFrame(() => {
        animRaf = null;
        render();
      });
    }
    function drawScene(g, size, v, flags) {
      const sel = new Set(flags.selection ? selection : []);
      const env = decoEnv();
      g.clearRect(0, 0, size.w, size.h);
      if ((!mapMode.isShown() || !flags.overlays) && !glBatch) drawBackground(g, size, chartOptions);
      if (!mapMode.isShown()) {
        drawBands(g, size, chartOptions, (x) => toScreen(x, 0, v, size).x, v.zoom, env);
        if (flags.watermark !== false) drawWatermark(g, size, chartOptions.watermark, env);
      }
      const place = (node) => placeNode(node, v, size);
      const ids = visibleIds();
      const visible = drawOrder(ids, v, size);
      if (is3D()) env.project = (x, y, z) => camera.project(x, y, z, v, size);
      const shapes = chartOptions.legacyShapeNodeBehaviour ? new Set(visible.filter((id) => !isComboNode(nodes[id]) && typeof nodes[id].w === "number" && typeof nodes[id].h === "number")) : /* @__PURE__ */ new Set();
      shapes.forEach((id) => {
        const p = place(nodes[id]);
        if (p) drawNode(g, nodes[id], p, v, sel.has(id), env);
      });
      const rectCombos = chartOptions.combos && chartOptions.combos.shape === "rectangle";
      const openCombos = visible.filter((id) => isComboNode(nodes[id]) && nodes[id]._combo.open);
      const drawOpenCombo = (id) => {
        const node = nodes[id];
        const p = place(node);
        if (!p) return;
        const os = { ...chartOptions.defaultStyles && chartOptions.defaultStyles.openCombos || {}, ...node._combo.openStyle || {}, ...node.oc || {} };
        g.globalAlpha = node.bg || node._bg ? bgAlpha() : 1;
        g.beginPath();
        if (rectCombos) roundRectPath(g, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2, cornerRadii(os.borderRadius ?? 8).map((x) => x * p.s));
        else g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        g.fillStyle = os.c || "rgba(207,216,220,0.35)";
        g.fill();
        g.strokeStyle = sel.has(id) ? selColour() : os.b || "#90a4ae";
        g.lineWidth = Math.max(1, (os.bw ?? 1) * p.s);
        if (os.bs === "dashed") g.setLineDash([6 * p.s, 4 * p.s]);
        g.stroke();
        g.setLineDash([]);
        const title = typeof os.t === "object" && os.t !== null ? "" : os.t != null ? os.t : labelText(node);
        if (title === "") drawLabelObjects(g, { ...node, ...os, t: asList5(os.t) }, p, { w: p.r, h: p.r }, p.s, env);
        else if (title) drawTextBox(g, title, p.x, p.y - p.r + 14 * p.s, { fs: 14, fc: "#37474f", fbc: "rgba(0,0,0,0)", fb: true }, p.s, env);
        asList5(os.g).forEach((gl2, i) => {
          const at = glyphPosition(gl2, i, p, p.r, p.s);
          drawGlyph(g, gl2, at.x, at.y, DEFAULT_NODE_RADIUS * 0.32 * (gl2.e || 1) * p.s, env);
        });
        const counter = comboCounterGlyph(node);
        if (counter && chartOptions.defaultStyles && chartOptions.defaultStyles.comboGlyphOnOpen) {
          const at = glyphPosition(counter, 0, p, p.r, p.s);
          drawGlyph(g, counter, at.x, at.y, DEFAULT_NODE_RADIUS * 0.32 * (counter.e || 1) * p.s, env);
        }
        g.globalAlpha = 1;
      };
      if (!is3D()) openCombos.forEach(drawOpenCombo);
      if (!is3D()) visible.forEach((id) => {
        const node = nodes[id];
        if (shapes.has(id) || isComboNode(node) && node._combo.open) return;
        const p = place(node);
        if (p && !offFrame(size, p)) drawHalos(g, styledNode(node, sel.has(id)), p, v);
      });
      const nodeDraws = [];
      visible.forEach((id) => {
        const node = nodes[id];
        if (shapes.has(id) || isComboNode(node) && node._combo.open) return;
        const p = place(node);
        if (!p || offFrame(size, p)) return;
        nodeDraws.push({
          // 3D: sorted as if the disc sat on the node's camera side (one radius nearer), as in
          // the ECP engine, so a node covers the ends and arrowheads of its own links.
          depth: is3D() ? p.depth - edgeRadius(node) : p.depth,
          draw: () => {
            if (is3D()) drawHalos(g, styledNode(node, sel.has(id)), p, v);
            drawNode(g, node, p, v, sel.has(id), env);
          }
        });
      });
      if (is3D()) {
        const comboDraws = openCombos.map((id) => ({ depth: (place(nodes[id])?.depth ?? 0) + worldRadius(nodes[id]), draw: () => drawOpenCombo(id) }));
        [...comboDraws, ...drawLinks(g, size, v, sel, place, env, true), ...nodeDraws].sort((p, q) => q.depth - p.depth).forEach((item) => item.draw());
      } else {
        drawLinks(g, size, v, sel, place, env);
        nodeDraws.forEach((item) => item.draw());
      }
      combos.revealed().forEach((lid) => {
        const link = links[lid];
        if (!link || !nodes[link.id1] || !nodes[link.id2]) return;
        [link.id1, link.id2].forEach((nid) => syncChildrenUp(nid));
        const a = place(nodes[link.id1]);
        const b = place(nodes[link.id2]);
        if (!a || !b) return;
        strokeLink(g, link, a, b, 0, v, sel.has(lid), nodes[link.id1], nodes[link.id2], env, false);
        [[nodes[link.id1], a], [nodes[link.id2], b]].forEach(([n, p]) => drawNode(g, n, p, v, sel.has(n.id), env));
      });
      if (flags.logo !== false) drawLogo(g, size, chartOptions.logo, env);
      if (env.animated || animatedFlag) animating = true;
      animatedFlag = false;
      if (!flags.overlays) return;
      const now = performance.now();
      pings.forEach((ping) => {
        const node = nodes[ping.id];
        if (!node) return;
        const p = place(node);
        if (!p) return;
        const t = (now - ping.start) % ping.time / ping.time;
        g.globalAlpha = 1 - t;
        g.beginPath();
        g.arc(p.x, p.y, p.r + (ping.r * t + ping.w) * v.zoom, 0, Math.PI * 2);
        g.strokeStyle = ping.c;
        g.lineWidth = ping.lw * v.zoom;
        g.stroke();
        g.globalAlpha = 1;
      });
      if (gesture && gesture.kind === "marquee" && gesture.moved) {
        const { x0, y0, x1, y1 } = gesture;
        g.fillStyle = "rgba(66,165,245,0.12)";
        g.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
        g.strokeStyle = "#42a5f5";
        g.lineWidth = 1;
        g.beginPath();
        g.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
        g.stroke();
      }
      if (gesture && gesture.kind === "createLink") {
        const src = place(nodes[gesture.source]);
        if (src) {
          g.setLineDash([6, 4]);
          g.strokeStyle = pendingLink && pendingLink.style && pendingLink.style.c || "#555";
          g.lineWidth = 2;
          g.beginPath();
          g.moveTo(src.x, src.y);
          g.lineTo(gesture.x1, gesture.y1);
          g.stroke();
          g.setLineDash([]);
        }
      }
      if (!mapMode.isShown()) {
        drawNavigation(g, size, chartOptions);
        const all = ids;
        const viewRect = (() => {
          const tl = toWorld(0, 0, v, size);
          const br = toWorld(size.w, size.h, v, size);
          return { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y };
        })();
        const ov = overviewScene(all);
        overviewBox = drawOverview(g, size, chartOptions, overviewOpen, ov.bounds, viewRect, ov.points);
      }
    }
    function overviewScene(ids) {
      if (!is3D()) return { bounds: boundsOf(ids), points: ids.map((id) => ({ x: nodes[id].x || 0, y: nodes[id].y || 0, c: nodes[id].c })) };
      const flat = { zoom: 1, panX: 0, panY: 0 };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      const points = [];
      ids.forEach((id) => {
        const n = nodes[id];
        const p = camera.project(n.x || 0, n.y || 0, n.z || 0, flat, { w: 0, h: 0 });
        if (!p) return;
        const r = worldRadius(n) * p.s;
        minX = Math.min(minX, p.x - r);
        maxX = Math.max(maxX, p.x + r);
        minY = Math.min(minY, p.y - r);
        maxY = Math.max(maxY, p.y + r);
        points.push({ x: p.x, y: p.y, c: n.c, depth: p.depth });
      });
      points.sort((a, b) => b.depth - a.depth);
      const bounds = minX <= maxX ? { minX, minY, maxX, maxY } : { minX: -100, minY: -100, maxX: 100, maxY: 100 };
      return { bounds, points };
    }
    function syncChildrenUp(id) {
      const chain = [];
      let n = nodes[id];
      while (n && n.parentId != null && nodes[n.parentId]) {
        chain.unshift(n.parentId);
        n = nodes[n.parentId];
      }
      if (chain.length) syncChildren(nodes, chain[0]);
    }
    const linkDirection = (l) => l.a1 && l.a2 ? "both" : l.a2 ? "from" : l.a1 ? "to" : "none";
    function drawLinks(g, size, v, sel, place, env, collect = false) {
      const drawn = [];
      Object.values(links).forEach((link) => {
        if (link.hi || !nodes[link.id1] || !nodes[link.id2]) return;
        const e1 = visibleEnd(nodes, link.id1);
        const e2 = visibleEnd(nodes, link.id2);
        if (e1 === e2 || !isNodeVisible(nodes, e1) || !isNodeVisible(nodes, e2)) return;
        drawn.push({ link, e1, e2, rerouted: e1 !== link.id1 || e2 !== link.id2 });
      });
      const before = aggregates;
      aggregates = /* @__PURE__ */ new Map();
      let list = drawn;
      const agg = chartOptions.aggregateLinks;
      if (agg) {
        const by = typeof agg === "object" ? agg.aggregateBy : void 0;
        const byDir = typeof agg === "object" && agg.aggregateByDirection;
        const groups = /* @__PURE__ */ new Map();
        list = [];
        drawn.forEach((d) => {
          const value = by ? d.link.d && d.link.d[by] : void 0;
          if (by && value === void 0) {
            list.push(d);
            return;
          }
          const [id1, id2] = d.e1 < d.e2 ? [d.e1, d.e2] : [d.e2, d.e1];
          let dir = byDir ? linkDirection(d.link) : void 0;
          if (dir && d.e1 !== id1) dir = dir === "from" ? "to" : dir === "to" ? "from" : dir;
          const key = `${id1}|${id2}|${by ? String(value) : ""}|${dir || ""}`;
          if (!groups.has(key)) groups.set(key, { id1, id2, value, dir, members: [] });
          groups.get(key).members.push(d);
        });
        groups.forEach((group, key) => {
          const id = `_agg:${key}`;
          const children = group.members.map((m) => m.link.id);
          const fwd = group.members.some((m) => m.link.a2 || m.link.a1);
          aggregates.set(id, { id, id1: group.id1, id2: group.id2, children, directed: fwd, value: group.value, dir: group.dir, by, members: group.members });
        });
      }
      if (agg || before.size) {
        const emitAgg = (a, change) => events.emit("link-aggregation", {
          id: a.id,
          id1: a.id1,
          id2: a.id2,
          links: a.children.slice(),
          change,
          aggregateByValue: a.by ? a.value : void 0,
          aggregateByDirection: a.dir
        });
        holdRender = true;
        try {
          aggregates.forEach((a, id) => {
            const old = before.get(id);
            if (!old) emitAgg(a, "created");
            else if (old.children.join() !== a.children.join()) emitAgg(a, "updated");
          });
          before.forEach((a, id) => {
            if (!aggregates.has(id)) {
              aggStyles.delete(id);
              emitAgg(a, "deleted");
            }
          });
        } finally {
          holdRender = false;
          heldRender = false;
          renderQueued = false;
        }
      }
      aggregates.forEach((a, id) => {
        const first = a.members[0];
        list.push({
          link: { ...first.link, id, t: void 0, w: a.members.reduce((w, m) => Math.max(w, m.link.w || 1), -Infinity) + Math.log2(a.members.length), ...aggStyles.get(id) },
          e1: first.e1,
          e2: first.e2,
          rerouted: first.rerouted,
          aggregateOf: a.children
        });
      });
      const pairKey = (d) => d.e1 < d.e2 ? `${d.e1}\0${d.e2}` : `${d.e2}\0${d.e1}`;
      const keys = list.map(pairKey);
      const pairCount = /* @__PURE__ */ new Map();
      keys.forEach((key) => pairCount.set(key, (pairCount.get(key) || 0) + 1));
      const pairSeen = /* @__PURE__ */ new Map();
      const queue = [];
      list.forEach(({ link, e1, e2, aggregateOf, rerouted }, i) => {
        const a = place(nodes[e1]);
        const b = place(nodes[e2]);
        const key = keys[i];
        const k = pairCount.get(key);
        const idx = pairSeen.get(key) || 0;
        pairSeen.set(key, idx + 1);
        if (!a || !b) return;
        const bend = (idx - (k - 1) / 2) * (k === 2 ? 80 : 40) * (e1 < e2 ? 1 : -1);
        if (offFrame(size, a, b, Math.abs(link.off ?? bend) * v.zoom)) return;
        const selected = sel.has(link.id) || aggregateOf && aggregateOf.some((id) => sel.has(id));
        const draw = () => strokeLink(g, link, a, b, bend, v, selected, nodes[e1], nodes[e2], env, rerouted);
        if (collect) queue.push({ depth: (a.depth + b.depth) / 2, draw });
        else draw();
      });
      return queue;
    }
    const ARROW_SCALE = { normal: 1, small: 0.7, large: 1.4, xlarge: 1.8 };
    const CONE_MIN_PX = 3;
    const edgeRadius = (node) => worldRadius(node) + (node.b && !(node.donut && node.donut.v) ? (node.bw ?? DEFAULT_BORDER_WIDTH) * (node.e || 1) : 0);
    function linkExit(n1, n2, sign, project, outside) {
      const A = [n1.x || 0, n1.y || 0, n1.z || 0];
      const B = [n2.x || 0, n2.y || 0, n2.z || 0];
      const len = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
      if (len < 1e-6) return null;
      const [centre, node, other] = sign > 0 ? [B, n2, A] : [A, n1, B];
      const away = centre.map((c, i) => (other[i] - c) / len);
      const point = (d) => centre.map((c, i) => c + away[i] * d);
      const projectAt = (d) => project(centre[0] + away[0] * d, centre[1] + away[1] * d, centre[2] + away[2] * d);
      let lo = edgeRadius(node);
      if (lo >= len) return null;
      let q = projectAt(lo);
      if (!q) return null;
      if (!outside(q)) {
        let hi = len;
        const far = projectAt(hi);
        if (!far || !outside(far)) return null;
        for (let k = 0; k < 24; k++) {
          const mid = (lo + hi) / 2;
          const m = projectAt(mid);
          if (!m || outside(m)) hi = mid;
          else lo = mid;
        }
        lo = hi;
        q = projectAt(lo);
        if (!q) return null;
      }
      return { at: point(lo), q, dir: away.map((c) => -c), d: lo, len, point };
    }
    function coneHead(link, n1, n2, w, project) {
      const length = (8 + 1.556 * w) * (ARROW_SCALE[chartOptions.arrows] || 1);
      return (sign, outside) => {
        const exit = linkExit(n1, n2, sign, project, outside);
        if (!exit) return null;
        const coneAt = (d) => coneOutline(project, exit.point(d), exit.dir, length, length * 0.5);
        const clear = (c) => c && c.outline.every(outside);
        const first = coneAt(exit.d);
        if (clear(first)) return first;
        let lo = exit.d;
        let hi = exit.len;
        if (!clear(coneAt(hi))) return null;
        for (let k = 0; k < 20; k++) {
          const mid = (lo + hi) / 2;
          if (clear(coneAt(mid))) hi = mid;
          else lo = mid;
        }
        return coneAt(hi);
      };
    }
    function strokeLink(g, rawLink, a, b, bow, v, selected, n1, n2, outerEnv, rerouted) {
      const env = fullOnHover(rawLink.id, outerEnv);
      let link = rawLink;
      if (rerouted && chartOptions.defaultStyles && chartOptions.defaultStyles.comboLinks) link = { ...link, ...chartOptions.defaultStyles.comboLinks };
      if (selected) link = chartOptions.selectedLink ? { ...link, ...chartOptions.selectedLink } : { ...link, c: selColour(), fbc: selColour(), fc: selFont() };
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 1) return;
      const s = a.s ?? v.zoom;
      const w = link.w || 1;
      const path = link._path || chartOptions.linkStyle && chartOptions.linkStyle.path || "direct";
      let at;
      let straight = false;
      if (path === "horizontal" || path === "vertical") {
        const h = path === "horizontal";
        const c1 = h ? { x: (a.x + b.x) / 2, y: a.y } : { x: a.x, y: (a.y + b.y) / 2 };
        const c2 = h ? { x: (a.x + b.x) / 2, y: b.y } : { x: b.x, y: (a.y + b.y) / 2 };
        at = (t) => {
          const u = 1 - t;
          return {
            x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
            y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y
          };
        };
      } else {
        const bend = (link.off != null ? link.off : bow) * v.zoom;
        straight = bend === 0;
        const cx = (a.x + b.x) / 2 + (b.y - a.y) / len * bend;
        const cy = (a.y + b.y) / 2 - (b.x - a.x) / len * bend;
        at = (t) => ({
          x: (1 - t) * (1 - t) * a.x + 2 * t * (1 - t) * cx + t * t * b.x,
          y: (1 - t) * (1 - t) * a.y + 2 * t * (1 - t) * cy + t * t * b.y
        });
      }
      const N = straight ? 1 : Math.min(64, Math.max(4, Math.ceil(len / 6)));
      const pts = [];
      const cum = [0];
      for (let i = 0; i <= N; i++) {
        pts.push(at(i / N));
        if (i) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
      }
      const total = cum[N];
      const atArc = (d) => {
        const t = Math.min(total, Math.max(0, d));
        let i = 1;
        while (i < N && cum[i] < t) i++;
        const f = (t - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
        const p0 = pts[i - 1];
        const p1 = pts[i];
        const dl = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
        return { x: p0.x + (p1.x - p0.x) * f, y: p0.y + (p1.y - p0.y) * f, ux: (p1.x - p0.x) / dl, uy: (p1.y - p0.y) / dl };
      };
      const arcAtDistance = (fromB, dist) => {
        const end = fromB ? b : a;
        if (fromB) {
          for (let i = N; i > 0; i--) {
            if (Math.hypot(pts[i - 1].x - end.x, pts[i - 1].y - end.y) > dist) {
              const d0 = Math.hypot(pts[i].x - end.x, pts[i].y - end.y);
              const d1 = Math.hypot(pts[i - 1].x - end.x, pts[i - 1].y - end.y);
              return cum[i] - (dist - d0) / (d1 - d0 || 1) * (cum[i] - cum[i - 1]);
            }
          }
          return 0;
        }
        for (let i = 0; i < N; i++) {
          if (Math.hypot(pts[i + 1].x - end.x, pts[i + 1].y - end.y) > dist) {
            const d0 = Math.hypot(pts[i].x - end.x, pts[i].y - end.y);
            const d1 = Math.hypot(pts[i + 1].x - end.x, pts[i + 1].y - end.y);
            return cum[i] + (dist - d0) / (d1 - d0 || 1) * (cum[i + 1] - cum[i]);
          }
        }
        return total;
      };
      const loose = chartOptions.linkEnds && chartOptions.linkEnds.spacing === "loose" ? 4 * s : 0;
      const outerOf = (end, node, ux, uy) => {
        const base2 = isBox(node) && end.hw != null ? Math.min(end.hw / Math.max(Math.abs(ux), 1e-6), end.hh / Math.max(Math.abs(uy), 1e-6)) : end.r;
        const border = node.b && !(node.donut && node.donut.v) ? (node.bw ?? DEFAULT_BORDER_WIDTH) * (node.e || 1) * s : 0;
        const labelBelow = labelText(node) && (node.tc === false || node.tc === void 0 && node.u);
        const avoid = labelBelow && !(chartOptions.linkEnds && chartOptions.linkEnds.avoidLabels === false) && uy > 0.7;
        const labelDrop = avoid ? (node.fs || 14) * 1.8 * s : 0;
        return base2 + border + loose + labelDrop;
      };
      let alpha = link.bg || link._bg || n1.bg || n1._bg || n2.bg || n2._bg ? bgAlpha() : 1;
      alpha *= ((a.fog ?? 1) + (b.fog ?? 1)) / 2;
      if (!(chartOptions.zoom && chartOptions.zoom.adaptiveStyling === false) && v.zoom < 0.1) alpha *= Math.max(0.25, v.zoom / 0.1);
      g.globalAlpha = alpha;
      const arrows = chartOptions.arrows !== "none";
      const head = (8 + 1.556 * w) * s * (ARROW_SCALE[chartOptions.arrows] || 1);
      const startBack = (link.b1 || 0) * total;
      const endBack = (link.b2 || 0) * total;
      let from = startBack;
      let to = total - endBack;
      const heads = [];
      const outsideDisc = (fromB) => {
        const end = fromB ? b : a;
        const at2 = atArc(fromB ? total : 0);
        const r = outerOf(end, fromB ? n2 : n1, fromB ? -at2.ux : at2.ux, fromB ? -at2.uy : at2.uy);
        return (q) => Math.hypot(q.x - end.x, q.y - end.y) >= r;
      };
      const cone = arrows && straight && env.project && (link.a1 || link.a2) && head >= CONE_MIN_PX ? coneHead(link, n1, n2, w, env.project) : null;
      if (arrows && link.a2) {
        const c3 = !link.b2 && cone && cone(1, outsideDisc(true));
        if (c3) {
          heads.push({ outline: c3.outline, colour: link.c2 || link.c });
          to = Math.hypot(c3.base.x - a.x, c3.base.y - a.y) + 0.5;
        } else {
          const tipArc = link.b2 ? to : arcAtDistance(true, outerOf(b, n2, -atArc(total).ux, -atArc(total).uy));
          heads.push({ tip: atArc(tipArc), base: atArc(tipArc - head), colour: link.c2 || link.c });
          to = tipArc - head + 0.5;
        }
      }
      if (arrows && link.a1) {
        const c3 = !link.b1 && cone && cone(-1, outsideDisc(false));
        if (c3) {
          heads.push({ outline: c3.outline, colour: link.c });
          from = Math.hypot(c3.base.x - a.x, c3.base.y - a.y) - 0.5;
        } else {
          const tipArc = link.b1 ? from : arcAtDistance(false, outerOf(a, n1, atArc(0).ux, atArc(0).uy));
          heads.push({ tip: atArc(tipArc), base: atArc(tipArc + head), colour: link.c });
          from = tipArc + head - 0.5;
        }
      }
      if (env.project) {
        const edgeArc = (node, fromB) => {
          const exit = straight && linkExit(n1, n2, fromB ? 1 : -1, env.project, outsideDisc(fromB));
          if (exit) return Math.hypot(exit.q.x - a.x, exit.q.y - a.y);
          const at2 = atArc(fromB ? total : 0);
          return arcAtDistance(fromB, outerOf(fromB ? b : a, node, fromB ? -at2.ux : at2.ux, fromB ? -at2.uy : at2.uy));
        };
        if (!(arrows && link.a1) && !link.b1) from = edgeArc(n1, false);
        if (!(arrows && link.a2) && !link.b2) to = edgeArc(n2, true);
      }
      const colour = link.c || "#bcced8";
      let stroke = colour;
      if (link.c2 && typeof g.createLinearGradient === "function") {
        const tr = Math.min(1, Math.max(0, (chartOptions.linkStyle && chartOptions.linkStyle.transition) ?? 1));
        const grad = g.createLinearGradient(a.x, a.y, b.x, b.y);
        grad.addColorStop(0, colour);
        grad.addColorStop(Math.max(0, 0.5 - tr / 2), colour);
        grad.addColorStop(Math.min(1, 0.5 + tr / 2), link.c2);
        grad.addColorStop(1, link.c2);
        stroke = grad;
      }
      g.strokeStyle = stroke;
      g.lineWidth = Math.max(0.5, w * s);
      const flow = link.flow ? typeof link.flow === "object" ? link.flow.velocity ?? 2 : 2 : 0;
      if (flow) {
        g.setLineDash([10 * s, 6 * s]);
        g.lineDashOffset = -(env.now / 1e3 * flow * 30 * s) % (16 * s);
        animatedFlag = true;
      } else if (link.ls === "dashed") g.setLineDash([8 * s, 6 * s]);
      else if (link.ls === "dotted") g.setLineDash([2 * s, 4 * s]);
      if (to > from && glBatch && !flow && !link.ls) {
        const c1 = parseColour(colour);
        const c2 = parseColour(link.c2 || colour);
        const tr = Math.min(1, Math.max(0, (chartOptions.linkStyle && chartOptions.linkStyle.transition) ?? 1));
        const mix = (f) => {
          const k = link.c2 ? Math.min(1, Math.max(0, (f - (0.5 - tr / 2)) / (tr || 1e-6))) : 0;
          return c1.map((v2, i) => v2 + (c2[i] - v2) * k);
        };
        const stops = [from, ...cum.filter((c) => c > from && c < to), to];
        for (let i = 1; i < stops.length; i++) {
          const q0 = atArc(stops[i - 1]);
          const q1 = atArc(stops[i]);
          glBatch.line(q0.x, q0.y, q1.x, q1.y, g.lineWidth, mix(stops[i - 1] / total), mix(stops[i] / total), g.globalAlpha);
        }
      } else if (to > from) {
        g.beginPath();
        const p0 = atArc(from);
        g.moveTo(p0.x, p0.y);
        for (let i = 1; i < N; i++) if (cum[i] > from && cum[i] < to) g.lineTo(pts[i].x, pts[i].y);
        const p1 = atArc(to);
        g.lineTo(p1.x, p1.y);
        g.stroke();
      }
      g.setLineDash([]);
      g.lineDashOffset = 0;
      heads.forEach(({ tip, base: base2, outline, colour: c }) => {
        g.fillStyle = link.c2 ? c || colour : colour;
        if (outline) {
          g.beginPath();
          outline.forEach((q, i) => i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y));
          g.closePath();
          g.fill();
          return;
        }
        const hl = Math.hypot(tip.x - base2.x, tip.y - base2.y) || 1;
        const ux = (tip.x - base2.x) / hl;
        const uy = (tip.y - base2.y) / hl;
        const bx = tip.x - ux * head;
        const by = tip.y - uy * head;
        g.beginPath();
        g.moveTo(tip.x, tip.y);
        g.lineTo(bx - uy * head * 0.5, by + ux * head * 0.5);
        g.lineTo(bx + uy * head * 0.5, by - ux * head * 0.5);
        g.closePath();
        g.fillStyle = link.c2 ? c || colour : colour;
        g.fill();
      });
      const style = { fs: link.fs || 14, fc: link.fc, fbc: link.fbc, ff: link.ff, fb: link.fb };
      const inline = chartOptions.linkStyle && chartOptions.linkStyle.inline;
      const mid = atArc(total / 2);
      const angleOf = (p) => {
        if (!inline) return 0;
        let ang = Math.atan2(p.uy, p.ux);
        if (ang > Math.PI / 2) ang -= Math.PI;
        if (ang < -Math.PI / 2) ang += Math.PI;
        return ang;
      };
      const label = labelText(link);
      if (label) drawTextBox(g, label, mid.x, mid.y, style, s, env, angleOf(mid));
      const glyphs = asList5(link.g);
      if (glyphs.length) {
        const gr = 10 * s;
        const along = chartOptions.linkStyle && chartOptions.linkStyle.glyphs === "along" && !label;
        const ux = along ? mid.ux : 1;
        const uy = along ? mid.uy : 0;
        let off = label ? 0 : -((glyphs.length - 1) * gr * 1.1);
        if (label) {
          g.font = `${(link.fs || 14) * s}px ${link.ff || env.fontFamily}`;
          off += g.measureText(label).width / 2 + gr + 4;
        }
        glyphs.forEach((gl2) => {
          drawGlyph(g, gl2, mid.x + ux * off, mid.y + uy * off, gr * (gl2.e || 1), env);
          off += gr * 2.2;
        });
      }
      [["t1", 0.18], ["t2", 0.82]].forEach(([key, frac]) => {
        const t = link[key];
        if (t == null) return;
        const p = atArc(total * frac);
        const obj = typeof t === "string" ? { t } : t;
        drawTextBox(g, obj.t ?? "", p.x, p.y, { ...style, ...obj }, s, env, angleOf(p));
        asList5(obj.g).forEach((gl2, i) => drawGlyph(g, gl2, p.x + (i + 1) * 22 * s, p.y, 10 * s, env));
      });
      if (link.bu) drawBubble(g, link.bu, mid.x, mid.y, s, env);
      g.globalAlpha = 1;
    }
    const HALO_KEYS = Array.from({ length: 10 }, (_, i) => `ha${i}`);
    function drawHalos(g, node, p, v) {
      g.globalAlpha = (node.bg || node._bg ? bgAlpha() : 1) * (p.fog ?? 1);
      for (let i = 0; i < 10; i++) {
        const halo = node[HALO_KEYS[i]];
        if (!halo || !halo.c) continue;
        const e = node.e || 1;
        const s = p.s ?? v.zoom;
        if (glBatch) {
          glBatch.ring(p.x, p.y, (halo.r || 34) * e * s, (halo.w || 6) * e * s, halo.c, g.globalAlpha);
          continue;
        }
        g.beginPath();
        g.arc(p.x, p.y, (halo.r || 34) * e * s, 0, Math.PI * 2);
        g.strokeStyle = halo.c;
        g.lineWidth = (halo.w || 6) * e * s;
        g.stroke();
      }
      g.globalAlpha = 1;
    }
    function comboCounterGlyph(node) {
      if (!isComboNode(node)) return null;
      const own3 = node._combo.glyph;
      const dflt = chartOptions.defaultStyles && "comboGlyph" in chartOptions.defaultStyles ? chartOptions.defaultStyles.comboGlyph : {};
      const base2 = own3 !== void 0 ? own3 : dflt;
      if (base2 === null) return null;
      const count = descendants(nodes, node.id).filter((id) => !isComboNode(nodes[id])).length;
      return { c: "#e53935", fc: "#ffffff", p: "ne", t: String(count), ...base2 };
    }
    const fullOnHover = (id, env) => id === hoverId && chartOptions.truncateLabels && chartOptions.truncateLabels.showOnHover !== false ? { ...env, truncate: (t) => t } : env;
    function drawNode(g, rawNode, p, v, selected, outerEnv) {
      const env = fullOnHover(rawNode.id, outerEnv);
      let node = styledNode(rawNode, selected);
      const s = p.s ?? v.zoom;
      const r = p.r;
      const hw = p.hw ?? r;
      const hh = p.hh ?? r;
      g.globalAlpha = (node.bg || node._bg ? bgAlpha() : 1) * (p.fog ?? 1);
      if (node.du) {
        g.beginPath();
        g.arc(p.x, p.y, Math.max(2, 5 * s), 0, Math.PI * 2);
        g.fillStyle = node.c || "#757575";
        g.fill();
        g.globalAlpha = 1;
        return;
      }
      const box = isBox(node);
      const radii = box ? cornerRadii(node.borderRadius).map((x) => x * s) : null;
      const shape = (grow = 0) => {
        g.beginPath();
        if (box) roundRectPath(g, p.x - hw - grow, p.y - hh - grow, (hw + grow) * 2, (hh + grow) * 2, radii.map((x) => x ? x + grow : 0));
        else g.arc(p.x, p.y, r + grow, 0, Math.PI * 2);
      };
      const donut = !box && node.donut && node.donut.v;
      const hasBorder = !donut && (node.b || isComboNode(node));
      const lw = hasBorder ? Math.max(1, (node.bw ?? DEFAULT_BORDER_WIDTH) * (node.e || 1) * s) : 0;
      const glBody = glBatch && !donut && node.bs !== "dashed" && !(box && radii.some(Boolean));
      if (glBody) {
        glBatch.disc(p.x, p.y, hw, hh, box, node.c || (isComboNode(node) ? "#cfd8dc" : "rgba(0,0,0,0)"), node.b || "#90a4ae", lw, g.globalAlpha);
      } else if (hasBorder) {
        g.fillStyle = node.b || "#90a4ae";
        if (node.bs === "dashed") {
          g.strokeStyle = g.fillStyle;
          g.lineWidth = lw;
          g.setLineDash([6 * s, 4 * s]);
          shape(lw / 2);
          g.stroke();
          g.setLineDash([]);
        } else {
          shape(lw);
          g.fill();
        }
      }
      if (!glBody) {
        shape();
        g.fillStyle = node.c || (isComboNode(node) ? "#cfd8dc" : "rgba(0,0,0,0)");
        g.fill();
      }
      if (donut) drawDonut(g, node.donut, p, r, s);
      const align = (key) => chartOptions.imageAlignment && chartOptions.imageAlignment[key] || {};
      if (node.u && typeof g.drawImage === "function") {
        const img = imageFor(node.u, render);
        if (img) {
          const al = align(node.u);
          const k = al.e ?? 1;
          const ox = (al.dx || 0) / 100 * hw * 2;
          const oy = (al.dy || 0) / 100 * hh * 2;
          g.save();
          if (node.ci) {
            g.beginPath();
            g.arc(p.x, p.y, Math.min(hw, hh), 0, Math.PI * 2);
          } else shape();
          g.clip();
          g.drawImage(img, p.x - hw * k + ox, p.y - hh * k + oy, hw * 2 * k, hh * 2 * k);
          g.restore();
        }
      }
      if (shading3D() && !box && !glBody && !donut && typeof g.createRadialGradient === "function") {
        const light = g.createRadialGradient(p.x - r * 0.35, p.y - r * 0.4, r * 0.05, p.x, p.y, r);
        light.addColorStop(0, "rgba(255,255,255,0.55)");
        light.addColorStop(0.35, "rgba(255,255,255,0.12)");
        light.addColorStop(0.75, "rgba(0,0,0,0.06)");
        light.addColorStop(1, "rgba(0,0,0,0.38)");
        shape();
        g.fillStyle = light;
        g.fill();
      }
      if (node.fi && node.fi.t != null) {
        const ch = typeof node.fi.t === "number" ? String.fromCodePoint(node.fi.t) : String(node.fi.t);
        const al = align(node.fi.t);
        g.fillStyle = node.fi.c || "#000";
        g.font = `${Math.min(hw, hh) * 1.1 * (al.e ?? 1)}px ${node.fi.ff || chartOptions.iconFontFamily || "sans-serif"}`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(ch, p.x + (al.dx || 0) / 100 * hw * 2, p.y + (al.dy || 0) / 100 * hh * 2);
      }
      if (node.re && box) {
        g.fillStyle = "#ffffff";
        g.strokeStyle = "#616161";
        g.lineWidth = 1;
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([dx, dy]) => {
          g.beginPath();
          g.rect(p.x + dx * hw - 4, p.y + dy * hh - 4, 8, 8);
          g.fill();
          g.stroke();
        });
      }
      const drawGlyphs = () => {
        const list = asList5(node.g).slice();
        const counter = comboCounterGlyph(node);
        if (counter) list.push(counter);
        list.forEach((glyph, i) => {
          if (!glyph) return;
          const at = glyphPosition(glyph, i, p, box ? Math.hypot(hw, hh) * 0.75 : r, s);
          drawGlyph(g, glyph, at.x, at.y, Math.min(hw, hh) * 0.32 * (glyph.e || 1), env);
        });
      };
      const edgePad = Math.max(lw, (rawNode.bw ?? DEFAULT_BORDER_WIDTH) * (rawNode.e || 1) * s);
      const drawLabels = () => {
        const one = Array.isArray(node.t) && node.t.length === 1 ? node.t[0] : node.t;
        const simple = one && typeof one === "object" && one.fs === "auto" && !one.position && !one.fi && !one.padding && !one.b;
        if (node.t != null && typeof node.t === "object" && !simple) {
          const boxes = drawLabelObjects(g, node, p, { w: hw, h: hh }, s, env, edgePad);
          if (g === ctx) labelBoxes.set(node.id, boxes);
          return;
        }
        if (simple) node = { ...node, fc: one.fc ?? node.fc, fb: one.fb ?? node.fb, ff: one.ff ?? node.ff, fbc: one.fbc ?? node.fbc, t: one.t };
        const label = env.truncate(labelText(node));
        if (!label) return;
        const family = node.ff || chartOptions.fontFamily || "sans-serif";
        const offset = (chartOptions.labelOffset || 0) * s;
        const below = node.tc === false || node.tc === void 0 && node.u;
        if (below) {
          drawTextBox(g, label, p.x, p.y + hh + edgePad + (node.fs || 14) * s * 0.6 + offset, { fs: node.fs || 14, fc: node.fc || "#000", fbc: node.fbc, ff: family, fb: node.fb }, s, env);
          return;
        }
        let lines;
        let fontPx;
        if (node.fs) {
          lines = label.split(/\r\n|\r|\n/);
          fontPx = node.fs * s;
        } else ({ lines, fontPx } = fitLabel(g, label, Math.min(hw, hh), family));
        if (fontPx < MIN_LABEL_PX) return;
        g.font = `${node.fb ? "bold " : ""}${fontPx}px ${family}`;
        if (node.fbc) {
          const wMax = Math.max(...lines.map((l) => g.measureText(l).width));
          const hTot = lines.length * LABEL_LINE_ADVANCE * fontPx;
          g.fillStyle = node.fbc;
          g.fillRect(p.x - wMax / 2 - 2, p.y - hTot / 2 + offset, wMax + 4, hTot);
        }
        g.fillStyle = node.fc || (isComboNode(node) ? "#37474f" : "#000000");
        g.textAlign = "center";
        g.textBaseline = "alphabetic";
        const top = -lines.length * LABEL_BLOCK_LINE / 2 + LABEL_BASELINE;
        lines.forEach((line, i) => g.fillText(line, p.x, p.y + (top + i * LABEL_LINE_ADVANCE) * fontPx + offset));
      };
      const labels = !is3D() || selected || r >= labelMin3D() ? drawLabels : () => {
      };
      if (chartOptions.legacyGlyphAndLabelOrdering === false) {
        labels();
        drawGlyphs();
      } else {
        drawGlyphs();
        labels();
      }
      if (node.bu) {
        const dir = COMPASS[node.bu.p || "ne"];
        drawBubble(g, node.bu, p.x + dir[0] * hw, p.y + dir[1] * hh, s, env);
      }
      g.globalAlpha = 1;
    }
    function hitTest(sx, sy) {
      const size = viewSize();
      const visible = visibleIds();
      let best = null;
      let bestD = Infinity;
      visible.forEach((id) => {
        const node = nodes[id];
        if (isComboNode(node) && node._combo.open) return;
        const p = placeNode(node, view, size);
        if (!p) return;
        const inside = isBox(node) ? Math.abs(p.x - sx) <= p.hw && Math.abs(p.y - sy) <= p.hh : Math.hypot(p.x - sx, p.y - sy) <= p.r;
        const d = is3D() ? p.depth : Math.hypot(p.x - sx, p.y - sy);
        if (inside && d < bestD) {
          bestD = d;
          best = id;
        }
      });
      if (best) return best;
      let linkHit = null;
      let linkD = 6;
      Object.values(links).forEach((link) => {
        if (link.hi || !nodes[link.id1] || !nodes[link.id2]) return;
        const e1 = visibleEnd(nodes, link.id1);
        const e2 = visibleEnd(nodes, link.id2);
        if (e1 === e2 || !isNodeVisible(nodes, e1) || !isNodeVisible(nodes, e2)) return;
        const a = placeNode(nodes[e1], view, size);
        const b = placeNode(nodes[e2], view, size);
        if (!a || !b) return;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((sx - a.x) * dx + (sy - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(a.x + t * dx - sx, a.y + t * dy - sy);
        if (d < linkD) {
          linkD = d;
          linkHit = link.id;
        }
      });
      if (linkHit) return linkHit;
      visible.forEach((id) => {
        const node = nodes[id];
        if (!(isComboNode(node) && node._combo.open)) return;
        const p = placeNode(node, view, size);
        if (p && Math.hypot(p.x - sx, p.y - sy) <= p.r) best = id;
      });
      return best;
    }
    let viewAnim = null;
    const MAX_ZOOM = 16;
    const clampZoom = (z) => Math.min(Math.max(z, chartOptions.minZoom ?? 0.05), MAX_ZOOM);
    function setView(rawTarget, opts = {}) {
      const { camera: camTo, ...target } = { ...rawTarget, zoom: clampZoom(rawTarget.zoom) };
      if (viewAnim) {
        cancelAnimationFrame(viewAnim.raf);
        viewAnim.resolve();
        viewAnim = null;
      }
      if (!opts.animate) {
        if (camTo) camera.set(camTo);
        Object.assign(view, target);
        render();
        events.emit("view-change");
        return Promise.resolve();
      }
      const from = { ...view };
      const camFrom = camera.state;
      const time = opts.time ?? 250;
      const start = performance.now();
      return new Promise((resolve) => {
        viewAnim = { resolve, raf: 0 };
        const frame = (now) => {
          const k = Math.min(1, Math.max(0, (now - start) / time));
          const e = k * k * (3 - 2 * k);
          view.zoom = from.zoom * Math.pow(target.zoom / from.zoom, e);
          view.panX = from.panX + (target.panX - from.panX) * e;
          view.panY = from.panY + (target.panY - from.panY) * e;
          if (camTo) {
            const step = {};
            Object.keys(camTo).forEach((k2) => {
              if (Number.isFinite(camTo[k2])) step[k2] = camFrom[k2] + (camTo[k2] - camFrom[k2]) * e;
            });
            camera.set(step);
          }
          render();
          if (k < 1) viewAnim.raf = requestAnimationFrame(frame);
          else {
            viewAnim = null;
            events.emit("view-change");
            resolve();
          }
        };
        viewAnim.raf = requestAnimationFrame(frame);
      });
    }
    function fitTo(ids, opts, heightOnly = false) {
      if (mapMode.isShown()) {
        mapMode.fit();
        return Promise.resolve();
      }
      return setView(fitView(ids.length ? ids : visibleIds(), viewSize(), heightOnly, true), opts);
    }
    const ORBIT_STEP = Math.PI / 8;
    function orbitStep(direction) {
      const d = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[direction];
      if (!d) return Promise.resolve();
      const c = camera.state;
      return setView({ ...view, camera: { yaw: c.yaw + d[0] * ORBIT_STEP, pitch: c.pitch + d[1] * ORBIT_STEP } }, { animate: true, time: 200 });
    }
    function zoomAround(sx, sy, factor, opts) {
      const before = toWorld(sx, sy);
      const zoom = clampZoom(view.zoom * factor);
      const size = viewSize();
      const panX = (sx - size.w / 2) / zoom - before.x;
      const panY = (sy - size.h / 2) / zoom - before.y;
      return setView({ zoom, panX, panY }, opts);
    }
    function afterMove(node) {
      if (isComboNode(node)) syncChildren(nodes, node.id);
      const parent = nodes[node.parentId];
      if (parent && isComboNode(parent) && parent._combo.offsets[node.id]) {
        Object.assign(parent._combo.offsets[node.id], comboOffset(parent, node));
      }
    }
    let animationQueue = Promise.resolve();
    function animateProperties(items, opts = {}) {
      const settings = { time: 500, queue: true, easing: "linear", ...opts };
      if (!settings.queue) return runAnimation(items, settings);
      const run = animationQueue.then(() => runAnimation(items, settings));
      animationQueue = run.catch(() => {
      });
      return run;
    }
    function runAnimation(items, settings) {
      const list = asList5(items);
      const startAt = performance.now();
      const tweens = list.map((update) => {
        const target = update && (nodes[update.id] || links[update.id]);
        if (!target) return null;
        const numeric = {};
        ["e", "w", "x", "y", "z"].forEach((key) => {
          if (typeof update[key] === "number") numeric[key] = { from: target[key] ?? (key === "e" || key === "w" ? 1 : 0), to: update[key] };
        });
        Object.keys(update).forEach((key) => {
          if (key === "id" || key in numeric) return;
          target[key] = update[key];
        });
        return { target, numeric };
      }).filter(Boolean);
      return new Promise((resolve, reject) => {
        function frame(now) {
          try {
            step(now);
          } catch (err) {
            reject(err);
          }
        }
        function step(now) {
          const t = settings.time > 0 ? Math.min(1, Math.max(0, (now - startAt) / settings.time)) : 1;
          const ease = settings.easing === "cubic" ? t * t * (3 - 2 * t) : t;
          tweens.forEach(({ target, numeric }) => {
            Object.keys(numeric).forEach((key) => {
              const { from, to } = numeric[key];
              target[key] = from + (to - from) * ease;
            });
            if (target.type !== "link") afterMove(target);
          });
          render();
          if (t < 1) requestAnimationFrame(frame);
          else resolve();
        }
        requestAnimationFrame(frame);
      });
    }
    function moveNodes(targets, opts = {}) {
      const updates = Object.keys(targets).map((id) => {
        const u = { id, x: targets[id].x, y: targets[id].y };
        if (typeof targets[id].z === "number") u.z = targets[id].z;
        return u;
      });
      if (opts.animate === false) {
        updates.forEach((u) => {
          Object.assign(nodes[u.id], u);
          afterMove(nodes[u.id]);
        });
        render();
        return Promise.resolve();
      }
      return runAnimation(updates, { time: opts.time ?? 500, easing: opts.easing || "cubic" });
    }
    function labelSubItem(id, x, y) {
      const hit = (labelBoxes.get(id) || []).filter((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h).pop();
      return hit ? { type: "label", index: hit.index } : {};
    }
    function pointerProps(evt, id) {
      const rect = canvas.getBoundingClientRect();
      return {
        id: id ?? null,
        x: evt.clientX - rect.left,
        y: evt.clientY - rect.top,
        button: evt.button ?? 0,
        pointerType: evt.pointerType || "mouse",
        pointerId: evt.pointerId ?? 1,
        subItem: id ? labelSubItem(id, evt.clientX - rect.left, evt.clientY - rect.top) : {},
        modifierKeys: { alt: evt.altKey, ctrl: evt.ctrlKey, meta: evt.metaKey, shift: evt.shiftKey, consistentCtrl: navigator.platform?.startsWith("Mac") ? evt.metaKey : evt.ctrlKey }
      };
    }
    function setSelection(ids, fromUser) {
      const next = asList5(ids).filter((id) => nodes[id] || links[id]);
      const same = next.length === selection.length && next.every((id, i) => id === selection[i]);
      selection = next;
      render();
      if (fromUser && !same) events.emit("selection-change");
    }
    canvas.addEventListener("pointerdown", (evt) => {
      if (destroyed) return;
      canvas.focus({ preventScroll: true });
      const rect = canvas.getBoundingClientRect();
      const sx = evt.clientX - rect.left;
      const sy = evt.clientY - rect.top;
      if (!mapMode.isShown() && !locked) {
        const button = hitButton(navigationLayout(viewSize(), chartOptions), sx, sy);
        if (button) {
          if (button.id === "in" || button.id === "out" || button.id === "fit") api.zoom(button.id, { animate: true, time: 200 });
          else if (is3D()) orbitStep(button.id);
          else api.pan(button.id, { animate: true, time: 200 });
          return;
        }
        const ov = overviewBox || overviewLayout(viewSize(), chartOptions, overviewOpen);
        if (ov && sx >= ov.x && sx <= ov.x + ov.w && sy >= ov.y && sy <= ov.y + ov.h) {
          if (!ov.open) overviewOpen = true;
          else if (ov.toWorld) {
            const c = ov.toWorld(sx, sy);
            setView({ zoom: view.zoom, panX: -c.x, panY: -c.y }, { animate: true, time: 200 });
          }
          if (!ov.open) render();
          return;
        }
      }
      const id = hitTest(sx, sy);
      const props = pointerProps(evt, id);
      if (events.emit("pointer-down", props) || locked || evt.button === 2 && !is3D()) return;
      canvas.setPointerCapture(evt.pointerId);
      if (evt.button === 2) {
        gesture = { kind: "pan", id, x0: sx, y0: sy, x1: sx, y1: sy, moved: false, props, start: [], view: { ...view }, cam: camera.state, right: true };
        return;
      }
      if (pendingLink) {
        gesture = { kind: "createLink", source: pendingLink.source, x0: sx, y0: sy, x1: sx, y1: sy, moved: false };
        return;
      }
      const node = id && nodes[id];
      if (id) {
        const additive = props.modifierKeys.shift || props.modifierKeys.consistentCtrl;
        if (additive) setSelection(selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id], true);
        else if (!selection.includes(id)) setSelection([id], true);
      }
      const dragLinks = !chartOptions.drag || chartOptions.drag.links !== false;
      let kind;
      if (node) kind = "node";
      else if (id && dragLinks) kind = "node";
      else if (is3D() && !evt.altKey) kind = evt.shiftKey ? "pan" : "orbit";
      else kind = chartOptions.handMode || mapMode.isShown() ? "pan" : "marquee";
      let dragged = [];
      if (kind === "node") {
        const base2 = node ? selection.includes(id) ? selection : [id] : [links[id].id1, links[id].id2];
        dragged = base2.filter((n) => nodes[n] && isNodeVisible(nodes, n));
      }
      gesture = {
        kind,
        id,
        x0: sx,
        y0: sy,
        x1: sx,
        y1: sy,
        moved: false,
        props,
        start: dragged.map((n) => {
          const s = { id: n, x: nodes[n].x || 0, y: nodes[n].y || 0 };
          const p = is3D() && placeNode(nodes[n]);
          if (p) Object.assign(s, { offX: p.x - sx, offY: p.y - sy, depth: p.depth });
          return s;
        }),
        view: { ...view },
        cam: camera.state
      };
    });
    let hoverTimer = null;
    canvas.addEventListener("pointermove", (evt) => {
      if (destroyed) return;
      const rect = canvas.getBoundingClientRect();
      const sx = evt.clientX - rect.left;
      const sy = evt.clientY - rect.top;
      if (!gesture) {
        const id = hitTest(sx, sy);
        if (id !== hoverId) {
          hoverId = id;
          canvas.style.cursor = id ? "pointer" : "";
          const props = pointerProps(evt, id);
          if (chartOptions.truncateLabels) render();
          clearTimeout(hoverTimer);
          const delay = chartOptions.hover ?? 150;
          if (delay > 0) hoverTimer = setTimeout(() => {
            if (hoverId === id) events.emit("hover", props);
          }, delay);
          else events.emit("hover", props);
        }
        if (events.has("pointer-move")) events.emit("pointer-move", pointerProps(evt, id));
        return;
      }
      if (!gesture.moved && Math.hypot(sx - gesture.x0, sy - gesture.y0) < 3) return;
      if (!gesture.moved) {
        gesture.moved = true;
        if (gesture.kind !== "createLink" && events.emit("drag-start", { ...gesture.props, type: gesture.kind === "node" ? "move" : gesture.kind })) {
          gesture = null;
          return;
        }
      }
      gesture.x1 = sx;
      gesture.y1 = sy;
      if (gesture.kind === "node" && !mapMode.isShown() && chartOptions.dragPan !== false && chartOptions.panAtBoundary !== false) {
        const edge = 24;
        const size = viewSize();
        const px = sx < edge ? 10 : sx > size.w - edge ? -10 : 0;
        const py = sy < edge ? 10 : sy > size.h - edge ? -10 : 0;
        if (px || py) {
          view.panX += px / view.zoom;
          view.panY += py / view.zoom;
          gesture.x0 += px;
          gesture.y0 += py;
          events.emit("view-change");
        }
      }
      const dx = sx - gesture.x0;
      const dy = sy - gesture.y0;
      if (gesture.kind === "node") {
        gesture.start.forEach((s) => {
          const n = nodes[s.id];
          if (!n) return;
          if (mapMode.isShown()) {
            if (!n.pos) return;
            const p = mapMode.project({ pos: n.pos }) || { x: sx, y: sy };
            mapMode.moveNodeTo(n, p.x + evt.movementX, p.y + evt.movementY);
          } else if (is3D() && s.depth !== void 0) {
            const w = camera.unproject(sx + s.offX, sy + s.offY, s.depth, view, viewSize());
            n.x = w.x;
            n.y = w.y;
            n.z = w.z;
            afterMove(n);
          } else {
            n.x = s.x + dx / view.zoom;
            n.y = s.y + dy / view.zoom;
            afterMove(n);
          }
        });
        render();
      } else if (gesture.kind === "pan") {
        if (mapMode.isShown()) mapMode.panBy(evt.movementX, evt.movementY);
        else {
          view.panX = gesture.view.panX + dx / view.zoom;
          view.panY = gesture.view.panY + dy / view.zoom;
          render();
        }
      } else if (gesture.kind === "orbit") {
        camera.set(gesture.cam);
        camera.orbit(dx, dy);
        render();
      } else {
        render();
      }
      events.emit("drag-move", { ...pointerProps(evt, gesture.id), type: gesture.kind });
    });
    function endGesture(evt) {
      if (!gesture) return;
      const g = gesture;
      gesture = null;
      const rect = canvas.getBoundingClientRect();
      const sx = evt.clientX - rect.left;
      const sy = evt.clientY - rect.top;
      const target = hitTest(sx, sy);
      const props = pointerProps(evt, target);
      if (g.kind === "createLink") {
        const done = pendingLink;
        pendingLink = null;
        const ok = target && nodes[target] && target !== done.source;
        if (ok) {
          links[done.linkId] = { type: "link", id: done.linkId, id1: done.source, id2: target, c: "#555", w: 2, ...done.style || {} };
          changed();
        } else render();
        done.resolve(ok ? target : null);
        return;
      }
      if (g.moved) {
        if (g.kind === "marquee") {
          const [x0, x1] = [Math.min(g.x0, g.x1), Math.max(g.x0, g.x1)];
          const [y0, y1] = [Math.min(g.y0, g.y1), Math.max(g.y0, g.y1)];
          const inside = visibleIds().filter((id) => {
            const p = placeNode(nodes[id]);
            return p && p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
          });
          const mode = chartOptions.marqueeLinkSelection || "centre";
          const inRect = (q) => q && q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1;
          if (mode !== "off") {
            Object.values(links).forEach((l) => {
              if (l.hi || !isNodeVisible(nodes, l.id1) || !isNodeVisible(nodes, l.id2)) return;
              const a = placeNode(nodes[l.id1]);
              const b = placeNode(nodes[l.id2]);
              if (!a || !b) return;
              const ok = mode === "ends" ? inRect(a) && inRect(b) : inRect({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
              if (ok) inside.push(l.id);
            });
          }
          const additive = props.modifierKeys.shift || props.modifierKeys.consistentCtrl;
          setSelection(additive ? [.../* @__PURE__ */ new Set([...selection, ...inside])] : inside, true);
        }
        if (g.kind === "pan" || g.kind === "orbit") events.emit("view-change");
        if (g.kind === "node" && target && !g.start.some((s) => s.id === target)) events.emit("drag-over", { ...props, type: "move" });
        if (g.kind === "node") events.emit("prechange", { type: "move" });
        events.emit("drag-end", { ...props, type: g.kind === "node" ? "move" : g.kind });
        if (g.kind === "node") graphFacade.reload();
        render();
      } else if (!g.right) {
        if (!events.emit("click", props) && !target && !locked) setSelection([], true);
      }
      events.emit("pointer-up", props);
    }
    canvas.addEventListener("pointerup", endGesture);
    canvas.addEventListener("pointercancel", endGesture);
    canvas.addEventListener("dblclick", (evt) => {
      if (destroyed) return;
      const rect = canvas.getBoundingClientRect();
      const id = hitTest(evt.clientX - rect.left, evt.clientY - rect.top);
      const props = pointerProps(evt, id);
      if (events.emit("double-click", props) || locked) return;
      if (id && isComboNode(nodes[id])) {
        if (nodes[id]._combo.open) combos.api.close(id);
        else combos.api.open(id);
      } else if (!id) {
        zoomAround(props.x, props.y, 1.6, { animate: true, time: 200 });
      }
    });
    canvas.addEventListener("contextmenu", (evt) => {
      const rect = canvas.getBoundingClientRect();
      const id = hitTest(evt.clientX - rect.left, evt.clientY - rect.top);
      if (events.emit("context-menu", pointerProps(evt, id)) || is3D()) evt.preventDefault();
    });
    canvas.addEventListener("wheel", (evt) => {
      if (destroyed) return;
      const props = { ...pointerProps(evt, null), deltaX: evt.deltaX, deltaY: evt.deltaY, deltaZ: evt.deltaZ };
      if (events.emit("wheel", props) || locked) return;
      if (chartOptions.navigation && chartOptions.navigation.wheel === false) return;
      evt.preventDefault();
      if (mapMode.isShown()) {
        mapMode.zoomAt(props.x, props.y, evt.deltaY);
        return;
      }
      zoomAround(props.x, props.y, Math.pow(1.0015, -evt.deltaY), {});
    }, { passive: false });
    const keyProps = (evt) => ({
      keyCode: evt.keyCode,
      key: evt.key,
      code: evt.code,
      modifierKeys: { alt: evt.altKey, ctrl: evt.ctrlKey, meta: evt.metaKey, shift: evt.shiftKey, consistentCtrl: evt.ctrlKey || evt.metaKey }
    });
    canvas.addEventListener("keydown", (evt) => {
      if (events.emit("key-down", keyProps(evt))) {
        evt.preventDefault();
        return;
      }
      if (locked) return;
      const panBy = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[evt.key];
      if (panBy) {
        evt.preventDefault();
        setView({ zoom: view.zoom, panX: view.panX + panBy[0] / view.zoom, panY: view.panY + panBy[1] / view.zoom });
      } else if ((evt.key === "Delete" || evt.key === "Backspace") && selection.length && events.has("delete")) {
        events.emit("delete");
      }
    });
    canvas.addEventListener("keyup", (evt) => {
      if (events.emit("key-up", keyProps(evt))) evt.preventDefault();
    });
    let resizeRaf = null;
    const onResize = () => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(render);
    };
    window.addEventListener("resize", onResize);
    let pingRaf = null;
    function tickPings() {
      const now = performance.now();
      pings = pings.filter((p) => {
        if (now - p.start < p.time * p.repeat) return true;
        p.resolve();
        return false;
      });
      render();
      pingRaf = pings.length ? requestAnimationFrame(tickPings) : null;
    }
    function exportView(mode, w, h) {
      const size = viewSize();
      if (mode === "chart" || mode === "exact") return fitView(visibleIds(), { w, h });
      if (mode === "oneToOne") return { ...view, zoom: 1 };
      const s = Math.min(w / size.w, h / size.h);
      return { zoom: view.zoom * s, panX: view.panX, panY: view.panY };
    }
    function renderOffscreen(width, height, mode, withSelection, extra = {}) {
      const size = viewSize();
      const w = Math.max(1, Math.round(width || size.w));
      const h = Math.max(1, Math.round(height || size.h));
      let v;
      if (mode === "chart" || mode === "exact") v = fitView(visibleIds(), { w, h });
      else if (mode === "oneToOne") v = { ...view, zoom: 1 };
      else {
        const s = Math.min(w / size.w, h / size.h);
        v = { zoom: view.zoom * s, panX: view.panX, panY: view.panY };
      }
      const off = document.createElement("canvas");
      off.width = w;
      off.height = h;
      const g = off.getContext("2d");
      drawScene(g, { w, h }, v, { selection: withSelection, overlays: false, ...extra });
      return { canvas: off, w, h, v };
    }
    function exportSize(opts) {
      const size = viewSize();
      if (opts.fitTo && typeof opts.fitTo === "object") {
        const { width, height } = opts.fitTo;
        const aspect = size.w / size.h;
        if (width && height) return { w: width, h: height };
        if (width) return { w: width, h: width / aspect };
        if (height) return { w: height * aspect, h: height };
      }
      if (opts.fitTo === "page") return { w: 595, h: 842 };
      return size;
    }
    function imageUrls() {
      const urls = [];
      [...Object.values(nodes), ...Object.values(links)].forEach((item) => {
        if (item.u) urls.push(item.u);
        asList5(item.g).forEach((gl2) => gl2 && gl2.u && urls.push(gl2.u));
      });
      if (chartOptions.watermark && chartOptions.watermark.u) urls.push(chartOptions.watermark.u);
      if (chartOptions.logo && chartOptions.logo.u) urls.push(chartOptions.logo.u);
      return urls;
    }
    const toBlob = (c, type, quality) => new Promise((resolve) => c.toBlob(resolve, type, quality));
    const api = {
      load(data) {
        const indexed = indexItems(data);
        nodes = indexed.nodes;
        links = indexed.links;
        selection = [];
        changed();
        return Promise.resolve();
      },
      merge(items) {
        const indexed = indexItems(items);
        Object.values(indexed.nodes).forEach((n) => {
          nodes[n.id] = { ...nodes[n.id] || {}, ...n };
        });
        Object.values(indexed.links).forEach((l) => {
          links[l.id] = { ...links[l.id] || {}, ...l };
        });
        changed();
        return Promise.resolve();
      },
      expand(items, opts = {}) {
        const indexed = indexItems(items);
        Object.values(indexed.nodes).forEach((n) => {
          if (nodes[n.id] || typeof n.x === "number") return;
          const neighbour = Object.values(indexed.links).map((l) => l.id1 === n.id ? l.id2 : l.id2 === n.id ? l.id1 : null).find((id) => id && nodes[id]);
          const at = neighbour ? nodes[neighbour] : { x: 0, y: 0 };
          n.x = (at.x || 0) + (Math.random() - 0.5) * DEFAULT_NODE_RADIUS * 4;
          n.y = (at.y || 0) + (Math.random() - 0.5) * DEFAULT_NODE_RADIUS * 4;
        });
        const existing = new Set(Object.keys(nodes));
        return api.merge(items).then(() => {
          const layout = opts.layout || {};
          const name = layout.name || "organic";
          const fix = layout.fix || "adaptive";
          let fixed;
          if (fix !== "adaptive" && name === "organic") {
            const touched = /* @__PURE__ */ new Set();
            Object.values(indexed.links).forEach((l) => {
              if (existing.has(l.id1) && !existing.has(l.id2)) touched.add(l.id1);
              if (existing.has(l.id2) && !existing.has(l.id1)) touched.add(l.id2);
              if (existing.has(l.id1) && existing.has(l.id2) && !links[l.id]) {
                touched.add(l.id1);
                touched.add(l.id2);
              }
            });
            const all = [...existing].filter((id) => nodes[id]);
            fixed = fix === "all" ? all : fix === "adjacent" ? all.filter((id) => touched.has(id)) : fix === "nonadjacent" ? all.filter((id) => !touched.has(id)) : [];
          }
          return api.layout(name, {
            mode: "adaptive",
            ...layout,
            ...fixed ? { fixed, mode: fixed.length ? "adaptive" : "full" } : {},
            animate: opts.animate,
            time: opts.time,
            fit: layout.fit ?? true
          });
        });
      },
      removeItem(ids) {
        asList5(ids).forEach((id) => {
          if (links[id]) {
            delete links[id];
            return;
          }
          if (!nodes[id]) return;
          const gone = [id, ...isComboNode(nodes[id]) ? descendants(nodes, id) : []];
          const parent = nodes[nodes[id].parentId];
          if (parent && isComboNode(parent)) delete parent._combo.offsets[id];
          gone.forEach((n) => delete nodes[n]);
          Object.values(links).forEach((l) => {
            if (!nodes[l.id1] || !nodes[l.id2]) delete links[l.id];
          });
        });
        selection = selection.filter((id) => nodes[id] || links[id]);
        changed();
      },
      setItem(item) {
        if (!item || item.id == null) return Promise.reject(new Error("setItem: item must have an id"));
        if (item.type === "link") {
          if (!nodes[item.id1] || !nodes[item.id2]) return Promise.reject(new Error(`setItem: link ${item.id} refers to a missing node`));
          links[item.id] = { ...item };
        } else {
          const old = nodes[item.id];
          nodes[item.id] = { type: "node", ...item, ...old && old._combo ? { _combo: old._combo } : {} };
        }
        changed();
        return Promise.resolve();
      },
      getItem(id) {
        const one = (i) => nodes[i] || links[i] || null;
        return Array.isArray(id) ? id.map(one) : one(id);
      },
      clear() {
        nodes = {};
        links = {};
        selection = [];
        changed();
      },
      serialize() {
        const strip = (item) => {
          const copy = clone2(item);
          delete copy._bg;
          return copy;
        };
        return { type: "LinkChart", items: [...Object.values(nodes), ...Object.values(links)].map(strip) };
      },
      each(query, visit) {
        const type = query && query.type || "all";
        const scope = query && query.items || "toplevel";
        const keep = (item) => {
          if (scope === "underlying" && isComboNode(item)) return false;
          if (scope === "toplevel" && item.type !== "link" && item.parentId != null) return false;
          return true;
        };
        if (type !== "link") Object.values(nodes).filter(keep).forEach((n) => visit(n));
        if (type !== "node") Object.values(links).forEach((l) => visit(l));
      },
      graph: () => graphFacade,
      combo: () => comboApiWithPrechange,
      map: () => mapMode.api,
      selection(ids) {
        if (ids === void 0) return selection.slice();
        setSelection(ids, false);
        return selection.slice();
      },
      setProperties(props, useRegEx) {
        asList5(props).forEach((update) => {
          if (!update || update.id === void 0) return;
          let targets;
          if (useRegEx) {
            const re = new RegExp(update.id);
            targets = [...Object.values(nodes), ...Object.values(links)].filter((item) => re.test(item.id));
          } else {
            targets = [nodes[update.id] || links[update.id]].filter(Boolean);
            if (!targets.length && aggregates.has(update.id)) {
              const style = aggStyles.get(update.id) || {};
              Object.keys(update).forEach((key) => {
                if (key !== "id") style[key] = update[key] === null ? void 0 : update[key];
              });
              aggStyles.set(update.id, style);
            }
          }
          targets.forEach((target) => {
            Object.keys(update).forEach((key) => {
              if (key === "id") return;
              if (update[key] === null) delete target[key];
              else target[key] = update[key];
            });
            if (target.type !== "link" && ("x" in update || "y" in update)) afterMove(target);
          });
        });
        changed();
        return Promise.resolve();
      },
      animateProperties,
      hide(ids) {
        asList5(ids).forEach((id) => {
          const item = nodes[id] || links[id];
          if (item) item.hi = true;
        });
        changed();
        return Promise.resolve();
      },
      show(ids, showLinks = false) {
        const list = asList5(ids);
        list.forEach((id) => {
          const item = nodes[id] || links[id];
          if (item) delete item.hi;
        });
        if (showLinks) {
          const set = new Set(list);
          Object.values(links).forEach((l) => {
            if ((set.has(l.id1) || set.has(l.id2)) && !nodes[l.id1]?.hi && !nodes[l.id2]?.hi) delete l.hi;
          });
        }
        changed();
        return Promise.resolve();
      },
      filter(fn, opts = {}) {
        const type = opts.type || "node";
        const result = { shown: { nodes: [], links: [] }, hidden: { nodes: [], links: [] }, combos: { nodes: [], links: [] } };
        if (type !== "link") {
          Object.values(nodes).forEach((n) => {
            if (isComboNode(n)) return;
            if (fn(n)) delete n.hi;
            else n.hi = true;
          });
        }
        Object.values(links).forEach((l) => {
          const endsShown = !nodes[l.id1]?.hi && !nodes[l.id2]?.hi;
          const pass = type === "node" ? true : fn(l);
          if (pass && endsShown) delete l.hi;
          else l.hi = true;
        });
        if (opts.hideSingletons) {
          const linked = /* @__PURE__ */ new Set();
          Object.values(links).forEach((l) => {
            if (!l.hi) {
              linked.add(l.id1);
              linked.add(l.id2);
            }
          });
          Object.values(nodes).forEach((n) => {
            if (!isComboNode(n) && !n.hi && !linked.has(n.id)) n.hi = true;
          });
        }
        Object.values(nodes).forEach((n) => {
          if (!isComboNode(n)) result[n.hi ? "hidden" : "shown"].nodes.push(n.id);
        });
        Object.values(links).forEach((l) => result[l.hi ? "hidden" : "shown"].links.push(l.id));
        changed();
        return Promise.resolve(result);
      },
      foreground(fn, opts = {}) {
        const type = opts.type || "node";
        const result = { foreground: { nodes: [], links: [] }, background: { nodes: [], links: [] } };
        Object.values(nodes).forEach((n) => {
          const fg = type === "link" ? true : !!fn(n);
          if (fg) delete n._bg;
          else n._bg = true;
          result[fg ? "foreground" : "background"].nodes.push(n.id);
        });
        Object.values(links).forEach((l) => {
          const fg = type === "node" ? !nodes[l.id1]?._bg && !nodes[l.id2]?._bg : !!fn(l);
          if (fg) delete l._bg;
          else l._bg = true;
          result[fg ? "foreground" : "background"].links.push(l.id);
        });
        if (type === "link") {
          const keep = /* @__PURE__ */ new Set();
          Object.values(links).forEach((l) => {
            if (!l._bg) {
              keep.add(l.id1);
              keep.add(l.id2);
            }
          });
          result.foreground.nodes = [];
          result.background.nodes = [];
          Object.values(nodes).forEach((n) => {
            const fg = keep.has(n.id);
            if (fg) delete n._bg;
            else n._bg = true;
            result[fg ? "foreground" : "background"].nodes.push(n.id);
          });
        }
        render();
        return Promise.resolve(result);
      },
      ping(ids, opts = {}) {
        const list = asList5(ids).filter((id) => nodes[id]);
        const done = list.map((id) => new Promise((resolve) => {
          pings.push({
            id,
            start: performance.now(),
            resolve,
            c: opts.c || "#2196f3",
            r: opts.r ?? 80,
            w: opts.w ?? 20,
            lw: opts.lw ?? 4,
            time: opts.time ?? 800,
            repeat: Math.max(1, opts.repeat ?? 1)
          });
        }));
        if (!pingRaf && pings.length) pingRaf = requestAnimationFrame(tickPings);
        return Promise.all(done).then(() => void 0);
      },
      lock(val) {
        if (val !== void 0) {
          locked = !!val;
          canvas.style.cursor = locked ? chartOptions.lockCursor || "wait" : "";
        }
        return locked;
      },
      labelPosition(id) {
        const node = nodes[id];
        if (!node || !isNodeVisible(nodes, id) || !labelText(node)) return null;
        const p = placeNode(node);
        if (!p) return null;
        const fs = p.r * 0.36;
        ctx.font = `bold ${fs}px sans-serif`;
        const w = ctx.measureText(labelText(node)).width;
        return { x1: p.x - w / 2, x2: p.x + w / 2, y1: p.y - fs * 0.6, y2: p.y + fs * 0.6, fs };
      },
      getItemInfoAt(x, y) {
        const id = hitTest(x, y);
        return id ? { id, subItem: labelSubItem(id, x, y) } : void 0;
      },
      contains(shape) {
        const { x, y, w, h } = shape;
        return visibleIds().filter((id) => {
          const n = nodes[id];
          const dx = (n.x || 0) - x;
          const dy = (n.y || 0) - y;
          return shape.sh === "circle" ? dx * dx / (w / 2) ** 2 + dy * dy / (h / 2) ** 2 <= 1 : Math.abs(dx) <= w / 2 && Math.abs(dy) <= h / 2;
        });
      },
      /** 3D camera { yaw, pitch, focal } (radians, world units). Takes effect with options.view3d. */
      camera(next, opts = {}) {
        if (next && Number.isFinite(next.focal)) baseFocal = Math.max(1, next.focal);
        if (next !== void 0) setView({ ...view, camera: next }, opts);
        return camera.state;
      },
      viewCoordinates(x, y, z = 0) {
        if (!is3D()) return toScreen(x, y);
        const p = camera.project(x, y, z, view, viewSize());
        return p ? { x: p.x, y: p.y } : null;
      },
      // 3D: the world point under (x, y) on the plane through the orbit pivot.
      worldCoordinates(x, y) {
        return is3D() ? camera.unproject(x, y, 0, view, viewSize()) : toWorld(x, y);
      },
      viewOptions(next, transition = {}) {
        const size = viewSize();
        if (next === void 0) {
          return { zoom: view.zoom, offsetX: view.panX * view.zoom, offsetY: view.panY * view.zoom, width: size.w, height: size.h };
        }
        const zoom = next.zoom ?? view.zoom;
        const panX = next.offsetX !== void 0 ? next.offsetX / zoom : view.panX;
        const panY = next.offsetY !== void 0 ? next.offsetY / zoom : view.panY;
        return setView({ zoom, panX, panY }, transition);
      },
      zoom(how, opts = {}) {
        if (mapMode.isShown()) {
          if (how === "in") mapMode.zoomBy(1);
          else if (how === "out") mapMode.zoomBy(-1);
          else mapMode.fit();
          return Promise.resolve();
        }
        const size = viewSize();
        if (how === "fit") return fitTo(asList5(opts.ids).filter((id) => nodes[id]), opts);
        if (how === "height") return fitTo(asList5(opts.ids).filter((id) => nodes[id]), opts, true);
        if (how === "selection") {
          const ids = selection.filter((id) => nodes[id]);
          return ids.length ? fitTo(ids, opts) : Promise.resolve();
        }
        if (how === "in") return zoomAround(size.w / 2, size.h / 2, ZOOM_STEP, opts);
        if (how === "out") return zoomAround(size.w / 2, size.h / 2, 1 / ZOOM_STEP, opts);
        if (how === "one") return setView({ zoom: 1, panX: view.panX, panY: view.panY }, opts);
        if (typeof how === "number") return setView({ zoom: how, panX: view.panX, panY: view.panY }, opts);
        return Promise.reject(new Error(`zoom: unknown option ${how}`));
      },
      pan(direction, opts = {}) {
        const size = viewSize();
        const step = { up: [0, size.h / 3], down: [0, -size.h / 3], left: [size.w / 3, 0], right: [-size.w / 3, 0] }[direction];
        if (mapMode.isShown()) {
          if (step) mapMode.panBy(step[0], step[1]);
          return Promise.resolve();
        }
        if (step) return setView({ zoom: view.zoom, panX: view.panX + step[0] / view.zoom, panY: view.panY + step[1] / view.zoom }, opts);
        if (direction === "selection") {
          const ids = selection.filter((id) => nodes[id]);
          if (!ids.length) return Promise.resolve();
          if (is3D()) return setView({ zoom: view.zoom, panX: 0, panY: 0, camera: fitView3D(ids, viewSize(), false, true).camera }, opts);
          const b = boundsOf(ids);
          return setView({ zoom: view.zoom, panX: -(b.minX + b.maxX) / 2, panY: -(b.minY + b.maxY) / 2 }, opts);
        }
        return Promise.reject(new Error(`pan: unknown direction ${direction}`));
      },
      arrange(name, ids, opts = {}) {
        const work = {};
        Object.keys(nodes).forEach((id) => {
          work[id] = { ...nodes[id] };
        });
        try {
          arrangeNodes(name, work, links, asList5(ids), opts);
        } catch (err) {
          return Promise.reject(err);
        }
        const targets = {};
        asList5(ids).forEach((id) => {
          if (work[id]) targets[id] = work[id];
        });
        return moveNodes(targets, opts).then(() => opts.fit ? fitTo(Object.keys(targets), { animate: opts.animate !== false }) : void 0);
      },
      layout(name = "organic", opts = {}) {
        const ids = visibleIds().filter((id) => {
          const p = nodes[nodes[id].parentId];
          return !(p && isComboNode(p));
        });
        const work = {};
        ids.forEach((id) => {
          work[id] = { ...nodes[id] };
        });
        const routed = {};
        Object.values(links).forEach((l) => {
          if (l.hi || !nodes[l.id1] || !nodes[l.id2]) return;
          const a = visibleEnd(nodes, l.id1);
          const b = visibleEnd(nodes, l.id2);
          if (a !== b && work[a] && work[b]) routed[l.id] = { ...l, id1: a, id2: b };
        });
        events.emit("progress", { task: "layout", progress: 0 });
        const args = { dimensions: chartOptions.view3d ? 3 : 2, ...opts };
        const solve = () => {
          runLayout(name, work, routed, args);
          return work;
        };
        const finish = (placed) => {
          const live = {};
          Object.keys(placed).forEach((id) => {
            if (nodes[id]) live[id] = placed[id];
          });
          const axis = opts.orientation === "left" || opts.orientation === "right" ? "horizontal" : "vertical";
          const curved = opts.linkShape === "curved" && (name === "hierarchy" || name === "sequential");
          Object.keys(routed).forEach((lid) => {
            const link = links[lid];
            if (!link) return;
            if (curved) link._path = axis;
            else delete link._path;
            if (opts.straighten !== false) delete link.off;
          });
          const fit = opts.fit !== false;
          const animate = opts.animate !== false;
          return moveNodes(live, { animate, time: opts.time, easing: opts.easing }).then(() => {
            events.emit("progress", { task: "layout", progress: 1 });
            return fit ? fitTo(ids.filter((id) => nodes[id]), { animate, time: 300 }) : void 0;
          });
        };
        if (ids.length >= LAYOUT_WORKER_MIN_NODES && typeof Worker !== "undefined") {
          return runInWorker({ layout: name, nodes: work, links: routed, opts: args }).catch(() => solve()).then((placed) => destroyed ? void 0 : finish(placed));
        }
        try {
          solve();
        } catch (err) {
          return Promise.reject(err);
        }
        return finish(work);
      },
      createLink(id, linkId, opts = {}) {
        if (!nodes[id]) return Promise.reject(new Error(`createLink: no node ${id}`));
        if (pendingLink) pendingLink.resolve(null);
        return new Promise((resolve) => {
          pendingLink = { source: id, linkId, style: opts.style, resolve };
        });
      },
      getAggregateInfo(id) {
        const one = (i) => {
          const agg = aggregates.get(i);
          if (agg) {
            return { isAggregate: true, aggregateChildren: agg.children.slice(), aggregateDirection: agg.directed ? "both" : "none", aggregateByProp: void 0, parentAggregate: void 0 };
          }
          for (const [aggId, a] of aggregates) {
            if (a.children.includes(i)) return { isAggregate: false, parentAggregate: aggId };
          }
          return null;
        };
        return Array.isArray(id) ? id.map(one) : one(id);
      },
      async toDataURL(width, height, opts = {}) {
        await waitForImages(imageUrls());
        const { canvas: off } = renderOffscreen(width, height, opts.fit || "view", !!opts.selection, {
          logo: opts.logo !== false,
          watermark: opts.watermark !== false
        });
        return Promise.resolve(off.toDataURL("image/png"));
      },
      async export(opts = {}) {
        const type = (opts.type || "png").toLowerCase();
        const { w, h } = exportSize(opts);
        const mode = opts.extents === "chart" ? "chart" : "view";
        const warnings = [];
        let blob;
        const W = Math.max(1, Math.round(w));
        const H = Math.max(1, Math.round(h));
        const missing = await waitForImages(imageUrls());
        missing.forEach((url) => warnings.push({ type: "image", message: `Image not loaded, left out of export: ${url}` }));
        if (type === "svg") {
          const svg = createSvgContext(W, H, ctx);
          drawScene(svg, { w: W, h: H }, exportView(mode, W, H), { selection: false, overlays: false });
          warnings.push(...svg.warnings);
          blob = new Blob([svg.toSvg()], { type: "image/svg+xml" });
        } else if (type === "png" || type === "jpeg" || type === "jpg") {
          const { canvas: off } = renderOffscreen(w, h, mode, false);
          blob = await toBlob(off, type === "png" ? "image/png" : "image/jpeg", 0.92);
        } else if (type === "pdf") {
          const pdf = createPdfContext(W, H, ctx);
          drawScene(pdf, { w: W, h: H }, exportView(mode, W, H), { selection: false, overlays: false });
          const bytes = await pdf.toPdf();
          warnings.push(...pdf.warnings);
          blob = new Blob([bytes], { type: "application/pdf" });
        } else {
          throw new Error(`export: unsupported type ${opts.type}`);
        }
        return { url: URL.createObjectURL(blob), blob, warnings };
      },
      options(next) {
        if (next === void 0) return { ...chartOptions };
        chartOptions = { ...chartOptions, ...next };
        render();
        return Promise.resolve();
      },
      setContainer(element) {
        const target = typeof element === "string" ? document.getElementById(element) : element;
        if (mapMode.isShown()) mapMode.api.hide();
        if (gl) {
          gl.destroy();
          gl = null;
        }
        if (!target) {
          canvas.remove();
          return;
        }
        container = target;
        container.appendChild(canvas);
        render();
      },
      destroy() {
        if (destroyed) return;
        if (mapMode.isShown()) mapMode.api.hide();
        destroyed = true;
        window.removeEventListener("resize", onResize);
        if (pingRaf) cancelAnimationFrame(pingRaf);
        pings.forEach((p) => p.resolve());
        pings = [];
        if (pendingLink) {
          pendingLink.resolve(null);
          pendingLink = null;
        }
        clearTimeout(hoverTimer);
        if (gl) {
          gl.destroy();
          gl = null;
        }
        globals.renderers.delete(render);
        canvas.remove();
        events.clear();
        onDestroy();
        Object.keys(api).forEach((k) => {
          if (k === "destroy" || k === "toString") return;
          api[k] = () => {
            throw new Error("This chart has been destroyed");
          };
        });
      },
      on: events.on,
      off: events.off,
      bind: events.bind,
      unbind: events.unbind,
      toString: () => "[GraphNexus chart]"
    };
    globals.renderers.add(render);
    render();
    if (typeof location !== "undefined" && new URLSearchParams(location.search).has("debug")) {
      const registry = window.__gnCharts = window.__gnCharts || [];
      registry.push({
        container,
        labelOf: (id) => labelText(nodes[id]),
        nodeState: () => Object.values(nodes).map((node) => ({
          id: node.id,
          label: labelText(node),
          rawT: node.t,
          x: node.x,
          y: node.y,
          z: node.z,
          e: node.e || 1,
          selected: selection.includes(node.id),
          halo: !!(node.ha0 && node.ha0.c)
        })),
        view: () => ({ ...view }),
        selection: () => selection.slice()
      });
    }
    const PRECHANGE = {
      layout: "layout",
      merge: "merge",
      expand: "expand",
      hide: "hide",
      show: "show",
      setProperties: "properties",
      animateProperties: "properties",
      setItem: "properties",
      removeItem: "delete",
      arrange: "arrange",
      filter: "hide"
    };
    Object.entries(PRECHANGE).forEach(([key, type]) => {
      const fn = api[key];
      api[key] = (...args) => {
        events.emit("prechange", { type });
        return fn(...args);
      };
    });
    const COMBO_PRECHANGE = { combine: "combine", uncombine: "uncombine", open: "open", close: "close", transfer: "transfer", arrange: "arrange combo" };
    const comboApiWithPrechange = { ...combos.api };
    Object.entries(COMBO_PRECHANGE).forEach(([key, type]) => {
      comboApiWithPrechange[key] = (...args) => {
        events.emit("prechange", { type });
        return combos.api[key](...args);
      };
    });
    return api;
  }
  var components2 = {};
  var componentCounter = 0;
  function resolveElement(target) {
    if (typeof target === "string") {
      const el = document.getElementById(target);
      if (!el) throw new Error(`Cannot create component. No element with id "${target}" exists in the DOM`);
      return el;
    }
    if (target && target.nodeType === 1) return target;
    throw new Error("create: a container id or element is required");
  }
  function createOne(def) {
    const definition = typeof def === "string" || def && def.nodeType === 1 ? { container: def } : def || {};
    const element = resolveElement(definition.container ?? definition.element ?? definition.id);
    const type = definition.type || "chart";
    if (type !== "chart" && type !== "timebar" && type !== "timeline") throw new Error(`The type of component passed to create is not valid: ${type}`);
    let id = definition.id && typeof definition.id === "string" && definition.container ? definition.id : element.id;
    if (!id || components2[id]) id = `${type}-${++componentCounter}`;
    const onDestroy = () => {
      delete components2[id];
    };
    const component = type === "timebar" ? createTimebar(element, definition.options || {}) : type === "timeline" ? createTimeline({ container: element, options: definition.options || {} }) : createChart(element, definition.options || {}, onDestroy);
    if (type === "timebar" || type === "timeline") {
      const destroy = component.destroy;
      component.destroy = () => {
        destroy();
        onDestroy();
      };
    }
    components2[id] = component;
    return component;
  }
  function createTimeline2(definition) {
    if (definition && typeof definition === "object" && definition.nodeType !== 1) {
      return createOne({ ...definition, type: "timeline" });
    }
    return createOne({ container: definition, type: "timeline" });
  }
  function create(definitions) {
    return new Promise((resolve, reject) => {
      try {
        const wasArray = Array.isArray(definitions);
        const list = wasArray ? definitions : [definitions];
        if (list.length < 1) throw new Error("No definition passed to create");
        const made = list.map(createOne);
        resolve(wasArray ? made : made[0]);
      } catch (error) {
        reject(error);
      }
    });
  }
  var base = {
    create,
    createTimeline: (definition) => withCallbacks(createTimeline2(definition)),
    components: components2,
    callbacks: () => GraphNexus,
    coords(evt) {
      const target = evt.currentTarget && evt.currentTarget.getBoundingClientRect ? evt.currentTarget : evt.target;
      const rect = target.getBoundingClientRect();
      const point = evt.touches && evt.touches[0] ? evt.touches[0] : evt;
      return { x: point.clientX - rect.left, y: point.clientY - rect.top };
    },
    corsAdapter(adapter) {
      globals.corsAdapter = typeof adapter === "function" ? adapter : null;
    },
    dashedLineSupport: () => typeof CanvasRenderingContext2D !== "undefined" && "setLineDash" in CanvasRenderingContext2D.prototype,
    fullScreenCapable: () => typeof document !== "undefined" && !!document.fullscreenEnabled,
    getFontIcon(classes) {
      const el = document.createElement("i");
      el.className = classes;
      el.style.position = "absolute";
      el.style.visibility = "hidden";
      document.body.appendChild(el);
      const content = getComputedStyle(el, "::before").content;
      el.remove();
      const ch = content && content !== "none" ? content.replace(/^["']|["']$/g, "") : "";
      return ch ? ch.codePointAt(0) : 0;
    },
    getGraphEngine: (opts) => withCallbacks(createGraphEngine(opts)),
    info: () => ({ version: VERSION, mode: base.mode(), webgl: base.webGLSupport() }),
    /** 'auto' (WebGL for large charts), 'webgl' or 'canvas'. Returns the mode in effect. */
    mode(value) {
      if (value !== void 0) {
        if (!["auto", "webgl", "canvas"].includes(value)) throw new Error(`mode: expected 'auto', 'webgl' or 'canvas', got ${value}`);
        globals.mode = value === "webgl" && !base.webGLSupport() ? "canvas" : value;
        globals.renderers.forEach((fn) => fn());
      }
      return globals.mode;
    },
    paths(value) {
      if (value !== void 0) globals.paths = { ...globals.paths, ...value };
      return { ...globals.paths };
    },
    setSize(target, width, height) {
      if (!Number.isFinite(width) || !Number.isFinite(height)) {
        throw new Error("setSize: Invalid width or height value passed. Both parameters should be numbers.");
      }
      const el = resolveElement(target);
      el.style.width = `${width}px`;
      el.style.height = `${height}px`;
      window.dispatchEvent(new Event("resize"));
    },
    toggleFullScreen(element, handler) {
      const done = () => {
        if (typeof handler === "function") handler(!!document.fullscreenElement);
      };
      const p = document.fullscreenElement ? document.exitFullscreen() : resolveElement(element).requestFullscreen();
      Promise.resolve(p).then(done, done);
    },
    webGLSupport() {
      try {
        const c = document.createElement("canvas");
        return !!(c.getContext("webgl2") || c.getContext("webgl"));
      } catch {
        return false;
      }
    }
  };
  var ASYNC_METHODS = /* @__PURE__ */ new Set([
    "animateProperties",
    "arrange",
    "createLink",
    "expand",
    "export",
    "hide",
    "layout",
    "load",
    "merge",
    "options",
    "pan",
    "ping",
    "setItem",
    "setProperties",
    "show",
    "toDataURL",
    "viewOptions",
    "zoom",
    "range",
    "close",
    "combine",
    "open",
    "transfer",
    "uncombine",
    "betweenness",
    "closeness"
  ]);
  var FN_FIRST = /* @__PURE__ */ new Set(["filter", "foreground"]);
  var NESTED = /* @__PURE__ */ new Set(["graph", "combo", "map"]);
  var isTimelineComponent = (target) => isTimeline(target);
  function withCallbacks(target) {
    return new Proxy(target, {
      get(obj, key) {
        const value = obj[key];
        if (typeof value !== "function") return value;
        if (NESTED.has(key)) return (...args) => withCallbacks(value(...args));
        if (key === "create") {
          return (def, cb) => {
            const p = value(def).then((made) => Array.isArray(made) ? made.map(withCallbacks) : withCallbacks(made));
            if (typeof cb !== "function") return p;
            p.then((made) => cb(null, made), (err) => cb(err));
            return void 0;
          };
        }
        const isAsync = isTimelineComponent(target) ? key === "export" : ASYNC_METHODS.has(key) || FN_FIRST.has(key);
        if (!isAsync) return value;
        return (...args) => {
          const last = args[args.length - 1];
          const hasCb = typeof last === "function" && (!FN_FIRST.has(key) || args.length > 1);
          if (!hasCb) return value(...args);
          args.pop();
          Promise.resolve(value(...args)).then(
            (result) => last(result),
            (err) => setTimeout(() => {
              throw err;
            })
          );
          return void 0;
        };
      }
    });
  }
  var GraphNexus = withCallbacks(base);
  var graph_nexus_default = GraphNexus;

  // src/graph-nexus-umd.js
  var graph_nexus_umd_default = graph_nexus_default;
  return __toCommonJS(graph_nexus_umd_exports);
})();
GraphNexus = GraphNexus.default || GraphNexus; if (typeof window !== 'undefined') window.GraphNexus = GraphNexus;
