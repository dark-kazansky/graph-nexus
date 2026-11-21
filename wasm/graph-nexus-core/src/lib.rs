//! Graph Nexus WebAssembly core.
//!
//! Ports of the hot loops in `src/engine/layouts.js` (force-directed steps, 2D and 3D, exact
//! or Barnes-Hut repulsion) and `src/engine/graphEngine.js` (closeness, betweenness).
//!
//! Every function mirrors its JavaScript original operation for operation: same loop order,
//! same expression order, `x || 0.01` and `Math.min` / `Math.max` semantics, the same tree
//! build and traversal order. IEEE-754 doubles then give bit-identical results, which the
//! parity test (`tests/wasm-parity.mjs`) checks. Change both sides together.
//!
//! Memory: JavaScript allocates buffers with `alloc`, fills them, calls a function that works
//! in place, reads the results and frees with `dealloc`. Random numbers (only needed for
//! coincident points) come from the host's `env.random`, so seeded layouts keep their sequence.

use std::alloc::{alloc as raw_alloc, dealloc as raw_dealloc, Layout};
use std::slice;

#[link(wasm_import_module = "env")]
extern "C" {
    /// The layout's random source (Math.random or the seeded PRNG), supplied by JavaScript.
    fn random() -> f64;
}

#[inline]
fn rnd() -> f64 {
    unsafe { random() }
}

/// JavaScript `x || 0.01`: 0, -0 and NaN are falsy.
#[inline]
fn or01(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() { 0.01 } else { x }
}

/// JavaScript `Math.min(a, b)` (NaN wins).
#[inline]
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else if a < b { a } else { b }
}

/// JavaScript `Math.max(a, b)` (NaN wins).
#[inline]
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else if a > b { a } else { b }
}

/* ---------------------------------------------------------------- memory */

#[no_mangle]
pub extern "C" fn alloc(bytes: usize) -> *mut u8 {
    unsafe { raw_alloc(Layout::from_size_align_unchecked(bytes.max(8), 8)) }
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, bytes: usize) {
    raw_dealloc(ptr, Layout::from_size_align_unchecked(bytes.max(8), 8));
}

/* ---------------------------------------------------------- force layout */

const BH_THETA: f64 = 0.9;

/// One Barnes-Hut tree cell. Fields kept together (one cache line per cell in the traversal);
/// `cnt` is a float so 2D and 3D share the type (it only ever holds small whole numbers).
#[derive(Clone, Copy)]
struct Cell { ox: f64, oy: f64, oz: f64, size: f64, cnt: f64, mx: f64, my: f64, mz: f64, rs: f64, kid: i32, leaf: i32 }

impl Cell {
    fn new(ox: f64, oy: f64, oz: f64, size: f64) -> Cell {
        Cell { ox, oy, oz, size, cnt: 0.0, mx: 0.0, my: 0.0, mz: 0.0, rs: 0.0, kid: -1, leaf: -1 }
    }
}

/// Scratch reused across iterations (tree cells and traversal stack).
struct Tree { cells: Vec<Cell>, stack: Vec<usize> }

