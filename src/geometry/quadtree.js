/**
 * Morton-order quadtree, and the Barnes-Hut approximation built on it.
 *
 * Points are sorted once by Z-order (Morton) code, which makes every quadrant
 * of every node a contiguous run in that sorted array. A node therefore needs
 * only a `[beginIdx, endIdx]` pair rather than a point list, and subdividing is
 * three binary searches instead of a partition. Nodes are held in a flat array
 * and traversed depth-first with an explicit path, so the whole structure
 * allocates nothing per query.
 *
 * `BarnesHutTree` adds a centre of mass per node, letting a distant cluster be
 * treated as a single body when `nodeSize / distance < theta`. That is what
 * turns force-directed layout from O(n^2) into O(n log n).
 *
 * Refactored from the minified bundle:
 *   Es -> QuadNode              ks -> lastIndexAtOrBelow
 *   Cs -> BIT_SPREAD_MASKS      Ss -> mortonCode
 *   Ls -> Quadtree              Bs -> QuadPath
 *   Rs -> BarnesHutTree         Ys -> quadtrees
 *
 * RECONSTRUCTED (lost local masked by a module binding, see GAPS.md §3):
 *   the ancestor cursor in `computeExpansions`
 */

import * as boxes from './box.js';
import { fillSequential, lowerBound, applyPermutation, swap } from '../core/arrayOps.js';
import { clamp } from '../core/random.js';
import { allocateTypedArray, minMax, tensorFrom, tensorOfShape } from './tensor.js';
import { empty, map as mapIterator } from '../core/lazyIterators.js';

/** Quadrant ordering used throughout: 0 = NW, 1 = NE, 2 = SW, 3 = SE. */
const NW = 0;
const NE = 1;
const SW = 2;
const SE = 3;

/** Morton codes are built from two 16-bit channels. */
const CHANNEL_MAX = 65535;

/** Masks for spreading 16 bits across 32, one bit per two positions. */
const BIT_SPREAD_MASKS = new Uint32Array([0x55555555, 0x33333333, 0x0f0f0f0f, 0x00ff00ff]);

/**
 * Interleaves two 16-bit integers into a 32-bit Z-order code, y in the odd
 * bits. Sorting by this code groups points that are near each other in 2D.
 */
export function mortonCode(x, y) {
  let spreadX = x;
  spreadX = (spreadX | (spreadX << 8)) & BIT_SPREAD_MASKS[3];
  spreadX = (spreadX | (spreadX << 4)) & BIT_SPREAD_MASKS[2];
  spreadX = (spreadX | (spreadX << 2)) & BIT_SPREAD_MASKS[1];
  spreadX = (spreadX | (spreadX << 1)) & BIT_SPREAD_MASKS[0];

  let spreadY = y;
  spreadY = (spreadY | (spreadY << 8)) & BIT_SPREAD_MASKS[3];
  spreadY = (spreadY | (spreadY << 4)) & BIT_SPREAD_MASKS[2];
  spreadY = (spreadY | (spreadY << 2)) & BIT_SPREAD_MASKS[1];
  spreadY = (spreadY | (spreadY << 1)) & BIT_SPREAD_MASKS[0];

  return (spreadX | (spreadY << 1)) >>> 0;
}

/**
 * Last position in `order[begin..end]` whose Morton code is at most
 * `maxCode`, or `begin - 1` when none is. Relies on the range being sorted by
 * code, which is what makes subdivision cheap.
 *
 * The two lines here are load-bearing **together but not separately**, which is
 * worth knowing before touching either. The `<=` fast path guarantees that when
 * the binary search does run, `codes[order[end]] > maxCode` — so the answer is
 * at most `end - 1` and the search range could be one shorter. Consequently:
 * weakening the fast path to `<`, or shortening the range to `end - begin`, is
 * individually **unobservable**; doing both at once is not, and breaks. Verified
 * by mutation, including the combined case. Neither is a latent bug, but a
 * "simplification" that touches both would be.
 */
export function lastIndexAtOrBelow(order, codes, begin, end, maxCode) {
  if (codes[order[end]] <= maxCode) return end;
  return lowerBound(order, maxCode + 1, (index, limit) => codes[index] < limit, begin, end - begin + 1) - 1;
}

