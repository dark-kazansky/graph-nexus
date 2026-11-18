import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const [react, vue, angular, pkg] = await Promise.all([
  read('integrations/react/index.js'),
  read('integrations/vue/index.js'),
  read('integrations/angular/graph-nexus.component.ts'),
  read('package.json').then(JSON.parse),
]);

assert.match(react, /function Timeline\(\{ data, options, markers,/);
assert.match(react, /made\.markers\(latest\.current\.markers\)/);
assert.match(react, /component\.current\.markers\(markers\)/);
assert.match(vue, /type === 'timeline'.*markers/s);
assert.match(vue, /component\.markers\(props\.markers\)/);
assert.match(vue, /component\.markers\(markers\)/);
assert.match(angular, /@Input\(\) markers: TimelineMarker\[\]/);
assert.match(angular, /\(component as Timeline\)\.markers\(markers\)/);
assert.doesNotMatch(react.match(/export function Chart[\s\S]*?\n\}/)?.[0] || '', /markers/);
assert.doesNotMatch(react.match(/export function TimeBar[\s\S]*?\n\}/)?.[0] || '', /markers/);
assert.equal(pkg.exports['./react'].types, './integrations/react/index.d.ts');
assert.equal(pkg.exports['./vue'].types, './integrations/vue/index.d.ts');

await Promise.all([
  build({ entryPoints: [fileURLToPath(new URL('integrations/react/index.js', root))], bundle: true, write: false, platform: 'browser', external: ['react', 'graph-nexus'] }),
  build({ entryPoints: [fileURLToPath(new URL('integrations/vue/index.js', root))], bundle: true, write: false, platform: 'browser', external: ['vue', 'graph-nexus'] }),
  build({ entryPoints: [fileURLToPath(new URL('integrations/angular/graph-nexus.component.ts', root))], bundle: true, write: false, platform: 'browser', external: ['@angular/core', 'graph-nexus'], tsconfigRaw: { compilerOptions: { experimentalDecorators: true } } }),
]);
console.log('timeline wrappers: marker paths and package declarations passed');
