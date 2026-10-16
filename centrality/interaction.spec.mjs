import playwright from '/Users/dark_kazansky/.npm/_npx/705bc6b22212b352/node_modules/playwright/index.js';
const { chromium } = playwright;

// Serve the WORKTREE ROOT over HTTP and pass the real base URL in BASE_URL.
// The demo page is <base>/centrality/ . file:// will NOT load the ES modules.
const BASE = process.env.BASE_URL || 'http://localhost:5050';
// `?debug` turns on the renderer's guarded debug accessor (window.__gnCharts),
// which is a no-op without the query param, so the test can read real node
// labels, world positions and the view transform.
const URL = `${BASE}/centrality/?debug`;

const results = { url: URL, assertions: {}, data: {} };
const fail = (name, detail) => { results.assertions[name] = { pass: false, detail }; };
const pass = (name, detail) => { results.assertions[name] = { pass: true, detail }; };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

await page.goto(URL, { waitUntil: 'load' });
await page.waitForTimeout(2500); // let force layout + first render settle

const canvas = page.locator('#klchart canvas');
await canvas.waitFor({ state: 'visible', timeout: 5000 });
const box = await canvas.boundingBox();
if (!box) throw new Error('No canvas bounding box — chart did not render');

// --- Assertion 1: labels are real names, not [object Object] ---
const labelInfo = await page.evaluate(() => {
  const main = (window.__gnCharts || [])[0];
  if (!main) return { ok: false };
  const nodes = main.nodeState();
  return {
    ok: true,
    count: nodes.length,
    samples: nodes.slice(0, 8).map((n) => n.label),
    anyObjectLabel: nodes.some((n) => n.label === '[object Object]' || !n.label),
  };
});
results.data.labelInfo = labelInfo;
if (labelInfo.ok && !labelInfo.anyObjectLabel && labelInfo.samples.every((s) => /\w+\s+\w+/.test(s))) {
  pass('labels_are_names', labelInfo.samples);
} else {
  fail('labels_are_names', labelInfo);
}

