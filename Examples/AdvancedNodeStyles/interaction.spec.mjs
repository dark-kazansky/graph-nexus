import { chromium } from 'playwright';
import assert from 'node:assert/strict';

// Serve THIS FOLDER (npm start) and pass its URL in BASE_URL; ?debug exposes window.__chart.
const BASE = process.env.BASE_URL || 'http://localhost:5052';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => m.type() === 'error' && errors.push(m.text()));
await page.goto(`${BASE}/?debug`);
await page.waitForFunction(() => window.__chart);
await page.waitForTimeout(300);

// Find a canvas point on label `index` of node `id` with the public getItemInfoAt.
const labelPoint = (id, index) => page.evaluate(({ id, index }) => {
  const c = window.__chart;
  const n = c.getItem(id);
  const p = c.viewCoordinates(n.x, n.y);
  for (let dy = -60; dy <= 60; dy += 2) {
    for (let dx = -160; dx <= 160; dx += 2) {
      const hit = c.getItemInfoAt(p.x + dx, p.y + dy);
      if (hit && hit.id === id && hit.subItem.type === 'label' && hit.subItem.index === index) return { x: p.x + dx, y: p.y + dy };
    }
  }
  return null;
}, { id, index });
const canvasBox = await page.locator('#klchart canvas').first().boundingBox();
const at = p => ({ x: canvasBox.x + p.x, y: canvasBox.y + p.y });

const invert = await labelPoint('t2', 2);
assert.ok(invert, '"Invert Style" label is hit-testable as subItem { type: "label", index: 2 }');

// Hover shows the button hover colour.
await page.mouse.move(at(invert).x, at(invert).y);
await page.waitForTimeout(100);
assert.equal(await page.evaluate(() => window.__chart.getItem('t2').t[2].fbc), '#939197', 'hover recolours the button');

// Click inverts the node style, and again restores it.
await page.mouse.click(at(invert).x, at(invert).y);
await page.waitForTimeout(100);
assert.equal(await page.evaluate(() => window.__chart.getItem('t2').c), '#2b2d42', 'click inverts the style');
await page.mouse.click(at(invert).x, at(invert).y);
await page.waitForTimeout(100);
assert.equal(await page.evaluate(() => window.__chart.getItem('t2').c), '#fbf5ec', 'second click restores it');

// Selecting a node prints its definition with copyable getFontIcon calls.
const rack = await page.evaluate(() => { const c = window.__chart; const n = c.getItem('t1-a'); return c.viewCoordinates(n.x, n.y); });
await page.mouse.click(at(rack).x, at(rack).y);
await page.waitForTimeout(100);
const code = await page.textContent('#display');
assert.match(code, /GraphNexus\.getFontIcon\('fa-solid fa-server'\)/, 'code panel names the icon');

assert.deepEqual(errors, [], 'no page errors');
await page.screenshot({ path: 'interaction-result.png' });
await browser.close();
console.log('advanced node styles: all assertions passed');
