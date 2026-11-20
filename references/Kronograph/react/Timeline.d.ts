import { CSSProperties } from 'react';

import {
  ChangeReason,
  DraggerOptions,
  Entity,
  EntityPosition,
  EntityTypes,
  Event,
  EventPosition,
  EventTypes,
  ExportOptions,
  ExportResult,
  Index,
  LabelAreaWidth,
  Marker,
  OrderingName,
  PanDirection,
  PingOptions,
  TimeRange,
  TimeSeriesChart,
  TimeSeriesChartStack,
  TimelineKeyboardEvent,
  TimelineOptions,
  TimelinePointerEvent,
  TimelineWheelEvent,
  ZoomDirection,
} from '../kronograph';

export interface TimelineDataProps {
  /** If the timeline receives a className it will not apply its default style.
        We recommend styling the timeline's parent element, rather than passing a
        className to the timeline itself. */
  className?: string;
  /** A dictionary of entities to be displayed in the timeline, where the keys are the entity ids and the values are {@link entity} objects. Ids must be unique across both entities and events. */
  entities?: { [id: string]: Entity };
  /** A dictionary of entity types, where the keys are the entity `type` names and the values are {@link entitytype} objects. May specify properties for the built-in 'default' entity type. */
  entityTypes?: EntityTypes;
  /** A dictionary of events to be displayed in the timeline, where the keys are the event ids and the values are {@link event} objects. Ids must be unique across both entities and events. */
  events?: { [id: string]: Event };
  /** A dictionary of event types, where the keys are the event `type` names and the values are {@link eventtype} objects. May specify properties for the 'default' event type. */
  eventTypes?: EventTypes;
  /** The id or ids of the events or entities to focus on. When the timeline is focused, only focused items and their connections are shown. Focused events will keep the entities they are linked to in focus. Focusing does not affect time series charts. */
  focus?: string | string[];
  /** The ids of the rows and entities to highlight. Highlighted entities and rows are drawn with a distinct {@link TimelineOptions.highlightColor} . */
  highlight?: string | string[];
  /** Sets the mode of calculation for the width of the label area and the width, if the mode is fixed. */
  labelAreaWidth?: LabelAreaWidth;
  /** The id of the entity at the center of the lens, or null if the lens is not shown. */
  lens?: string | null;
  /** The timeline markers drawn across the timeline at a specified time. */
  markers?: Marker[];
  /** Defines options for the timeline. */
  options?: TimelineOptions;
  /** The ordering of entity groups, and entities within a group:
   * * 'alphabetical' - Order alphabetically by the first letter of the entity labels.
   * * 'firstevent' -  Order by the time of the first event associated with the entity.
   * * 'lastevent' -  Order by the time of the last event of each entity (ascending).
   * * 'keyorder' -  Order by the indices of the entities data object.
   * * 'shorteneventlines' - Order to shorten the vertical event lines between entities.
   * @defaultValue 'shorteneventlines' */
  ordering?: OrderingName;
  /** The ids of entities that are pinned. */
  pin?: string[];
  /** The range of time shown in the timeline. */
  range?: TimeRange;
  /** The ids of the events to reveal when the heatmap view is shown. */
  reveal?: string | string[];
  /** Standard styling properties for the element.
        We recommend styling the timeline's parent element, not the timeline itself.
        Default is:
        
`{
        
  position: 'relative',
        
  height: '100%',
        
  minHeight: '100px',
        
  width: '100%',
        
}` */
  style?: CSSProperties;
  /** A dictionary of time series charts, where the keys are the time series chart ids and the values are {@link timeserieschart} objects. Ids must be unique. */
  timeSeriesCharts?: { [id: string]: TimeSeriesChart };
  /** A dictionary of time series chart stacks, where the keys are the time series chart stack ids and the values are {@link timeserieschartstack} objects. Ids must be unique. */
  timeSeriesChartStacks?: { [id: string]: TimeSeriesChartStack };
}

