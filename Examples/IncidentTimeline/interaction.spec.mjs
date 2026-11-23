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

const state = await page.evaluate(() => {
  const t = window.__timeline;
  const ids = ['web', 'app', 'checkout', 'payments', 'search', 'stock', 'ordersdb', 'cache'];
  return { services: ids.filter(id => t.getEntity(id)).length, markers: t.markers().length, incident: !!t.getEvent('inc-db'), page: t.getEvent('page-0')?.entityIds };
});
check('8 service rows', state.services === 8, state);
check('3 markers', state.markers === 3, state);
check('incident and page events load', state.incident && state.page?.from === 'ordersdb', state);
const focused = await page.evaluate(() => window.__timeline.focus('checkout'));
check('a service can be focused', focused.includes('checkout'), focused);

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
