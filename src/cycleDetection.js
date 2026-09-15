/**
 * Finding cycles in a directed graph, so a hierarchy layout can break them.
 *
 * A hierarchical layout needs a DAG: every edge must point from an earlier level to a later one. Real
 * data has cycles, so some edges have to be reversed first — and choosing *which* means knowing what
 * the cycles are.
 *
 * Two algorithms, used together. **Tarjan** finds strongly connected components: any cycle lies wholly
 * within one, so this narrows the search enormously and also answers "is there any cycle at all"
 * cheaply. **Johnson** then enumerates the actual cycles within a component.
 *
 * Refactored from the minified bundle:
 *   _m -> buildIncidence   qm -> buildDirectedAdjacency
 *   Qm -> findCyclicSubgraph   Jm -> enumerateCycles
 */

/**
 * Cycle enumeration stops after this many.
 *
 * Johnson's algorithm is output-sensitive and a dense component can hold combinatorially many cycles.
 * The caller only needs enough to pick edges to reverse, so the search is abandoned once it has a
 * decent sample rather than being allowed to run away.
 */
const MAX_CYCLES = 100;

/** Below this many vertices a component cannot hold a cycle worth breaking. */
const MIN_CYCLIC_SIZE = 3;

/**
 * Builds a vertex-to-edge incidence map.
 *
 * @param {Array<{id: string, head: string, tail: string}>} edges
 * @param {boolean} [outgoingOnly] when true a vertex lists only edges leaving it, giving a *directed*
 *   adjacency; when false each edge is listed at both ends, giving an undirected one. The same routine
 *   serves both because Tarjan needs the directed view while cycle enumeration walks either way.
 * @returns {{vMap: object, eMap: object, edges: Array, V: number}} `V` counts distinct vertices seen
 */
export function buildIncidence(edges, outgoingOnly) {
  const vMap = {};
  const eMap = {};
  let vertexCount = 0;

  edges.forEach((edge, index) => {
    eMap[edge.id] = index;

    // The tail always records the edge: that is the direction it leaves in.
    if (vMap[edge.tail] === undefined) {
      vertexCount++;
      vMap[edge.tail] = [];
    }
    vMap[edge.tail].push(index);

    // The head's list is created either way, so an isolated sink still appears as a vertex.
    if (vMap[edge.head] === undefined) {
      vertexCount++;
      vMap[edge.head] = [];
    }
    if (!outgoingOnly) vMap[edge.head].push(index);
  });

  return { vMap, eMap, edges, V: vertexCount };
}

/**
 * Builds a plain successor-list adjacency alongside the incidence map.
 *
 * `directedAdjacency[tail]` lists the heads reachable in one step. Heads get an entry too, empty if they
 * have no outgoing edges, so callers can iterate the adjacency without also consulting a vertex list.
 */
export function buildDirectedAdjacency(edges, outgoingOnly = false) {
  const incidence = buildIncidence(edges, outgoingOnly);
  const directedAdjacency = {};

  edges.forEach(({ head, tail }) => {
    const successors = directedAdjacency[tail] = directedAdjacency[tail] || [];
    directedAdjacency[head] = directedAdjacency[head] || [];
    successors.push(head);
  });

  return { directedAdjacency, incidence };
}

/**
 * Finds a strongly connected component containing a cycle.
 *
 * Tarjan's algorithm, with an early exit. A component of more than one vertex is necessarily cyclic, so
 * the first such component found is returned immediately rather than the full decomposition — the caller
 * breaks one cycle at a time and re-runs.
 *
 * @param {{vMap: object, edges: Array}} graph
 * @param {Set<string>} excluded vertices already dealt with, skipped entirely
 * @param {boolean} wantSubgraph return the component as a graph; when false, return `true` merely to
 *   signal that a cycle exists. That cheap mode is what the enumeration loop uses to decide whether to
 *   keep going.
 * @returns {object|true|undefined} a subgraph, `true`, or undefined when acyclic
 */
