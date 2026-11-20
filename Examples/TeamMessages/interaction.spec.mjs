import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
const BASE = process.env.BASE_URL || 'http://localhost:5062';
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

let info = await page.textContent('#info');
check('whole week shows all 26 messages', /26 messages between 6 people/.test(info), info);
const tl = await page.locator('#timeline').boundingBox();
await page.mouse.move(tl.x + tl.width * 0.52, tl.y + tl.height / 2);
for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, -300); await page.waitForTimeout(140); }
await page.waitForTimeout(800);
info = await page.textContent('#info');
const n = Number((info.match(/(\d+) messages/) || [])[1]);
check('zooming the timeline filters the chart', n > 0 && n < 26, info);
const pt = await page.evaluate(() => { const n = window.__chart.getItem('phuc'); return window.__chart.viewCoordinates(n.x, n.y); });
const cb = await page.locator('#chart canvas').first().boundingBox();
await page.mouse.click(cb.x + pt.x, cb.y + pt.y);
await page.waitForTimeout(400);
const focus = await page.evaluate(() => window.__timeline.focus());
check('selecting a person in the chart focuses the timeline', focus.includes('phuc'), focus);

check('no page errors', errors.length === 0, errors);
await browser.close();

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.detail)}`}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
