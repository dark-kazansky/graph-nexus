/**
 * Optimal hierarchy layering by network simplex (Gansner et al.).
 *
 * Peeling sources (`layerAssignment.js`) gives a *valid* layering but often an ugly one: edges span more
 * levels than they need to, so the drawing is taller and has longer edges than necessary. This refines it
 * to minimise total edge length.
 *
 * The method needs three ideas:
 *
 *   **Slack.** An edge's slack is `|levelDifference| - 1`. Zero slack means the edge is **tight** — its
 *   ends are on adjacent levels and it cannot be shortened.
 *
 *   **Tight tree.** A spanning tree made only of tight edges. Any such tree is a feasible solution, and
 *   shifting a whole subtree keeps every edge inside it tight.
 *
 *   **Cut value.** For a tree edge, the net flow of non-tree edges across the cut it induces. A negative
 *   cut value means swapping that edge out for a non-tree edge shortens the total — the simplex step.
 *
 * Refactored from the minified bundle:
 *   ny -> assignLevelsToComponents   oy -> layerComponent
 *   ry -> buildTightTree             sy -> seedTightTree        ay -> growTightTree
 *   ly -> optimiseLayering           cy -> cutValueAndTailSegment
 *   uy -> findNegativeCutEdge        dy -> normaliseLevels
 *   gy -> setInTree                  py -> addBothEnds
 */

import { forEachValue } from '../../chart/coreUtils.js';
import { buildDirectedAdjacency } from './cycleDetection.js';
import { makeAcyclic } from './cycleRemoval.js';
import { inferEdgeDirections } from './edgeDirection.js';
import { assignLevelsByPeeling } from './layerAssignment.js';

/** An edge is tight when its ends are exactly one level apart. */
const TIGHT = 1;

/** Slack: how many levels could be removed from this edge before it becomes tight. */
const slackOf = (levels, edge) => Math.abs(levels[edge.id1] - levels[edge.id2]) - 1;

/** Records whether an edge is part of the tight tree, keyed by its index. */
export function setInTree(graph, inTree, edgeId, value) {
  inTree[graph.eMap[edgeId]] = value;
}

/** Marks both endpoints of an edge as belonging to a vertex set. */
export function addBothEnds(vertexSet, edge) {
  vertexSet[edge.id1] = true;
  vertexSet[edge.id2] = true;
}

/**
 * Grows a maximal tight tree outwards from `root`, following only tight edges.
 *
 * A tight edge between an unvisited vertex and the tree is added and followed. A tight edge to a vertex
 * already in the tree is still recorded as a tree edge, which is what makes the result maximal rather
 * than merely spanning.
 *
 * @returns {Object<string, true>} the vertices reached
 */
export function growTightTree(graph, inTree, root, levels) {
  const visited = {};
  const inTreeVertices = {};

  const walk = (vertex) => {
    visited[vertex] = true;
    const incident = graph.vMap[vertex];

    for (let at = 0; at < incident.length; at++) {
      const edge = graph.edges[incident[at]];
      if (Math.abs(levels[edge.id1] - levels[edge.id2]) !== TIGHT) continue;

      const other = edge.head === vertex ? edge.tail : edge.head;

      if (visited[other]) {
        // Already reached, but if it is in the tree this tight edge belongs to the tree too.
        if (inTreeVertices[other]) {
          setInTree(graph, inTree, edge.id, true);
          addBothEnds(inTreeVertices, edge);
        }
      } else {
        setInTree(graph, inTree, edge.id, true);
        addBothEnds(inTreeVertices, edge);
        walk(other);
      }
    }
  };

  walk(root);
  return inTreeVertices;
}

/**
 * Picks a starting vertex and grows the first tight tree from it.
 *
 * The seed is the first vertex found with at least one tight edge — there is no advantage to a cleverer
 * choice, since the tree is grown to maximality either way.
 *
 * @returns {{nonTreeEdges: Array, vertsInTightTree: object}}
 */
