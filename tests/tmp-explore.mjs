import { createTimebarOptions } from '../src/timebarOptions.js';
import { createTimebarModel } from '../src/timebarModel.js';
import { buildHistogram, buildSmoothArea, createTimeBarDrawing, drawSmoothAreaHistogram, drawHistogramBars } from '../src/timebarDrawing.js';
import { createTimebarController } from '../src/timebarController.js';

const s = createTimebarOptions();
const events = { privateFire(){}, fire(){} };
const legacy = { trigger(){ return false; } };
const model = createTimebarModel(events, legacy, s, { buildHistogram, buildSmoothArea });
model.setSize(400, 100);
model.load({ items: [
  { id: 'a', dt: [Date.UTC(2020,0,2)], d: { cat: 'x' } },
  { id: 'b', dt: [{ dt1: Date.UTC(2020,0,5), dt2: Date.UTC(2020,0,10) }], d: { cat: 'y' } },
  { id: 'c', dt: [Date.UTC(2020,0,6)], v: [3], d: { cat: 'x' } },
]});
model.setInner(Date.UTC(2020,0,1), Date.UTC(2020,0,11));
const h = model.getHistogram();
console.log('hist count', h.count, 'max', h.maxvalue, 'bars', h.bars.length);
console.log(h.bars.slice(0,4));
console.log('sel', model.selection([{ index: 0, id: ['c'] }]));
const h2 = model.getHistogram();
console.log('hasSel', h2.hasSel, 'maxsel', h2.maxselvalue, 'selvalues0', h2.selvalues[0].slice(0,6));
s.setOptions({ groups: { groupBy: 'cat', categories: ['x','y'] } });
model.updateOptions ; // needs hook
const area = model.getSmoothArea();
console.log('area count', area.count, 'max', area.maxvalue, area.bars.slice(0,3));
console.log('mark', model.mark([{ dt1: Date.UTC(2020,0,5), dt2: Date.UTC(2020,0,6) }]));
console.log('bars mark flags', model.getHistogram().bars.map(b=>b.mark).slice(0,8));

// controller construction
const imageStore = { get: () => ({ im: { width: 16, height: 16 } }), hasPendingImages: () => false, destroy(){}, createImageLookup: () => ({}) };
const drawing = createTimeBarDrawing(imageStore);
try {
  const c = createTimebarController(events, legacy, model, drawing, s, imageStore, {});
  console.log('controller ok', Object.keys(c).length);
  console.log('getConfig same', c.getConfig() === s, 'isPlaying', c.isPlaying(), 'dragger', c.getActiveDragger());
  console.log('imageNames', Object.keys(c.imageNames()).length, c.selectionRegExp());
  console.log('midSlidersTime', c.midSlidersTime());
  console.log('range()', c.range());
  console.log('animateBarHeight', c.animateBarHeight(10), 'animateSelHeight', c.animateSelHeight(10));
  console.log('getPointerEventInfo', c.getPointerEventInfo({ x: 100, y: 60, id: null }));
} catch (e) { console.log('controller FAIL', e.message); }
