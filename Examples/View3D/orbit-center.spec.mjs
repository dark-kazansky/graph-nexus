import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
// After every view change the drawing must sit in the middle of the screen, with the
// orbit pivot (and so the rotation axis) on that same centre, and it must stay framed
// through a full turn.
const BASE = process.env.BASE_URL || 'http://localhost:5063';
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(`${BASE}/?debug`, { waitUntil: 'load' });
await page.waitForFunction(() => window.ready, null, { timeout: 20000 });
await page.waitForTimeout(1500);

// The orbit pivot: where it is in the world, and where that lands on screen.
const measure = () => page.evaluate(() => {
  const c = window.demo.chart;
  const cam = c.camera();
  const vo = c.viewOptions();
  const pivot = c.viewCoordinates(cam.targetX, cam.targetY, cam.targetZ);
  const i = c.getItem('internet');
  return {
    pivotOff: [pivot.x - vo.width / 2, pivot.y - vo.height / 2],
    axisOff: Math.hypot(cam.targetX - i.x, cam.targetZ),
    yaw: cam.yaw,
    pivot: [cam.targetX, cam.targetY, cam.targetZ],
  };
});

// What is actually drawn: every pixel on the chart's canvases that is not background,
// and how far the middle of that outline is from the middle of the screen.
const inkOff = () => page.evaluate(() => {
  const canvases = [...document.querySelectorAll('#chart canvas')];
  const cv = document.createElement('canvas');
  cv.width = canvases[0].clientWidth; cv.height = canvases[0].clientHeight;
  const g = cv.getContext('2d');
  canvases.forEach((c) => g.drawImage(c, 0, 0, cv.width, cv.height));
  const d = g.getImageData(0, 0, cv.width, cv.height).data;
  const count = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    count.set(k, (count.get(k) || 0) + 1);
  }
  const bg = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const [br, bgc, bb] = [(bg >> 16) & 255, (bg >> 8) & 255, bg & 255];
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  for (let y = 0; y < cv.height; y++) {
    for (let x = 0; x < cv.width; x++) {
      const i = (y * cv.width + x) * 4;
      if (Math.abs(d[i] - br) + Math.abs(d[i + 1] - bgc) + Math.abs(d[i + 2] - bb) > 30) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (!(minX <= maxX)) return null;
  return {
    off: [(minX + maxX) / 2 - cv.width / 2, (minY + maxY) / 2 - cv.height / 2],
    size: [cv.width, cv.height],
  };
});

// Every node inside the view at four angles a quarter turn apart.
const framed = () => page.evaluate(() => {
  const c = window.demo.chart;
  const vo = c.viewOptions();
  const yaw = c.camera().yaw;
  let inside = true;
  for (const k of [0, 1, 2, 3]) {
    c.camera({ yaw: yaw + (k * Math.PI) / 2 });
    c.each({ type: 'node' }, (n) => {
      const p = c.viewCoordinates(n.x || 0, n.y || 0, n.z || 0);
      if (!p || p.x < 0 || p.y < 0 || p.x > vo.width || p.y > vo.height) inside = false;
    });
  }
  c.camera({ yaw });
  return inside;
});

const onCentre = (m) => Math.hypot(m.pivotOff[0], m.pivotOff[1]) <= 1;
// How far the drawn outline may sit from the screen centre. The cone layouts are
// rotationally symmetric, so they stay centred at every angle; the others keep the pivot
// centred and stay framed, but their outline shifts a little as they turn.
const centred = (k, slack) => !!k && Math.abs(k.off[0]) <= k.size[0] * slack && Math.abs(k.off[1]) <= k.size[1] * slack;
const round = (v) => Math.round(v * 10) / 10;
const show = (m, k) => ({ pivotOff: m.pivotOff.map(round), inkOff: k && k.off.map(round), axisOff: round(m.axisOff) });

const layouts = ['Organic', 'Hierarchy', 'Sequential', 'Radial', 'Lens', 'Structural'];
const cones = ['Hierarchy', 'Sequential'];

for (const spin of [true, false]) {
  await page.evaluate((on) => { if (!on) window.demo.stopSpin(); else window.demo.rotate(true); }, spin);
  for (const name of layouts) {
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForTimeout(1600);
    const m = await measure();
    const k = await inkOff();
    const tag = `auto-rotate ${spin ? 'on ' : 'off'}: ${name.toLowerCase()}`;
    check(`${tag} keeps the orbit pivot on the screen centre`, onCentre(m), show(m, k));
    check(`${tag} keeps the drawing in the middle of the screen`, centred(k, cones.includes(name) ? 0.03 : 0.1), show(m, k));
    check(`${tag} stays framed through a full turn`, await framed(), show(m, k));
    if (cones.includes(name)) {
      check(`${tag} turns about the pillar through the internet`, m.axisOff < 1, show(m, k));
    }
  }
}

// The pivot must not drift while the camera turns, and a drag must not move it.
// Checked on the hierarchy, the cone that turns about its own axis.
await page.getByRole('button', { name: 'Hierarchy', exact: true }).click();
await page.waitForTimeout(1600);
await page.evaluate(() => window.demo.rotate(true));
const before = await measure();
await page.waitForTimeout(700);
const turned = await measure();
check('auto-rotate turns the camera without moving the pivot', turned.yaw !== before.yaw && onCentre(turned) && turned.pivot.every((v, i) => Math.abs(v - before.pivot[i]) < 1e-6), { before: show(before, null), turned: show(turned, null) });
await page.evaluate(() => window.demo.stopSpin());
await page.mouse.move(60, 700);
await page.mouse.down();
await page.mouse.move(220, 640, { steps: 8 });
await page.mouse.up();
// The pointer leaves the chart first: a hovered node draws a halo that would stretch the outline.
await page.mouse.move(1270, 400);
await page.waitForTimeout(200);
const dragged = await measure();
const draggedInk = await inkOff();
// A drag turns the view without a new fit, so the pivot and the axis must hold; the outline
// only has to stay near the middle (the pitch changed since the last fit).
check('drag orbits about the screen centre', dragged.yaw !== turned.yaw && onCentre(dragged) && dragged.axisOff < 1 && centred(draggedInk, 0.05), show(dragged, draggedInk));

await page.getByRole('button', { name: 'Reset camera' }).click();
await page.waitForTimeout(1600); // 600 ms to turn, then 600 ms to fit
await page.mouse.move(1270, 400);
await page.waitForTimeout(200);
const reset = await measure();
const resetInk = await inkOff();
check('reset camera keeps the pivot and the drawing on the screen centre', onCentre(reset) && centred(resetInk, 0.03) && reset.axisOff < 1, show(reset, resetInk));
const angles = await page.evaluate(() => window.demo.chart.camera());
check('reset camera restores the default angles', Math.abs(angles.yaw - 0.6) < 1e-6 && Math.abs(angles.pitch + 0.6) < 1e-6, { yaw: angles.yaw, pitch: angles.pitch });

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