export function seedTightTree(graph, inTree, levels) {
  const nonTreeEdges = [];
  const vertices = Object.keys(graph.vMap);

  let seed;
  for (let at = 0, found = false; at < vertices.length && !found; at++) {
    seed = vertices[at];
    const incident = graph.vMap[seed];
    for (let edgeAt = 0; edgeAt < incident.length; edgeAt++) {
      const edge = graph.edges[incident[edgeAt]];
      if (Math.abs(levels[edge.id1] - levels[edge.id2]) === TIGHT) {
        found = true;
        break;
      }
    }
  }

  const vertsInTightTree = growTightTree(graph, inTree, seed, levels);

  // Any edge with an end outside the tree is a candidate for entering it later.
  graph.edges.forEach((edge) => {
    if (!(vertsInTightTree[edge.id1] && vertsInTightTree[edge.id2])) nonTreeEdges.push(edge);
  });

  return { nonTreeEdges, vertsInTightTree };
}

/**
 * Extends the tight tree until it spans every vertex, producing a feasible layering.
 *
 * Each round takes the incident non-tree edge with the **least slack**, shifts the whole tree by that
 * slack so the edge becomes tight, and absorbs it. Shifting the tree wholesale is safe precisely because
 * every edge inside it is tight and stays tight under a uniform shift.
 *
 * The shift direction depends on which end of the chosen edge is already in the tree — moving the tree
 * towards the outside vertex rather than away from it.
 *
 * **REQUIRES A CONNECTED GRAPH.** The recursion's only exit is the tree spanning every vertex. If some
 * vertex is unreachable, no non-tree edge ever touches the tree, `leastSlack` stays `Infinity`, the filter
 * removes nothing, and it recurses until the stack is exhausted. `layerComponent` is called once per
 * connected component, so this holds in practice — but a caller passing a disconnected edge set gets a
 * `RangeError`. Pinned by test. See GAPS.md §5.
 *
 * CORRUPTION FIXED (GAPS.md §2i, sites 13-14). Both the self-recursive call at the end of the round and
 * the initial call read `r(t, [])`, where `r` is the tight-tree **vertex set** — an object. The decisive
 * evidence is that the local function was otherwise never invoked, which cannot be true of a function
 * containing all the work. Left as found, this threw `TypeError` immediately and no tight tree was ever
 * built.
 */
export function buildTightTree(graph, inTree, levels) {
  const vertexCount = graph.V;
  const seeded = seedTightTree(graph, inTree, levels);
  const inTreeVertices = seeded.vertsInTightTree;

  let nonTreeEdges = seeded.nonTreeEdges;

  const extendOnce = () => {
    const treeVertices = Object.keys(inTreeVertices);

    if (treeVertices.length === vertexCount) {
      // Spanning: every remaining edge is a tree edge exactly when it is already tight.
      nonTreeEdges.forEach((edge) => {
        setInTree(graph, inTree, edge.id, slackOf(levels, edge) === 0);
      });
      return;
    }

    /** Whether the chosen edge's head is the end already inside the tree. */
    let headIsInside;
    let leastSlack = Infinity;
    let chosen = {};

    nonTreeEdges.forEach((edge) => {
      const slack = slackOf(levels, edge);
      // Only edges touching the tree can be pulled in.
      if (!(inTreeVertices[edge.tail] || inTreeVertices[edge.head])) return;

      if (slack < leastSlack) {
        leastSlack = slack;
        headIsInside = Boolean(inTreeVertices[edge.head]);
        chosen = { [edge.id]: true };
      } else if (slack === leastSlack) {
        // Ties are all kept: several edges may become tight together.
        chosen[edge.id] = true;
      }
    });

    if (leastSlack > 0) {
      const shift = headIsInside ? -leastSlack : leastSlack;
      treeVertices.forEach((vertex) => {
        levels[vertex] += shift;
      });
    }

    nonTreeEdges = nonTreeEdges.filter((edge) => {
      // Destructured names deliberately mirror the artifact's shadowing; `tail`/`head` here are
      // vertices, not the outer arrays.
      const { id, head, tail } = edge;

      if (chosen[id] && (inTreeVertices[head] || inTreeVertices[tail])) {
        // Absorb the edge, whichever way round it joins the tree.
        if ((headIsInside || leastSlack === 0) && inTreeVertices[head] && !inTreeVertices[tail]) {
          addBothEnds(inTreeVertices, edge);
          setInTree(graph, inTree, id, true);
          return false;
        }
        if ((!headIsInside || leastSlack === 0) && !inTreeVertices[head] && inTreeVertices[tail]) {
          addBothEnds(inTreeVertices, edge);
          setInTree(graph, inTree, id, true);
          return false;
        }
      }

      if (inTreeVertices[tail] && inTreeVertices[head]) {
        // Both ends ended up inside: it is a tree edge if the shift made it tight.
        if (slackOf(levels, edge) === 0) setInTree(graph, inTree, id, true);
        return false;
      }

      return true;
    });

    extendOnce();
  };

  extendOnce();
}

