/**
 * Building the synthetic nodes and edges that stand in for edges spanning more than one level.
 *
 * The ordering and coordinate phases assume every edge joins adjacent levels. An edge from level 1 to level 4 is
 * therefore replaced by a chain of dummy nodes, one per level in between, and a same-level edge is replaced by a
 * detour through a dummy on a neighbouring level. Downstream passes treat dummies as ordinary nodes and the routing
 * phase later reads their positions back as bend points.
 *
 * Everything here is a closure over one layout run, so the dummy id counter and the collections being appended to
 * do not have to be threaded through every call.
 *
 * Refactored from the minified bundle: `Iy` -> `createDummyInserter` (lines 11221–11255).
 *
 * NOTE ON PROVENANCE. This file was accidentally overwritten during the port and has been re-derived from the
 * artifact. The exported name and signature are unchanged and its callers in `dummyInsertion.js` are unmodified,
 * but the surrounding prose and local naming may not match the first pass. The behaviour is what the artifact
 * specifies, including the corruption fixes noted below.
 */

import { DUMMY_ID_PREFIX, DEFAULT_NODE_RADIUS } from '../../layout-core/layoutGeometry.js';

/**
 * Creates the dummy-insertion helpers for one layout run.
 *
 * @param {Object<string, object>} itemsById mutated: dummies are added
 * @param {Array<object>} edges mutated: synthetic edges are appended
 * @param {Object<string, {vertices: object, edges: Array}>} components mutated
 * @param {Object<string, true>} hasParent mutated: every dummy is recorded as anchored from above
 * @param {number} maxLevelNum used to decide whether a downward detour has room
 * @returns {{insertEdge: Function, insertChain: Function, insertInternalLink: Function}}
 */
export function createDummyInserter(itemsById, edges, components, hasParent, maxLevelNum) {
  /** Distinguishes dummies created for the same original node. */
  let dummySeq = 0;

  /**
   * Creates a dummy one level **above** `from`, carrying enough of `from`'s identity for the routing phase to
   * associate it back with the original edge.
   *
   * `origId` is propagated rather than overwritten, so every dummy in a chain names the same original node however
   * long the chain is. Dummies are given the default radius and matching extents so the spacing passes can measure
   * them without a sizer.
   *
   * Marking the dummy in `hasParent` unconditionally keeps the orphan-reconnection pass from trying to anchor it —
   * a dummy is by construction part of a chain that already reaches upwards.
   *
   * @param {object} from
   * @param {string} duType `'chain'` for a span, `'intra'` for a same-level detour
   */
  function createDummy(from, duType) {
    const origId = from.origId || from.id;

    const dummy = {
      id: `${DUMMY_ID_PREFIX + origId}-${dummySeq++}`,
      level: from.level - 1,
      origId,
      x: 0,
      y: 0,
      c: from.c,
      r: DEFAULT_NODE_RADIUS,
      fixed: false,
      col: undefined,
      lc: from.lc,
      duType,
      extentsAlongLevel: { before: DEFAULT_NODE_RADIUS, after: DEFAULT_NODE_RADIUS },
      extentsBetweenLevels: { before: DEFAULT_NODE_RADIUS, after: DEFAULT_NODE_RADIUS },
    };

    itemsById[dummy.id] = dummy;
    components[from.c].vertices[dummy.id] = dummy;
    hasParent[dummy.id] = true;

    return dummy;
  }

  /**
   * Adds an edge to both the flat edge list and its component.
   *
   * The edge only gets a `level` when both ends have one; the deeper end wins, matching the convention
   * `buildLevelStructure` relies on.
   */
  function insertEdge(from, to, componentKey, numLinks = 0) {
    const edge = {
      id: `${DUMMY_ID_PREFIX + from.id}-${to.id}`,
      id1: from.id,
      id2: to.id,
      c: componentKey,
      numLinks,
    };

    if ('level' in from && 'level' in to) {
      edge.level = Math.max(from.level, to.level);
    }

    edges.push(edge);
    components[componentKey].edges.push(edge);

    return edge;
  }

  /**
   * Replaces a multi-level edge with a chain of dummies, one per intervening level.
   *
   * Recurses upwards from `deeper`, adding one dummy per step, and stops once a dummy lands directly below
   * `shallower`. The original edge is not removed here — see the note in GAPS §5 about spanning edges being kept
   * alongside their chains.
   *
   * `runsDownward` records whether the original edge was declared from the shallower end. Each synthetic link is
   * oriented to match, so the chain reads in the same direction as the edge it replaces and arrowheads still point
   * the way the user drew them.
   *
   * CORRUPTION FIXED (GAPS §2). The artifact calls `r(...)`, where `r` is the **dummy object** just created by
   * `const r = s(t, "chain")`. Calling an object throws. `insertEdge` — the local `a` — is meanwhile **never
   * referenced anywhere in this closure except the returned object**, so no link in any chain was ever created.
   * Per the established pattern the first argument survived, which is what fixes the orientation of each link.
   *
   * @param {object} deeper
   * @param {object} shallower
   * @param {object} edge the original edge being replaced
   */
  function insertChain(deeper, shallower, edge) {
    const componentKey = edge.c;
    const numLinks = edge.numLinks;

    const dummy = createDummy(deeper, 'chain');
    const runsDownward = edge.id1 === shallower.id;

    // Link the new dummy to the deeper node, in the original edge's direction.
    insertEdge(
      runsDownward ? dummy : deeper,
      runsDownward ? deeper : dummy,
      componentKey,
      numLinks,
    );

    if (dummy.level === shallower.level + 1) {
      // Directly below the shallower end: close the chain.
      insertEdge(
        runsDownward ? shallower : dummy,
        runsDownward ? dummy : shallower,
        componentKey,
        numLinks,
      );
    } else {
      insertChain(dummy, shallower, edge);
    }
  }

  /**
   * Replaces a same-level edge with a detour through a neighbouring level.
   *
   * Up to **two** detours are created, one above and one below, and both are kept — so a same-level edge in the
   * middle of a graph becomes two parallel two-hop paths rather than one. Each is skipped when there is no room:
   * no level above 0, and nothing below `maxLevelNum - 1`.
   *
   * The downward dummy is built by the same upward helper and then moved two levels, which is why it is created and
   * adjusted rather than positioned directly.
   *
   * CORRUPTION FIXED (GAPS §2). As in `insertChain`, the artifact calls `r(...)` — here `r` is
   * `edge.numLinks`, a **number**. Same proof: `insertEdge` is otherwise unreferenced, so no detour was ever wired
   * up, and the first argument of each call survived.
   */
  function insertInternalLink(from, to, edge) {
    const componentKey = edge.c;
    const numLinks = edge.numLinks;

    if (from.level > 0) {
      const dummy = createDummy(from, 'intra');
      insertEdge(from, dummy, componentKey, numLinks);
      insertEdge(dummy, to, componentKey, numLinks);
    }

    if (from.level < maxLevelNum - 1) {
      const dummy = createDummy(from, 'intra');
      // Created one level up; shift it to one level down.
      dummy.level += 2;
      insertEdge(from, dummy, componentKey, numLinks);
      insertEdge(dummy, to, componentKey, numLinks);
    }
  }

  return { insertEdge, insertChain, insertInternalLink };
}
