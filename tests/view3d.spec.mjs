import { chromium } from 'playwright';

// Browser checks for the 3D view. Serve the repo root over HTTP first:
//   python3 -m http.server 5077 & BASE_URL=http://127.0.0.1:5077 node tests/view3d.spec.mjs
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5077';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.goto(`${BASE}/package.json`);
await page.evaluate(() => {
  document.documentElement.innerHTML = '<body style="margin:0"><div id="c" style="width:600px;height:400px"></div></body>';
});
await page.addScriptTag({
  type: 'module',
  content: `
    import GraphNexus from '/src/graph-nexus.js';
    GraphNexus.mode('canvas');
    window.GN = GraphNexus;
    window.GraphNexusInfo = () => GraphNexus.info();
    window.chart = await GraphNexus.create({ container: 'c', options: { navigation: { shown: false }, overview: { icon: false } } });
    window.ready = true;
  `,
});
await page.waitForFunction(() => window.ready, null, { timeout: 30000 });

const results = [];
async function run(name, fn) {
  try { const r = await fn(); results.push({ name, ok: r === true, detail: r === true ? '' : JSON.stringify(r) }); }
  catch (e) { results.push({ name, ok: false, detail: String(e && e.stack || e) }); }
}
const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

await run('flat 3D camera draws like 2D (up to anti-aliasing)', () => page.evaluate(async () => {
  const items = [];
  for (let i = 0; i < 6; i++) items.push({ type: 'node', id: `f${i}`, x: i * 90 - 225, y: (i % 2) * 120 - 60, c: '#4a90d9', t: `F${i}`, b: '#123' });
  // No arrowheads: in 3D they are projected cones, the one intended difference from 2D.
  for (let i = 1; i < 6; i++) items.push({ type: 'link', id: `fl${i}`, id1: `f${i - 1}`, id2: `f${i}`, w: 3 });
  await chart.load({ type: 'LinkChart', items });
  await chart.zoom('fit', { animate: false });
  const pixels = async () => {
    const img = new Image(); img.src = await chart.toDataURL(600, 400, { fit: 'view' }); await img.decode();
    const c = document.createElement('canvas'); c.width = 600; c.height = 400;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    return g.getImageData(0, 0, 600, 400).data;
  };
  const flat = await pixels();
  await chart.options({ view3d: true });
  const three = await pixels();
  await chart.options({ view3d: false });
  // 3D links start at the node edge instead of under the node, which shifts anti-aliasing a
  // little; anything more than that (a moved node, a missing link) differs by far more.
  let off = 0;
  for (let i = 0; i < flat.length; i += 4) {
    if (Math.max(Math.abs(flat[i] - three[i]), Math.abs(flat[i + 1] - three[i + 1]), Math.abs(flat[i + 2] - three[i + 2])) > 40) off++;
  }
  return off === 0 || { off };
}));

await run('hit-test picks the nearer of two overlapping nodes', () => page.evaluate(async () => {
  const tryOrder = async items => {
    await chart.load({ type: 'LinkChart', items });
    await chart.options({ view3d: true });
    chart.camera({ yaw: 0, pitch: 0, targetX: 0, targetY: 0, targetZ: 0 });
    await chart.viewOptions({ zoom: 1, offsetX: 0, offsetY: 0 });
    const p = chart.viewCoordinates(0, 0, -200);
    return chart.getItemInfoAt(p.x, p.y)?.id;
  };
  const farNode = { type: 'node', id: 'far', x: 0, y: 0, z: 200 };
  const nearNode = { type: 'node', id: 'near', x: 0, y: 0, z: -200 };
  const a = await tryOrder([farNode, nearNode]);
  const b = await tryOrder([nearNode, farNode]);
  return (a === 'near' && b === 'near') || { a, b };
}));

// Shared scene for the gesture checks.
await page.evaluate(async () => {
  const items = [];
  for (let i = 0; i < 8; i++) items.push({ type: 'node', id: `g${i}`, x: (i % 4) * 140 - 210, y: Math.floor(i / 4) * 140 - 70, z: (i % 3) * 120 - 120 });
  for (let i = 1; i < 8; i++) items.push({ type: 'link', id: `gl${i}`, id1: `g${i - 1}`, id2: `g${i}` });
  await chart.load({ type: 'LinkChart', items });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0.4, pitch: -0.3 });
  await chart.zoom('fit', { animate: false });
});

await run('background drag orbits the camera', async () => {
  const before = await page.evaluate(() => chart.camera().yaw);
  await page.mouse.move(20, 380);
  await page.mouse.down();
  await page.mouse.move(80, 370, { steps: 5 });
  await page.mouse.up();
  const after = await page.evaluate(() => chart.camera().yaw);
  return after > before + 0.1 || { before, after };
});