/** A node covers `order[beginIdx..endIdx]`; leaves have `firstChild === -1`. */
export class QuadNode {
  constructor(parentIdx, quad, beginIdx, endIdx) {
    this.parentIdx = parentIdx;
    this.quad = quad;
    this.beginIdx = beginIdx;
    this.endIdx = endIdx;
    this.firstChild = -1;
  }
}

/**
 * Tracks a depth-first descent, deriving the current node's bounds from the
 * quadrant choices made along the way rather than storing a box per node.
 */
export class QuadPath {
  constructor(tree, rootBox) {
    this.tree = tree;
    this.path = new Int32Array(Quadtree.MAX_DEPTH);
    this.resize(rootBox);
  }

  resize(rootBox) {
    this.cxcy0 = boxes.center(rootBox);
    this.w0 = boxes.width(rootBox);
    this.h0 = boxes.height(rootBox);
    this.hypot0 = Math.sqrt(this.w0 * this.w0 + this.h0 * this.h0);
    this.reset();
  }

  reset() {
    this.hypot = this.hypot0;
    this.currentIdx = 0;
    this.depth = 0;
  }

  /** Each level halves the diagonal, which is the Barnes-Hut size measure. */
  descend(nodeIdx) {
    this.hypot *= 0.5;
    this.path[++this.depth] = nodeIdx;
    this.currentIdx = nodeIdx;
  }

  pop() {
    this.hypot *= 2;
    const depth = this.depth--;
    const popped = this.path[depth];
    this.currentIdx = this.path[depth - 1];
    return popped;
  }

  /** Writes the current node's bounds into an existing box. */
  copyTo({ tl, br }) {
    let halfWidth = this.w0;
    let halfHeight = this.h0;
    let { x, y } = this.cxcy0;

    for (let level = 0; level <= this.depth; level++) {
      halfWidth *= 0.5;
      halfHeight *= 0.5;

      switch (this.tree[this.path[level]].quad) {
        case NW:
          x -= halfWidth;
          y -= halfHeight;
          break;
        case NE:
          x += halfWidth;
          y -= halfHeight;
          break;
        case SW:
          x -= halfWidth;
          y += halfHeight;
          break;
        case SE:
          x += halfWidth;
          y += halfHeight;
          break;
        default:
          break;
      }
    }

    tl.x = x - halfWidth;
    tl.y = y - halfHeight;
    br.x = x + halfWidth;
    br.y = y + halfHeight;
  }
}

export class Quadtree {
  /**
   * @param {number} [maxDepth] inferred from the point count when omitted
   * @param {number} [splitThreshold] points a node may hold before subdividing
   */
  constructor(maxDepth, splitThreshold = 2) {
    this.maxDepth = maxDepth;
    this.splitThreshold = splitThreshold;
    this.N = 0;
    this.aabb = boxes.create(0, 1, 0, 1);
    this.zorder = null;
    this.tree = [];
    this.path = new QuadPath(this.tree, this.aabb);
  }

  /**
   * @param {object} xs rank-1 view of x coordinates
   * @param {object} ys rank-1 view of y coordinates
   * @param {object} [bounds] box to use; computed from the data when omitted
   */
  build(xs, ys, bounds) {
    let count = xs.size;
    let order = this.zorder;
    let aabb = bounds;

    if (aabb !== undefined) {
      this.aabb = boxes.copy(aabb);
    } else {
      const [minX, maxX] = minMax(xs);
      const [minY, maxY] = minMax(ys);
      aabb = boxes.create(minX, maxX, minY, maxY);
      this.aabb = aabb;
    }

    if (order === null || order.length !== count) {
      order = this.zorder = fillSequential(new Int32Array(count));
    }

    const boxWidth = boxes.width(aabb);
    const boxHeight = boxes.height(aabb);
    const codes = new Uint32Array(count);

    // Quantise into the 16 bits each Morton channel carries.
    const scaleX = boxWidth > 0 ? CHANNEL_MAX / boxWidth : 0;
    const scaleY = boxHeight > 0 ? CHANNEL_MAX / boxHeight : 0;
    const originX = aabb.tl.x;
    const originY = aabb.tl.y;
    const codeOf = (x, y) =>
      mortonCode(((x - originX) * scaleX) >>> 0, ((y - originY) * scaleY) >>> 0);

    // Points outside the box cannot be coded, so swap them past the end. This
    // shrinks `count`, leaving the excluded points in the tail of `order`.
    for (let position = 0; position < count; ) {
      const point = order[position];
      const x = xs.get(point);
      const y = ys.get(point);

      if (boxes.contains(aabb, x, y, 0)) {
        codes[point] = codeOf(x, y);
        position++;
      } else {
        swap(order, position, --count);
      }
    }

    this.N = count;

    if (this.maxDepth === undefined) {
      this.maxDepth = clamp(Math.ceil(Math.log(count + 1)), 1, Quadtree.MAX_DEPTH);
    }

    const active = order.subarray(0, this.N);
    Array.prototype.sort.call(active, (left, right) => codes[left] - codes[right]);

    this.buildTree(aabb, active, codes, this.maxDepth, this.splitThreshold, codeOf);
  }

