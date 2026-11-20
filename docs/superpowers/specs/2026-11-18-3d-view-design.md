# Graph Nexus 3D view — design and plan

Status: **done**. Phases 1–5 are implemented and tested. User docs:
`API Document/graph-nexus/features/3d-view.html`. Demo: `Examples/3D/`.

## What

An opt-in 3D view for the existing chart. Nodes get a `z` coordinate and are
drawn through an orbit camera, so users can rotate a dense network to pull
apart clusters that overlap in 2D. It is the same chart with the same items,
styles, events and API, plus depth.

```js
chart.options({ view3d: true });          // or { fog: true }
chart.layout('organic');                  // 3D placement, then fit
chart.camera({ yaw: 0.6, pitch: -0.3 }, { animate: true });
```

### Goals (all met)
- `options.view3d` toggles 3D on a live chart; off restores the exact 2D picture.
- Orbit, pan, zoom and fit work in 3D.
- The force layouts (`standard` / `organic` / `tweak`) place nodes in 3D.
- Click / hover / select / drag nodes in 3D.
- Labels, glyphs, borders, halos, arrows and link styles keep working (projected).
- Canvas and WebGL modes both work.

### Non-goals (v1)
- Lit / shaded spheres, meshes, textures, VR. Nodes stay camera-facing discs.
- 3D for map mode, time bar, bands, background gradient. These stay 2D-only;
  `view3d` is ignored while map mode is shown.
- 3D versions of layered / radial / lens / structural layouts. They set z = 0
  (a flat sheet you can still orbit).
- New dependencies (no three.js).

### Anti-goals
- Any change to the 2D picture when `view3d` is off. Checked by
  `tests/api.spec.mjs` (101/101) and by the "flat 3D camera draws exactly like
  2D" pixel check in `tests/view3d.spec.mjs`.
- A parallel 3D renderer that duplicates node / link drawing.

## How

### Key decision: project, don't re-render

Every node, link, label and hit-test goes through one function:
`placeNode()` in `src/graph-nexus.js`. It returns screen `{x, y, r, s}`, and
all drawing scales by `s`. So 3D is a projection inside `placeNode`, and the
whole 2D drawing stack (canvas and WebGL layer) draws a correct perspective
picture.

### Projection (`src/engine/camera3d.js`)

```
c      = rotate(world - target)          yaw about Y, then pitch about X
s      = focal / (focal + c.z)           perspective scale, 1 on the pivot plane
screen = (c.xy * s + pan) * zoom + centre
```

The chart's existing `view` (`zoom`, `panX`, `panY`) is applied **after** the
camera turns, as a screen-plane offset. Pan drags, arrow keys, `pan()`,
`viewOptions()`, wheel zoom and `zoomAround` therefore work unchanged in 3D.
The orbit pivot (`target`) is separate state, which fit moves to the middle of
the nodes. With yaw = pitch = 0, target = 0 and z = 0, this equals the 2D
projection exactly.

### Approaches considered
| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Camera projection inside `placeNode`, painter's sort by depth | Smallest change, every feature carries over. Discs, not spheres; no depth buffer (O(n log n) sort per frame). |
| B | WebGL-only 3D renderer (perspective shaders, depth buffer) | Real depth testing, faster at 50k+ nodes. Labels, glyphs, decorations and canvas mode all need re-doing. |
| C | Embed three.js | Lighting and meshes for free. New dependency, a second scene graph, and all the styling done twice. |

Upgrade path: if A is too slow for very large graphs, add B's depth-buffered
disc shader as a WebGL-mode optimisation. The projection maths stays the same.

## What was built, by phase

### Phase 1 — Navigation ✔
- Background drag orbits. Shift-drag or `handMode` pans; alt-drag draws a marquee.
- Wheel / double-click zoom: unchanged code, correct by construction (see Projection).
- `fitView3D`: projects the nodes (radius × perspective), frames the screen
  extents; `zoom('fit')` also moves the pivot to the centre of the 3D bounds.
  Exports use the current camera without moving the pivot.
- Navigation arrows orbit by π/8; arrow keys still pan.
- `setView` interpolates camera values, so `camera(next, { animate })`, fit
  and arrow orbits animate.
- `pan('selection')` and overview clicks move the pivot.

### Phase 2 — Picking and dragging ✔
- `hitTest` picks the nearest node (smallest depth) among nodes under the pointer.
- Node drag unprojects the pointer at the node's own depth, so it stays under the
  pointer and moves in the camera-facing plane.
- `viewCoordinates(x, y, z)` projects (null when behind the eye);
  `worldCoordinates(x, y)` returns `{x, y, z}` on the pivot plane.

### Phase 3 — 3D force layout ✔
- `forceComponent3D` and `barnesHut3D` (octree) in `src/engine/layouts.js`:
  the same force law, constants and cooling as 2D, with z carried through. They
  are kept **separate** so the calibrated 2D path and its `consistent` random
  sequence stay byte-identical.
- `runLayout(..., { dimensions: 3 })`; `chart.layout` defaults it from
  `options.view3d`. Any other run flattens z to 0. 2D nodes never gain a z.
- Layout animation tweens z.

### Phase 4 — Depth correctness ✔
- Canvas mode: links (at mean end depth), nodes with their halos, and open
  combos (one radius behind their centre) are drawn in one far-to-near pass.
- Fog: `view3d: { fog: true }`, opacity `clamp(1 − 0.8·depth/focal, 0.2, 1)`
  on nodes, halos and links.