await run('shift-drag pans instead', async () => {
  const before = await page.evaluate(() => ({ cam: chart.camera(), view: chart.viewOptions() }));
  await page.keyboard.down('Shift');
  await page.mouse.move(20, 380);
  await page.mouse.down();
  await page.mouse.move(70, 380, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const after = await page.evaluate(() => ({ cam: chart.camera(), view: chart.viewOptions() }));
  return (after.cam.yaw === before.cam.yaw && near(after.view.offsetX - before.view.offsetX, 50, 1)) || { before, after };
});

await run('right-drag pans, left-drag rotates even in hand mode', async () => {
  await page.evaluate(() => chart.options({ handMode: true }));
  const before = await page.evaluate(() => ({ cam: chart.camera(), view: chart.viewOptions() }));
  await page.mouse.move(20, 380);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(60, 380, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  const panned = await page.evaluate(() => ({ cam: chart.camera(), view: chart.viewOptions(), sel: chart.selection() }));
  await page.mouse.move(20, 380);
  await page.mouse.down();
  await page.mouse.move(80, 380, { steps: 5 });
  await page.mouse.up();
  const rotated = await page.evaluate(() => chart.camera().yaw);
  await page.evaluate(() => chart.options({ handMode: false }));
  const panOk = panned.cam.yaw === before.cam.yaw && near(panned.view.offsetX - before.view.offsetX, 40, 1);
  return (panOk && rotated > panned.cam.yaw + 0.1) || { before, panned, rotated };
});

await run('dragged node stays under the pointer', async () => {
  const start = await page.evaluate(() => { const n = chart.getItem('g5'); return chart.viewCoordinates(n.x, n.y, n.z); });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 40, { steps: 6 });
  await page.mouse.up();
  const end = await page.evaluate(() => { const n = chart.getItem('g5'); return chart.viewCoordinates(n.x, n.y, n.z); });
  return (near(end.x, start.x + 60) && near(end.y, start.y + 40)) || { start, end };
});

await run('viewCoordinates inverts worldCoordinates', () => page.evaluate(() => {
  const w = chart.worldCoordinates(123, 77); // on the camera-facing plane through the pivot
  const p = chart.viewCoordinates(w.x, w.y, w.z);
  return (Math.abs(p.x - 123) < 1e-6 && Math.abs(p.y - 77) < 1e-6) || { w, p };
}));

await run('3D layout spreads z and fit frames every node', () => page.evaluate(async () => {
  const items = [];
  for (let i = 0; i < 30; i++) items.push({ type: 'node', id: `L${i}` });
  for (let i = 1; i < 30; i++) items.push({ type: 'link', id: `LL${i}`, id1: `L${Math.floor((i - 1) / 3)}`, id2: `L${i}` });
  await chart.load({ type: 'LinkChart', items });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0.8, pitch: 0.5 });
  await chart.layout('organic', { animate: false, consistent: true });
  const zs = [];
  let inside = true;
  chart.each({ type: 'node' }, n => {
    zs.push(n.z);
    const p = chart.viewCoordinates(n.x, n.y, n.z);
    if (!p || p.x < 0 || p.x > 600 || p.y < 0 || p.y > 400) inside = false;
  });
  const spread = Math.max(...zs) - Math.min(...zs);
  return (spread > 100 && inside) || { spread, inside };
}));