  buildTree(rootBox, order, codes, maxDepth, splitThreshold, codeOf) {
    const count = order.length;
    const centre = { x: 0, y: 0 };
    const nodeBox = boxes.copy(rootBox);
    const tree = this.tree;
    const path = this.path;

    tree.length = 0;
    tree.push(new QuadNode(-1, -1, 0, count - 1));
    path.resize(nodeBox);

    let current = 0;
    while (current >= 0) {
      const node = tree[current];
      // `node.firstChild < 0` is defensive rather than load-bearing: the DFS below
      // reaches each node exactly once, so a node is never re-tested after being
      // given children. Removing it produces a byte-identical tree (verified by
      // mutation). Kept as the artifact has it, and as a guard against a future
      // caller that re-enters the walk.
      const shouldSplit =
        node.firstChild < 0 &&
        node.endIdx - node.beginIdx >= splitThreshold - 1 &&
        path.depth < maxDepth;

      if (shouldSplit) {
        path.copyTo(nodeBox);
        boxes.center(nodeBox, centre);

        // Upper bound of each quadrant's Morton range, in NW/NE/SW order; the
        // remainder is SE.
        const endOfNW = codeOf(centre.x, centre.y);
        const endOfNE = codeOf(nodeBox.br.x, centre.y);
        const endOfSW = codeOf(centre.x, nodeBox.br.y);

        let from = node.beginIdx;
        const to = node.endIdx;
        let firstChild = Infinity;

        const lastNW = lastIndexAtOrBelow(order, codes, from, to, endOfNW);
        if (lastNW >= from) {
          firstChild = tree.push(new QuadNode(current, NW, from, lastNW)) - 1;
          from = lastNW + 1;
        }

        const lastNE = lastIndexAtOrBelow(order, codes, from, to, endOfNE);
        if (lastNE >= from) {
          firstChild = Math.min(firstChild, tree.push(new QuadNode(current, NE, from, lastNE)) - 1);
          from = lastNE + 1;
        }

        const lastSW = lastIndexAtOrBelow(order, codes, from, to, endOfSW);
        if (lastSW >= from) {
          firstChild = Math.min(firstChild, tree.push(new QuadNode(current, SW, from, lastSW)) - 1);
          from = lastSW + 1;
        }

        if (to >= from) {
          firstChild = Math.min(firstChild, tree.push(new QuadNode(current, SE, from, to)) - 1);
        }

        node.firstChild = firstChild;
      }

      current = Quadtree.nextDFS(tree, path, true);
    }
  }

  /** Lazily yields `{ id, aabb, count }` per node, depth first. */
  traverse() {
    if (this.tree === null || this.tree.length === 0) return empty();

    const tree = this.tree;
    const nodeBox = boxes.copy(this.aabb);
    const path = new QuadPath(this.tree, nodeBox);
    let current = 0;
    const result = { value: null, done: false };

    return {
      next: () => {
        if (current < 0) {
          result.done = true;
          return result;
        }

        const node = tree[current];
        path.copyTo(nodeBox);
        // `aabb` is the same object each step; copy it if you need to keep it.
        result.value = { id: current, aabb: nodeBox, count: node.endIdx - node.beginIdx + 1 };
        current = Quadtree.nextDFS(tree, path, true);
        return result;
      },
      size: tree.length,
    };
  }

