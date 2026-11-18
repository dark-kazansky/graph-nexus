import type { CSSProperties, ReactElement } from 'react';
import type {
  Chart as GraphNexusChart, ChartData, ChartEvents, ChartOptions,
  Timeline as GraphNexusTimeline, TimelineData, TimelineEvents, TimelineMarker, TimelineOptions,
  TimeBar as GraphNexusTimeBar, TimeBarItem, TimeBarOptions,
} from 'graph-nexus';

export type GraphNexusEventHandlers<Events> = Partial<{
  [Name in keyof Events]: (event: Events[Name]) => void;
}>;

export interface GraphNexusComponentProps<Component, Data, Options, Events> {
  data?: Data | null;
  options?: Options | null;
  on?: GraphNexusEventHandlers<Events> | null;
  onReady?: (component: Component) => void;
  className?: string;
  style?: CSSProperties;
}

export type ChartProps = GraphNexusComponentProps<GraphNexusChart, ChartData | ChartData['items'], ChartOptions, ChartEvents>;
export type TimeBarProps = GraphNexusComponentProps<GraphNexusTimeBar, { items: TimeBarItem[] }, TimeBarOptions, Record<string, unknown>>;
export type TimelineProps = GraphNexusComponentProps<GraphNexusTimeline, TimelineData, TimelineOptions, TimelineEvents> & {
  markers?: TimelineMarker[];
};

export declare function Chart(props: ChartProps): ReactElement;
export declare function TimeBar(props: TimeBarProps): ReactElement;
export declare function Timeline(props: TimelineProps): ReactElement;
export default Chart;