export interface TimelinePointerEventProps {
  onTimelineClick?: onTimelineClickHandler;
  onTimelineContextMenu?: onTimelineContextMenuHandler;
  onTimelineDoubleClick?: onTimelineDoubleClickHandler;
  onTimelineDragStart?: onTimelineDragStartHandler;
  onTimelineDragMove?: onTimelineDragMoveHandler;
  onTimelineDragEnd?: onTimelineDragEndHandler;
  onTimelineHover?: onTimelineHoverHandler;
  onTimelineKeyDown?: onTimelineKeyDownHandler;
  onTimelineKeyUp?: onTimelineKeyUpHandler;
  onTimelinePointerDown?: onTimelinePointerDownHandler;
  onTimelinePointerMove?: onTimelinePointerMoveHandler;
  onTimelinePointerUp?: onTimelinePointerUpHandler;
  onTimelineWheel?: onTimelineWheelHandler;
}

export interface TimelineDataChangeEventProps {
  onTimelineChange?: onTimelineChangeHandler;
  onTimelineDraw?: onTimelineDrawHandler;
}

export interface TimelineEventProps
  extends TimelinePointerEventProps,
    TimelineDataChangeEventProps {}

export interface ChangeEvent {
  /** The ids of the focused entities. */
  focus?: string[];
  /** The ids of the highlighted entities. */
  highlight?: string[];
  /** The id of the entity at the center of the lens. */
  lens?: string | null;
  /** The ids of the pinned entities. */
  pin?: string[];
  /** An object containing the range of visible times. */
  range?: { start: Date; startNanoseconds: number; end: Date; endNanoseconds: number };
  /** The reason this event was fired:
   * * 'auto' - The event was triggered by internal KronoGraph state.
   * * 'user' - The event was triggered by user action. */
  why: ChangeReason;
}

export interface TimelineDragEventReact extends TimelinePointerEventReact {
  /** The type of drag. */
  dragType?: 'lensScrollbar' | 'pan' | 'marqueeRange' | 'labelAreaWidth' | null;
}

export interface TimelineDragStartEventReact extends TimelineDragEventReact {
  /** Controls the dragging behavior.
   * @param options Options to control the dragging behavior.
   */
  setDragOptions(options: DraggerOptions): void;
}

export interface TimelinePointerEventReact extends TimelinePointerEvent {
  /** If the event targets an entity row, a dictionary object containing the entities in the row, indexed by the entity ids. */
  entitiesInRow?: { [id: string]: Entity };
}

/** Invoked whenever the timeline triggers a change of state.
 * @param event An object with details of the event.
 */
export type onTimelineChangeHandler = (event: ChangeEvent) => void;

/** Invoked when the user clicks or taps on the timeline.
  
Default actions on the `item_controls` :
  * * * * Focus control - Focuses or unfocuses the entity row.
  * * * * Pin control - Pins or unpins the entity row.
 * @param event An object with details of the event.
 */
export type onTimelineClickHandler = (event: TimelinePointerEventReact) => void;

/** Invoked whenever the timeline is drawn.
 */
export type onTimelineDrawHandler = () => void;

/** Invoked on a right click or a long press on the timeline.
Default action:
  * * * * Suppresses the click event.
 * @param event An object with details of the event.
 */
export type onTimelineContextMenuHandler = (event: TimelinePointerEventReact) => void;

/** Invoked on a double-click or a double-tap on the timeline.
Default actions:
  * * * * On the background - Unfocuses any focused entity rows.
  * * * * On an entity row - Focuses or unfocuses the entity row.
  * * * * On the scale - Sets the timeline range to the `startTime` and `endTime` properties of the selected scale item.
 * @param event An object with details of the event.
 */
export type onTimelineDoubleClickHandler = (event: TimelinePointerEventReact) => void;

/** Invoked when the drag is finished and pointer is released, or when the drag is canceled. On touch devices this fires when the finger or pointing device is lifted.
Default action:
  * * * * On `MarqueeRange` drag type - the timeline will zoom into the selected range.
 * @param event An object with details of the event.
 */
export type onTimelineDragEndHandler = (event: TimelineDragEventReact) => void;

/** Invoked continuously as the cursor moves during a drag.
 * @param event An object with details of the event.
 */
export type onTimelineDragMoveHandler = (event: TimelineDragEventReact) => void;

/** Invoked when a drag is started. Use `setDragOptions` to set the dragging behavior.
Default actions:
  * * * * On the background - Pans the timeline.
  * * * * On the scale - Draws a marquee range. On `drag-end`, the default action is to zoom into the selected range.
  * * * * On the label area border - Adjusts the label area width.
 * @param event An object with details of the event.
 */
export type onTimelineDragStartHandler = (event: TimelineDragStartEventReact) => void;