  /**
   * Next node in depth-first order, updating `path`.
   *
   * @param {boolean} descend visit children; false prunes the subtree, which is
   *   how Barnes-Hut stops at a node it can approximate
   * @returns {number} node index, or -1 when the walk is complete
   */
  static nextDFS(tree, path, descend) {
    let current = path.currentIdx;
    let child = descend ? tree[current].firstChild : -1;

    if (child >= 0) {
      path.descend(child);
      return child;
    }

    const total = tree.length;
    current = tree[current].parentIdx;

    while (current >= 0) {
      // Siblings are contiguous, so the next candidate is simply the next index.
      const sibling = path.pop() + 1;
      if (sibling < total && tree[sibling].parentIdx === current) {
        path.descend(sibling);
        return sibling;
      }
      current = tree[current].parentIdx;
    }

    return -1;
  }
}

Quadtree.MAX_DEPTH = 15;

/**
 * Quadtree carrying a centre of mass per node, for far-field approximation.
 */
export class BarnesHutTree extends Quadtree {
  constructor(dtype = 'f32', maxDepth, splitThreshold) {
    super(maxDepth, splitThreshold);
    this.dtype = dtype;
    this.outboundExpansions = null;
  }

  /**
   * Gathers coordinates and masses into Morton order, so the accumulation pass
   * reads sequentially instead of chasing indices.
   */
  buildXYM(xs, ys, masses, order) {
    const count = order.length;

    if (this.zxs === undefined || this.zxs.length < count) {
      this.zxs = allocateTypedArray(this.dtype, count);
      this.zys = allocateTypedArray(this.dtype, count);
      this.zms = allocateTypedArray(this.dtype, count);
    }

    const { zxs, zys, zms } = this;
    for (let position = 0; position < count; position++) {
      const point = order[position];
      zxs[position] = xs.get(point);
      zys[position] = ys.get(point);
      zms[position] = masses.get(point);
    }

    this.index = order;
  }

  build(xs, ys, bounds, masses) {
    super.build(xs, ys, bounds);
    this.buildXYM(xs, ys, masses, this.zorder);
    this.computeExpansions();
  }

  /** Builds over a subset, given by the index array `subset`. */
  buildSubset(subset, xs, ys, bounds, masses) {
    this.buildXYM(xs, ys, masses, subset);
    super.build(tensorFrom(this.zxs), tensorFrom(this.zys), bounds);

    // super.build reorders `zorder`; apply the same permutation to the gathered
    // arrays so all four stay aligned.
    const order = this.zorder;
    applyPermutation(this.zxs, order);
    applyPermutation(this.zys, order);
    applyPermutation(this.zms, order);
    applyPermutation(subset, order);

    this.computeExpansions();
  }

  /**
   * Accumulates mass and mass-weighted position from each leaf up through its
   * ancestors, then divides to get a centre of mass per node.
   *
   * Stored as a `[nodeCount, 3]` tensor of `[x, y, mass]`.
   *
   * RECONSTRUCTED: the artifact's ancestor walk was `for (; f >= 0;)` with no
   * local `f`, so it resolved to the module-level `let f = false`. Because
   * `false >= 0` is true and `tree[false]` is `tree[0]`, it credited everything
   * to the root once and stopped, leaving every intermediate node's centre of
   * mass empty. The cursor is initialised to the leaf here.
   */
  computeExpansions() {
    const { tree, N, zxs, zys, zms } = this;
    const expansions = tensorOfShape([tree.length, 3], this.dtype);
    this.outboundExpansions = expansions;
    const values = expansions.values;

    // `remaining` is a pure early exit: once every point has been credited there is
    // no leaf left to find, but the `nodeIdx >= 0` bound would terminate the loop
    // anyway. Dropping the decrement below yields identical expansions (verified by
    // mutation); it only costs a full sweep of the node array.
    let remaining = N;
    for (let nodeIdx = tree.length - 1; remaining > 0 && nodeIdx >= 0; nodeIdx--) {
      const node = tree[nodeIdx];
      if (node.firstChild >= 0) continue; // only leaves hold points

      let mass = 0;
      let weightedX = 0;
      let weightedY = 0;

      for (let position = node.endIdx; position >= node.beginIdx; position--) {
        const pointMass = zms[position];
        weightedX += zxs[position] * pointMass;
        weightedY += zys[position] * pointMass;
        mass += pointMass;
        remaining--;
      }

      for (let ancestor = nodeIdx; ancestor >= 0; ancestor = tree[ancestor].parentIdx) {
        const at = expansions.index(ancestor, 0);
        values[at] += weightedX;
        values[at + 1] += weightedY;
        values[at + 2] += mass;
      }
    }

    for (let nodeIdx = tree.length - 1; nodeIdx >= 0; nodeIdx--) {
      const at = expansions.index(nodeIdx, 0);
      const inverseMass = 1 / values[at + 2];
      values[at] *= inverseMass;
      values[at + 1] *= inverseMass;
    }
  }

