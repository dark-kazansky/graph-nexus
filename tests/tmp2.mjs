import { createTimebarOptions } from '../src/timebarOptions.js';
import { createTimebarModel } from '../src/timebarModel.js';
import { buildHistogram, buildSmoothArea, createTimeBarDrawing } from '../src/timebarDrawing.js';
import { createTimebarController } from '../src/timebarController.js';
import { drawSmoothArea } from '../src/canvasSmoothArea.js';
import { PathCommand } from '../src/constants.js';

const s = createTimebarOptions();
const fired = [];
const events = { privateFire(n){ fired.push(['private',n]); }, fire(n,p){ fired.push([n,p]); } };
const legacy = { trigger(...a){ fired.push(['legacy', ...a]); return false; } };
const model = createTimebarModel(events, legacy, s, {
  buildHistogram, buildSmoothArea,
  inMainBarOrHistogram: (x, y) => y < 34,
});
model.setSize(400, 100);
model.load({ items: [ { id: 'a', dt: [Date.UTC(2020,0,2,12)] }, { id: 'c', dt: [Date.UTC(2020,0,6,12)], v: [3] } ] });
model.setInner(Date.UTC(2020,0,1,12), Date.UTC(2020,0,11,12));
const imageStore = { get: () => ({ im: { width: 16, height: 16 } }), hasPendingImages: () => false, destroy(){}, createImageLookup: () => ({}) };
const drawing = createTimeBarDrawing(imageStore);
const controller = createTimebarController(events, legacy, model, drawing, s, imageStore, {});
console.log('info', controller.getPointerEventInfo({ x: 100, y: 60, id: '_tbMajor' }));
console.log('range()', controller.range());
const inner = model.getInnerRange();
const d1 = controller.range().dt1;
console.log('local fields match utc', Date.UTC(d1.getFullYear(), d1.getMonth(), d1.getDate(), d1.getHours(), d1.getMinutes(), d1.getSeconds(), d1.getMilliseconds()) === inner.t1);

const span = { style: {}, offsetHeight: 16, className: '' };
globalThis.document = { createElement: () => span, body: { appendChild(){} }, getElementById: () => null };
const calls = [];
const renderer = new Proxy({}, { get: (_t, name) => (...args) => { calls.push({ fn: name, args }); } });
const ctx = { measureText: t => ({ width: t.length * 6 }), save(){}, restore(){}, font: '' };
drawing.generate(controller, model, ctx, renderer, s, { x: -1, y: -1 }, null);
console.log('call fns', [...new Set(calls.map(c=>c.fn))]);
console.log('n calls', calls.length);
console.log('layers', calls.filter(c=>c.fn==='setLayer').map(c=>c.args));
console.log('first rects', calls.filter(c=>c.fn==='rect').slice(0,3).map(c=>c.args.slice(0,4)));
console.log('images', calls.filter(c=>c.fn==='image').map(c=>c.args[5]));
console.log('texts sample', calls.filter(c=>c.fn==='text').slice(0,3).map(c=>c.args[2]));
console.log('last texts', calls.filter(c=>c.fn==='text').slice(-2).map(c=>c.args[2]));

// area mode
s.setOptions({ type: 'area' });
const calls2 = [];
const renderer2 = new Proxy({}, { get: (_t, name) => (...args) => { calls2.push({ fn: name, args }); } });
drawing.generate(controller, model, ctx, renderer2, s, { x: -1, y: -1 }, null);
const sa = calls2.filter(c=>c.fn==='smoothArea');
console.log('smoothArea calls', sa.length, sa[0] && sa[0].args.slice(1));
const path = sa[0].args[0];
console.log('path len', path.length, path[0], path[1], path[path.length-1]);
let mono = true; for (let i=2;i<path.length;i++) if (path[i].value[0] < path[i-1].value[0]) { mono=false; }
console.log('monotone after the two seed points', mono);

// canvasSmoothArea recording ctx
const rec = [];
const ctx2 = new Proxy({ }, {
  get: (t, k) => (k in t ? t[k] : (...a) => rec.push([k, ...a])),
  set: (t, k, v) => { rec.push(['set:'+k, v]); return true; },
});
drawSmoothArea(ctx2, { segments: [ { type: PathCommand.MoveTo, value: [0,0] }, { type: PathCommand.LineTo, value: [1,2] }, { type: 'nope', value: [9,9] } ], closed: true, stroke: { width: 2, colour: '#ff0000', opacity: 0.5 }, fill: { colour: '#00ff00', opacity: 0.25 } });
console.log(rec);