// A cone layout (hierarchy / sequential) must not leave the camera where it was and then
// jump to the middle: the orbit pivot has to sit on the tip node for the whole rearrange.
await run('a 3D cone layout keeps the camera on the tip while the nodes move', () => page.evaluate(async () => {
  const items = [{ type: 'node', id: 'top' }];
  for (let i = 0; i < 10; i++) items.push({ type: 'node', id: `m${i}` });
  for (let i = 0; i < 10; i++) items.push({ type: 'link', id: `tm${i}`, id1: 'top', id2: `m${i}` });
  for (let i = 0; i < 10; i++) items.push({ type: 'node', id: `l${i}` });
  for (let i = 0; i < 10; i++) items.push({ type: 'link', id: `ml${i}`, id1: `m${i}`, id2: `l${i}` });
  await chart.load({ type: 'LinkChart', items });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0.6, pitch: -0.6 });
  await chart.layout('organic', { animate: false, consistent: true }); // start well away from a cone
  const snap = () => {
    const c = chart.camera(); const vo = chart.viewOptions(); const t = chart.getItem('top');
    return {
      tip: [t.x, t.y, t.z || 0],
      pivot: [c.targetX, c.targetY, c.targetZ],
      zoom: vo.zoom,
      off: [vo.offsetX, vo.offsetY],
      gap: Math.hypot(c.targetX - t.x, c.targetY - t.y, c.targetZ - (t.z || 0)),
    };
  };
  const start = snap();
  const samples = [];
  let running = true;
  const tick = () => { if (!running) return; samples.push(snap()); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  await chart.layout('hierarchy', { animate: true, time: 600, top: 'top' });
  running = false;
  const end = snap();
  // Frames in which the nodes are travelling: the pivot must sit on the tip node.
  const moving = samples.filter(s => Math.hypot(s.tip[0] - start.tip[0], s.tip[1] - start.tip[1], s.tip[2] - start.tip[2]) > 1e-9);
  const worst = moving.reduce((m, s) => Math.max(m, s.gap), 0);
  // The frame in which the tip reaches its final place: the camera must already be where it
  // ends, so nothing re-centres after the layout has landed.
  const landed = samples.find(s => Math.hypot(s.tip[0] - end.tip[0], s.tip[1] - end.tip[1], s.tip[2] - end.tip[2]) < 1e-9);
  const jump = landed
    ? Math.hypot(landed.pivot[0] - end.pivot[0], landed.pivot[1] - end.pivot[1], landed.pivot[2] - end.pivot[2])
      + Math.abs(landed.zoom - end.zoom) / (end.zoom || 1)
      + Math.hypot(landed.off[0] - end.off[0], landed.off[1] - end.off[1]) / (end.zoom || 1)
    : Infinity;
  const frames = moving.length;
  const cam = chart.camera(); const tip = chart.getItem('top');
  const onTip = Math.hypot(cam.targetX - tip.x, cam.targetY - tip.y, cam.targetZ - (tip.z || 0));
  let inside = true;
  chart.each({ type: 'node' }, n => {
    const p = chart.viewCoordinates(n.x || 0, n.y || 0, n.z || 0);
    if (!p || p.x < 0 || p.x > 600 || p.y < 0 || p.y > 400) inside = false;
  });
  return (frames > 5 && worst < 1e-6 && jump < 1e-6 && onTip < 1e-6 && inside) || { frames, worst, jump, onTip, inside };
}));

// The other 3D layouts pivot on the centre of the drawing rather than a tip: the camera
// must follow that centre while the nodes travel and already be in place when they land.
await run('a 3D force layout keeps the camera on the drawing while the nodes move', () => page.evaluate(async () => {
  const items = [];
  for (let i = 0; i < 24; i++) items.push({ type: 'node', id: `n${i}` });
  for (let i = 1; i < 24; i++) items.push({ type: 'link', id: `e${i}`, id1: `n${Math.floor((i - 1) / 2)}`, id2: `n${i}` });
  await chart.load({ type: 'LinkChart', items });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0.6, pitch: -0.6 });
  await chart.layout('hierarchy', { animate: false, top: 'n0' }); // start on a cone, far from a force layout
  const centre = () => {
    const xs = []; const ys = []; const zs = [];
    chart.each({ type: 'node' }, n => { xs.push(n.x || 0); ys.push(n.y || 0); zs.push(n.z || 0); });
    const mid = a => (Math.min(...a) + Math.max(...a)) / 2;
    return [mid(xs), mid(ys), mid(zs)];
  };
  const vo = chart.viewOptions();
  // How far the projected nodes sit from the middle of the screen, measured as it happens.
  const drawnOff = () => {
    let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
    chart.each({ type: 'node' }, n => {
      const p = chart.viewCoordinates(n.x || 0, n.y || 0, n.z || 0);
      if (!p) return;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    });
    return Math.hypot((minX + maxX) / 2 - vo.width / 2, (minY + maxY) / 2 - vo.height / 2);
  };
  const snap = () => {
    const c = chart.camera(); const v = chart.viewOptions();
    return { centre: centre(), pivot: [c.targetX, c.targetY, c.targetZ], zoom: v.zoom, off: [v.offsetX, v.offsetY], drawn: drawnOff() };
  };
  const samples = []; let running = true;
  const tick = () => { if (!running) return; samples.push(snap()); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  await chart.layout('organic', { animate: true, time: 600, consistent: true });
  running = false;
  const end = snap();
  // While the drawing moves, the pivot's axis (x and z) sits on its centre. The height also
  // carries the fit's slide along the axis, which travels with the nodes.
  let worstAxis = 0; let moving = 0;
  for (let i = 1; i < samples.length; i++) {
    const moved = Math.hypot(samples[i].centre[0] - samples[i - 1].centre[0], samples[i].centre[1] - samples[i - 1].centre[1], samples[i].centre[2] - samples[i - 1].centre[2]) > 1e-9;
    if (!moved) continue;
    moving++;
    worstAxis = Math.max(worstAxis, Math.abs(samples[i].pivot[0] - samples[i].centre[0]), Math.abs(samples[i].pivot[2] - samples[i].centre[2]));
  }
  // Once the view has settled on the drawing (the first 40% of the rearrange), the picture
  // must stay in the middle of the screen.
  const settled = samples.slice(Math.floor(samples.length * 0.4));
  const settledOff = settled.reduce((m, s) => Math.max(m, s.drawn), 0);
  // The frame in which the drawing reaches its final place: the camera must already be where
  // it ends, so nothing re-centres after the layout has landed.
  const landed = samples.find(s => Math.hypot(s.centre[0] - end.centre[0], s.centre[1] - end.centre[1], s.centre[2] - end.centre[2]) < 1e-9);
  const jump = landed
    ? Math.hypot(landed.pivot[0] - end.pivot[0], landed.pivot[1] - end.pivot[1], landed.pivot[2] - end.pivot[2])
      + Math.abs(landed.zoom - end.zoom) / (end.zoom || 1)
      + Math.hypot(landed.off[0] - end.off[0], landed.off[1] - end.off[1]) / (end.zoom || 1)
    : Infinity;
  let inside = true;
  chart.each({ type: 'node' }, n => {
    const p = chart.viewCoordinates(n.x || 0, n.y || 0, n.z || 0);
    if (!p || p.x < 0 || p.y < 0 || p.x > vo.width || p.y > vo.height) inside = false;
  });
  // `jump` is the camera still to travel once the drawing has landed: the tail of the
  // tween, a unit or two, against the hundreds of units a re-centre would move it.
  return (moving > 5 && worstAxis < 1e-6 && jump < 5 && settledOff < vo.width * 0.1 && inside) || { moving, worstAxis, jump, settledOff, inside };
}));