/// Barnes-Hut repulsion, 2D (quadtree). Mirrors `barnesHut` in layouts.js: same insertion,
/// split and traversal order, same arithmetic, so the forces are bit-identical.
fn barnes_hut_2d(t: &mut Tree, xs: &[f64], ys: &[f64], rad: &[f64], gap: f64, dx_out: &mut [f64], dy_out: &mut [f64]) {
    let n = xs.len();
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for i in 0..n {
        if xs[i] < min_x { min_x = xs[i]; }
        if xs[i] > max_x { max_x = xs[i]; }
        if ys[i] < min_y { min_y = ys[i]; }
        if ys[i] > max_y { max_y = ys[i]; }
    }
    let cells = &mut t.cells;
    cells.clear();
    cells.push(Cell::new(min_x, min_y, 0.0, js_max(js_max(max_x - min_x, max_y - min_y), 1.0) * 1.0001));
    let child_for = |c: &Cell, i: usize| -> usize {
        let h = c.size / 2.0;
        c.kid as usize + (if xs[i] >= c.ox + h { 1 } else { 0 }) + (if ys[i] >= c.oy + h { 2 } else { 0 })
    };
    for i in 0..n {
        let mut c = 0usize;
        let mut depth = 0;
        loop {
            {
                let cell = &mut cells[c];
                cell.mx = (cell.mx * cell.cnt + xs[i]) / (cell.cnt + 1.0);
                cell.my = (cell.my * cell.cnt + ys[i]) / (cell.cnt + 1.0);
                cell.rs += rad[i];
                cell.cnt += 1.0;
                if cell.cnt == 1.0 { cell.leaf = i as i32; break; }
            }
            if depth > 40 { break; } // coincident points stay lumped in one leaf
            if cells[c].kid < 0 {
                let (x0, y0, h) = (cells[c].ox, cells[c].oy, cells[c].size / 2.0);
                cells[c].kid = cells.len() as i32;
                for q in 0..4usize { cells.push(Cell::new(x0 + (q & 1) as f64 * h, y0 + (q >> 1) as f64 * h, 0.0, h)); }
                let old = cells[c].leaf;
                if old >= 0 {
                    cells[c].leaf = -1;
                    let o = old as usize;
                    let k = child_for(&cells[c], o);
                    let child = &mut cells[k];
                    child.mx = xs[o]; child.my = ys[o]; child.rs = rad[o]; child.cnt = 1.0; child.leaf = old;
                }
            }
            c = child_for(&cells[c], i);
            depth += 1;
        }
    }
    let theta2 = BH_THETA * BH_THETA;
    let stack = &mut t.stack;
    for i in 0..n {
        let (vx, vy, rv) = (xs[i], ys[i], rad[i]);
        let (mut fx, mut fy) = (0.0f64, 0.0f64);
        stack.clear();
        stack.push(0);
        while let Some(c) = stack.pop() {
            // SAFETY: indices come from the tree just built (root 0 and kid + 0..3, all pushed).
            let cell = unsafe { cells.get_unchecked(c) };
            let count = cell.cnt;
            if count == 0.0 || (count == 1.0 && cell.leaf == i as i32) { continue; }
            let mut dx = vx - cell.mx;
            let mut dy = vy - cell.my;
            let mut dist_sq = dx * dx + dy * dy;
            if cell.kid >= 0 && cell.size * cell.size > theta2 * dist_sq {
                let k = cell.kid as usize;
                stack.push(k); stack.push(k + 1); stack.push(k + 2); stack.push(k + 3);
                continue;
            }
            if dist_sq < 0.01 { dx = rnd() - 0.5; dy = rnd() - 0.5; dist_sq = 0.01; }
            let dist = dist_sq.sqrt();
            let kk = rv + cell.rs / count + gap;
            let force = ((kk * kk) / dist) * count;
            fx += (dx / dist) * force;
            fy += (dy / dist) * force;
        }
        dx_out[i] += fx;
        dy_out[i] += fy;
    }
}

