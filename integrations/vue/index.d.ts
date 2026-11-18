import type { DefineComponent } from 'vue';
import type {
  Chart, ChartData, ChartOptions, Timeline, TimelineData, TimelineMarker, TimelineOptions,
  TimeBar, TimeBarItem, TimeBarOptions,
} from 'graph-nexus';

export interface GraphNexusChartProps {
  data?: ChartData | ChartData['items'] | null;
  options?: ChartOptions | null;
  onReady?: (component: Chart) => void;
  [listener: `on${string}`]: unknown;
}

export interface GraphNexusTimeBarProps {
  data?: { items: TimeBarItem[] } | null;
  options?: TimeBarOptions | null;
  onReady?: (component: TimeBar) => void;
  [listener: `on${string}`]: unknown;
}

export interface GraphNexusTimelineProps {
  data?: TimelineData | null;
  options?: TimelineOptions | null;
  markers?: TimelineMarker[];
  onReady?: (component: Timeline) => void;
  [listener: `on${string}`]: unknown;
}

export declare const GraphNexusChart: DefineComponent<GraphNexusChartProps>;
export declare const GraphNexusTimeBar: DefineComponent<GraphNexusTimeBarProps>;
export declare const GraphNexusTimeline: DefineComponent<GraphNexusTimelineProps>;
export default GraphNexusChart;
