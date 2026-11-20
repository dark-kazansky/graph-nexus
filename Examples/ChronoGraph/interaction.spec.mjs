import { chromium } from 'playwright';

// Serve THIS FOLDER (npm start) and pass the base URL in BASE_URL.
const BASE = process.env.BASE_URL || 'http://localhost:5080';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(`${BASE}/`, { waitUntil: 'load' });
await page.locator('#kl canvas').first().waitFor({ state: 'visible', timeout: 10000 });
await page.waitForTimeout(1500);

// Same module instance as the page (import map), so the component registry is shared.
const state = () => page.evaluate(async () => {
  const { default: GN } = await import('graph-nexus');
  const { kl: chart, kg: timeline } = GN.components;
  const shown = [];
  chart.each({ type: 'link' }, (l) => { if (!l.hi) shown.push(l.id); });
  return { shownLinks: shown.length, selection: chart.selection(), focus: timeline.focus() };
});

const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail ?? ''); if (!ok) process.exitCode = 1; };

const full = await state();
check('chart shows links', full.shownLinks > 0, full.shownLinks);

// Zoom the timeline in with the wheel (a user range change) -> fewer links.
const kg = await page.locator('#kg canvas').first().boundingBox();
await page.mouse.move(kg.x + kg.width / 2, kg.y + kg.height / 2);
for (let i = 0; i < 15; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(50); }
await page.waitForTimeout(800);
const narrow = await state();
check('range filters chart links', narrow.shownLinks < full.shownLinks, `${full.shownLinks} -> ${narrow.shownLinks}`);

// Search selects person in chart and focuses timeline.
await page.fill('#searchInput', 'Adrienne Benson');
await page.dispatchEvent('#searchInput', 'change');
await page.waitForTimeout(500);
const searched = await state();
check('search selects in chart', searched.selection.includes('07102745960'), searched.selection);
check('search focuses timeline', searched.focus?.includes('07102745960'), searched.focus);

check('no console errors', errors.length === 0, errors);
await page.screenshot({ path: 'interaction-result.png' });
await browser.close();