/// Barnes-Hut repulsion, 3D (octree). Mirrors `barnesHut3D` in layouts.js.
fn barnes_hut_3d(t: &mut Tree, xs: &[f64], ys: &[f64], zs: &[f64], rad: &[f64], gap: f64, dx_out: &mut [f64], dy_out: &mut [f64], dz_out: &mut [f64]) {
    let n = xs.len();
    let (mut lo_x, mut lo_y, mut lo_z) = (f64::INFINITY, f64::INFINITY, f64::INFINITY);
    let (mut hi_x, mut hi_y, mut hi_z) = (f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for i in 0..n {
        if xs[i] < lo_x { lo_x = xs[i]; }
        if xs[i] > hi_x { hi_x = xs[i]; }
        if ys[i] < lo_y { lo_y = ys[i]; }
        if ys[i] > hi_y { hi_y = ys[i]; }
        if zs[i] < lo_z { lo_z = zs[i]; }
        if zs[i] > hi_z { hi_z = zs[i]; }
    }
    let cells = &mut t.cells;
    cells.clear();
    cells.push(Cell::new(lo_x, lo_y, lo_z, js_max(js_max(js_max(hi_x - lo_x, hi_y - lo_y), hi_z - lo_z), 1.0) * 1.0001));
    let child_for = |c: &Cell, i: usize| -> usize {
        let h = c.size / 2.0;
        c.kid as usize + (if xs[i] >= c.ox + h { 1 } else { 0 }) + (if ys[i] >= c.oy + h { 2 } else { 0 }) + (if zs[i] >= c.oz + h { 4 } else { 0 })
    };
    for i in 0..n {
        let mut c = 0usize;
        let mut depth = 0;
        loop {
            {
                let cell = &mut cells[c];
                let k = cell.cnt;
                cell.mx = (cell.mx * k + xs[i]) / (k + 1.0);
                cell.my = (cell.my * k + ys[i]) / (k + 1.0);
                cell.mz = (cell.mz * k + zs[i]) / (k + 1.0);
                cell.rs += rad[i];
                cell.cnt = k + 1.0;
                if k + 1.0 == 1.0 { cell.leaf = i as i32; break; }
            }
            if depth > 40 { break; } // coincident points stay lumped in one leaf
            if cells[c].kid < 0 {
                let (x, y, z, h) = (cells[c].ox, cells[c].oy, cells[c].oz, cells[c].size / 2.0);
                cells[c].kid = cells.len() as i32;
                for q in 0..8usize { cells.push(Cell::new(x + (q & 1) as f64 * h, y + ((q >> 1) & 1) as f64 * h, z + (q >> 2) as f64 * h, h)); }
                let old = cells[c].leaf;
                if old >= 0 {
                    cells[c].leaf = -1;
                    let o = old as usize;
                    let kk = child_for(&cells[c], o);
                    let child = &mut cells[kk];
                    child.mx = xs[o]; child.my = ys[o]; child.mz = zs[o]; child.rs = rad[o]; child.cnt = 1.0; child.leaf = old;
                }
            }
            c = child_for(&cells[c], i);
            depth += 1;
        }
    }
    let theta2 = BH_THETA * BH_THETA;
    let stack = &mut t.stack;
    for i in 0..n {
        let (mut fx, mut fy, mut fz) = (0.0f64, 0.0f64, 0.0f64);
        stack.clear();
        stack.push(0);
        while let Some(c) = stack.pop() {
            // SAFETY: indices come from the tree just built (root 0 and kid + 0..7, all pushed).
            let cell = unsafe { cells.get_unchecked(c) };
            if cell.cnt == 0.0 || (cell.cnt == 1.0 && cell.leaf == i as i32) { continue; }
            let mut dx = xs[i] - cell.mx;
            let mut dy = ys[i] - cell.my;
            let mut dz = zs[i] - cell.mz;
            let mut dist_sq = dx * dx + dy * dy + dz * dz;
            if cell.kid >= 0 && cell.size * cell.size > theta2 * dist_sq {
                let k = cell.kid as usize;
                for q in 0..8usize { stack.push(k + q); }
                continue;
            }
            if dist_sq < 0.01 { dx = rnd() - 0.5; dy = rnd() - 0.5; dz = rnd() - 0.5; dist_sq = 0.01; }
            let dist = dist_sq.sqrt();
            let kk = rad[i] + cell.rs / cell.cnt + gap;
            let force = ((kk * kk) / dist) * cell.cnt;
            fx += (dx / dist) * force;
            fy += (dy / dist) * force;
            fz += (dz / dist) * force;
        }
        dx_out[i] += fx;
        dy_out[i] += fy;
        dz_out[i] += fz;
    }
}

/// The iteration loop of `forceComponent` (2D): repulsion, springs, gravity, capped moves,
/// cooling. Positions in `xs` / `ys` are updated in place. `edges` holds index pairs.
#[no_mangle]
pub unsafe extern "C" fn force2d(
    xs: *mut f64, ys: *mut f64, rad: *const f64, fixed: *const u8, n: u32,
    edges: *const u32, m: u32, iterations: u32,
    gap: f64, k: f64, gravity: f64, temperature: f64, min_temp: f64, cooling: f64,
    gx: f64, gy: f64, use_tree: u32,
) {
    let n = n as usize;
    let xs = slice::from_raw_parts_mut(xs, n);
    let ys = slice::from_raw_parts_mut(ys, n);
    let rad = slice::from_raw_parts(rad, n);
    let fixed = slice::from_raw_parts(fixed, n);
    let edges = slice::from_raw_parts(edges, 2 * m as usize);
    let mut ddx = vec![0.0f64; n];
    let mut ddy = vec![0.0f64; n];
    let mut tree = Tree { cells: Vec::with_capacity(n * 8 + 16), stack: Vec::with_capacity(256) };
    let mut temperature = temperature;
    for _ in 0..iterations {
        ddx.iter_mut().for_each(|v| *v = 0.0);
        ddy.iter_mut().for_each(|v| *v = 0.0);
        if use_tree != 0 {
            barnes_hut_2d(&mut tree, xs, ys, rad, gap, &mut ddx, &mut ddy);
        } else {
            for a in 0..n {
                for b in (a + 1)..n {
                    let mut dx = xs[a] - xs[b];
                    let mut dy = ys[a] - ys[b];
                    let mut dist_sq = dx * dx + dy * dy;
                    if dist_sq < 0.01 { dx = rnd() - 0.5; dy = rnd() - 0.5; dist_sq = 0.01; }
                    let dist = dist_sq.sqrt();
                    let kk = rad[a] + rad[b] + gap;
                    let force = (kk * kk) / dist;
                    ddx[a] += (dx / dist) * force; ddy[a] += (dy / dist) * force;
                    ddx[b] -= (dx / dist) * force; ddy[b] -= (dy / dist) * force;
                }
            }
        }
        for e in 0..m as usize {
            let (i1, i2) = (edges[2 * e] as usize, edges[2 * e + 1] as usize);
            let dx = xs[i1] - xs[i2];
            let dy = ys[i1] - ys[i2];
            let dist = or01((dx * dx + dy * dy).sqrt());
            let force = (dist * dist) / (rad[i1] + rad[i2] + gap);
            ddx[i1] -= (dx / dist) * force; ddy[i1] -= (dy / dist) * force;
            ddx[i2] += (dx / dist) * force; ddy[i2] += (dy / dist) * force;
        }
        for i in 0..n {
            if fixed[i] != 0 { continue; }
            ddx[i] -= (xs[i] - gx) * gravity * k;
            ddy[i] -= (ys[i] - gy) * gravity * k;
            let len = or01((ddx[i] * ddx[i] + ddy[i] * ddy[i]).sqrt());
            xs[i] += (ddx[i] / len) * js_min(len, temperature);
            ys[i] += (ddy[i] / len) * js_min(len, temperature);
        }
        temperature = js_max(temperature - cooling, min_temp);
    }
}

/// The iteration loop of `forceComponent3D`. Positions in `xs` / `ys` / `zs` updated in place.
#[no_mangle]
pub unsafe extern "C" fn force3d(
    xs: *mut f64, ys: *mut f64, zs: *mut f64, rad: *const f64, fixed: *const u8, n: u32,
    edges: *const u32, m: u32, iterations: u32,
    gap: f64, k: f64, gravity: f64, temperature: f64, min_temp: f64, cooling: f64,
    gx: f64, gy: f64, gz: f64, use_tree: u32,
) {
    let n = n as usize;
    let xs = slice::from_raw_parts_mut(xs, n);
    let ys = slice::from_raw_parts_mut(ys, n);
    let zs = slice::from_raw_parts_mut(zs, n);
    let rad = slice::from_raw_parts(rad, n);
    let fixed = slice::from_raw_parts(fixed, n);
    let edges = slice::from_raw_parts(edges, 2 * m as usize);
    let mut ddx = vec![0.0f64; n];
    let mut ddy = vec![0.0f64; n];
    let mut ddz = vec![0.0f64; n];
    let mut tree = Tree { cells: Vec::with_capacity(n * 8 + 8), stack: Vec::with_capacity(256) };
    let mut temperature = temperature;
    for _ in 0..iterations {
        ddx.iter_mut().for_each(|v| *v = 0.0);
        ddy.iter_mut().for_each(|v| *v = 0.0);
        ddz.iter_mut().for_each(|v| *v = 0.0);
        if use_tree != 0 {
            barnes_hut_3d(&mut tree, xs, ys, zs, rad, gap, &mut ddx, &mut ddy, &mut ddz);
        } else {
            for a in 0..n {
                for b in (a + 1)..n {
                    let mut dx = xs[a] - xs[b];
                    let mut dy = ys[a] - ys[b];
                    let mut dz = zs[a] - zs[b];
                    let mut dist_sq = dx * dx + dy * dy + dz * dz;
                    if dist_sq < 0.01 { dx = rnd() - 0.5; dy = rnd() - 0.5; dz = rnd() - 0.5; dist_sq = 0.01; }
                    let dist = dist_sq.sqrt();
                    let kk = rad[a] + rad[b] + gap;
                    let f = (kk * kk) / dist / dist;
                    ddx[a] += dx * f; ddy[a] += dy * f; ddz[a] += dz * f;
                    ddx[b] -= dx * f; ddy[b] -= dy * f; ddz[b] -= dz * f;
                }
            }
        }
        for e in 0..m as usize {
            let (i1, i2) = (edges[2 * e] as usize, edges[2 * e + 1] as usize);
            let dx = xs[i1] - xs[i2];
            let dy = ys[i1] - ys[i2];
            let dz = zs[i1] - zs[i2];
            let dist = or01((dx * dx + dy * dy + dz * dz).sqrt());
            let f = dist / (rad[i1] + rad[i2] + gap);
            ddx[i1] -= dx * f; ddy[i1] -= dy * f; ddz[i1] -= dz * f;
            ddx[i2] += dx * f; ddy[i2] += dy * f; ddz[i2] += dz * f;
        }
        for i in 0..n {
            if fixed[i] != 0 { continue; }
            ddx[i] -= (xs[i] - gx) * gravity * k;
            ddy[i] -= (ys[i] - gy) * gravity * k;
            ddz[i] -= (zs[i] - gz) * gravity * k;
            let len = or01((ddx[i] * ddx[i] + ddy[i] * ddy[i] + ddz[i] * ddz[i]).sqrt());
            let mv = js_min(len, temperature) / len;
            xs[i] += ddx[i] * mv; ys[i] += ddy[i] * mv; zs[i] += ddz[i] * mv;
        }
        temperature = js_max(temperature - cooling, min_temp);
    }
}

/* -------------------------------------------------------- graph measures */

/// CSR graph view (forward or reverse): `start` has n + 1 entries.
struct Csr<'a> { start: &'a [i32], to: &'a [i32], len: &'a [f64] }