### Phase 5 — Docs, demo, tests ✔
- Docs: `features/3d-view.html` plus nav entry; typings feed `api-signatures.html`.
- Demo: `Examples/3D/` (Enron data, 3D / fog toggles, spin).
- Tests: `npm test` runs `tests/camera3d.mjs` and `tests/layout3d.mjs`;
  `npm run test:3d` runs `tests/view3d.spec.mjs` (10 browser checks; needs a
  server, see the file header).

## Former limits, now solved
- **WebGL depth order:** the GL layer has an ordered mode (`begin(size, bg, true)`).
  Primitives keep submission order as draw ranges over buffers uploaded once,
  and halos join the disc stream. One draw call per run (marked `ponytail:`);
  depth-buffered discs are the upgrade if huge 3D charts need it.
- **Overview:** in 3D it draws the projected scene in pivot-plane coordinates,
  the space `toWorld` and pan already use, so the view rectangle and click-to-pan
  are the 2D code.
- **Combo children depth:** offsets carry `dz` (only once a combo or child has
  a z, so 2D items never gain one); `syncChildren` and `afterMove` keep it, and
  `combine` puts the combo at the children's mean depth.
- **3D overlap pass:** components above `BH_THRESHOLD` use a 3D grid hash
  (`gridNeighbours3D`), as 2D does.

## Remaining limits (by design)
- Labels, glyphs and arrowheads live on the 2D canvas. In WebGL mode they sit
  above every body; canvas mode depth-sorts them with their node.
- Arrangements inside combos are flat (in the combo's depth plane).
- Small components are packed in x/y; each is centred at z = 0.

Tests: `tests/view3d.spec.mjs` covers the limit fixes (canvas and WebGL crossing
pixel, combo depth, overview projection), 14 checks in all.

## Follow-up (mouse and depth look)
- Mouse in 3D: left-drag rotates (hand mode no longer turns it into pan),
  right-drag pans from anywhere, shift-drag pans, alt-drag draws a marquee. The
  native context menu is suppressed in 3D; a still right press is not a click.
- Sphere shading, on by default in 3D (`view3d: { shading: false }` turns it off):
  a radial-gradient overlay on canvas, and the same highlight / rim in the WebGL
  disc shader (`u_shade`). Box nodes, donuts and SVG/PDF exports stay flat.
- The Centrality demo uses `view3d: { fog: true }` and hides its drag-mode button in 3D.

## Follow-up (Enterprise Context Platform style)
The 3D look follows the ECP graph engine (`features/graph-engine/webgl-scene.tsx`):
flat camera-facing discs with a thin rim and the label inside, grey links, an accent
halo on the selection, the rest faded, and the camera flying to the clicked node.
- Library: sphere shading is now opt-in (`view3d: { shading: true }`); 3D labels show
  only on discs >= `labelMinRadius` px (default 16, as ECP's `LABEL_MIN_PX`), plus the
  selection.
- Centrality demo (3D): ECP's 16-colour categorical palette (fill / rim / text) by
  Louvain cluster, links `#A19B95` (ECP's muted lerped 35 % to the surface), red accent
  `#EC1C24` for selected links and halo, `chart.foreground()` fading outside the
  neighbourhood at `backgroundAlpha: 0.15` (ECP fades 85 %), `pan('selection')` to fly
  to a clicked node. Centrality sizes still apply; colours stay by cluster in 3D.

## Follow-up (Centrality looked flat)
- Cause: the main component was laid out in 3D (z spread about equal to x / y),
  but the small components were still packed on the 2D arc, a flat ring beside the ball.
  `packSphere` now puts them on a sphere shell around the largest component
  (Fibonacci spiral), so the whole drawing has volume. Tested in `tests/layout3d.mjs`.
- The Centrality demo is back to its original colours and selection style in 3D
  (the ECP palette, fading and accent were dropped); it keeps fog and fly-to-node.
- `labelMinRadius` now defaults to 0 (every label, as in 2D); 16 is opt-in.

## Follow-up (3D arrowheads, after ECP)
ECP draws arrowheads as `ConeGeometry` meshes along the 3D link direction. Graph Nexus
now does the equivalent without three.js: `coneOutline` (camera3d.js) projects the tip
and a 16-point base ring and fills their convex hull, which is the cone's silhouette.
It's built in world space: tip on the node's edge along the centre line, length
`8 + 1.556 w`, base diameter equal to the length (the 2D head's rule). Straight links
only; curves and back-offs keep the 2D head, as does any cone behind the eye. Tests:
unit (side-on triangle, end-on disc, behind eye) and a browser row-width check that
fails if the cone path is off.

## Follow-up (link ends over labels)
In 3D a nearer link draws over a node, and lines ran from centre to centre, so they
crossed node labels. Now: (1) an end without a head starts at the node's edge (the 3D
surface point on straight links, the screen edge on curves); (2) nodes sort one radius
nearer than their centre, like ECP's disc on the camera side, so a node covers its own
link ends and arrowheads. The flat-equals-2D check now allows anti-aliasing (no pixel
off by more than 40): shortened lines shift edge coverage by up to 16. Both behaviours
have browser tests that fail when the code is switched off.

## Follow-up (links leaving toward the camera)
A link leaving a node toward the camera exits the 3D sphere inside the flat disc on
screen, so its line and arrowhead still crossed the label. `linkExit` now walks the 3D
centre line from the node and returns the first point outside both the node and its
drawn disc (bisection on the projected distance against `outerOf`). Line ends start
there, and cone heads slide further out until their whole outline is clear (an end-on
cone is a disc around its axis). Tested: no link pixels inside the disc, with and
without an arrowhead; the test fails with the disc check turned off.
