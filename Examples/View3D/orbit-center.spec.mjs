import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
// After every view change the drawing must sit in the middle of the screen and stay framed
// through a full turn. The cone layouts (hierarchy, sequential) must turn about the
// internet node: the pivot sits on it, so it stays put on the centre line however the view
// spins or tilts. The other layouts turn about the middle of the drawing, which is kept on
// the screen centre.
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

// The orbit pivot in the world and on screen, and where the internet node is on screen.
const measure = () => page.evaluate(() => {
  const c = window.demo.chart;
  const cam = c.camera();
  const vo = c.viewOptions();
  const i = c.getItem('internet');
  const pivot = c.viewCoordinates(cam.targetX, cam.targetY, cam.targetZ);
  const tip = c.viewCoordinates(i.x, i.y, i.z || 0);
  return {
    pivotOff: [pivot.x - vo.width / 2, pivot.y - vo.height / 2],
    tipOff: [tip.x - vo.width / 2, tip.y - vo.height / 2],
    onTip: Math.hypot(cam.targetX - i.x, cam.targetY - i.y, cam.targetZ - (i.z || 0)),
    yaw: cam.yaw,
    pitch: cam.pitch,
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
const onCentreLine = (m) => Math.abs(m.tipOff[0]) <= 1;
// How far the drawn outline may sit from the screen centre. The cone layouts are
// rotationally symmetric, so they stay centred at every angle; the others keep the pivot
// centred and stay framed, but their outline shifts a little as they turn.
const centred = (k, slack) => !!k && Math.abs(k.off[0]) <= k.size[0] * slack && Math.abs(k.off[1]) <= k.size[1] * slack;
const round = (v) => Math.round(v * 10) / 10;
const show = (m, k) => ({ pivotOff: m.pivotOff.map(round), tipOff: m.tipOff.map(round), onTip: round(m.onTip), inkOff: k && k.off.map(round) });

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
    if (cones.includes(name)) {
      check(`${tag} turns about the internet node`, m.onTip < 1e-6, show(m, k));
      check(`${tag} keeps the internet node on the vertical centre line`, onCentreLine(m), show(m, k));
    } else {
      check(`${tag} keeps the orbit pivot on the screen centre`, onCentre(m), show(m, k));
    }
    check(`${tag} keeps the drawing in the middle of the screen`, centred(k, cones.includes(name) ? 0.03 : 0.1), show(m, k));
    check(`${tag} stays framed through a full turn`, await framed(), show(m, k));
  }
}

// On the hierarchy: spinning and tilting must leave the internet node exactly where it is.
await page.getByRole('button', { name: 'Hierarchy', exact: true }).click();
await page.waitForTimeout(1600);
await page.evaluate(() => window.demo.rotate(true));
const before = await measure();
await page.waitForTimeout(700);
const turned = await measure();
check('spinning turns the camera without moving the pivot or the internet node',
  turned.yaw !== before.yaw && turned.onTip < 1e-6 && turned.pivot.every((v, i) => Math.abs(v - before.pivot[i]) < 1e-6)
  && Math.hypot(turned.tipOff[0] - before.tipOff[0], turned.tipOff[1] - before.tipOff[1]) <= 1,
  { before: show(before, null), turned: show(turned, null) });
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
check('dragging turns and tilts the cone about the internet node',
  dragged.yaw !== turned.yaw && dragged.pitch !== turned.pitch && dragged.onTip < 1e-6 && onCentreLine(dragged)
  && Math.hypot(dragged.tipOff[0] - before.tipOff[0], dragged.tipOff[1] - before.tipOff[1]) <= 1,
  show(dragged, draggedInk));

await page.getByRole('button', { name: 'Reset camera' }).click();
await page.waitForTimeout(1600); // 600 ms to turn, then 600 ms to fit
await page.mouse.move(1270, 400);
await page.waitForTimeout(200);
const reset = await measure();
const resetInk = await inkOff();
check('reset camera turns about the internet node and centres the drawing', reset.onTip < 1e-6 && onCentreLine(reset) && centred(resetInk, 0.03), show(reset, resetInk));
const angles = await page.evaluate(() => window.demo.chart.camera());
check('reset camera restores the default angles', Math.abs(angles.yaw - 0.6) < 1e-6 && Math.abs(angles.pitch + 0.6) < 1e-6, { yaw: angles.yaw, pitch: angles.pitch });

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