// --- Assertion 2: main background is dark #2d383f, no large white region ---
const bgInfo = await canvas.evaluate((el) => {
  const ctx = el.getContext('2d');
  const { width, height } = el;
  const data = ctx.getImageData(0, 0, width, height).data;
  const at = (x, y) => { const i = (y * width + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
  // Count fully-opaque near-white pixels and track their bounding box to spot a
  // solid white rectangle (vs. scattered white label text).
  let white = 0, minX = width, minY = height, maxX = 0, maxY = 0;
  // Largest contiguous white run on any scan row — a solid rectangle produces
  // long runs; scattered text produces only short ones.
  let maxRun = 0;
  for (let y = 0; y < height; y += 2) {
    let run = 0;
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      if (a > 200 && r > 240 && g > 240 && b > 240) {
        white++; run += 2;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (run > maxRun) maxRun = run;
      } else { run = 0; }
    }
  }
  return { width, height, corners: { tl: at(2, 2), br: at(width - 3, height - 3) }, whiteCount: white, maxWhiteRun: maxRun };
});
results.data.bgInfo = bgInfo;
const nearDark = ([r, g, b]) => Math.abs(r - 45) < 12 && Math.abs(g - 56) < 12 && Math.abs(b - 63) < 12;
// Solid white rectangle would show a long contiguous run; label text does not.
if (nearDark(bgInfo.corners.tl) && nearDark(bgInfo.corners.br) && bgInfo.maxWhiteRun < 80) {
  pass('background_dark_no_white_rect', { corners: bgInfo.corners, maxWhiteRun: bgInfo.maxWhiteRun });
} else {
  fail('background_dark_no_white_rect', { corners: bgInfo.corners, maxWhiteRun: bgInfo.maxWhiteRun });
}

// --- Assertion 3: nodes are spread across the viewport ---
const spread = await canvas.evaluate((el) => {
  const ctx = el.getContext('2d');
  const { width, height } = el;
  const data = ctx.getImageData(0, 0, width, height).data;
  let minX = width, minY = height, maxX = 0, maxY = 0, count = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      // orange node fill ~ rgb(255,167,38) and band colours.
      if (a > 100 && r > 180 && g > 90 && g < 210 && b < 150) {
        count++;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  return { width, height, nodePixels: count, bboxW: maxX - minX, bboxH: maxY - minY };
});
results.data.spread = spread;
if (spread.nodePixels > 300 && spread.bboxW > spread.width * 0.6 && spread.bboxH > spread.height * 0.6) {
  pass('nodes_spread', spread);
} else {
  fail('nodes_spread', spread);
}

// --- Assertion 4: click a node -> selection highlight + mini-chart populates ---
async function canvasSignature() {
  return await canvas.evaluate((el) => {
    const ctx = el.getContext('2d');
    const img = ctx.getImageData(0, 0, el.width, el.height).data;
    let h = 0;
    for (let i = 0; i < img.length; i += 997) h = (h * 31 + img[i]) >>> 0;
    return h;
  });
}
async function miniChartHasContent() {
  const mini = page.locator('#minikl canvas');
  if ((await mini.count()) === 0) return false;
  return await mini.first().evaluate((el) => {
    const ctx = el.getContext('2d');
    const { width, height } = el;
    if (!width || !height) return false;
    const data = ctx.getImageData(0, 0, width, height).data;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      if (a > 10 && !(r > 245 && g > 245 && b > 245)) return true;
    }
    return false;
  });
}

// Click directly on a known node's screen position (from debug state + view).
const clickTarget = await page.evaluate(() => {
  const main = (window.__gnCharts || [])[0];
  const nodes = main.nodeState();
  const v = main.view();
  const canvas = document.querySelector('#klchart canvas');
  const rect = canvas.getBoundingClientRect();
  // Pick the node nearest the centre of the current view for a reliable hit.
  let best = null, bestD = Infinity;
  nodes.forEach((n) => {
    const sx = (n.x + v.panX) * v.zoom + rect.width / 2;
    const sy = (n.y + v.panY) * v.zoom + rect.height / 2;
    const d = Math.hypot(sx - rect.width / 2, sy - rect.height / 2);
    if (d < bestD && sx > 20 && sy > 20 && sx < rect.width - 20 && sy < rect.height - 20) {
      bestD = d; best = { id: n.id, label: n.label, sx: rect.left + sx, sy: rect.top + sy };
    }
  });
  return best;
});
results.data.clickTarget = clickTarget;

const before = await canvasSignature();
let changed = false, miniPopulated = false, selectionHighlighted = false;

if (clickTarget) {
  await page.mouse.click(clickTarget.sx, clickTarget.sy);
  await page.waitForTimeout(800); // let highlight render + mini-chart debounce load
  const after = await canvasSignature();
  changed = after !== before;
  miniPopulated = await miniChartHasContent();
  // Confirm selection + neighbour highlight via debug state (halo on >1 node).
  const sel = await page.evaluate(() => {
    const main = (window.__gnCharts || [])[0];
    const nodes = main.nodeState();
    return {
      selection: main.selection(),
      haloCount: nodes.filter((n) => n.halo).length,
    };
  });
  results.data.selectionState = sel;
  selectionHighlighted = sel.selection.length > 0 && sel.haloCount > 0;
}

if (changed && selectionHighlighted && miniPopulated) {
  pass('interaction', { changed, selectionHighlighted, miniPopulated, clickTarget });
} else {
  fail('interaction', { changed, selectionHighlighted, miniPopulated, clickTarget });
}

await page.screenshot({ path: 'centrality/interaction-result.png' });

results.consoleErrors = consoleErrors;
results.allPassed = Object.values(results.assertions).every((a) => a.pass) && consoleErrors.length === 0;
console.log(JSON.stringify(results, null, 2));

await browser.close();
process.exit(results.allPassed ? 0 : 3);
