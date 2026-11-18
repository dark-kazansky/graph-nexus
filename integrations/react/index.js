/**
 * React components for Graph Nexus: <Chart>, <TimeBar>, and <Timeline>.
 *
 *   <Chart data={data} options={{ handMode: true }} on={{ click: e => ... }}
 *          onReady={chart => chart.layout()} style={{ height: 600 }} />
 *
 * `data` reloads the component when it changes (by reference); `options`
 * re-applies when it changes; `on` maps event names to handlers.
 */
import { createElement, useEffect, useRef } from 'react';
import GraphNexus from 'graph-nexus';

const setData = (component, type, data) => (type === 'timeline' ? component.set(data) : component.load(data));
const TIMELINE_EVENTS = [
  'click', 'context-menu', 'double-click', 'drag-start', 'drag-move', 'drag-end', 'draw', 'focus', 'highlight',
  'hover', 'lens', 'key-down', 'key-up', 'pin', 'pointer-down', 'pointer-up', 'pointer-move', 'range', 'wheel',
];

function useComponent(type, { data, options, markers, on, onReady }) {
  const element = useRef(null);
  const component = useRef(null);
  const handlers = useRef(on);
  const latest = useRef({ data, options, markers, onReady });
  handlers.current = on;
  latest.current = { data, options, markers, onReady };

  useEffect(() => {
    let alive = true;
    GraphNexus.create({ container: element.current, type, options }).then(made => {
      if (!alive) { made.destroy(); return; }
      component.current = made;
      // Forward every event while reading the latest `on` prop each time.
      const forward = name => event => {
        const fn = handlers.current && handlers.current[name];
        if (fn) fn(event);
      };
      if (type === 'timeline') TIMELINE_EVENTS.forEach(name => made.on(name, forward(name)));
      else made.on('all', ({ name, event }) => forward(name)(event));
      if (latest.current.options) made.options(latest.current.options);
      const ready = latest.current.data ? Promise.resolve(setData(made, type, latest.current.data)) : Promise.resolve();
      ready.then(() => {
        if (type === 'timeline' && latest.current.markers !== undefined) made.markers(latest.current.markers);
        if (alive && latest.current.onReady) latest.current.onReady(made);
      });
    });
    return () => {
      alive = false;
      if (component.current) { component.current.destroy(); component.current = null; }
    };
    // Created once per mount; data/options changes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { if (component.current && data) setData(component.current, type, data); }, [data, type]);
  useEffect(() => { if (component.current && options) component.current.options(options); }, [options]);
  useEffect(() => {
    if (type === 'timeline' && component.current && markers !== undefined) component.current.markers(markers);
  }, [markers, type]);
  return element;
}

export function Chart({ data, options, on, onReady, className, style }) {
  const ref = useComponent('chart', { data, options, on, onReady });
  return createElement('div', { ref, className, style: { width: '100%', height: '100%', ...style } });
}

export function TimeBar({ data, options, on, onReady, className, style }) {
  const ref = useComponent('timebar', { data, options, on, onReady });
  return createElement('div', { ref, className, style: { width: '100%', height: '100%', ...style } });
}

export function Timeline({ data, options, markers, on, onReady, className, style }) {
  const ref = useComponent('timeline', { data, options, markers, on, onReady });
  return createElement('div', { ref, className, style: { width: '100%', height: '100%', ...style } });
}

export default Chart;
