import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const cjs = require('../dist/graph-nexus.cjs');
const packageResults = [{
  name: 'FEAT-004 CJS Timeline surface',
  ok: typeof cjs.createTimeline === 'function' && typeof cjs.create === 'function' && !('createTimelineWithController' in cjs),
  detail: `exports: ${Object.keys(cjs).sort().join(', ')}`,
}];

const BASE = process.env.BASE_URL || 'http://localhost:5050';
const browser = await chromium.launch();
const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 1000, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.goto(`${BASE}/tests/timeline.html`);
await page.waitForFunction(() => window.__results, null, { timeout: 30000 }).catch(() => {});
const results = [...packageResults, ...((await page.evaluate(() => window.__results)) || [])];
await browser.close();

const failed = results.filter(result => !result.ok);
results.forEach(result => console.log(`${result.ok ? 'ok  ' : 'FAIL'}  ${result.name}${result.ok ? '' : `\n      ${result.detail}`}`));
errors.forEach(error => console.log(`pageerror: ${error}`));
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length || errors.length || results.length === 0 ? 1 : 0);
