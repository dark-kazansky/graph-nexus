import GraphNexus, {
  Timeline, TimelineHeatmapColor, TimelineMarker, TimelineTargetType, createTimeline,
} from 'graph-nexus';
import { Timeline as ReactTimeline } from 'graph-nexus/react';
import { GraphNexusTimelineProps } from 'graph-nexus/vue';
import { GraphNexusTimelineComponent } from 'graph-nexus/angular';

const data = {
  entities: { a: { label: 'A' } },
  events: { e: { entityIds: ['a'], time: 0 } },
};
const markers: TimelineMarker[] = [{ label: 'Epoch', time: 0 }];
const timeline = createTimeline('timeline');
const created: Promise<Timeline> = GraphNexus.create({ container: 'timeline', type: 'timeline' });
void created;

const fitResult: void = timeline.fit();
const panResult: void = timeline.pan('right');
const zoomResult: void = timeline.zoom('in');
void [fitResult, panResult, zoomResult];

timeline.on('draw', event => {
  const noPayload: undefined = event;
  void noPayload;
});
timeline.on('click', event => {
  const target: TimelineTargetType = event.targetType;
  if (event.targetType === 'entityGroup' || event.targetType === 'entityRun' || event.targetType === null) void target;
  if (event.targetType === 'timeSeriesChart') {
    const pointId: string | undefined = event.subItem?.subId;
    void pointId;
  }
});

const scale = timeline.private.getScaleInfo();
const resolution: 0 | 1 | 2 = scale.resolution;
const zeroTime: number = scale.zeroTime;
const options = timeline.private.options();
void [resolution, zeroTime, options];
// @ts-expect-error the restricted private surface does not expose controller internals
timeline.private.canvas;

const fixed: TimelineHeatmapColor = '#123456';
const palette: TimelineHeatmapColor = ['#123456', '#abcdef'];
const numericSteps: TimelineHeatmapColor = [{ value: 0, color: '#123456' }, { value: 10, color: '#abcdef' }];
const eventTypes: TimelineHeatmapColor = [{ eventType: 'alert', color: '#123456' }];
void [fixed, palette, numericSteps, eventTypes];
// @ts-expect-error heatmap arrays must use one mode
const mixedPaletteAndSteps: TimelineHeatmapColor = ['#123456', { value: 10, color: '#abcdef' }];
// @ts-expect-error heatmap arrays must use one mode
const mixedEventAndSteps: TimelineHeatmapColor = [{ eventType: 'alert', color: '#123456' }, { value: 10, color: '#abcdef' }];
void [mixedPaletteAndSteps, mixedEventAndSteps];

const background: TimelineTargetType = null;
const group: TimelineTargetType = 'entityGroup';
const run: TimelineTargetType = 'entityRun';
void [background, group, run];
// @ts-expect-error internal target names are not public
const oldGroup: TimelineTargetType = 'group';
// @ts-expect-error markers are managed separately from TimelineData
const invalidData = { ...data, markers } satisfies import('graph-nexus').TimelineData;
void [oldGroup, invalidData];

const reactTimeline = <ReactTimeline data={data} markers={markers} options={{ showWarnings: true }} onReady={value => value.fit()} />;
void reactTimeline;
const vueProps: GraphNexusTimelineProps = { data, markers, onReady: value => value.fit() };
void vueProps;
const angularTimeline = new GraphNexusTimelineComponent();
angularTimeline.data = data;
angularTimeline.markers = markers;
