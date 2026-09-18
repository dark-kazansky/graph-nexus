/**
 * The geometry/layout namespace, matching the bundle's `wl` object at line 4257.
 *
 * That object records the **original public names** for a lot of what earlier
 * modules ported under descriptive names of my own choosing. This module is the
 * reconciliation: it re-exports each implementation under the name your source
 * actually used, so call sites in the rest of the bundle line up.
 *
 * Mapping, artifact symbol -> original public name -> where it lives here:
 *
 *   Ys -> nbody              quadtree.js (quadtrees)
 *   Ua -> delaunay           delaunay.js
 *   qa -> hull               concavity.js (concavity)
 *   dl -> circlePacking      circlePacking.js
 *   ol -> binPacking         binPacking.js
 *   yl -> radialExtents      enclosingCircle.js
 *   vl -> dbscan             dbscan.js
 *   Ls -> LinearQuadTree     quadtree.js (Quadtree)
 *   Hr -> Rect               box.js (boxes)
 *   fl -> fastStress         enclosingCircle.js
 *   Ca -> origin             delaunay.js (ORIGIN)
 *   Sa -> unit               delaunay.js (normalise)
 *   La -> dot                RECONSTRUCTED below (as `dot2d`)
 *   Ba -> lerp2d             delaunay.js (lerpTowards)
 *   Ta -> circleIntersecting delaunay.js (circumcircle)
 *   Ra -> pointExtents       delaunay.js (boundsOfPoints)
 *   Ya -> circleExtents      delaunay.js (boundsOfCircles)
 *   Za -> rectExtents        delaunay.js (boundsOfBoxes)
 *
 * Two naming notes worth keeping:
 *   - `Ls` is `LinearQuadTree` in your API, not `Quadtree`. The "linear" refers
 *     to the Morton/Z-order linearisation it is built on.
 *   - `Ta` is `circleIntersecting` in your API even though the operation it
 *     performs is a circumcircle. The descriptive name is kept as the primary
 *     export in delaunay.js and the original is aliased here.
 */

import { Quadtree, quadtrees } from '../geometry/quadtree.js';
import { boxes } from '../geometry/box.js';
import { binPacking } from '../packing-core/binPacking.js';
import { circlePacking } from '../packing-core/circlePacking.js';
import { concavity } from '../geometry/concavity.js';
import { dbscan } from '../core/dbscan.js';
import { fastStress, radialExtents } from '../geometry/enclosingCircle.js';
import {
  ORIGIN,
  boundsOfBoxes,
  boundsOfCircles,
  boundsOfPoints,
  circumcircle,
  delaunay,
  lerpTowards,
  normalise,
} from '../geometry/delaunay.js';

/**
 * RECONSTRUCTED (`La`, declaration lost from the artifact — see GAPS.md §1).
 *
 * Exported as `dot` beside `unit` and `lerp2d`, all of which take the same
 * `{x, y}` points, so this is the 2D dot product. Note the neighbouring
 * `fastStress` computes its own dot product inline rather than calling this,
 * which is why the loss went unnoticed: nothing in the artifact calls it.
 *
 * Named `dot2d` at module scope because `tensor.js` already exports a `dot` for
 * tensor views. The original name is preserved on the namespace below.
 */
export function dot2d(a, b) {
  return a.x * b.x + a.y * b.y;
}

/** Namespace matching the bundle's `wl`. */
export const layoutMath = {
  __proto__: null,

  nbody: quadtrees,
  delaunay,
  hull: concavity,
  circlePacking,
  binPacking,
  radialExtents,
  dbscan,

  LinearQuadTree: Quadtree,
  get Rect() {
    return boxes;
  },

  fastStress,
  origin: ORIGIN,
  unit: normalise,
  dot: dot2d,
  lerp2d: lerpTowards,
  circleIntersecting: circumcircle,
  pointExtents: boundsOfPoints,
  circleExtents: boundsOfCircles,
  rectExtents: boundsOfBoxes,
};

/** Original public aliases, for call sites that use them directly. */
export {
  Quadtree as LinearQuadTree,
  normalise as unit,
  lerpTowards as lerp2d,
  circumcircle as circleIntersecting,
  boundsOfPoints as pointExtents,
  boundsOfCircles as circleExtents,
  boundsOfBoxes as rectExtents,
};
