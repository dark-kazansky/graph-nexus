/**
 * Angular (standalone) components for Graph Nexus.
 *
 *   <graph-nexus-chart [data]="data" [options]="{ handMode: true }"
 *                      (ready)="onReady($event)" (graphEvent)="onEvent($event)"></graph-nexus-chart>
 *
 * `graphEvent` emits { name, event } for every chart, time bar, and timeline event.
 */
import {
  AfterViewInit, Component, Directive, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild,
} from '@angular/core';
import GraphNexus, {
  Chart, ChartData, ChartOptions, Timeline, TimelineData, TimelineMarker, TimelineOptions, TimeBar, TimeBarOptions, TimeBarItem,
} from 'graph-nexus';

const TIMELINE_EVENTS = [
  'click', 'context-menu', 'double-click', 'drag-start', 'drag-move', 'drag-end', 'draw', 'focus', 'highlight',
  'hover', 'lens', 'key-down', 'key-up', 'pin', 'pointer-down', 'pointer-up', 'pointer-move', 'range', 'wheel',
] as const;

// Angular needs a decorator on a base class that declares inputs, outputs or queries.
@Directive()
abstract class GraphNexusBase<T extends Chart | TimeBar | Timeline> implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('host', { static: true }) host!: ElementRef<HTMLDivElement>;
  @Output() ready = new EventEmitter<T>();
  @Output() graphEvent = new EventEmitter<{ name: string; event: unknown }>();
  protected component: T | null = null;
  protected abstract type: 'chart' | 'timebar' | 'timeline';
  private destroyed = false;
  abstract data: unknown;
  abstract options: unknown;

  private setData(component: T): void | Promise<void> {
    if (this.type === 'timeline') return (component as Timeline).set(this.data as TimelineData);
    return (component as Chart | TimeBar).load(this.data as never);
  }

  protected timelineMarkers(): TimelineMarker[] | null | undefined { return undefined; }

  private setMarkers(component: T): void {
    const markers = this.timelineMarkers();
    if (this.type === 'timeline' && markers !== undefined && markers !== null) (component as Timeline).markers(markers);
  }

  // Promise chains, not async/await: zone.js cannot track native `await`, and
  // work resumed after one would escape Angular change detection.
  ngAfterViewInit(): void {
    GraphNexus.create({ container: this.host.nativeElement, type: this.type, options: (this.options || {}) as TimelineOptions })
      .then(created => {
        const made = created as unknown as T;
        if (this.destroyed) { made.destroy(); return; }
        this.component = made;
        if (this.options) made.options(this.options as ChartOptions & TimeBarOptions & TimelineOptions);
        const forward = (name: string) => (event: unknown) => this.graphEvent.emit({ name, event });
        if (this.type === 'timeline') TIMELINE_EVENTS.forEach(name => (made as Timeline).on(name, forward(name) as never));
        else (made as Chart).on('all', ({ name, event }: { name: string; event: unknown }) => forward(name)(event));
        return Promise.resolve(this.data ? this.setData(made) : undefined).then(() => {
          this.setMarkers(made);
          this.ready.emit(made);
        });
      });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.component) return;
    if (changes['data'] && this.data) this.setData(this.component);
    if (changes['options'] && this.options) this.component.options(this.options as ChartOptions & TimeBarOptions & TimelineOptions);
    if (changes['markers']) this.setMarkers(this.component);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.component) this.component.destroy();
    this.component = null;
  }
}

@Component({
  selector: 'graph-nexus-chart',
  standalone: true,
  template: '<div #host style="width:100%;height:100%"></div>',
})
export class GraphNexusChartComponent extends GraphNexusBase<Chart> {
  protected type = 'chart' as const;
  @Input() data: ChartData | null = null;
  @Input() options: ChartOptions | null = null;
}

@Component({
  selector: 'graph-nexus-timebar',
  standalone: true,
  template: '<div #host style="width:100%;height:100%"></div>',
})
export class GraphNexusTimeBarComponent extends GraphNexusBase<TimeBar> {
  protected type = 'timebar' as const;
  @Input() data: { items: TimeBarItem[] } | null = null;
  @Input() options: TimeBarOptions | null = null;
}

@Component({
  selector: 'graph-nexus-timeline',
  standalone: true,
  template: '<div #host style="width:100%;height:100%"></div>',
})
export class GraphNexusTimelineComponent extends GraphNexusBase<Timeline> {
  protected type = 'timeline' as const;
  @Input() data: TimelineData | null = null;
  @Input() options: TimelineOptions | null = null;
  @Input() markers: TimelineMarker[] | null = null;
  protected timelineMarkers(): TimelineMarker[] | null { return this.markers; }
}