/// Reusable single-source shortest-path buffers.
struct Sssp { dist: Vec<f64>, order: Vec<i32>, done: Vec<u8>, heap_d: Vec<f64>, heap_n: Vec<i32> }

impl Sssp {
    fn new(n: usize, edges: usize) -> Sssp {
        let m = edges + n + 1;
        Sssp { dist: vec![0.0; n], order: vec![0; n], done: vec![0; n], heap_d: vec![0.0; m], heap_n: vec![0; m] }
    }

    /// Mirrors `sssp` in graphEngine.js: BFS when every length is 1, else Dijkstra with a
    /// binary heap and lazy deletion. Returns how many nodes were settled (in `order`).
    fn run(&mut self, g: &Csr, n: usize, unit: bool, s: usize) -> usize {
        let Sssp { dist, order, done, heap_d: hd, heap_n: hn } = self;
        dist.iter_mut().for_each(|d| *d = f64::INFINITY);
        dist[s] = 0.0;
        let mut count = 0usize;
        if unit {
            order[count] = s as i32; count += 1;
            let mut head = 0usize;
            while head < count {
                let u = order[head] as usize;
                let du = dist[u] + 1.0;
                for k in g.start[u] as usize..g.start[u + 1] as usize {
                    let v = g.to[k] as usize;
                    if dist[v] == f64::INFINITY { dist[v] = du; order[count] = v as i32; count += 1; }
                }
                head += 1;
            }
            return count;
        }
        done.iter_mut().for_each(|d| *d = 0);
        let mut size = 0usize;
        let push = |hd: &mut Vec<f64>, hn: &mut Vec<i32>, size: &mut usize, d: f64, v: i32| {
            let mut i = *size; *size += 1;
            while i > 0 {
                let p = (i - 1) >> 1;
                if hd[p] <= d { break; }
                hd[i] = hd[p]; hn[i] = hn[p]; i = p;
            }
            hd[i] = d; hn[i] = v;
        };
        let pop = |hd: &mut Vec<f64>, hn: &mut Vec<i32>, size: &mut usize| -> i32 {
            let v = hn[0];
            *size -= 1;
            let last = *size;
            let (d, x) = (hd[last], hn[last]);
            let mut i = 0usize;
            loop {
                let mut c = 2 * i + 1;
                if c >= *size { break; }
                if c + 1 < *size && hd[c + 1] < hd[c] { c += 1; }
                if hd[c] >= d { break; }
                hd[i] = hd[c]; hn[i] = hn[c]; i = c;
            }
            hd[i] = d; hn[i] = x;
            v
        };
        let _ = n;
        push(hd, hn, &mut size, 0.0, s as i32);
        while size > 0 {
            let u = pop(hd, hn, &mut size) as usize;
            if done[u] != 0 { continue; }
            done[u] = 1;
            order[count] = u as i32; count += 1;
            let du = dist[u];
            for k in g.start[u] as usize..g.start[u + 1] as usize {
                let v = g.to[k] as usize;
                let nd = du + g.len[k];
                if nd < dist[v] - 1e-12 { dist[v] = nd; push(hd, hn, &mut size, nd, v as i32); }
            }
        }
        count
    }
}