// The reported case: a radial layout (spheres round a centre node) must transform in the
// middle of the screen, not drift off it and re-centre once it has landed.
await run('a 3D radial layout stays in the middle of the screen while it rearranges', () => page.evaluate(async () => {
  const items = [{ type: 'node', id: 'hub' }];
  for (let i = 0; i < 16; i++) items.push({ type: 'node', id: 'r' + i });
  for (let i = 0; i < 16; i++) items.push({ type: 'link', id: 'hr' + i, id1: 'hub', id2: 'r' + i });
  await chart.load({ type: 'LinkChart', items });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0.6, pitch: -0.6 });
  await chart.layout('hierarchy', { animate: false, top: 'hub' });
  const vo = chart.viewOptions();
  const drawnOff = () => {
    let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
    chart.each({ type: 'node' }, n => {
      const p = chart.viewCoordinates(n.x || 0, n.y || 0, n.z || 0);
      if (!p) return;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    });
    return Math.hypot((minX + maxX) / 2 - vo.width / 2, (minY + maxY) / 2 - vo.height / 2);
  };
  const samples = []; let running = true;
  const tick = () => { if (!running) return; samples.push(drawnOff()); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  await chart.layout('radial', { animate: true, time: 600, top: 'hub' });
  running = false;
  const settled = samples.slice(Math.floor(samples.length * 0.4));
  const settledOff = Math.max(...settled);
  const worst = Math.max(...samples);
  return (settled.length > 5 && settledOff < vo.width * 0.03) || { frames: samples.length, settledOff, worst };
}));

await run('camera() animates and resolves to the target', () => page.evaluate(async () => {
  chart.camera({ yaw: 1 }, { animate: true, time: 50 });
  await new Promise(r => setTimeout(r, 200));
  return Math.abs(chart.camera().yaw - 1) < 1e-9 || chart.camera();
}));

await run('fog fades far items, off by default', () => page.evaluate(async () => {
  // A near node and a far black node: with fog the far one fades toward white.
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'zn', x: -200, y: 0, z: -300, c: '#000' },
    { type: 'node', id: 'z', x: 0, y: 0, z: 600, c: '#000' },
  ] });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0, pitch: 0, targetX: 0, targetY: 0, targetZ: 0, focal: 1500 });
  await chart.viewOptions({ zoom: 1, offsetX: 0, offsetY: 0 });
  const red = async (x, y, z) => {
    const p = chart.viewCoordinates(x, y, z);
    const url = await chart.toDataURL(600, 400, { fit: 'view' });
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement('canvas'); c.width = 600; c.height = 400;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    return g.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data[0]; // 0 = solid black
  };
  const plainFar = await red(0, 0, 600);
  await chart.options({ view3d: { fog: true } });
  const foggedFar = await red(0, 0, 600);
  const foggedNear = await red(-200, 0, -300);
  return (foggedFar > plainFar + 150 && foggedNear < 20) || { plainFar, foggedFar, foggedNear };
}));

