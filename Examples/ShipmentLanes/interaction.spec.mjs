import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
const BASE = process.env.BASE_URL || 'http://localhost:5058';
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

await page.getByRole('button', { name: 'Merge parallel links' }).click();
await page.waitForTimeout(600);
let info = await page.textContent('#status');
check('merging reports the shipment count', /30 shipments merged/.test(info), info);

await page.getByRole('button', { name: 'Split by transport mode' }).click();
await page.waitForTimeout(600);
const agg = await page.evaluate(() => window.demo.chart.options().aggregateLinks);
check('split aggregates by mode', agg && agg.aggregateBy === 'mode', agg);

await page.getByRole('button', { name: 'Group by region' }).click();
await page.waitForTimeout(1200);
const combos = await page.evaluate(() => { const c = window.demo.chart; let k = 0; c.each({ type: 'node' }, n => { if (c.combo().isCombo(n.id)) k++; }); return k; });
check('grouping makes three region combos', combos === 3, combos);

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
