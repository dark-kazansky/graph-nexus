import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
const BASE = process.env.BASE_URL || 'http://localhost:5059';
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

const t = await page.evaluate(() => {
  const tl = window.__timeline;
  return { tasks: ['t1','t2','t3','t4','t5','t6','t7','t8','t9'].filter(id => { const p = tl.getEventPosition(id); return p && p.x2 - p.x1 > 20; }).length, markers: tl.markers().length };
});
check('all nine tasks draw as bars', t.tasks === 9, t);
check('three milestone markers', t.markers === 3, t);
const pos = await page.evaluate(() => window.__timeline.getEntityPosition('an'));
const box = await page.locator('#timeline').boundingBox();
await page.mouse.click(box.x + pos.x1 + 30, box.y + (pos.y1 + pos.y2) / 2);
await page.waitForTimeout(400);
const focus = await page.evaluate(() => window.__timeline.focus());
check('clicking a person focuses their row', focus.includes('an'), focus);

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
