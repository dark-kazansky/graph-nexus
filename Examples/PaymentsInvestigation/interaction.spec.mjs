import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
const BASE = process.env.BASE_URL || 'http://localhost:5056';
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

const before = await page.textContent('#info');
check('range filter reports money flows', /money flows in view/.test(before), before);
async function clickNode(id) {
  const pt = await page.evaluate((id) => { const n = window.__chart.getItem(id); return window.__chart.viewCoordinates(n.x, n.y); }, id);
  const box = await page.locator('#chart canvas').first().boundingBox();
  await page.mouse.click(box.x + pt.x, box.y + pt.y);
  await page.waitForTimeout(400);
}
await clickNode('lotus');
const focus = await page.evaluate(() => window.__timeline.focus());
check('chart selection focuses the timeline', focus.includes('lotus'), focus);
// Clear the selection, then zoom the timeline in with the mouse wheel.
await page.click('#fit');
const tl = await page.locator('#timeline').boundingBox();
await page.mouse.move(tl.x + tl.width * 0.85, tl.y + tl.height / 2);
for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(120); }
await page.waitForTimeout(800);
const after = await page.textContent('#info');
const shown = Number((after.match(/(\d+) money flows/) || [])[1]);
check('zooming the timeline filters the network', shown > 0 && shown < 15, after);

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
