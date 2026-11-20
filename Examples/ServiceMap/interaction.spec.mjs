import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
const BASE = process.env.BASE_URL || 'http://localhost:5054';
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

const n = await page.evaluate(() => { let c = 0; window.__chart.each({ type: 'node' }, () => c++); return c; });
check('loads 9 styled nodes', n === 9, n);
async function clickNode(id) {
  const pt = await page.evaluate((id) => { const n = window.__chart.getItem(id); return window.__chart.viewCoordinates(n.x, n.y); }, id);
  const box = await page.locator('#chart canvas').first().boundingBox();
  await page.mouse.click(box.x + pt.x, box.y + pt.y);
  await page.waitForTimeout(400);
}
await clickNode('checkout');
const panel = await page.textContent('#details');
check('selecting a service fills the panel', panel.includes('Checkout') && panel.includes('842 ms'), panel.trim().slice(0, 80));

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
