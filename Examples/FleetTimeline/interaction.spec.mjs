import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
const BASE = process.env.BASE_URL || 'http://localhost:5055';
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

const counts = await page.evaluate(() => {
  const t = window.__timeline;
  const ids = ['song-hong', 'lam-son', 'ha-long', 'mekong', 'phu-quoc', 'con-dao', 'ben-thanh', 'hph', 'dad', 'qnh', 'cmp', 'sgn'];
  return { entities: ids.filter(id => t.getEntity(id)).length, markers: t.markers().length };
});
check('12 vessel and port rows', counts.entities === 12, counts);
check('3 markers', counts.markers === 3, counts);
const focused = await page.evaluate(() => window.__timeline.focus('song-hong'));
check('a vessel can be focused', focused.includes('song-hong'), focused);

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
