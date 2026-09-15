const span = { style: {}, offsetHeight: 16, className: '' };
globalThis.document = { createElement: () => span, body: { appendChild(){} }, getElementById: () => null };
import { createTimebarOptions } from '../src/timebarOptions.js';
import { createTimebarModel } from '../src/timebarModel.js';
import { buildHistogram, buildSmoothArea, createTimeBarDrawing } from '../src/timebarDrawing.js';
import { createTimebarController } from '../src/timebarController.js';
import { TIME_UNIT } from '../src/dateFormat.js';

const s = createTimebarOptions();
const log = [];
const events = { privateFire: n => log.push(['private', n]), fire: (n, e) => log.push([n, e && e.type]) };
const legacy = { trigger: (...a) => { log.push(['legacy', ...a.slice(0,2)]); return false; } };
const model = createTimebarModel(events, legacy, s, { buildHistogram, buildSmoothArea, inMainBarOrHistogram: (x,y) => y < 34 });
model.setSize(400, 100);
model.load({ items: [{ id: 'a', dt: [Date.UTC(2020,0,2)] }, { id: 'b', dt: [{ dt1: Date.UTC(2020,0,4), dt2: Date.UTC(2020,0,9) }] }] });
model.setInner(Date.UTC(2020,0,1), Date.UTC(2020,0,11));
const imageStore = { get: () => ({ im: { width: 16, height: 16 } }), hasPendingImages: () => false, destroy(){}, createImageLookup: () => ({}) };
const c = createTimebarController(events, legacy, model, createTimeBarDrawing(imageStore), s, imageStore, {});
c.createDragger({ id: '_tbHisto', x: 100, y: 10 });
console.log('non draggable', c.getActiveDragger());
c.createDragger({ id: '_tbLeft', x: 100, y: 10 });
const d = c.getActiveDragger();
console.log('dragger type', d && d.type, d && typeof d.dragMove, d && d.getCursor(100,10));
c.stopDrag();
console.log('after stop', c.getActiveDragger(), log.filter(l => typeof l[0] === 'string' && l[0].startsWith('drag')));
c.setCursorByType('major');
console.log('highlightAt/clearHighlight', typeof c.highlightAt, typeof c.clearHighlight);
c.highlightAt(100, 10); c.clearHighlight(); c.drawButtonHighlight();
try { c.getWidgets(); } catch (e) { console.log('getWidgets throws', e.message.slice(0,60)); }
try { c.zoom('in', { animate: false }, () => {}); } catch (e) { console.log('zoom throws', e.message.slice(0,60)); }
console.log('doClickAction unknown', c.doClickAction('_tbnope'));

// ladder monotonicity through model
const spans = [3e3, 6e4, 36e5, 864e5, 6048e5, 2592e6, 31536e6, 10*31536e6, 100*31536e6];
let prevBucket = 0;
for (const sp of spans) {
  s.setOptions({ maxRange: { units: 'year', value: 5000 } });
  model.setInner(Date.UTC(2020,0,1), Date.UTC(2020,0,1) + sp);
  const inner = model.getInnerRange();
  const rate = model.getTimeRate();
  const bar = model.findRange(200, model.getBounds().bars.minor.y1);
  console.log(sp, 'span', inner.t2-inner.t1, 'rate', rate.toFixed(1), 'minor tick', bar.t2-bar.t1);
}
console.log('offsetRanges', model.offsetRanges(0, false), model.offsetRanges(864e5, false));
console.log('fit', model.fitHistogramBarsExactly({ t1: Date.UTC(2020,0,1,5), t2: Date.UTC(2020,0,3,7) }));
console.log('sideLimits', model.getSideLimits('t1'), model.getSideLimits('t2'));
console.log('eachTick count', (() => { let n = 0; model.eachTick('major', () => { n++; return false; }); return n; })());
try { model.updateOptions({}, {}); } catch (e) { console.log('updateOptions seam', e.message.slice(0,60)); }