/** Invoked when the user hovers over an item for a specified time. The delay is defined by the {@link TimelineOptions.hover} option.
 * @param event An object with details of the event.
 */
export type onTimelineHoverHandler = (event: TimelinePointerEventReact) => void;

/** Invoked when the user presses a key.
 * @param event An object with details of the event.
 */
export type onTimelineKeyDownHandler = (event: TimelineKeyboardEvent) => void;

/** Invoked when the user releases a key.
 * @param event An object with details of the event.
 */
export type onTimelineKeyUpHandler = (event: TimelineKeyboardEvent) => void;

/** Invoked when a pointer presses down on the timeline.
 * @param event An object with details of the event.
 */
export type onTimelinePointerDownHandler = (event: TimelinePointerEventReact) => void;

/** Invoked continuously as the pointer moves on the timeline, or the timeline moves beneath the pointer.
Default action:
  * * * * On an entity row - Highlights the entity row and displays available controls (pin or focus).
  * * * * On a time series chart - Highlights the nearest data point.
 * @param event An object with details of the event.
 */
export type onTimelinePointerMoveHandler = (event: TimelinePointerEventReact) => void;

/** Invoked when the pointer is released.
 * @param event An object with details of the event.
 */
export type onTimelinePointerUpHandler = (event: TimelinePointerEventReact) => void;

/** Invoked continuously while the user is vertically or horizontally scrolling.
Default actions:
  * * * * Vertical scrolling on the background -  Zooms the timeline.
  * * * * Vertical scrolling on the lens - Scrolls the lens up or down.
  * * * * Horizontal scrolling - Pans the timeline.
 * @param event An object with details of the event.
 */
export type onTimelineWheelHandler = (event: TimelineWheelEvent) => void;

export interface TimelineProps
  extends React.HTMLProps<HTMLDivElement>,
    TimelineDataProps,
    TimelineEventProps {}

export interface TimelineRefProps {
  /** Exports a static image of the timeline. The exported image is encoded in a blob URL.
   * @param options Options related to producing an export of the current view.
   * @returns A promise that will resolve with an object containing the blob URL of the exported image or reject with an error.
   */
  export(options: ExportOptions): Promise<ExportResult>;
  /** Fits all the events and time series chart data points in the active range into the viewport. If `Scale_Wrapping` is used, fits the wrapped time range into the viewport.
   */
  fit(): void;
  /** Gets an object describing the position of an entity.
   * @param entityId The id of the entity.
   * @returns An {@link EntityPosition} object, or null if the entity is not shown in the timeline.
   */
  getEntityPosition(entityId: string): EntityPosition | null;
  /** Gets an object describing the position of an event.
   * @param eventId The id of the event.
   * @returns An {@link EventPosition} object, or null if the event is not in the current timeline range.
   */
  getEventPosition(eventId: string): EventPosition | null;
  /** Returns an object detailing the ids of events and entities that are in the current range.
   * @param options Specifies which items are included.
   * @returns Objects whose keys are the ids of entities and events in the current range.
   */
  getInRangeItems(options?: InRangeItemsOptions): { entities: Index<true>; events: Index<true> };
  /** Returns an object detailing the mode of calculation for the width of the label area and the width.
   * @returns An object containing the mode of calculation for the width of the label area and the width.
   */
  labelAreaWidth(): LabelAreaWidth;
  /** Pans the timeline in the specified direction. The panning range is limited and depends on the timeline data.
   * @param amount How far to pan the timeline. The distance is measured as a multiple of the current timeline range. Default is 0.3.
   */
  pan(direction: PanDirection, amount?: number): void;
  /** Adds an animated effect to a specified event, and then removes it again.
   * @param id The id or ids of the events to ping.
   * @param options Options to control the animation.
   */
  ping(id: string | string[], options?: PingOptions): void;
  /** Zoom the timeline in the manner specified. The zooming range is limited and depends on the timeline data.
   */
  zoom(direction: ZoomDirection): void;
}

declare const Timeline: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<TimelineProps> & React.RefAttributes<TimelineRefProps>
>;

/** Defines the options for returning in range items.
 */
export interface InRangeItemsOptions {
  /** If there is an entity that is focused, then this option defines whether to include just the focused entity and its neighbors. Otherwise all events and entities in the current range are included.
   * * `@defaultValue` true
   * @defaultValue true */
  focus?: boolean;
}

export default Timeline;
