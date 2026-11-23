import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
const BASE = process.env.BASE_URL || 'http://localhost:5080';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(`${BASE}/?debug`, { waitUntil: 'load' });
await page.waitForFunction(() => window.ready, null, { timeout: 20000 });
await page.waitForTimeout(800);

const state = () => page.evaluate(() => {
  const chart = window.__chart;
  const shown = [];
  let total = 0;
  chart.each({ type: 'link' }, (l) => { total++; if (!l.hi) shown.push(l.id); });
  return { totalLinks: total, shownLinks: shown.length, selection: chart.selection(), focus: window.__timeline.focus() };
});
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail ?? ''); if (!ok) process.exitCode = 1; };

const full = await state();
check('chart shows every pair of accounts', full.shownLinks === full.totalLinks && full.totalLinks === 14, full);

// Zoom the timeline in with the wheel (a user range change) -> fewer links; zoom out -> all back.
const tl = await page.locator('#timeline canvas').first().boundingBox();
await page.mouse.move(tl.x + tl.width * 0.6, tl.y + tl.height / 2);
for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(60); }
await page.waitForTimeout(800);
const narrow = await state();
check('range filters chart links', narrow.shownLinks < full.shownLinks, `${full.shownLinks} -> ${narrow.shownLinks}`);
await page.click('#fit');
await page.waitForTimeout(800);
check('whole month restores every link', (await state()).shownLinks === full.shownLinks);

// Search selects the account in the chart and focuses the timeline.
await page.fill('#search', 'Mekong Hotels');
await page.dispatchEvent('#search', 'change');
await page.waitForTimeout(400);
const searched = await state();
check('search selects in chart', searched.selection.includes('hotels'), searched.selection);
check('search focuses timeline', searched.focus?.includes('hotels'), searched.focus);

check('no console errors', errors.length === 0, errors);
await page.screenshot({ path: 'interaction-result.png' });
await browser.close();