export function findCyclicSubgraph(graph, excluded, wantSubgraph) {
  /** Discovery index per vertex; its presence also marks "visited". */
  const index = {};
  /** Lowest index reachable from each vertex. */
  const lowLink = {};
  const onStack = new Set();
  const stack = [];

  let nextIndex = 1;

  const visit = (vertex) => {
    stack.push(vertex);
    onStack.add(vertex);
    index[vertex] = nextIndex;
    lowLink[vertex] = nextIndex;
    nextIndex++;

    const incident = graph.vMap[vertex];

    for (let at = 0; at < incident.length; at++) {
      const edge = graph.edges[incident[at]];
      // Whichever end is not this vertex. Works for both directed and undirected incidence.
      const other = vertex === edge.head ? edge.tail : edge.head;

      if (excluded.has(other)) continue;

      if (index[other] === undefined) {
        const found = visit(other);
        // A completed component unwinds the whole recursion.
        if (found) return found;
        lowLink[vertex] = Math.min(lowLink[vertex], lowLink[other]);
      } else if (onStack.has(other)) {
        lowLink[vertex] = Math.min(lowLink[vertex], index[other]);
      }
    }

    // A root of its component: everything above it on the stack forms one.
    if (index[vertex] !== lowLink[vertex]) return undefined;

    const component = new Set();
    let popped;
    let top = stack.length;
    do {
      popped = stack[--top];
      component.add(popped);
      onStack.delete(popped);
    } while (top > 0 && popped !== vertex);
    stack.length = top;

    // A single vertex is not a cycle. Self-loops are handled elsewhere.
    if (component.size <= 1) return undefined;

    if (!wantSubgraph) return true;

    /*
     * Rebuild the component as a standalone graph.
     *
     * DEVIATION PRESERVED (GAPS.md §5): an edge with both ends inside the component is appended
     * **twice** — once while walking each endpoint — because the filter tests only `edge.head`, not
     * which end is being processed. The duplicate carries a distinct index, so `vMap` and `edges` stay
     * internally consistent and the enumeration below simply sees the edge from both sides. Left as
     * found.
     */
    const subgraph = { vMap: {}, eMap: {}, edges: [], V: component.size };
    let nextEdge = 0;

    component.forEach((member) => {
      subgraph.vMap[member] = [];
      const incidentEdges = graph.vMap[member];

      for (let at = 0; at < incidentEdges.length; at++) {
        const edge = graph.edges[incidentEdges[at]];
        if (!excluded.has(edge.head) && component.has(edge.head)) {
          subgraph.vMap[member].push(nextEdge);
          subgraph.edges.push(edge);
          nextEdge++;
        }
      }
    });

    return subgraph;
  };

  const vertices = Object.keys(graph.vMap);
  for (let at = 0; at < vertices.length; at++) {
    const vertex = vertices[at];
    if (excluded.has(vertex) || index[vertex]) continue;

    const found = visit(vertex);
    if (found) return found;
  }

  return undefined;
}

/**
 * Enumerates cycles through each vertex in turn.
 *
 * Johnson's algorithm. The essential idea is the **blocked set**: once a vertex has been explored
 * without finding a cycle back to the start, it is blocked so no later search from the same start
 * revisits it. That is what keeps the algorithm output-sensitive rather than exponential.
 *
 * Blocking has to be undone selectively when a cycle *is* found, which is what the blocking map records:
 * for each blocked vertex, which vertices are waiting on it to unblock. `unblock` walks that graph.
 *
 * Once a vertex has been used as a start it is added to `excluded`, so each cycle is reported from one
 * canonical starting point rather than once per rotation.
 *
 * @param {{vMap: object, edges: Array, V: number}} graph mutated: `V` is decremented as starts are used
 * @param {Set<string>} excluded also mutated, gaining each start vertex
 * @returns {Array<Array<object>>} cycles, each an ordered list of edges
 */
export function enumerateCycles(graph, excluded) {
  const cycles = [];
  /** Edges of the path currently being explored. */
  const path = [];
  /** For each blocked vertex, the vertices to unblock when it unblocks. */
  const blockedBy = new Map();
  const blocked = new Set();

  /** The vertex the current search must return to for a cycle. */
  let start;
  /** Set once the cycle cap is hit, to unwind the recursion. */
  let capped = false;

  const unblock = (vertex) => {
    blocked.delete(vertex);
    const waiting = blockedBy.get(vertex);
    if (waiting === undefined) return;

    waiting.forEach((dependent) => {
      if (blocked.has(dependent)) unblock(dependent);
    });
    waiting.clear();
  };

  const search = (vertex) => {
    // A stripped assertion sat here in the artifact — see GAPS.md §4.
    let foundCycle = false;
    blocked.add(vertex);

    const incident = graph.vMap[vertex];
    const neighbours = [];

    for (let at = 0; at < incident.length; at++) {
      if (capped) return true;

      const edge = graph.edges[incident[at]];
      const other = edge.head === vertex ? edge.tail : edge.head;

      if (excluded.has(other)) continue;

      neighbours.push(other);

      if (other === start) {
        // Closed the loop: the path plus this edge is a cycle.
        cycles.push([...path, edge]);
        foundCycle = true;
      } else if (!blocked.has(other)) {
        path.push(edge);
        foundCycle = search(other);
      }
    }

    /*
     * DEVIATION PRESERVED (GAPS.md §5): popped unconditionally, although the matching push happens
     * inside the loop and only on the recursive branch. So a vertex whose neighbours all closed the loop
     * directly, or which had none to explore, still pops an edge belonging to its caller. Left as found;
     * it perturbs which edges appear in later reported cycles rather than whether cycles are found.
     */
    path.pop();

    if (foundCycle) {
      // Unblocking is what allows other cycles through this vertex to be found later. Past the cap,
      // stop unblocking and let the recursion unwind instead.
      if (cycles.length < MAX_CYCLES) unblock(vertex); else capped = true;
      return true;
    }

    // No cycle through here: block it, and record who should be woken if that changes.
    neighbours.forEach((neighbour) => {
      let waiting = blockedBy.get(neighbour);
      if (!waiting) {
        waiting = new Set();
        blockedBy.set(neighbour, waiting);
      }
      waiting.add(vertex);
    });

    return false;
  };

  const vertices = Object.keys(graph.vMap);

  for (let at = 0; at < vertices.length; at++) {
    start = vertices[at];
    if (excluded.has(start)) continue;

    blockedBy.clear();
    blocked.clear();
    search(start);

    // Retired as a start point, so cycles are not re-reported from a rotation of the same loop.
    excluded.add(start);
    graph.V--;

    if (graph.V < MIN_CYCLIC_SIZE) break;
    // Cheap existence check: stop as soon as what remains is acyclic.
    if (!findCyclicSubgraph(graph, excluded, false)) break;
  }

  return cycles;
}
