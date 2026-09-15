import { createTimebarOptions, createTimebarLayers, createSmoothAreaEmitter, histogramBarHitPoint, histogramLineHitPoint, TIMEBAR_BAR_LINE_ID } from '../src/timebarOptions.js';
import { collectGroupValues, recordSelectionValues, rangeHasMarkedItem, sampleSmoothTotals, buildGaussianKernel, accumulateSmoothArea, createEmptyTotals, drawSelectionLine, drawSelectionLines, drawSelectionArea, drawSelectionAreas, drawHistogramBars, SMOOTH_SAMPLES_PER_BAR } from '../src/timebarDrawing.js';
import { createTimebarModel } from '../src/timebarModel.js';
import { buildHistogram, buildSmoothArea } from '../src/timebarDrawing.js';

const s = createTimebarOptions();
try { const l = createTimebarLayers(); console.log('layers keys', Object.keys(l).length, typeof l.smoothArea, typeof l.hasPath); } catch(e) { console.log('layers FAIL', e.message); }

// smooth area emitter
{
  const emitted = [];
  const alloc = (id, type) => ({ id, type });
  const emit = p => emitted.push(p);
  const e = createSmoothAreaEmitter(emit, alloc);
  e([1], '#ff0000', '#00ff00', 2, true, 'x');
  console.log(emitted[0]);
}
// hit points
{
  const hist = { count: 2, bars: [ { x: 0, value: 4, groupValues: [1,3], mark: false }, { x: 10, value: 2, groupValues: [2], mark: false }, { x: 20, value: 0, groupValues: [0] } ], maxvalue: 4, maxselvalue: 4, selvalues: [[4,2,0]] };
  const layout = { histogram: { ybase: 100, maxbarh: 40, maxselh: 30 } };
  console.log(histogramBarHitPoint(hist, layout, TIMEBAR_BAR_LINE_ID, 0, 5, 95));
  console.log(histogramBarHitPoint(hist, layout, '_tbLine0', 0, 5, 95));
  console.log(histogramLineHitPoint(hist, layout, '_tbBar', 5, 95));
}
// group values / selection values
{
  const groups = [ { startTotals: [0,1,2,5], endTotals: [0,0,1,1] }, { startTotals: [], endTotals: [] }, { startTotals: [0,0,3,3], endTotals: [0,0,0,2] } ];
  const forEachGroup = v => groups.forEach(v);
  console.log('collect', collectGroupValues(forEachGroup, 1, 3));
  const hist = { selvalues: [[],[]], maxselvalue: 0 };
  recordSelectionValues(v => { v({ startTotals: [0,2,4], endTotals: [0,0,1] }, 0); v(null, 1); }, hist, 0, 1, 2, false);
  console.log('selvalues', hist.selvalues, hist.maxselvalue);
}
console.log('marks', rangeHasMarkedItem([Date.UTC(2020,0,5)], Date.UTC(2020,0,5), Date.UTC(2020,0,6)),
  rangeHasMarkedItem([Date.UTC(2020,0,6)], Date.UTC(2020,0,5), Date.UTC(2020,0,6)),
  rangeHasMarkedItem([{ dt1: Date.UTC(2020,0,1), dt2: Date.UTC(2020,0,5,1) }], Date.UTC(2020,0,5), Date.UTC(2020,0,6)),
  rangeHasMarkedItem([{ dt1: Date.UTC(2020,0,1) }], Date.UTC(2020,0,5), Date.UTC(2020,0,6)),
  rangeHasMarkedItem([[Date.UTC(2020,0,5)]], Date.UTC(2020,0,5), Date.UTC(2020,0,6)));
console.log('kernel', buildGaussianKernel(1000, 2*1000*1000, 2));
console.log('empty', createEmptyTotals());
// sampleSmoothTotals
{
  const totals = { startTotals: [0,1,2], endTotals: [0,0,1] };
  const samples = sampleSmoothTotals(1000, 1, SMOOTH_SAMPLES_PER_BAR, { t1: 0, t2: 2000 }, t => (t < 500 ? 0 : t < 1500 ? 1 : 2), v => v(totals));
  console.log('samples', samples.length, samples[0], samples[samples.length-1]);
}
// accumulateSmoothArea directly
{
  const bars = []; let fin;
  accumulateSmoothArea(s, { t1: 0, t2: 4000 }, { timeRate: 1000 }, t => (t < 2000 ? 0 : 1), t => t / 10, v => v({ startTotals: [0,5], endTotals: [0,5] }), (i,x,val) => bars.push({i,x,val}), (c,m) => { fin = {c,m}; });
  console.log('bars', bars.length, fin, bars.slice(0,3));
}
// drawSelectionLine / area
{
  const hist = { count: 2, bars: [ {x:0},{x:10},{x:20} ], hasSel: [true,false,false], selvalues: [[2,1,0]], maxselvalue: 2 };
  const layout = { histogram: { ybase: 100, maxbarh: 40, maxselh: 30 }, x1: 0, x2: 20 };
  s.selection.colour0 = '#123456';
  const calls = [];
  const r = new Proxy({}, { get: (_t,n) => (...a) => calls.push({ fn: n, args: a }) });
  drawSelectionLines(r, hist, s, layout, 0, '_tbLine0✄1', v => v);
  console.log('lines', calls.map(c=>c.fn), calls.filter(c=>c.fn==='circle').map(c=>[c.args[7-1], c.args[5], c.args[7]]));
  const calls2 = [];
  const r2 = new Proxy({}, { get: (_t,n) => (...a) => calls2.push({ fn: n, args: a }) });
  drawSelectionAreas(r2, hist, s, layout, null, null, v => v);
  console.log('areas', calls2.length, calls2[0].args[0], calls2[0].args.slice(1));
}
