import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
// For every layout the orbit pivot (camera target) must be the centre of the graph's
// 3D bounds, and it must stay there while the camera turns.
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

const measure = () => page.evaluate(() => {
  const c = window.demo.chart;
  const cam = c.camera();
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  c.each({ type: 'node' }, (n) => [n.x || 0, n.y || 0, n.z || 0].forEach((v, i) => { lo[i] = Math.min(lo[i], v); hi[i] = Math.max(hi[i], v); }));
  const centre = lo.map((l, i) => (l + hi[i]) / 2);
  const pivot = [cam.targetX, cam.targetY, cam.targetZ];
  const extent = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  return {
    pivot,
    centre,
    extent,
    off: Math.hypot(pivot[0] - centre[0], pivot[1] - centre[1], pivot[2] - centre[2]),
    yaw: cam.yaw,
    focal: cam.focal,
  };
});
const centred = (m) => m.off <= Math.max(1, m.extent * 0.002);
const show = (m) => ({ off: Math.round(m.off * 100) / 100, extent: Math.round(m.extent), pivot: m.pivot.map(Math.round), centre: m.centre.map(Math.round) });

const layouts = ['Organic', 'Hierarchy', 'Sequential', 'Radial', 'Lens', 'Structural'];

for (const spin of [true, false]) {
  await page.evaluate((on) => { if (!on) window.demo.stopSpin(); else window.demo.rotate(true); }, spin);
  for (const name of layouts) {
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForTimeout(1600);
    const m = await measure();
    check(`auto-rotate ${spin ? 'on ' : 'off'}: ${name.toLowerCase()} pivots on the graph centre`, centred(m), show(m));
  }
}

// The pivot must not drift while the camera turns, and a drag must not move it.
await page.evaluate(() => window.demo.rotate(true));
const before = await measure();
await page.waitForTimeout(700);
const turned = await measure();
check('auto-rotate turns the camera without moving the pivot', turned.yaw !== before.yaw && centred(turned) && turned.pivot.every((v, i) => Math.abs(v - before.pivot[i]) < 1e-6), { before: show(before), turned: show(turned) });
await page.evaluate(() => window.demo.stopSpin());
await page.mouse.move(60, 700);
await page.mouse.down();
await page.mouse.move(220, 640, { steps: 8 });
await page.mouse.up();
const dragged = await measure();
check('drag orbits about the graph centre', dragged.yaw !== turned.yaw && centred(dragged), show(dragged));

await page.getByRole('button', { name: 'Reset camera' }).click();
await page.waitForTimeout(1600); // 600 ms to turn, then 600 ms to fit
const reset = await measure();
check('reset camera keeps the pivot on the graph centre', centred(reset), show(reset));
const angles = await page.evaluate(() => window.demo.chart.camera());
check('reset camera restores the default angles', Math.abs(angles.yaw - 0.6) < 1e-6 && Math.abs(angles.pitch + 0.6) < 1e-6, { yaw: angles.yaw, pitch: angles.pitch });

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