/// Closeness for sources `s0..s1`: writes the harmonic sum and the settled count per source
/// (graphEngine.js finishes the score). Mirrors the loop in `closeness`.
#[no_mangle]
pub unsafe extern "C" fn closeness(
    start: *const i32, to: *const i32, len: *const f64, n: u32, edge_count: u32, unit: u32,
    s0: u32, s1: u32, harmonic: *mut f64, settled: *mut i32,
) {
    let n = n as usize;
    let e = edge_count as usize;
    let g = Csr { start: slice::from_raw_parts(start, n + 1), to: slice::from_raw_parts(to, e), len: slice::from_raw_parts(len, e) };
    let harmonic = slice::from_raw_parts_mut(harmonic, n);
    let settled = slice::from_raw_parts_mut(settled, n);
    let mut buf = Sssp::new(n, e);
    for s in s0 as usize..s1 as usize {
        let count = buf.run(&g, n, unit != 0, s);
        let mut h = 0.0f64;
        for k in 1..count {
            let d = buf.dist[buf.order[k] as usize];
            if d > 0.0 { h += 1.0 / d; }
        }
        harmonic[s] = h;
        settled[s] = count as i32;
    }
}

/// Brandes betweenness for sources `s0..s1`, accumulated into `raw` (graphEngine.js
/// normalises). Mirrors the loop in `betweenness`.
#[no_mangle]
pub unsafe extern "C" fn betweenness(
    fstart: *const i32, fto: *const i32, flen: *const f64,
    rstart: *const i32, rto: *const i32, rlen: *const f64,
    n: u32, edge_count: u32, unit: u32, s0: u32, s1: u32, raw: *mut f64,
) {
    let n = n as usize;
    let e = edge_count as usize;
    let fwd = Csr { start: slice::from_raw_parts(fstart, n + 1), to: slice::from_raw_parts(fto, e), len: slice::from_raw_parts(flen, e) };
    let rev = Csr { start: slice::from_raw_parts(rstart, n + 1), to: slice::from_raw_parts(rto, e), len: slice::from_raw_parts(rlen, e) };
    let raw = slice::from_raw_parts_mut(raw, n);
    let mut buf = Sssp::new(n, e);
    let mut sigma = vec![0.0f64; n];
    let mut delta = vec![0.0f64; n];
    for s in s0 as usize..s1 as usize {
        let count = buf.run(&fwd, n, unit != 0, s);
        let dist = &buf.dist;
        let order = &buf.order;
        let is_pred = |u: usize, v: usize, k: usize| dist[u] != f64::INFINITY && (dist[u] + rev.len[k] - dist[v]).abs() <= 1e-12;
        sigma[s] = 1.0;
        for i in 1..count {
            let v = order[i] as usize;
            let mut total = 0.0f64;
            for k in rev.start[v] as usize..rev.start[v + 1] as usize {
                let u = rev.to[k] as usize;
                if is_pred(u, v, k) { total += sigma[u]; }
            }
            sigma[v] = total;
        }
        for i in 0..count { delta[order[i] as usize] = 0.0; }
        let mut i = count;
        while i > 1 {
            i -= 1;
            let w = order[i] as usize;
            let coeff = (1.0 + delta[w]) / sigma[w];
            for k in rev.start[w] as usize..rev.start[w + 1] as usize {
                let u = rev.to[k] as usize;
                if is_pred(u, w, k) { delta[u] += sigma[u] * coeff; }
            }
            raw[w] += delta[w];
        }
    }
}
