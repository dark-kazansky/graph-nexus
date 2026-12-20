import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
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
await page.waitForTimeout(500);

const count = await page.evaluate(() => { let c = 0; window.demo.chart.each({ type: 'node' }, () => c++); return c; });
check('loads 57 devices', count === 57, count);
const on = await page.evaluate(() => !!window.demo.chart.options().view3d);
check('starts in 3D', on, on);
const depth = () => page.evaluate(() => { const zs = []; window.demo.chart.each({ type: 'node' }, n => zs.push(n.z || 0)); return Math.round(Math.max(...zs) - Math.min(...zs)); });
for (const name of ['Hierarchy', 'Sequential', 'Radial', 'Lens', 'Structural']) {
  await page.getByRole('button', { name, exact: true }).click();
  await page.waitForTimeout(1200);
  const d = await depth();
  check(`${name.toLowerCase()} layout has depth`, d > 100, d);
}
const top = await page.evaluate(() => { const c = window.demo.chart; const i = c.getItem('internet'); let below = 0; c.each({ type: 'node' }, n => { if (n.y > i.y) below++; }); return below; });
await page.getByRole('button', { name: 'Hierarchy', exact: true }).click();
await page.waitForTimeout(1200);
const below = await page.evaluate(() => { const c = window.demo.chart; const i = c.getItem('internet'); let n2 = 0; c.each({ type: 'node' }, n => { if (n.y > i.y + 1) n2++; }); return n2; });
check('hierarchy puts the internet at the top of the cone', below === 56, below);

// Ring radius of every tier around the pillar through the internet, apex first.
const radii = () => page.evaluate(() => {
  const c = window.demo.chart;
  const i = c.getItem('internet');
  const tiers = {};
  c.each({ type: 'node' }, (n) => { (tiers[n.d.tier] ||= []).push(Math.hypot(n.x - i.x, n.z || 0)); });
  return Object.keys(tiers).sort((a, b) => a - b).map((k) => tiers[k].reduce((a, b) => a + b, 0) / tiers[k].length);
});
const cone = (r) => r[0] === 0 && r.every((v, i) => i === 0 || Math.abs(v - i * r[1]) < 1);
const hr = await radii();
check('hierarchy is a cone: the rings widen in a straight line from the internet', cone(hr), hr.map(Math.round));

// The top node sits on the vertical pillar, and the pillar runs through the drawing's centre.
const pillar = () => page.evaluate(() => {
  const c = window.demo.chart;
  const i = c.getItem('internet');
  let loX = Infinity; let hiX = -Infinity; let loZ = Infinity; let hiZ = -Infinity;
  c.each({ type: 'node' }, (n) => {
    loX = Math.min(loX, n.x); hiX = Math.max(hiX, n.x);
    loZ = Math.min(loZ, n.z || 0); hiZ = Math.max(hiZ, n.z || 0);
  });
  return { offPillar: Math.abs(i.z || 0), offCentreX: Math.abs(i.x - (loX + hiX) / 2), offCentreZ: Math.abs((loZ + hiZ) / 2) };
});
const onPillar = (p) => p.offPillar < 1e-6 && p.offCentreX < 2 && p.offCentreZ < 2;
const hp = await pillar();
check('hierarchy keeps the internet on the pillar through the centre of the drawing', onPillar(hp), hp);

await page.getByRole('button', { name: 'Sequential', exact: true }).click();
await page.waitForTimeout(1200);
const above = await page.evaluate(() => { const c = window.demo.chart; const i = c.getItem('internet'); let n2 = 0; c.each({ type: 'node' }, (n) => { if (n.y < i.y - 1) n2++; }); return n2; });
check('sequential is the same cone upside down: internet at the bottom', above === 56, above);
const sr = await radii();
check('sequential is the same cone upside down: the same rings, widening upward', cone(sr) && sr.every((v, i) => Math.abs(v - hr[i]) < 1), sr.map(Math.round));
const sp = await pillar();
check('sequential keeps the internet on the pillar through the centre of the drawing', onPillar(sp), sp);
await page.getByRole('button', { name: 'Fog' }).click();
await page.waitForTimeout(300);
const fog = await page.evaluate(() => window.demo.chart.options().view3d.fog);
check('fog toggles on', fog === true, fog);

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
