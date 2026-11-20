import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
const BASE = process.env.BASE_URL || 'http://localhost:5057';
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

const count = (type) => page.evaluate((type) => { let c = 0; window.demo.chart.each({ type }, () => c++); return c; }, type);
const nodes = await count('node');
check('loads 44 companies', nodes === 44, nodes);

// Rows relative to the plant: how many companies sit above it.
const above = () => page.evaluate(() => {
  const c = window.demo.chart; const plant = c.getItem('plant'); let n = 0;
  c.each({ type: 'node' }, x => { if (x.y < plant.y - 1) n++; });
  return n;
});
await page.getByRole('button', { name: 'Hierarchy', exact: true }).click();
await page.waitForTimeout(1300);
const hier = await above();
check('hierarchy puts the plant on top', hier === 0, hier);

await page.getByRole('button', { name: 'Sequential', exact: true }).click();
await page.waitForTimeout(1300);
const seq = await above();
check('sequential follows the flow down to the plant', seq === 43, seq);

await page.getByRole('button', { name: 'Group by country' }).click();
await page.waitForTimeout(1200);
const combos = await page.evaluate(() => { const c = window.demo.chart; let k = 0; c.each({ type: 'node' }, n => { if (c.combo().isCombo(n.id)) k++; }); return k; });
check('grouping makes one combo per country', combos === 8, combos);

await page.getByRole('button', { name: '3D view' }).click();
await page.waitForTimeout(1200);
const is3d = await page.evaluate(() => !!window.demo.chart.options().view3d);
check('3D view turns on', is3d, is3d);

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
