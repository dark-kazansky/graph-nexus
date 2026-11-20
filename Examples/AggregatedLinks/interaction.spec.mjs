import { chromium } from 'playwright';
import assert from 'node:assert/strict';

// Serve THIS FOLDER (npm start) and pass its URL in BASE_URL; ?debug exposes window.__chart.
const BASE = process.env.BASE_URL || 'http://localhost:5051';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => m.type() === 'error' && errors.push(m.text()));
await page.goto(`${BASE}/?debug`);
await page.waitForFunction(() => window.__chart);
await page.waitForTimeout(500);

/** Distinct aggregate links currently drawn, from the child links' parentAggregate. */
const aggregateCount = () => page.evaluate(() => {
  const c = window.__chart;
  const parents = new Set();
  c.each({ type: 'link' }, l => { const info = c.getAggregateInfo(l.id); if (info && info.parentAggregate) parents.add(info.parentAggregate); });
  return parents.size;
});

// Closed combos: Factory -> Warehouses carries air, road, rail; Warehouses -> Store carries road, rail.
assert.equal(await aggregateCount(), 5, 'aggregate by category: one aggregate per transport type per combo pair');
await page.check('input[value="true"]');
assert.equal(await aggregateCount(), 2, 'all links: one aggregate per combo pair');
await page.check('input[value="false"]');
assert.equal(await aggregateCount(), 0, 'none: no aggregates');
await page.check('input[value="via"]');
assert.equal(await aggregateCount(), 5, 'back to by category');

// Double-click opens the Warehouses combo, splitting its aggregates per warehouse.
const p = await page.evaluate(() => {
  const c = window.__chart;
  let id;
  c.each({ type: 'node' }, n => { if (n.t && n.t[0] && n.t[0].t === 'Warehouses') id = n.id; });
  return { id, ...c.viewCoordinates(c.getItem(id).x, c.getItem(id).y) };
});
const box = await page.locator('#klchart canvas').first().boundingBox();
await page.mouse.dblclick(box.x + p.x + 8, box.y + p.y + 8);
await page.waitForTimeout(300);
assert.ok(await page.evaluate(id => window.__chart.combo().isOpen(id), p.id), 'double-click opens the combo');
assert.equal(await aggregateCount(), 8, 'open combo: aggregates per warehouse and category');

assert.deepEqual(errors, [], 'no page errors');
await page.screenshot({ path: 'interaction-result.png' });
await browser.close();
console.log('aggregated links: all assertions passed');