await run('WebGL mode draws the 3D view', () => page.evaluate(async () => {
  if (!GraphNexusInfo().webgl) return true; // no WebGL in this browser: nothing to check
  window.GN.mode('webgl');
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'w1', x: 0, y: 0, z: 300, c: '#e53935' },
    { type: 'node', id: 'w2', x: 100, y: 0, z: -300, c: '#1e88e5' },
    { type: 'link', id: 'wl', id1: 'w1', id2: 'w2' },
  ] });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0.3, pitch: 0.2 });
  await chart.zoom('fit', { animate: false });
  const glCanvas = document.querySelectorAll('#c canvas').length > 1;
  window.GN.mode('canvas');
  return glCanvas || 'no WebGL layer';
}));

// A near, thick blue link crossing in front of a far red node: the centre pixel must be blue.
const crossingScene = () => page.evaluate(async () => {
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'far', x: 0, y: 0, z: 400, c: '#ff0000', e: 3 },
    { type: 'node', id: 'L', x: -300, y: 0, z: -400, c: '#00ff00' },
    { type: 'node', id: 'R', x: 300, y: 0, z: -400, c: '#00ff00' },
    { type: 'link', id: 'lr', id1: 'L', id2: 'R', c: '#0000ff', w: 12 },
  ] });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0, pitch: 0, targetX: 0, targetY: 0, targetZ: 0 });
  await chart.viewOptions({ zoom: 0.8, offsetX: 0, offsetY: 0 });
});
const centrePixel = () => page.evaluate(() => {
  const canvases = [...document.querySelectorAll('#c canvas')];
  const src = canvases[0]; // WebGL layer sits first, under the 2D canvas; in canvas mode it is the chart
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const g = c.getContext('2d');
  canvases.forEach(cv => g.drawImage(cv, 0, 0));
  const d = g.getImageData(Math.round(src.width / 2), Math.round(src.height / 2), 1, 1).data;
  return [d[0], d[1], d[2]];
});

await run('canvas mode: near link draws over far node', async () => {
  await crossingScene();
  const [r, , b] = await centrePixel();
  return (b > 200 && r < 60) || { r, b };
});

await run('WebGL mode: near link draws over far node', async () => {
  if (!(await page.evaluate(() => GraphNexusInfo().webgl))) return true;
  await page.evaluate(() => window.GN.mode('webgl'));
  await crossingScene();
  const layers = await page.evaluate(() => document.querySelectorAll('#c canvas').length);
  const [r, , b] = await centrePixel();
  await page.evaluate(() => window.GN.mode('canvas'));
  return (layers > 1 && b > 200 && r < 60) || { layers, r, b };
});

await run('combo children follow the combo in depth', () => page.evaluate(async () => {
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'k1', x: 0, y: 0, z: -100 },
    { type: 'node', id: 'k2', x: 80, y: 0, z: 100 },
    { type: 'node', id: 'k3', x: 400, y: 0, z: 0 },
    { type: 'link', id: 'kl', id1: 'k2', id2: 'k3' },
  ] });
  await chart.options({ view3d: true });
  const [comboId] = await chart.combo().combine({ ids: ['k1', 'k2'] }, { arrange: 'none', animate: false });
  const rel = id => chart.getItem(id).z - chart.getItem(comboId).z;
  const before = [rel('k1'), rel('k2')];
  const zBefore = chart.getItem(comboId).z;
  await chart.animateProperties({ id: comboId, z: zBefore + 500 }, { time: 20 });
  const after = [rel('k1'), rel('k2')];
  const moved = chart.getItem('k1').z;
  return (Math.abs(before[0] - after[0]) < 1e-6 && Math.abs(before[1] - after[1]) < 1e-6 && Math.abs(moved - (-100 + 500)) < 1e-6) || { before, after, moved, zBefore };
}));