  /**
   * Applies `kernel` to one point against the whole tree.
   *
   * @param {Function} kernel `(x, y, mass, otherX, otherY, otherMass, out)`
   * @param {number} theta approximation threshold; larger is faster and rougher
   */
  runOnPoint(kernel, x, y, mass, out, theta = 0.5) {
    if (this.outboundExpansions === null || this.outboundExpansions.size === 0) return;
    this.runOnPointInternal(kernel, x, y, mass, this.path, out, theta, -1);
  }

  /**
   * Applies `kernel` to every point in the tree, accumulating into `xOut` and
   * `yOut` views.
   */
  runOnPoints(kernel, xOut, yOut, theta = 0.5) {
    if (this.outboundExpansions === null || this.outboundExpansions.size === 0) return;

    const { zxs, zys, zms, N, index, path } = this;
    const xValues = xOut.values;
    const yValues = yOut.values;

    for (let position = 0; position < N; position++) {
      const force = { x: 0, y: 0 };
      this.runOnPointInternal(kernel, zxs[position], zys[position], zms[position], path, force, theta, position);

      const point = index[position];
      xValues[xOut.index(point)] += force.x;
      yValues[yOut.index(point)] += force.y;
    }
  }

  /**
   * @param {number} selfIndex Morton position of the point being evaluated, so
   *   it is not made to interact with itself; -1 for an external point
   */
  runOnPointInternal(kernel, x, y, mass, path, out, theta, selfIndex) {
    const { tree, zxs, zys, zms, outboundExpansions: expansions } = this;

    path.reset();
    let current = 0;

    while (current >= 0) {
      const node = tree[current];
      let from = node.beginIdx;
      const to = node.endIdx;

      const centreX = expansions.get(current, 0);
      const centreY = expansions.get(current, 1);

      const containsSelf = selfIndex >= from && selfIndex <= to;
      const distance = Math.sqrt((x - centreX) * (x - centreX) + (y - centreY) * (y - centreY));
      const farEnough = path.hypot / distance < theta;

      if (!containsSelf && farEnough) {
        // Whole subtree approximated by its centre of mass.
        kernel(x, y, mass, centreX, centreY, expansions.get(current, 2), out);
      } else if (node.firstChild >= 0) {
        path.descend((current = node.firstChild));
        continue;
      } else {
        // Leaf: interact with each point individually.
        while (from <= to) {
          if (from !== selfIndex) kernel(x, y, mass, zxs[from], zys[from], zms[from], out);
          from++;
        }
      }

      // Never descend here: the node was either approximated or a leaf.
      current = Quadtree.nextDFS(tree, path, false);
    }
  }

  /** As `Quadtree.traverse`, with each node's centre of mass attached. */
  traverse() {
    const expansions = this.outboundExpansions;
    return mapIterator(super.traverse(), node => {
      node.x = expansions.get(node.id, 0);
      node.y = expansions.get(node.id, 1);
      node.mass = expansions.get(node.id, 2);
      return node;
    });
  }
}

/** Namespace matching the bundle's `Ys`. */
export const quadtrees = { __proto__: null, BarnesHut: BarnesHutTree };
