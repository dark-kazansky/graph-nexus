import { createTimeline } from './kronograph.js';

const DATA = 'data/phones-data/';
const getJSON = (f) => fetch(DATA + f).then((r) => r.json());

const [timelineData, chartData, labels] = await Promise.all([
  getJSON('phones-timeline-data.json'),
  getJSON('phones-chart-data.json'),
  getJSON('entity-label-data.json'),
]);

const timeline = createTimeline('kg');
timeline.set(timelineData);
timeline.fit();

const chart = await KeyLines.create({ container: 'kl', options: { backColour: '#242c32' } });
await chart.load(chartData);
// Not awaited: the bundled KeyLines eval build is expired and its zoom() never resolves.
chart.zoom('fit');

// Timeline range -> show only chart links with a call inside the range.
async function syncRange() {
  const { start, end } = timeline.range();
  const s = +start;
  const e = +end;
  await chart.filter(
    (link) => link.dt.some(({ dt1, dt2 }) => dt1 <= e && dt2 >= s),
    { type: 'link', hideSingletons: true, animate: false },
  );
}
timeline.on('range', syncRange);

// Chart selection -> focus those people in the timeline.
function selectPeople(ids) {
  const people = ids.filter((id) => timelineData.entities[id]);
  timeline.focus(people);
}
chart.on('selection-change', () => selectPeople(chart.selection()));

// Timeline click on a person -> select in chart.
timeline.on('click', ({ targetType, id }) => {
  if (targetType !== 'entity') return;
  chart.selection([id]);
  chart.zoom('selection', { animate: true, time: 300 });
  selectPeople([id]);
});

// Search box.
const input = document.getElementById('searchInput');
document.getElementById('searchList').innerHTML = Object.keys(labels)
  .sort()
  .map((name) => `<option value="${name}"></option>`)
  .join('');
input.addEventListener('change', () => {
  const id = labels[input.value];
  if (!id) return;
  chart.selection([id]);
  chart.zoom('selection', { animate: true, time: 300 });
  selectPeople([id]);
});

window.addEventListener('resize', () => KeyLines.setSize?.('kl'));
syncRange();
