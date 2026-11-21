# Graph Nexus

JavaScript SDK for interactive network (graph) visualization and timelines.
No runtime dependencies. Ships ES modules, CommonJS, a UMD bundle, TypeScript
typings and React / Vue / Angular wrappers.

## Install

From a packed tarball (build it here with `npm run build && npm pack`):

    npm i ./graph-nexus-1.0.0.tgz

or straight from git:

    npm i git+ssh://git@github.com/<org>/graph-nexus.git

## Quick start

    <div id="chart" style="width: 800px; height: 600px"></div>

```js
import GraphNexus from 'graph-nexus';          // CJS: require('graph-nexus')

const chart = await GraphNexus.create('chart');
await chart.load({
  type: 'LinkChart',
  items: [
    { type: 'node', id: 'a', t: 'Alice' },
    { type: 'node', id: 'b', t: 'Bob' },
    { type: 'link', id: 'ab', id1: 'a', id2: 'b' },
  ],
});
await chart.layout('organic');
chart.on('click', ({ id }) => console.log('clicked', id));
```

### Timeline

Use `Timeline` for entity/event chronology. `TimeBar` remains the compact histogram and range-filter component.

```js
import GraphNexus, { createTimeline } from 'graph-nexus';

const timelineData = {
  entities: { alice: { label: 'Alice' }, bob: { label: 'Bob' } },
  events: {
    call: { entityIds: ['alice', 'bob'], time: new Date(2025, 0, 15, 9, 30) },
  },
};

// Direct synchronous factory.
const timeline = createTimeline({ container: 'timeline', options: {} });
timeline.set(timelineData);
timeline.markers([{ label: 'Launch', time: new Date(2025, 0, 15, 10, 0) }]);
timeline.fit();

// Generic asynchronous factory with registry and callback support.
const registeredTimeline = await GraphNexus.create({ container: 'timeline-2', type: 'timeline' });
registeredTimeline.set(timelineData);
```

Markers use the separate `timeline.markers()` API. The default Timeline configuration shows event folds, uses a 12-hour clock, and logs validation warnings. Set `events.showEventFolds`, `scales.twelveHourClock`, or `showWarnings` to `false` to disable them.

### No build step

Copy `dist/graph-nexus.umd.js` into your app:

    <script src="graph-nexus.umd.js"></script>
    <script>GraphNexus.create('chart').then(chart => chart.load({ type: 'LinkChart', items: [] }));</script>

## Frameworks

```jsx
// React
import { Chart, TimeBar, Timeline } from 'graph-nexus/react';
<Chart data={graphData} options={{ handMode: true }} on={{ click: e => {} }}
       onReady={chart => chart.layout()} style={{ height: 600 }} />
<Timeline data={timelineData} markers={timelineMarkers} options={{}} on={{ click: e => {} }}
          onReady={timeline => timeline.fit()} style={{ height: 400 }} />
```

```js
// Vue 3
import { GraphNexusChart, GraphNexusTimeBar, GraphNexusTimeline } from 'graph-nexus/vue';
// <GraphNexusTimeline :data="timelineData" :markers="timelineMarkers" :options="options" @ready="timeline => timeline.fit()" @click="onClick" />
```

```ts
// Angular: import the standalone components from the TypeScript source
import { GraphNexusChartComponent, GraphNexusTimeBarComponent, GraphNexusTimelineComponent } from 'graph-nexus/angular';
// <graph-nexus-timeline [data]="timelineData" [markers]="timelineMarkers" [options]="options" (ready)="onReady($event)"></graph-nexus-timeline>
```

## Package entry points

| Specifier | File |
|---|---|
| `graph-nexus` (import) | `src/graph-nexus.js` + `src/graph-nexus.d.ts` |
| `graph-nexus` (require) | `dist/graph-nexus.cjs` |
| `graph-nexus/umd` | `dist/graph-nexus.umd.js` (global `GraphNexus`) |
| `graph-nexus/react`, `/vue`, `/angular` | `integrations/*` |
| `graph-nexus/assets/*` | icons, flags, fonts, Leaflet, see `assets/README.md` |

