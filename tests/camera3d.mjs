// Checks for the 3D camera: run with `node tests/camera3d.mjs`.
import assert from 'node:assert/strict';
import { createCamera3D, coneOutline, convexHull } from '../src/engine/camera3d.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);
const view = { zoom: 2, panX: 10, panY: -5 };
const size = { w: 800, h: 600 };

// Flat camera, z = 0: identical to the 2D projection.
const cam = createCamera3D();
const p = cam.project(30, 40, 0, view, size);
near(p.x, (30 + 10) * 2 + 400, 'flat x');
near(p.y, (40 - 5) * 2 + 300, 'flat y');
near(p.s, 1, 'flat scale');

// Further away = smaller.
assert.ok(cam.project(30, 40, 500, view, size).s < 1, 'perspective shrinks far points');

// The pivot projects to the screen centre plus pan, whatever the angle.
cam.set({ yaw: 1.1, pitch: 0.5, targetX: 70, targetY: -20, targetZ: 300 });
const t = cam.project(70, -20, 300, { zoom: 3, panX: 0, panY: 0 }, size);
near(t.x, 400, 'pivot x'); near(t.y, 300, 'pivot y'); near(t.depth, 0, 'pivot depth');

// Round trip at any orientation.
cam.set({ yaw: 0.7, pitch: -0.4 });
const q = cam.project(120, -80, 250, view, size);
const w = cam.unproject(q.x, q.y, q.depth, view, size);
near(w.x, 120, 'round trip x'); near(w.y, -80, 'round trip y'); near(w.z, 250, 'round trip z');

// Pitch is clamped short of the pole; junk values are ignored.
cam.orbit(0, 1e6);
assert.ok(cam.state.pitch < Math.PI / 2, 'pitch clamped');
cam.set({ yaw: NaN, focal: 'x' });
assert.ok(Number.isFinite(cam.state.yaw) && cam.state.focal === 1500, 'junk ignored');

// Behind the eye is culled.
assert.equal(createCamera3D({ focal: 100 }).project(0, 0, -200, view, size), null, 'behind eye');

// Hull: the square's corners, not the point inside.
assert.equal(convexHull([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 0, y: 2 }]).length, 4, 'hull drops inner point');

// 3D arrowheads: a cone seen side-on is a triangle (length x 2 radius); seen end-on it is
// a disc about 2 radius across with no length: it foreshortens like a real cone.
const flatCam = createCamera3D({ focal: 1e6 }); // near-orthographic, to compare sizes
const proj = (x, y, z) => flatCam.project(x, y, z, { zoom: 1, panX: 0, panY: 0 }, { w: 0, h: 0 });
const extent = o => {
  const xs = o.outline.map(q => q.x); const ys = o.outline.map(q => q.y);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};
const side = coneOutline(proj, [100, 0, 0], [1, 0, 0], 20, 8);
const close = (x, y, msg) => assert.ok(Math.abs(x - y) < 0.01, `${msg}: ${x} vs ${y}`); // tiny perspective left
close(extent(side).w, 20, 'side-on length'); close(extent(side).h, 16, 'side-on width');
const endOn = coneOutline(proj, [0, 0, -100], [0, 0, -1], 20, 8); // pointing at the camera
assert.ok(Math.abs(extent(endOn).w - 16) < 0.2 && Math.abs(extent(endOn).h - 16) < 0.2, 'end-on is a disc');
close(endOn.base.x, 0, 'end-on base under the tip');
const nearCam = createCamera3D({ focal: 50 });
const nearProj = (x, y, z) => nearCam.project(x, y, z, { zoom: 1, panX: 0, panY: 0 }, { w: 0, h: 0 });
assert.equal(coneOutline(nearProj, [0, 0, -500], [0, 0, 1], 20, 8), null, 'behind eye');

console.log('camera3d: ok');