/**
 * Cut value of a tree edge, plus the vertex set on its tail side.
 *
 * Removing a tree edge splits the tree in two. The cut value counts non-tree edges crossing that split:
 * `+1` for each running tail-side to head-side and `-1` the other way. Negative means the layering would
 * improve by exchanging this edge.
 *
 * The search is abandoned (`reachedHead`) if it can get from the tail side back to the head vertex
 * without using the edge, since then removing it does not split anything and there is no cut to value.
 *
 * CORRUPTION FIXED (GAPS.md §2i, sites 15-16). Both the recursive call and the initial call read
 * `r(vertex, [])`, where `r` is the visited-set object. Same proof as `buildTightTree`: the local walker
 * was otherwise never called. Note the first argument survived the corruption here, only the callee and a
 * spurious `[]` being wrong.
 */
export function cutValueAndTailSegment(graph, inTree, tailVertex, headVertex) {
  let reachedHead = false;
  const visited = {};
  const tailSegmentVerts = {};

  const walk = (vertex) => {
    tailSegmentVerts[vertex] = true;
    visited[vertex] = true;

    const incident = graph.vMap[vertex];

    for (let at = 0; at < incident.length; at++) {
      const edgeIndex = incident[at];
      if (!inTree[edgeIndex]) continue;

      const edge = graph.edges[edgeIndex];
      const other = edge.head === vertex ? edge.tail : edge.head;
      if (visited[other]) continue;

      if (vertex !== tailVertex && other === headVertex) {
        reachedHead = true;
      } else if (other !== headVertex) {
        tailSegmentVerts[other] = true;
        walk(other);
      }
    }
  };

  walk(tailVertex);

  let cutValue = 0;
  if (!reachedHead) {
    for (let at = 0; at < graph.edges.length; at++) {
      const { head, tail } = graph.edges[at];
      if (tailSegmentVerts[head] && !tailSegmentVerts[tail]) cutValue--;
      if (!tailSegmentVerts[head] && tailSegmentVerts[tail]) cutValue++;
    }
  }

  return { cutValue, tailSegmentVerts };
}

/** The first tree edge with a negative cut value, or undefined when the layering is optimal. */
export function findNegativeCutEdge(graph, inTree) {
  for (let at = 0; at < graph.edges.length; at++) {
    if (!inTree[at]) continue;

    const edge = graph.edges[at];
    const { cutValue, tailSegmentVerts } = cutValueAndTailSegment(
      graph, inTree, edge.tail, edge.head,
    );

    if (cutValue < 0) {
      return { id: edge.id, head: edge.head, tail: edge.tail, tailSegmentVerts };
    }
  }

  return undefined;
}

/**
 * Shifts levels so the minimum is zero, and returns the list of level numbers.
 *
 * Levels drift negative during optimisation because subtrees are shifted freely; this rebases them.
 */