## Notes

- Map mode loads the bundled Leaflet automatically. With `dist/` builds tell it
  where the assets are: `GraphNexus.paths({ assets: '/path/to/assets/' })`.
- `chart.graph().betweenness()` / `closeness()` run in a web worker on graphs
  over 600 items when the bundler emits `new URL(..., import.meta.url)` workers
  (Vite, webpack 5, native ESM). Otherwise they run on the main thread.
- Full guides and API reference: `API Document/site/index.html`.

## Develop

    npm run build        # dist/ (CJS + UMD)
    npm test             # graph engine unit checks
    npx serve . -l 5050 & BASE_URL=http://localhost:5050 npm run test:api
    npx serve . -l 5050 & BASE_URL=http://localhost:5050 npm run test:timeline

## Examples

Twelve standalone apps in `Examples/`, each depending on this repo (`"graph-nexus": "file:../.."`)
and importing it as `'graph-nexus'`. Run one from the repo root, or from its folder with
`./run.sh` (serve and open) or `./run.sh test` (browser interaction spec):

| Example | What it shows | Run |
| --- | --- | --- |
| `AdvancedNodeStyles` | Service cards, KPI tiles, badges, label objects | `npm run example:advanced-node-styles` |
| `AggregatedLinks` | Aggregating parallel links, by property and direction | `npm run example:aggregated-links` |
| `Centrality` | Social network analysis: degree, betweenness, closeness, PageRank | `npm run example:centrality` |
| `ChronoGraph` | Timeline linked to a network chart | `npm run example:chronograph` |
| `FleetTimeline` | Fleet timeline with a histogram | `npm run example:fleet-timeline` |
| `PaymentsInvestigation` | Payments investigation: timeline and chart | `npm run example:payments-investigation` |
| `ProjectTimeline` | Project timeline: tasks, hand-offs, markers | `npm run example:project-timeline` |
| `ServiceMap` | Service map with rich node styling | `npm run example:service-map` |
| `ShipmentLanes` | Combos and aggregate links | `npm run example:shipment-lanes` |
| `SupplierNetwork` | Supplier network with layouts | `npm run example:supplier-network` |
| `TeamMessages` | Linked timeline and chart | `npm run example:team-messages` |
| `View3D` | 3D view: layouts, orbit camera | `npm run example:view-3d` |

## WebAssembly core

The force layout's iterations (2D and 3D, exact and Barnes-Hut) and the closeness /
betweenness measures run in a small Rust core compiled to WebAssembly (`wasm/graph-nexus-core`).
It mirrors the JavaScript code operation for operation, so results are bit-identical
(`npm run test:wasm` checks every path); where WebAssembly is unavailable the JavaScript path runs.
`GraphNexus.info().wasm` reports which is in use.

The compiled module is embedded in `src/engine/wasm/graphNexusCore.wasm.js` (committed), so using
or bundling the SDK needs no Rust. To change the core: install rustup with the
`wasm32-unknown-unknown` target, edit `wasm/graph-nexus-core/src/lib.rs` together with the matching
JavaScript, then `npm run build:wasm && npm run test:wasm`.

## Hosting the documentation

The docs in `API Document/` are a static site (no server, no build tools needed to view them).
`sh scripts/build-docs-site.sh` copies the published folders into `docs-site/` (leaving out `tools/`), with a
root `index.html` that redirects to the home page.

- **GitHub Pages (live):** https://dark-kazansky.github.io/graph-nexus-docs/ — run `sh scripts/publish-docs.sh` to rebuild
  and push the docs to the public `graph-nexus-docs` repo (this repo stays private).
- **Netlify:** connect the repo; `netlify.toml` already runs the script and publishes `docs-site/`.
- **Cloudflare Pages:** build command `sh scripts/build-docs-site.sh`, output directory `docs-site`.
- **Any static host:** run the script and upload `docs-site/`. Keep the trailing slash on folder URLs
  (`graph-nexus/` not `graph-nexus`), since links between pages are relative.
