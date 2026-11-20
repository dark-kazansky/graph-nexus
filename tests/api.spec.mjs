import { chromium } from 'playwright';

// Serve the repo root over HTTP and pass its URL in BASE_URL (ES modules need http).
//   npx serve . -l 5050 & BASE_URL=http://localhost:5050 node tests/api.spec.mjs
const BASE = process.env.BASE_URL || 'http://localhost:5050';

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.goto(`${BASE}/tests/api.html`);
await page.waitForFunction(() => window.__results, null, { timeout: 30000 }).catch(() => {});
const results = (await page.evaluate(() => window.__results)) || [];
await browser.close();

const failed = results.filter(r => !r.ok);
results.forEach(r => console.log(`${r.ok ? 'ok  ' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n      ${r.detail}`}`));
errors.forEach(e => console.log(`pageerror: ${e}`));
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length || errors.length || results.length === 0 ? 1 : 0);