export function normaliseLevels(levels, graph) {
  const vertices = Object.keys(graph.vMap);

  let lowest = Infinity;
  let highest = -Infinity;

  vertices.forEach((vertex) => {
    const level = levels[vertex];
    if (level < lowest) lowest = level;
    if (level > highest) highest = level;
  });

  vertices.forEach((vertex) => {
    levels[vertex] += -lowest;
  });

  const top = highest - lowest;

  const levelNumbers = [];
  for (let level = 0; level <= top; level++) levelNumbers.push(level);
  return levelNumbers;
}

/**
 * Runs simplex exchanges until no improving one remains.
 *
 * Each step: find a tree edge with negative cut value, find the least-slack non-tree edge crossing its
 * cut in the opposite direction, shift the tail segment by that slack, and swap tree membership.
 *
 * DEGENERATE CASE PRESERVED (GAPS.md §5): if no crossing edge is found, `leastSlack` stays `Infinity` and
 * every tail-segment level becomes `-Infinity`. `normaliseLevels` then produces NaN throughout. Left as
 * found; reachability is unproven, since a negative cut value normally implies a crossing edge exists.
 */
export function optimiseLayering(graph, inTree, levels) {
  const edges = graph.edges;

  let leaving = findNegativeCutEdge(graph, inTree);
  const entering = [];

  while (leaving !== undefined) {
    entering.length = 0;
    let leastSlack = Infinity;

    for (let at = 0; at < edges.length; at++) {
      const edge = edges[at];
      const slack = slackOf(levels, edge);
      // Crossing the cut from head side into tail side, with room to shorten.
      if (leaving.tailSegmentVerts[edge.head]
        && !leaving.tailSegmentVerts[edge.tail]
        && slack > 0) {
        entering.push(edge);
        leastSlack = Math.min(slack, leastSlack);
      }
    }

    const segment = Object.keys(leaving.tailSegmentVerts);
    for (let at = 0; at < segment.length; at++) levels[segment[at]] -= leastSlack;

    // Whichever entering edges became tight join the tree.
    entering.forEach((edge) => {
      if (Math.abs(levels[edge.id1] - levels[edge.id2]) === TIGHT) {
        setInTree(graph, inTree, edge.id, true);
      }
    });

    setInTree(graph, inTree, leaving.id, false);
    leaving = findNegativeCutEdge(graph, inTree);
  }

  return normaliseLevels(levels, graph);
}

/**
 * Layers one component: infer directions, break cycles, seed levels, then optimise.
 *
 * The order is forced. Directions must exist before cycles can be found; cycles must be gone before
 * levels can be assigned; a feasible layering must exist before simplex can improve it.
 *
 * @returns {number[]} the level numbers used
 */
export function layerComponent(component, levels) {
  if (component.edges.length === 0) return [];

  const directed = inferEdgeDirections(component.edges);
  makeAcyclic(directed);

  const { directedAdjacency, incidence } = buildDirectedAdjacency(directed);

  const inTree = [];
  for (let at = 0; at < incidence.edges.length; at++) inTree.push(false);

  assignLevelsByPeeling(directedAdjacency, levels);
  buildTightTree(incidence, inTree, levels);

  return optimiseLayering(incidence, inTree, levels);
}

/**
 * Layers every component and records each vertex's level on it.
 *
 * `topByComponent` collects the level-0 vertices per component, which the tree layout uses as its roots.
 *
 * Levels default to 0 for a vertex no component claimed — an isolated node with no edges — so it sits at
 * the top rather than being left undefined.
 */
export function assignLevelsToComponents(components, itemsById) {
  const levels = {};
  const levelNumbersByComponent = {};
  let maxLevelNum = 0;

  for (let at = 0; at < components.length; at++) {
    levelNumbersByComponent[at] = layerComponent(components[at], levels);
    maxLevelNum = Math.max(maxLevelNum, levelNumbersByComponent[at].length);
  }

  const topByComponent = {};

  forEachValue(itemsById, (item) => {
    item.level = levels[item.id] || 0;
    if (item.level === 0) {
      topByComponent[item.c] = topByComponent[item.c] || [];
      topByComponent[item.c].push(item.id);
    }
  });

  return { topByComponent, maxLevelNum };
}
