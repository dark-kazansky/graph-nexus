import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const pkg = await read('package.json').then(JSON.parse);
assert.equal(pkg.exports['./react'].types, './integrations/react/index.d.ts');
assert.equal(pkg.exports['./vue'].types, './integrations/vue/index.d.ts');

const frameworkMocks = {
  react: `
    export const createElement = (type, props) => ({ type, props });
    export const useRef = value => globalThis.__reactHarness.useRef(value);
    export const useEffect = (effect, dependencies) => globalThis.__reactHarness.useEffect(effect, dependencies);
  `,
  vue: `
    export const defineComponent = value => value;
    export const h = (type, props) => ({ type, props });
    export const ref = value => ({ value });
    export const onMounted = callback => globalThis.__vueHarness.mounted.push(callback);
    export const onBeforeUnmount = callback => globalThis.__vueHarness.unmounted.push(callback);
    export const watch = (read, callback) => globalThis.__vueHarness.watchers.push({ read, callback, value: read() });
  `,
  '@angular/core': `
    export const Component = () => target => target;
    export const Directive = () => target => target;
    export const Input = () => () => {};
    export const Output = () => () => {};
    export const ViewChild = () => () => {};
    export class EventEmitter { emit(value) { this.last = value; } }
    export class ElementRef { constructor(nativeElement) { this.nativeElement = nativeElement; } }
  `,
};

async function loadWrapper(entry, framework) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, root))], bundle: true, write: false, platform: 'browser', format: 'esm',
    tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
    plugins: [{
      name: 'controlled-wrapper-runtime',
      setup(builder) {
        builder.onResolve({ filter: /^graph-nexus$/ }, () => ({ path: 'graph-nexus', namespace: 'controlled' }));
        builder.onResolve({ filter: new RegExp(`^${framework.replace('/', '\\/')}$`) }, () => ({ path: framework, namespace: 'controlled' }));
        builder.onLoad({ filter: /^graph-nexus$/, namespace: 'controlled' }, () => ({ contents: 'export default { create: (...args) => globalThis.__wrapperCreate(...args) };', loader: 'js' }));
        builder.onLoad({ filter: /.*/, namespace: 'controlled' }, args => ({ contents: frameworkMocks[args.path], loader: 'js' }));
      },
    }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

const flush = async () => { for (let index = 0; index < 6; index++) await Promise.resolve(); };
function controlledTimeline(calls) {
  return {
    on(name) { calls.push(['on', name]); },
    options(value) { calls.push(['options', value]); },
    set(value) { calls.push(['set', value]); },
    markers(value) { calls.push(['markers', value]); },
    destroy() { calls.push(['destroy']); },
  };
}

function createReactHarness() {
  const refs = []; const effects = []; let refIndex = 0; let effectIndex = 0;
  const same = (left, right) => left && right && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  return {
    pending: [],
    useRef(value) { const index = refIndex++; if (!refs[index]) refs[index] = { current: value }; return refs[index]; },
    useEffect(effect, dependencies) {
      const index = effectIndex++; const previous = effects[index];
      if (!previous || !same(previous.dependencies, dependencies)) {
        this.pending.push(() => { previous?.cleanup?.(); const cleanup = effect(); effects[index] = { dependencies, cleanup }; });
      }
    },
    render(callback) { refIndex = 0; effectIndex = 0; const result = callback(); this.pending.splice(0).forEach(run => run()); return result; },
    unmount() { effects.forEach(effect => effect?.cleanup?.()); },
  };
}

{
  const calls = []; const made = controlledTimeline(calls); globalThis.__wrapperCreate = async definition => { calls.push(['create', definition]); return made; };
  globalThis.__reactHarness = createReactHarness();
  const { Timeline } = await loadWrapper('integrations/react/index.js', 'react');
  const data = { entities: {}, events: {} }; const initial = [{ label: 'initial', time: 0 }];
  globalThis.__reactHarness.render(() => Timeline({ data, options: { showWarnings: false }, markers: initial, onReady: value => calls.push(['ready', value]) }));
  await flush();
  assert.ok(calls.findIndex(([name, value]) => name === 'markers' && value === initial) < calls.findIndex(([name]) => name === 'ready'));
  const cleared = [];
  globalThis.__reactHarness.render(() => Timeline({ data, options: { showWarnings: false }, markers: cleared, onReady: value => calls.push(['ready', value]) }));
  await flush();
  assert.ok(calls.some(([name, value]) => name === 'markers' && value === cleared));
  globalThis.__reactHarness.unmount();
  assert.equal(calls.filter(([name]) => name === 'destroy').length, 1);
}

{
  const calls = []; const made = controlledTimeline(calls); globalThis.__wrapperCreate = async definition => { calls.push(['create', definition]); return made; };
  globalThis.__vueHarness = { mounted: [], unmounted: [], watchers: [] };
  const { GraphNexusTimeline } = await loadWrapper('integrations/vue/index.js', 'vue');
  const initial = [{ label: 'initial', time: 0 }]; const props = { data: { entities: {}, events: {} }, options: {}, markers: initial };
  GraphNexusTimeline.setup(props, { emit: (name, value) => calls.push([name, value]), expose() {}, attrs: {} });
  await globalThis.__vueHarness.mounted[0](); await flush();
  assert.ok(calls.findIndex(([name, value]) => name === 'markers' && value === initial) < calls.findIndex(([name]) => name === 'ready'));
  const cleared = []; props.markers = cleared;
  globalThis.__vueHarness.watchers.forEach(watcher => { const value = watcher.read(); if (!Object.is(value, watcher.value)) { watcher.value = value; watcher.callback(value); } });
  assert.ok(calls.some(([name, value]) => name === 'markers' && value === cleared));
  globalThis.__vueHarness.unmounted[0]();
  assert.equal(calls.filter(([name]) => name === 'destroy').length, 1);
}

{
  const calls = []; const made = controlledTimeline(calls); globalThis.__wrapperCreate = async definition => { calls.push(['create', definition]); return made; };
  const { GraphNexusTimelineComponent } = await loadWrapper('integrations/angular/graph-nexus.component.ts', '@angular/core');
  const component = new GraphNexusTimelineComponent();
  const initial = [{ label: 'initial', time: 0 }];
  component.host = { nativeElement: {} }; component.data = { entities: {}, events: {} }; component.options = {}; component.markers = initial;
  component.ready = { emit: value => calls.push(['ready', value]) }; component.graphEvent = { emit: value => calls.push(['event', value]) };
  component.ngAfterViewInit(); await flush();
  assert.ok(calls.findIndex(([name, value]) => name === 'markers' && value === initial) < calls.findIndex(([name]) => name === 'ready'));
  const cleared = []; component.markers = cleared; component.ngOnChanges({ markers: {} });
  assert.ok(calls.some(([name, value]) => name === 'markers' && value === cleared));
  component.ngOnDestroy();
  assert.equal(calls.filter(([name]) => name === 'destroy').length, 1);
}

console.log('timeline wrappers: mounted marker lifecycle and package declarations passed');