await run('overview shows the projected 3D scene', () => page.evaluate(async () => {
  // Seen from the side (yaw 90°), depth runs left-right: red (z -300) left of blue (z +300).
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'oR', x: 0, y: 0, z: -300, c: '#ff0000' },
    { type: 'node', id: 'oB', x: 0, y: 0, z: 300, c: '#0000ff' },
    { type: 'node', id: 'oT', x: 0, y: -200, z: 0, c: '#888888' },
    { type: 'node', id: 'oD', x: 0, y: 200, z: 0, c: '#888888' },
  ] });
  await chart.options({ view3d: true, overview: { icon: true } });
  chart.camera({ yaw: Math.PI / 2, pitch: 0 });
  await chart.zoom('fit', { animate: false });
  const canvas = document.querySelector('#c canvas');
  const r = canvas.getBoundingClientRect();
  const press = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, { clientX: r.left + x, clientY: r.top + y, bubbles: true, pointerId: 1, button: 0 }));
  press('pointerdown', 579, 379); press('pointerup', 579, 379); // open the overview (se corner icon)
  await new Promise(res => requestAnimationFrame(res));
  const g = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const img = g.getImageData(490 * dpr, 290 * dpr, 100 * dpr, 100 * dpr);
  const xs = { red: [], blue: [] };
  for (let i = 0; i < img.data.length; i += 4) {
    const [R, G, B] = [img.data[i], img.data[i + 1], img.data[i + 2]];
    const x = (i / 4) % img.width;
    if (R > 200 && G < 60 && B < 60) xs.red.push(x);
    if (B > 200 && R < 60 && G < 60) xs.blue.push(x);
  }
  const mean = a => a.reduce((s, v) => s + v, 0) / (a.length || NaN);
  await chart.options({ overview: { icon: false } });
  return (mean(xs.red) + 20 * dpr < mean(xs.blue)) || { red: mean(xs.red), blue: mean(xs.blue) };
}));

await run('fit moves the camera outside a big 3D drawing', () => page.evaluate(async () => {
  const items = [];
  for (let i = 0; i < 60; i++) {
    const t = i / 60 * Math.PI * 2;
    items.push({ type: 'node', id: `b${i}`, x: Math.cos(t) * 4000, y: Math.sin(t * 3) * 4000, z: Math.sin(t) * 4000 });
  }
  await chart.load({ type: 'LinkChart', items });
  await chart.options({ view3d: true, minZoom: 1e-6 }); // this drawing needs zoom < the 0.05 default floor
  chart.camera({ yaw: 0.3, pitch: 0.2, focal: 1500 });
  await chart.zoom('fit', { animate: false });
  const { focal } = chart.camera();
  let inside = true;
  chart.each({ type: 'node' }, n => {
    const p = chart.viewCoordinates(n.x, n.y, n.z);
    if (!p || p.x < 0 || p.x > 600 || p.y < 0 || p.y > 400) inside = false;
  });
  // Small drawings keep the focal the user set.
  await chart.load({ type: 'LinkChart', items: [{ type: 'node', id: 's1', x: 0, y: 0 }, { type: 'node', id: 's2', x: 100, y: 0, z: 50 }] });
  await chart.zoom('fit', { animate: false });
  const small = chart.camera().focal;
  await chart.options({ minZoom: 0.05 });
  return (focal >= 8000 && inside && small === 1500) || { focal, inside, small };
}));

// Sphere shading: on a flat-coloured node the top-left is lit and the rim darker; off, both match.
const shadeScene = shading => page.evaluate(async on => {
  await chart.load({ type: 'LinkChart', items: [{ type: 'node', id: 'sh', x: 0, y: 0, c: '#3060c0', e: 4 }] });
  await chart.options({ view3d: on ? { shading: true } : true });
  chart.camera({ yaw: 0, pitch: 0, targetX: 0, targetY: 0, targetZ: 0, focal: 1500 });
  await chart.viewOptions({ zoom: 1, offsetX: 0, offsetY: 0 });
  const canvases = [...document.querySelectorAll('#c canvas')];
  const c = document.createElement('canvas'); c.width = canvases[0].width; c.height = canvases[0].height;
  const g = c.getContext('2d');
  canvases.forEach(cv => g.drawImage(cv, 0, 0));
  const k = c.width / 600; // device pixels per CSS pixel
  const px = (x, y) => [...g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3).reduce((a, b) => a + b, 0);
  const r = 27 * 4; // node radius at e: 4, zoom 1
  return { lit: px(300 - r * 0.35, 200 - r * 0.4), rim: px(300 + r * 0.9, 200) };
}, shading);
const shadeCheck = async () => {
  const on = await shadeScene(true);
  const off = await shadeScene(false);
  return (on.lit > on.rim + 120 && Math.abs(off.lit - off.rim) < 10) || { on, off };
};
await run('canvas mode: nodes are shaded like spheres', shadeCheck);
await run('WebGL mode: nodes are shaded like spheres', async () => {
  if (!(await page.evaluate(() => GraphNexusInfo().webgl))) return true;
  await page.evaluate(() => window.GN.mode('webgl'));
  const result = await shadeCheck();
  await page.evaluate(() => window.GN.mode('canvas'));
  return result;
});

