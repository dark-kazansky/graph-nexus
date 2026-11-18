/**
 * Vue 3 components for Graph Nexus: <GraphNexusChart>, <GraphNexusTimeBar>, and <GraphNexusTimeline>.
 *
 *   <GraphNexusChart :data="data" :options="{ handMode: true }"
 *                    @ready="chart => chart.layout()" @click="onClick" />
 *
 * Every chart event is re-emitted under its own name (e.g. @selection-change),
 * and once more as @graph-event with { name, event }.
 */
import { defineComponent, h, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import GraphNexus from 'graph-nexus';

const setData = (component, type, data) => (type === 'timeline' ? component.set(data) : component.load(data));
const TIMELINE_EVENTS = [
  'click', 'context-menu', 'double-click', 'drag-start', 'drag-move', 'drag-end', 'draw', 'focus', 'highlight',
  'hover', 'lens', 'key-down', 'key-up', 'pin', 'pointer-down', 'pointer-up', 'pointer-move', 'range', 'wheel',
];

function makeComponent(type) {
  const names = { chart: 'GraphNexusChart', timebar: 'GraphNexusTimeBar', timeline: 'GraphNexusTimeline' };
  return defineComponent({
    name: names[type],
    props: {
      data: { type: Object, default: null },
      options: { type: Object, default: null },
      ...(type === 'timeline' ? { markers: { type: Array, default: undefined } } : {}),
    },
    emits: null, // any event name is forwarded
    // Undeclared listeners (@click) would also fall through to the root div as native DOM
    // listeners and fire a second time with a PointerEvent; pass through only class and style.
    inheritAttrs: false,
    setup(props, { emit, expose, attrs }) {
      const el = ref(null);
      let component = null;
      let alive = true;
      onMounted(async () => {
        const made = await GraphNexus.create({ container: el.value, type, options: props.options || {} });
        if (!alive) { made.destroy(); return; }
        component = made;
        if (props.options) component.options(props.options);
        const forward = name => event => { emit(name, event); emit('graph-event', { name, event }); };
        if (type === 'timeline') TIMELINE_EVENTS.forEach(name => component.on(name, forward(name)));
        else component.on('all', ({ name, event }) => forward(name)(event));
        if (props.data) await setData(component, type, props.data);
        if (type === 'timeline' && props.markers !== undefined) component.markers(props.markers);
        emit('ready', component);
      });
      watch(() => props.data, data => { if (component && data) setData(component, type, data); });
      watch(() => props.options, options => { if (component && options) component.options(options); }, { deep: true });
      if (type === 'timeline') watch(() => props.markers, markers => {
        if (component && markers !== undefined) component.markers(markers);
      }, { deep: true });
      onBeforeUnmount(() => { alive = false; if (component) component.destroy(); component = null; });
      expose({ component: () => component });
      return () => h('div', { ref: el, class: attrs.class, style: [{ width: '100%', height: '100%' }, attrs.style] });
    },
  });
}

export const GraphNexusChart = makeComponent('chart');
export const GraphNexusTimeBar = makeComponent('timebar');
export const GraphNexusTimeline = makeComponent('timeline');
export default GraphNexusChart;
