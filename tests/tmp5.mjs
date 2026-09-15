const span = { style: {}, offsetHeight: 16, className: '' };
globalThis.document = { createElement: () => span, body: { appendChild(){} }, getElementById: () => null, addEventListener(){}, removeEventListener(){} };
globalThis.window = { devicePixelRatio: 1, getComputedStyle: () => ({ width: '', height: '' }), addEventListener(){}, removeEventListener(){} };
const { createTimebarComponent, throwDestroyed } = await import('../src/timebarComponent.js');
const listeners = [];
const element = { addEventListener: (n, f, o) => listeners.push(n), removeEventListener(){}, style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 100 }), parentNode: null };
const imageStore = { get: () => ({ im: { width: 16, height: 16 } }), hasPendingImages: () => false, destroy(){}, createImageLookup: () => ({}) };
const canvasApi = { privateGetElement: () => element, privateSetContainer(c) { console.log('setContainer', c); } };
try {
  const comp = createTimebarComponent('tb1', imageStore, canvasApi, {});
  console.log('public keys', Object.keys(comp.public));
  console.log('listeners', listeners.length);
  console.log('inRange', comp.public.inRange(null), comp.public.inRange('x'), comp.public.inRange({ id: 'x' }));
  try { comp.public.clear(); } catch (e) { console.log('clear throws:', e.message.slice(0, 90)); }
  console.log('options type', typeof comp.public.options(), comp.public.options().type);
  try { comp.public.load({}); } catch (e) { console.log('load bad data:', e.message); }
  console.log('internal keys sample', Object.keys(comp.internal.api).length);
  const p = comp.public.load({ items: [{ id: 'a', dt: [Date.UTC(2020,0,1)] }] });
  console.log('load returns promise', p instanceof Promise);
  p.then(() => console.log('load resolved'), e => console.log('load rejected', e.message));
} catch (e) { console.log('component FAIL', e.message, e.stack.split('\n')[1]); }
console.log(typeof throwDestroyed);

const comp2 = createTimebarComponent('tb2', imageStore, canvasApi, {});
let unregistered = 0;
comp2.internal.api.privateSetRemoveComponentReference(() => { unregistered++; });
await comp2.public.load({ items: [{ id: 'a', dt: [Date.UTC(2020, 0, 1)] }, { id: 'b', dt: [Date.UTC(2020, 0, 3)] }] });
console.log('range after load', comp2.public.range());
console.log('inRange a', comp2.public.inRange('a'), comp2.public.inRange({ id: 'b' }), comp2.public.inRange('zzz'));
console.log('_getItems', comp2.internal.api._getItems().map(i => i.id));
comp2.public.removeItem('a');
console.log('after removeItem', comp2.internal.api._getItems().map(i => i.id));
await comp2.public.merge([{ id: 'c', dt: [Date.UTC(2020, 0, 2)] }]);
console.log('after merge', comp2.internal.api._getItems().map(i => i.id));
console.log('opts set', typeof comp2.public.options({ fontSize: 14 }));
comp2.public.destroy();
console.log('unregistered', unregistered);
try { comp2.public.load({ items: [] }); } catch (e) { console.log('destroyed:', e.message); }
console.log('internal still works', typeof comp2.internal.api.load);