await run('labelMinRadius hides labels on small discs, keeps the selected one', () => page.evaluate(async () => {
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'tiny', x: 0, y: 0, t: 'Tiny', fc: '#000', fbc: 'rgba(0,0,0,0)' },
  ] });
  await chart.options({ view3d: { labelMinRadius: 16 } });
  chart.camera({ yaw: 0, pitch: 0, targetX: 0, targetY: 0, targetZ: 0, focal: 1500 });
  await chart.viewOptions({ zoom: 0.4, offsetX: 0, offsetY: 0 }); // radius 27 * 0.4 = 10.8 px < 16
  const ink = () => {
    const g = document.querySelector('#c canvas').getContext('2d');
    const k = (window.devicePixelRatio || 1);
    // black label ink anywhere around the node (the disc itself is transparent here)
    const d = g.getImageData(200 * k, 140 * k, 200 * k, 120 * k).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128 && d[i] < 90 && d[i + 1] < 90 && d[i + 2] < 90) n++;
    return n;
  };
  const hidden = ink();
  await chart.options({ selectedNode: { fc: '#000' } }); // keep the label black when selected
  chart.selection(['tiny']);
  const selected = ink();
  chart.selection([]);
  await chart.options({ selectedNode: null });
  await chart.options({ view3d: true }); // default: every label
  const forced = ink();
  return (hidden === 0 && selected > 0 && forced > 0) || { hidden, selected, forced };
}));

await run('3D arrowheads are cones: they foreshorten as the link turns to the camera', () => page.evaluate(async () => {
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'aa', x: -300, y: 0, z: 0, c: 'rgba(0,0,0,0)' },
    { type: 'node', id: 'ab', x: 0, y: 0, z: 0, c: 'rgba(0,0,0,0)' },
    { type: 'link', id: 'ar', id1: 'aa', id2: 'ab', a2: true, c: '#ff0000', w: 1 },
  ] });
  await chart.options({ view3d: true });
  await chart.viewOptions({ zoom: 4, offsetX: 0, offsetY: 0 });
  // Width of the red head on the row 10 px above the link line (clear of the 4 px line).
  // Side-on the cone is a thin triangle there; turned toward the viewer it is seen nearly
  // end-on, a disc, so the row is much wider. A flat 2D head would not change.
  const rowWidth = async yaw => {
    chart.camera({ yaw, pitch: 0, targetX: 0, targetY: 0, targetZ: 0, focal: 1e5 });
    // The head sits on ab's rim on the side facing aa: scan that half of the row.
    const c = chart.viewCoordinates(0, 0, 0);
    const from = chart.viewCoordinates(-300, 0, 0);
    const left = Math.min(c.x, from.x);
    const g = document.querySelector('#c canvas').getContext('2d');
    const k = window.devicePixelRatio || 1;
    const d = g.getImageData(Math.round(left * k), Math.round((c.y - 10) * k), Math.round(Math.abs(c.x - from.x) * k), 1).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128 && d[i] > 200 && d[i + 1] < 80) n++;
    return n / k;
  };
  const side = await rowWidth(0);
  const turned = await rowWidth(1.3); // about 75 degrees toward the viewer
  return (side > 8 && turned > side * 1.4) || { side, turned };
}));

await run('3D links start at the node edge, so a near link leaves the label alone', () => page.evaluate(async () => {
  // A near link (z -300) runs from a node's centre line over a far node's label? No: from
  // node A's edge. Check the pixels at A's centre stay the node colour, not the link's.
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'ea', x: 0, y: 0, z: 200, c: '#00aa00' },
    { type: 'node', id: 'eb', x: 400, y: 0, z: -300, c: '#00aa00' },
    { type: 'link', id: 'el', id1: 'ea', id2: 'eb', c: '#ff0000', w: 4 },
  ] });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0, pitch: 0, targetX: 0, targetY: 0, targetZ: 0, focal: 1500 });
  await chart.viewOptions({ zoom: 1, offsetX: 0, offsetY: 0 });
  const p = chart.viewCoordinates(0, 0, 200);
  const g = document.querySelector('#c canvas').getContext('2d');
  const k = window.devicePixelRatio || 1;
  const d = g.getImageData(Math.round(p.x * k), Math.round(p.y * k), 1, 1).data;
  return (d[1] > 120 && d[0] < 80) || [...d];
}));

await run('a node covers the arrowhead of a link that reaches it from slightly in front', () => page.evaluate(async () => {
  // fa sits to the side and a little in front of fb, so the link's arrowhead touches fb's
  // edge on its near side, just inside fb's disc on screen. The disc must cover it.
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'fa', x: 300, y: 0, z: -150, c: '#0000ff' },
    { type: 'node', id: 'fb', x: 0, y: 0, z: 0, c: '#00aa00', e: 3 },
    { type: 'link', id: 'fl', id1: 'fa', id2: 'fb', c: '#ff0000', w: 6, a2: true },
  ] });
  await chart.options({ view3d: true });
  chart.camera({ yaw: 0, pitch: 0, targetX: 0, targetY: 0, targetZ: 0, focal: 1500 });
  await chart.viewOptions({ zoom: 1, offsetX: 0, offsetY: 0 });
  // A point inside the arrowhead, just behind its tip on fb's edge (radius 81 toward fa).
  const len = Math.hypot(300, 150);
  const at = 81 + 4;
  const p = chart.viewCoordinates((300 / len) * at, 0, (-150 / len) * at);
  const g = document.querySelector('#c canvas').getContext('2d');
  const k = window.devicePixelRatio || 1;
  const d = g.getImageData(Math.round(p.x * k), Math.round(p.y * k), 1, 1).data;
  return (d[1] > 120 && d[0] < 80) || [...d];
}));

await run('links leaving toward the camera stay off the node disc (line and arrowhead)', () => page.evaluate(async () => {
  // ta is big; tb is far nearer the camera and almost in front of it, so the link leaves ta
  // through its front, which projects inside ta's disc. Nothing red may show in the disc.
  const redInDisc = async arrowAtTa => {
    await chart.load({ type: 'LinkChart', items: [
      { type: 'node', id: 'ta', x: 0, y: 0, z: 0, c: '#00aa00', e: 2 },
      { type: 'node', id: 'tb', x: 50, y: 70, z: -900, c: '#0000ff' },
      { type: 'link', id: 'tl', id1: 'ta', id2: 'tb', c: '#ff0000', w: 4, a1: arrowAtTa },
    ] });
    await chart.options({ view3d: true });
    chart.camera({ yaw: 0, pitch: 0, targetX: 0, targetY: 0, targetZ: 0, focal: 1500 });
    await chart.viewOptions({ zoom: 1, offsetX: 0, offsetY: 0 });
    const c = chart.viewCoordinates(0, 0, 0);
    const r = 54 * 0.92; // inside ta's rim (radius 27 x e 2, perspective 1 at the pivot)
    const g = document.querySelector('#c canvas').getContext('2d');
    const k = window.devicePixelRatio || 1;
    const d = g.getImageData(Math.round((c.x - r) * k), Math.round((c.y - r) * k), Math.round(2 * r * k), Math.round(2 * r * k));
    let red = 0;
    for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
      if (Math.hypot(x / k - r, y / k - r) > r) continue;
      const i = (y * d.width + x) * 4;
      if (d.data[i] > 200 && d.data[i + 1] < 80 && d.data[i + 2] < 80) red++;
    }
    return red;
  };
  const line = await redInDisc(false);
  const head = await redInDisc(true);
  return (line === 0 && head === 0) || { line, head };
}));

await run('off-frame culling keeps a link whose ends are both outside the view', () => page.evaluate(async () => {
  await chart.load({ type: 'LinkChart', items: [
    { type: 'node', id: 'farL', x: -5000, y: 0, c: '#888888' },
    { type: 'node', id: 'farR', x: 5000, y: 0, c: '#888888' },
    { type: 'link', id: 'across', id1: 'farL', id2: 'farR', c: '#ff0000', w: 8 },
  ] });
  await chart.viewOptions({ zoom: 1, offsetX: 0, offsetY: 0 }, { animate: false });
  const img = new Image(); img.src = await chart.toDataURL(600, 400, { fit: 'view' }); await img.decode();
  const c = document.createElement('canvas'); c.width = 600; c.height = 400;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const d = g.getImageData(300, 200, 1, 1).data;
  return (d[0] > 200 && d[1] < 80 && d[2] < 80) || [...d];
}));

await browser.close();
const failed = results.filter(r => !r.ok);
results.forEach(r => console.log(`${r.ok ? 'ok  ' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n      ${r.detail}`}`));
errors.forEach(e => console.log(`pageerror: ${e}`));
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length || errors.length || results.length === 0 ? 1 : 0);
