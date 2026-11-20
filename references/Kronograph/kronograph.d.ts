// Public API

/** Creates a KronoGraph timeline in your web page within the specified DOM element.
    The timeline sets its height and width to equal the size of its parent element,
    or 100px if the parent does not have these.
    We recommend styling the parent of the timeline, not the timeline itself.
 * @param componentDefinition Specifies values for the timeline to be created, or the id of the container element in which to create the timeline.
 * @returns The created Timeline object.
 */
declare function createTimeline(componentDefinition: ComponentDefinition | string): Timeline;

/** Specifies values for the timeline to be created.
 */
export interface ComponentDefinition {
  /** The DOM element in which to insert the component. Can be either the element's id as a string or the element itself. */
  container: HTMLElement | string;
  /** Options for the new component. */
  options?: TimelineOptions;
}

/** The reason an event was fired:
 * * 'auto' - The event was triggered by internal KronoGraph state.
 * * 'user' - The event was triggered by user action.
 */
export type ChangeReason = 'auto' | 'user';

/** An object describing the 'click' event.
 */
export type ClickEvent = TimelinePointerEvent;

/** Defines the handler function for 'click' events.
 * @param event An object with details of the click event.
 */
export type ClickHandler = (event: ClickEvent) => void;

/** An object describing the 'context-menu' event.
 */
export type ContextMenuEvent = TimelinePointerEvent;

/** Defines the handler function for 'context-menu' events.
 * @param event An object with details of the context-menu event.
 */
export type ContextMenuHandler = (event: ContextMenuEvent) => void;

/** An object describing the 'double-click' event.
 */
export type DoubleClickEvent = TimelinePointerEvent;

/** Defines the handler function for 'double-click' events.
 * @param event An object with details of the double-click event.
 */
export type DoubleClickHandler = (event: DoubleClickEvent) => void;

/** An object describing the 'drag-start' event.
 */
export type DragStartEvent = TimelineDragStartEvent;

/** Defines the handler function for 'drag-start' events.
 * @param event An object with details of the drag-start event.
 */
export type DragStartHandler = (event: DragStartEvent) => void;

/** An object describing the 'drag-move' event.
 */
export type DragMoveEvent = TimelineDragEvent;

/** Defines the handler function for 'drag-move' events.
 * @param event An object with details of the drag-move event.
 */
export type DragMoveHandler = (event: DragMoveEvent) => void;

/** An object describing the 'drag-end' event.
 */
export type DragEndEvent = TimelineDragEvent;

/** Defines the handler function for 'drag-end' events.
 * @param event An object with details of the drag-end event.
 */
export type DragEndHandler = (event: DragEndEvent) => void;

/** Defines the handler function for 'draw' events.
 */
export type DrawHandler = () => void;

/** Defines an entity, an item drawn horizontally along the timeline.
 */
export interface Entity {
  /** The color of the entity. If not specified, the value in the entity's type is used. */
  color?: string;
  /** Property for storing custom data for the entity. */
  data?: any;
  /** Controls if the entity line outside the range of events should be faded. */
  fadeOutsideRange?: boolean;
  /** Options to define the entity's font icon.
   * @deprecated true */
  fontIcon?: FontIcon;
  /** The glyph drawn for the entity's label. If false or not specified, no glyph is drawn. */
  glyph?: boolean | Glyph;
  /** The text for the label of the entity. If not specified, the entity's `id` is used. */
  label?: string;
  /** The color of the entity labels. If not specified, the value in the entity's type is used. */
  labelColor?: string;
  /** The width of the entity line in pixels. If not specified, the value in the entity's type is used. */
  lineWidth?: number;
  /** The type of the entity as declared in the `entityTypes` object. If not specified, the 'default' type is used. See the `Entity_Types` docs.
   * @defaultValue 'default' */
  type?: string;
}

/** An object describing the entity position in view coordinates, which are measured in pixels relative to the top left corner of the timeline.
 */
export interface EntityPosition {
  /** The x position at the left edge of the row containing the entity. */
  x1: number;
  /** The x value at the right edge of the row containing the entity. */
  x2: number;
  /** The y value at the top of the row containing the entity. */
  y1: number;
  /** The y value at the bottom of the row containing the entity. */
  y2: number;
}

/** Specifies the appearance and behavior of types of entities.
 */
export interface EntityType {
  /** The name of the entity type that this type inherits any unspecified properties from.
   * @defaultValue 'default' */
  baseType?: string;
  /** The color of entities of this type.
   * @defaultValue '#3ebd93' */
  color?: string;
  /** Controls if entity lines outside their range of associated events are faded.
   * @defaultValue false */
  fadeOutsideRange?: boolean;
  /** Options to define the font icon for entities of this type.
   * @deprecated true */
  fontIcon?: FontIcon;
  /** The glyph drawn for the label of entities of this type. If false or not specified, no glyph is drawn. */
  glyph?: boolean | Glyph;
  /** An array specifying the names of properties on the entity's data object used for grouping entities of this type, innermost first. For example: `['city', 'state', 'country']` will group by city, then state, then country. */
  groupBy?: string[];
  /** The label color for entities of this type.
   * @defaultValue '#e5e8eb' */
  labelColor?: string;
  /** The line width in pixels for entities of this type.
   * @defaultValue 1 */
  lineWidth?: number;
  /** A number specifying the display order for entities of this type. Entity types with lower values are placed higher. Entities with no specified order appear at the bottom. */
  order?: number;
  /** Previously specified the priority for grouping entities of this type. Now has no effect.
   * @deprecated true */
  priority?: number;
  /** The glyph drawn for the type's label. If false or not specified, no glyph is drawn. */
  typeGlyph?: boolean | Glyph;
  /** The label used for a group of the entities of this type. If false, no label is shown. If not specified, the type name is used. */
  typeLabel?: string | false;
}

/** Maps entity type names to EntityType objects. May specify properties for the built-in 'default' entity type.
 */
export type EntityTypes = { [id: string]: EntityType };

/** Defines an event, an item drawn on or between entities at a particular time.
 */
export interface Event {
  /** The color of the event. If not specified, the value in the event's type is used. */
  color?: EventColor | string;
  /** Property for storing custom data for the event. */
  data?: any;
  /** The ids of entities connected to the event. An event must have at least one connected entity. `entityIds` may be provided as:
   * * An array of entity ids, where the event is directed from the first entity to the rest of the entities.
   * * An object with `from` and `to` properties which determine the event direction in relation to each entity. These properties can be either a single string entity id, or an array of entity ids. */
  entityIds: string[] | { from: string | string[]; to?: string | string[] };
  /** Options to define the event's font icon. */
  fontIcon?: FontIcon;
  /** The width of the event line.
   * * If a number, is used directly as the line width in px units.
   * * If a string, the value of the corresponding property on the event's {@link Event.data} object is used instead, and an adjustment is applied to these values to even the distribution of the line widths throughout the dataset.
   * * If not specified, the value in the event's type is used.
   * @defaultValue 1.5 */
  lineWidth?: number | string;
  /** Controls if arrows on the event are shown. If not specified, the value in the event's type is used. */
  showArrows?: boolean;
  /** Either a Date in local time, a millisecond number in UTC, or a `TimeRange` object. */
  time: Date | number | TimeRange;
  /** The number of nanoseconds to add to the time value. */
  timeNanoseconds?: number;
  /** The type of the event as declared in the `eventTypes` object . If not specified, the 'default' type is used. See the `Event_Types` docs. */
  type?: string;
}

/** Defines how an event should be colored:
 * * 'from' - Event takes its color from its first 'from' entity.
 * * 'to' - Event takes its color from its first 'to' entity.
 * * 'entity' - Event has a color gradient matching the color of each entity it joins with.
 * * 'inverse' - Event has a color gradient with each end matching the opposite entity's color. Events with more than 2 entities follow 'from' coloring behavior.
 */
export type EventColor = 'from' | 'to' | 'entity' | 'inverse';

/** Defines the appearance of types of events.
 */
export interface EventType {
  /** The name of the event type that this type inherits any unspecified properties from.
   * @defaultValue 'default' */
  baseType?: string;
  /** The color of events of this type.
   * @defaultValue 'entity' */
  color?: EventColor | string;
  /** Options to define the font icon for events of this type. */
  fontIcon?: FontIcon;
  /** The width of the line for events of this type.
   * * If a number, is used directly as the line width in px units.
   * * If a string, the value of the corresponding property on the event's {@link Event.data} object is used instead, and an adjustment is applied to these values to even the distribution of the line widths throughout the dataset.
   * @defaultValue 1.5 */
  lineWidth?: number | string;
  /** Controls if arrows should be shown on events of this type.
   * @defaultValue true */
  showArrows?: boolean;
}

/** Maps event type names to EventType objects. Use to specify properties for the 'default' event type.
 */
export type EventTypes = { [id: string]: EventType };

/** A dictionary detailing which modifier keys were pressed when the event occurred.
 */
export interface EventModifierKeys {
  /** If an alt key was held down when the event occurred. */
  alt?: boolean;
  /** If a consistent control key was held down when the event occurred. cmd key on MacOS, ctrl key on other OSs */
  consistentCtrl?: boolean;
  /** If a control key was held down when the event occurred. */
  ctrl?: boolean;
  /** If the meta key was held down when the event occurred. */
  meta?: boolean;
  /** If a shift key was held down when the event occurred. */
  shift?: boolean;
}

/** An object describing the event position in view coordinates, which are measured in pixels relative to the top left corner of the timeline.
 */
export interface EventPosition {
  /** The x position corresponding to the start time of the event. */
  x1: number;
  /** The x position corresponding to the end time of the event. */
  x2: number;
  /** The y value of the top of the event. */
  y1: number;
  /** The y value of the bottom of the event. */
  y2: number;
  /** This property only applies when using `Scale_Wrapping` . An array containing the x positions corresponding to the start and end times for each segment, ordered from left to right as they appear on the timeline. For most events, there is only one segment, so can be ignored. */
  wrappedSegments: { x1: number; x2: number }[];
}

/** Options related to producing an export of the current view.
 */
export interface ExportOptions {
  /** The file type of the output. */
  type: 'png';
}

/** An object containing an image data URL.
 */
export interface ExportResult {
  /** The URL containing the blob url for the exported image. */
  url: string;
}

/** Options to set the drag.
 */
export interface DraggerOptions {
  /** The type of drag:
   * * 'lensScrollbar' - Scrolls the lens.
   * * 'pan' - Pans the timeline.
   * * 'marqueeRange' - Draws a marquee range. On `drag-end`, the default action is to zoom into the selected range.
   * * 'labelAreaWidth' - Changes the width of the label area.
   * *  null - No dragging behavior. */
  type: DraggerType;
}

/** The type of drag.
 */
export type DraggerType = 'lensScrollbar' | 'pan' | 'marqueeRange' | 'labelAreaWidth' | null;

/** An object describing the 'focus' event.
 */
export interface FocusEvent {
  /** The ids of items that are in focus. */
  focus: string[];
  /** The reason this event was fired:
   * * 'auto' - The event was triggered by internal KronoGraph state.
   * * 'user' - The event was triggered by user action. */
  why: ChangeReason;
}

/** Defines the handler function for 'focus' events.
 * @param event An object with details of the focus event.
 */
export type FocusHandler = (event: FocusEvent) => void;

/** Defines the attributes of a font icon.
 */
export interface FontIcon {
  /** The color of the font icon. Default is the timeline's background color. */
  color?: string;
  /** The horizontal offset as a percentage of the font icon's size.
   * @defaultValue 0 */
  dx?: number;
  /** The vertical offset as a percentage of the font icon's size.
   * @defaultValue 0 */
  dy?: number;
  /** The name of the icon font family. */
  fontFamily?: string;
  /** The weight of the font.
   * @defaultValue 'normal' */
  fontWeight?: number | string;
  /** The scale factor of the font icon.
   * @defaultValue 1 */
  scale?: number;
  /** The text of the font icon. Can be an escaped character code or the icon character itself. */
  text?: string;
}

/** Defines the attributes of a glyph.
 */
export interface Glyph {
  /** The color of the glyph. */
  color?: string;
  /** The font icon that is drawn on the glyph. */
  fontIcon?: FontIcon;
}

/** Defines a color to be used for heatmap cells with a value greater than or equal to the step value.
 */
export interface HeatmapColorStep {
  /** The color to be used for heatmap cells that are greater than or equal to the step value. */
  color: string;
  /** The step value. */
  value: number;
}

/** Defines a color to be used for a heatmap cell that includes an event of the specified type.
 */
export interface HeatmapEventTypePriority {
  /** The color to be used for the heatmap cell. */
  color: string;
  /** The event type that one of the heatmap cells underlying events must include. */
  eventType: string;
}

/** Defines the colors to use for heatmap cells.
 */
export type HeatmapColor =
  | string
  | string[]
  | HeatmapColorStep[]
  | HeatmapEventTypePriority[]
  | null;

/** Defines the underlying event direction to use for the heatmap.
 */
export type HeatmapDirection = 'any' | 'from' | 'to';

/** An object describing the 'highlight' event.
 */
export interface HighlightEvent {
  /** The ids of the highlighted rows and entities. */
  highlight: string[];
  /** The reason this event was fired:
   * * 'auto' - The event was triggered by internal KronoGraph state.
   * * 'user' - The event was triggered by user action. */
  why: ChangeReason;
}

/** Defines the handler function for 'highlight' events.
 * @param event An object with details of the highlight event.
 */
export type HighlightHandler = (event: HighlightEvent) => void;

/** An object describing the 'hover' event.
 */
export type HoverEvent = TimelinePointerEvent;

/** Defines the handler function for 'hover' events.
 * @param event An object with details of the hover event.
 */
export type HoverHandler = (event: HoverEvent) => void;

/** An object describing the 'lens' event.
 */
export interface LensEvent {
  /** The id of the entity in the center of the lens or null if the lens is not shown. */
  lens: string | null;
  /** The reason this event was fired:
   * * 'auto' - The event was triggered by internal KronoGraph state.
   * * 'user' - The event was triggered by user action. */
  why: ChangeReason;
}

/** Defines the handler function for 'lens' events.
 * @param event An object with details of the lens event.
 */
export type LensHandler = (event: LensEvent) => void;

/** Utility interface to define an index (or dictionary) object whose values match a specific type.
 */
export interface Index<T> {
  [id: string]: T;
}

/** An object describing the 'key-down' event.
 */
export type KeyDownEvent = TimelineKeyboardEvent;

/** Defines the handler function for 'key-down' events.
 * @param event An object with details of the key-down event.
 */
export type KeyDownHandler = (event: KeyDownEvent) => void;

/** An object describing the 'key-up' event.
 */
export type KeyUpEvent = TimelineKeyboardEvent;

/** Defines the handler function for 'key-up' events.
 * @param event An object with details of the key-up event.
 */
export type KeyUpHandler = (event: KeyUpEvent) => void;

/** Defines a time series chart.
 */
export interface TimeSeriesChart {
  /** The color of the line connecting data points in the time series chart. An alpha value is applied to the area under the chart. */
  color?: string;
  /** The time series data. */
  data: TimeSeriesChartDataPoint[];
  /** The alpha value applied to the area under the time series chart line. Set to 0 to remove the shaded area.
   * @defaultValue 0.3 */
  fillAreaAlpha?: number;
  /** The label of the time series chart. The label is not shown if the chart is in a stack. */
  label?: string;
  /** The color of the label. */
  labelColor?: string;
  /** The style of line connecting data points in the time series chart.
   * @defaultValue 'solid' */
  lineStyle?: 'solid' | 'dashed';
  /** The type of line connecting data points in the time series chart.
   * @defaultValue 'linear' */
  type?: 'linear' | 'step';
}

/** A data point in a time series chart.
 */
export interface TimeSeriesChartDataPoint {
  /** Either a Date in local time or a millisecond number in UTC */
  time: Date | number;
  /** The number of nanoseconds to add to the time value */
  timeNanoseconds?: number;
  /** The value of the data point. */
  value: number;
}

/** Defines a time series chart stack.
 */
export interface TimeSeriesChartStack {
  /** The ids of the time series charts included in the stack. */
  chartIds: string[];
  /** The label for the time series chart stack. */
  label?: string;
  /** The color of the label for the time series chart stack. */
  labelColor?: string;
}

/** An object describing the targeted sub-item.
 */
export interface SubItem {
  /** The index of the sub-item. */
  index?: number;
  /** Encoded information unique to the sub-item. */
  subId: string;
  /** The time property of the sub-item. */
  time?: Date;
  /** The number of nanoseconds to add to the time value. */
  timeNanoseconds?: number;
  /** The value property of the sub-item. */
  value?: number;
  /** The distance from the left edge of the `Timeline` element to the center of the sub-item. */
  x: number;
  /** The distance from the top edge of the `Timeline` element to the center of the sub-item. */
  y: number;
  /** The width of the sub-item in pixels. */
  width?: number;
  /** The height of the sub-item in pixels. */
  height?: number;
}

/** Defines a marker drawn across the timeline at a specified time.
 */
export interface Marker {
  /** The color of the marker circle and line. */
  color?: string;
  /** Options to define the marker's font icon. */
  fontIcon?: FontIcon;
  /** The text for the label of the marker. */
  label: string;
  /** The color of the marker label. */
  labelColor?: string;
  /** Whether to show the marker label and circle at the bottom of the timeline. */
  showAtBottom?: boolean;
  /** Whether to show the marker label and circle at the top of the timeline. */
  showAtTop?: boolean;
  /** Whether to show the vertical marker line. */
  showLine?: boolean;
  /** The time that the marker is located at, either a Date in local time, a millisecond number in UTC, or a `TimeRange` object. */
  time: Date | number | TimeRange;
  /** The number of nanoseconds to add to the time value. */
  timeNanoseconds?: number;
}

/** The ordering of entity groups, and entities within a group:
 * * 'firstevent' -  Order by the time of the first event associated with the entity.
 * * 'lastevent' -  Order by the time of the last event associated with the entity.
 * * 'keyorder' -  Order by the indices of the entities data object.
 * * 'alphabetical' - Order alphabetically by entity labels.
 * * 'shorteneventlines' - Order to shorten the vertical event lines between entities.
 */
export type OrderingName =
  | 'firstevent'
  | 'lastevent'
  | 'keyorder'
  | 'alphabetical'
  | 'shorteneventlines';

/** An object containing the mode of calculation for the width of the label area and the width.
 */
export interface LabelAreaWidth {
  /** The mode of calculation for the width of the label area:
   * * 'auto' - The width is calculated automatically based on the visible entities.
   * * 'fixed' - The width is fixed, but draggable. */
  mode: 'auto' | 'fixed';
  /** The width of the label area. */
  width?: number;
}

/** Defines the direction to pan the timeline.
 */
export type PanDirection = 'left' | 'right';

/** Defines the options for controlling the ping animation.
 */
export interface PingOptions {
  /** The color to use for the animated effect.
   * @defaultValue '#909090' */
  color?: string;
  /** Whether the specified events should each have their own ping animation, or all events have a single outer ping animation.
   * @defaultValue 'individual' */
  mode?: 'individual' | 'grouped';
  /** The number of times the animation should be repeated.
   * @defaultValue 1 */
  repeat?: number;
  /** The distance between the start and the end of the ping stroke, in pixels.
   * @defaultValue 42 */
  spread?: number;
  /** The width of the ping stroke at the end of the animation, in pixels.
   * @defaultValue 12 */
  strokeWidth?: number;
  /** The time the animation should take, in milliseconds.
   * @defaultValue 800 */
  time?: number;
}

/** An object describing the 'pin' event.
 */
export interface PinEvent {
  /** The ids of entities that are pinned. */
  pin: string[];
  /** The reason this event was fired:
   * * 'auto' - The event was triggered by internal KronoGraph state.
   * * 'user' - The event was triggered by user action. */
  why: ChangeReason;
}

/** Defines the handler function for 'pin' events.
 * @param event An object with details of the pin event.
 */
export type PinHandler = (event: PinEvent) => void;

/** An object describing the 'pointer-down' event.
 */
export type PointerDownEvent = TimelinePointerEvent;

/** Defines the handler function for 'pointer-down' events.
 * @param event An object with details of the pointer-down event.
 */
export type PointerDownHandler = (event: PointerDownEvent) => void;

/** An object describing the 'pointer-move' event.
 */
export type PointerMoveEvent = TimelinePointerEvent;

/** Defines the handler function for 'pointer-move' events.
 * @param event An object with details of the pointer-move event.
 */
export type PointerMoveHandler = (event: PointerMoveEvent) => void;

/** An object describing the 'pointer-up' event.
 */
export type PointerUpEvent = TimelinePointerEvent;

/** Defines the handler function for 'pointer-up' events.
 * @param event An object with details of the pointer-up event.
 */
export type PointerUpHandler = (event: PointerUpEvent) => void;

export interface DefaultPreventableEvent {
  /** If called, the default action is prevented.
   */
  preventDefault(): void;
}

/** An object describing the 'range' event.
 */
export interface RangeEvent {
  /** The time at the start of the timeline after the range has changed as a Date in local time. When the scale is wrapped, this is relative to the base range - see `Scale_Wrapping` . */
  start: Date;
  /** The number of nanoseconds to add to the start time. */
  startNanoseconds: number;
  /** The time at the end of the timeline after the range has changed as a Date in local time. When the scale is wrapped, this is relative to the base range - see `Scale_Wrapping` . */
  end: Date;
  /** The number of nanoseconds to add to the end time. */
  endNanoseconds: number;
  /** The reason this event was fired:
   * * 'auto' - The event was triggered by internal KronoGraph state.
   * * 'user' - The event was triggered by user action. */
  why: ChangeReason;
}

/** Defines the handler function for 'range' events.
 * @param event An object with details of the range event.
 */
export type RangeHandler = (event: RangeEvent) => void;

/** Defines how to wrap the scale.
 */
export type ScaleWrapping = 'off' | 'day' | 'week' | 'month' | 'year';

/** Describes the type of item that a pointer event targets.
 */
export type TargetType =
  | 'cell'
  | 'entity'
  | 'entityGroup'
  | 'entityRun'
  | 'event'
  | 'eventSummary'
  | 'focus'
  | 'fold'
  | 'glyph'
  | 'labelAreaBorder'
  | 'lensControl'
  | 'lensScrollbar'
  | 'pin'
  | 'scale'
  | 'timeSeriesChart'
  | null;

/** Defines the data to load into the timeline.
 */
export interface TimelineData {
  /** A dictionary of entities to be displayed in the timeline, where the keys are the entity ids and the values are {@link entity} objects. Ids must be unique across both entities and events. */
  entities: { [id: string]: Entity };
  /** A dictionary of entity types, where the keys are the entity `type` names and the values are {@link entitytype} objects. May specify properties for the built-in 'default' entity type. */
  entityTypes?: EntityTypes;
  /** A dictionary of events to be displayed in the timeline, where the keys are the event ids and the values are {@link event} objects. Ids must be unique across both entities and events. */
  events: { [id: string]: Event };
  /** A dictionary of event types, where the keys are the event `type` names and the values are {@link eventtype} objects. May specify properties for the built-in 'default' event type. */
  eventTypes?: EventTypes;
  /** The ordering of entity groups, and entities within a group:
   * * 'alphabetical' - Order alphabetically by the first letter of the entity labels.
   * * 'firstevent' -  Order by the time of the first event associated with the entity.
   * * 'lastevent' -  Order by the time of the last event of each entity (ascending).
   * * 'keyorder' -  Order by the indices of the entities data object.
   * * 'shorteneventlines' - Order to shorten the vertical event lines between entities.
   * @defaultValue 'shorteneventlines' */
  ordering?: OrderingName;
  /** A dictionary of time series charts, where the keys are the time series chart ids and the values are {@link timeserieschart} objects. Ids must be unique. */
  timeSeriesCharts?: { [id: string]: TimeSeriesChart };
  /** A dictionary of time series charts stacks, where the keys are the time series chart stack ids and the values are {@link timeserieschartstack} objects. Ids must be unique. */
  timeSeriesChartStacks?: { [id: string]: TimeSeriesChartStack };
}

/** An object describing the pointer event.
 */
export interface TimelinePointerEvent extends DefaultPreventableEvent {
  /** The index of the button used. */
  button: number;
  /** A read-only value indicating whether the default action was prevented. */
  defaultPrevented: boolean;
  /** The number of nanoseconds to add to endTime. */
  endNanoseconds?: number;
  /** The end of the time range covered by the targeted item. When the scale is wrapped, this is relative to the base range - see `Scale_Wrapping` . */
  endTime?: Date;
  /** An array of ids of events within the targeted item. Only defined if `targetType` is `event`, `eventSummary` or `cell`. */
  eventIds?: string[];
  /** The id of the targeted item. */
  id: string | null;
  /** The label of the targeted item. */
  label?: string;
  /** An object describing which modifier keys were pressed when the event occurred. */
  modifierKeys: EventModifierKeys;
  /** The unique identifier of the pointer. */
  pointerId: number;
  /** The type of pointing device: mouse, touch or pen. */
  pointerType: string;
  /** The number of nanoseconds to add to startTime. */
  startNanoseconds?: number;
  /** The start of the time range covered by the targeted item. When the scale is wrapped, this is relative to the base range - see `Scale_Wrapping` . */
  startTime?: Date;
  /** The type of the targeted item. */
  targetType: TargetType;
  /** The timeline time corresponding to the pointer position. When the scale is wrapped, this is relative to the base range - see `Scale_Wrapping` . */
  time?: Date;
  /** The number of nanoseconds to add to time. */
  timeNanoseconds?: number;
  /** The distance from the left edge of the `Timeline` element to the pointer position. */
  x: number;
  /** The distance from the top edge of the `Timeline` element to the pointer position. */
  y: number;
  /** An object containing details of the sub-item, or undefined if the cursor is not over a sub-item. */
  subItem?: SubItem;
}

export interface TimelineDragStartEvent extends TimelineDragEvent {
  /** Controls the dragging behavior.
   * @param options Options to control the dragging behavior.
   */
  setDragOptions(options: DraggerOptions): void;
}

export interface TimelineDragEvent extends TimelinePointerEvent {
  /** The type of drag. */
  dragType?: DraggerType;
}

/** An object describing the keyboard event.
 */
export interface TimelineKeyboardEvent extends DefaultPreventableEvent {
  /** The keyCode of the key pressed. */
  keyCode: number;
  /** A read-only value indicating whether the default action was prevented. */
  defaultPrevented: boolean;
  /** An object describing which modifier keys were pressed when the event occurred. */
  modifierKeys: EventModifierKeys;
}

/** An object describing the wheel event.
 */
export interface TimelineWheelEvent extends DefaultPreventableEvent {
  /** The unit of measurement for the delta value. */
  deltaMode: number;
  /** A read-only value indicating whether the default action was prevented. */
  defaultPrevented: boolean;
  /** The number of units that the wheel scrolled in the x direction. */
  deltaX: number;
  /** The number of units that the wheel scrolled in the y direction. */
  deltaY: number;
  /** The id of the targeted item. */
  id: string | null;
  /** An object describing which modifier keys were pressed when the event occurred. */
  modifierKeys: EventModifierKeys;
  /** The type of the targeted item. */
  targetType: TargetType;
  /** The distance from the left edge of the `Timeline` element to the pointer position. */
  x: number;
  /** The distance from the top edge of the `Timeline` element to the pointer position. */
  y: number;
}

/** Object containing functions to control the timeline.
 */
export interface Timeline {
  /** Exports a static image of the timeline. The exported image is encoded in a blob URL.
   * @async
   * @param options Options related to producing an export of the current view.
   * @returns A promise that will resolve with an object containing the blob URL of the exported image or reject with an error.
   */
  export(options: ExportOptions): Promise<ExportResult>;
  /** Fits all the events and time series chart data points into the viewport. If `Scale_Wrapping` is used, fits the wrapped time range into the viewport.
   */
  fit(): void;
  /** Sets the timeline focus to the specified entities or events. When the timeline is focused, only focused items and their connections are shown. Focused events will keep the entities they are linked to in focus. Focusing does not affect time series charts.
   * @param focusIds The id or ids of the entities or events to focus on.
   * @returns The ids of the focused items.
   */
  focus(focusIds: string | string[]): string[];
  /** Gets the ids of the focused entities or events. When focus items are set, only those items and their connections are shown.
   * @returns The ids of the focused items.
   */
  focus(): string[];
  /** Returns a copy of the entity with the specified id.
   * @param entityId The id of the entity to be retrieved.
   * @returns A copy of the {@link Entity} object, or null if there is no entity with the specified id.
   */
  getEntity(entityId: string): Entity | null;
  /** Gets an object describing the position of an entity.
   * @param entityId The id of the entity.
   * @returns An {@link EntityPosition} object, or null if the entity is not shown in the timeline.
   */
  getEntityPosition(entityId: string): EntityPosition | null;
  /** Returns a copy of the event with the specified id.
   * @param eventId The id of the event to be retrieved.
   * @returns A copy of the {@link Event} object, or null if there is no event with the specified id.
   */
  getEvent(eventId: string): Event | null;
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
  /** Returns the ids of entities that are pinned.
   * @returns The ids of the pinned items.
   */
  getPinnedEntityIds(): string[];
  /** Returns the ids of the entities in the specified row.
   * @param rowId The id of the row.
   * @returns An array of the entity ids, or null if there is no entity row with the specified id.
   */
  getRowEntityIds(rowId: string): string[] | null;
  /** Gets the ids of highlighted rows and entities.
   * @returns The ids of highlighted rows and entities.
   */
  highlight(): string[];
  /** Sets the highlighted rows and entities. Highlighted rows and entities are drawn with a distinct {@link TimelineOptions.highlightColor} .
   * @param highlightIds The ids of the highlighted rows and entities.
   * @returns The ids of highlighted rows and entities.
   */
  highlight(highlightIds: string | string[]): string[];
  /** Determines whether a time or event is within the timeline's visible range.
   * @param item A Date in local time, a millisecond number in UTC, a `TimeRange` object, or the id of an event.
   * @param nanoseconds The number of nanoseconds to add to the Date or number.
   * @returns Whether the specified item is within the timeline's visible range.
   */
  inRange(item: Date | number | TimeRange | string, nanoseconds?: number): boolean;
  /** Gets the mode of calculation for the width of the label area and the width.
   * @returns An object containing the mode of calculation for the width of the label area and the width.
   */
  labelAreaWidth(): LabelAreaWidth;
  /** Sets the mode of calculation for the width of the label area and the width, if the mode is fixed.
   * @param mode The mode of calculation for the width of the label area:
   * * 'auto' - The width is calculated automatically based on the visible entities.
   * * 'fixed' - The width is fixed, but draggable. Default is auto.
   * @param width The width of the label area.
   * @returns An object containing the mode of calculation for the width of the label area and the width.
   */
  labelAreaWidth(mode: 'auto' | 'fixed', width?: number): LabelAreaWidth;
  /** Gets the id of the entity at the center of the lens.
   * @returns The id of the entity at the center of the lens.
   */
  lens(): string | null;
  /** The id of the entity at the center of the lens, or null if the lens is not shown.
   * @param entityId The id of the entity to be centered in the lens.
   * @returns The id of the entity at the center of the lens.
   */
  lens(entityId: string | null): string | null;
  /** Gets a copy of the timeline markers.
   * @returns A copy of the current markers.
   */
  markers(): Marker[];
  /** Sets the timeline markers.
   * @param markers An array of markers to add.
   * @returns A copy of the current markers.
   */
  markers(markers: Marker[]): Marker[];
  /** Detaches an event handler from the click event.
   */
  off(name: 'click', handler: ClickHandler): void;
  /** Detaches an event handler from the context-menu event.
   */
  off(name: 'context-menu', handler: ContextMenuHandler): void;
  /** Detaches an event handler from the double-click event.
   */
  off(name: 'double-click', handler: DoubleClickHandler): void;
  /** Detaches an event handler from the drag-start event.
   */
  off(name: 'drag-start', handler: DragStartHandler): void;
  /** Detaches an event handler from the drag-move event.
   */
  off(name: 'drag-move', handler: DragMoveHandler): void;
  /** Detaches an event handler from the drag-end event.
   */
  off(name: 'drag-end', handler: DragEndHandler): void;
  /** Detaches an event handler from the draw event.
   */
  off(name: 'draw', handler: DrawHandler): void;
  /** Detaches an event handler from the focus event.
   */
  off(name: 'focus', handler: FocusHandler): void;
  /** Detaches an event handler from the highlight event.
   */
  off(name: 'highlight', handler: HighlightHandler): void;
  /** Detaches an event handler from the hover event.
   */
  off(name: 'hover', handler: HoverHandler): void;
  /** Detaches an event handler from the lens event.
   */
  off(name: 'lens', handler: LensHandler): void;
  /** Detaches an event handler from the key-down event.
   */
  off(name: 'key-down', handler: KeyDownHandler): void;
  /** Detaches an event handler from the key-up event.
   */
  off(name: 'key-up', handler: KeyUpHandler): void;
  /** Detaches an event handler from the pin event.
   */
  off(name: 'pin', handler: PinHandler): void;
  /** Detaches an event handler from the pointer-down event.
   */
  off(name: 'pointer-down', handler: PointerDownHandler): void;
  /** Detaches an event handler from the pointer-up event.
   */
  off(name: 'pointer-up', handler: PointerUpHandler): void;
  /** Detaches an event handler from the pointer-move event.
   */
  off(name: 'pointer-move', handler: PointerMoveHandler): void;
  /** Detaches an event handler from the range event.
   */
  off(name: 'range', handler: RangeHandler): void;
  /** Detaches an event handler from the wheel event.
   */
  off(name: 'wheel', handler: WheelHandler): void;
  /** Fires when the user clicks or taps on the timeline.
    
Default actions:
    * * Focus control - Focuses or unfocuses the entity row.
    * * Pin control - Pins or unpins the entity row.
   */
  on(name: 'click', handler: ClickHandler): void;
  /** Fires on a right click or a long press on the timeline.
Default action:
    * * Suppresses the click event.
   */
  on(name: 'context-menu', handler: ContextMenuHandler): void;
  /** Fires on a double click or a double tap on the timeline.
Default actions:
    * * On the background - Unfocuses any focused entity rows.
    * * On an entity row - Focuses or unfocuses the entity row.
    * * On the scale - Sets the timeline range to the `startTime` and `endTime` properties of the selected scale item.
   */
  on(name: 'double-click', handler: DoubleClickHandler): void;
  /** Fires when a drag is started. Use `setDragOptions` to set the dragging behavior.
Default actions:
    * * On the background - Pans the timeline.
    * * On the scale - Draws a marquee range. On `drag-end`, the default action is to zoom into the selected range.
    * * On the label area border - Adjusts the label area width.
   */
  on(name: 'drag-start', handler: DragStartHandler): void;
  /** Fires continuously as the cursor moves during a drag.
   */
  on(name: 'drag-move', handler: DragMoveHandler): void;
  /** Fires when the drag is finished and pointer is released, or when the drag is canceled. On touch devices this fires when the finger or pointing device is lifted.
Default action:
      * * On `MarqueeRange` drag type - the timeline will zoom into the selected range.
   */
  on(name: 'drag-end', handler: DragEndHandler): void;
  /** Fires each time the timeline is drawn. The handler for this event is not passed any arguments.
   */
  on(name: 'draw', handler: DrawHandler): void;
  /** Fires when the list of focused items changes.
   */
  on(name: 'focus', handler: FocusHandler): void;
  /** Fires when the list of highlighted items changes.
   */
  on(name: 'highlight', handler: HighlightHandler): void;
  /** Fires when the user hovers over the timeline. Pass the `hover` property to the `options()` function to configure the hover delay.
   */
  on(name: 'hover', handler: HoverHandler): void;
  /** Fires when the user scrolls through the lens, changing the entity at the center of the lens. Is null when the lens is not visible.
   */
  on(name: 'lens', handler: LensHandler): void;
  /** Fires when the user presses a key.
Default actions:
    * * Escape key - Cancels an active drag.
    * * Shift key - Draws a marquee range when dragging.
   */
  on(name: 'key-down', handler: KeyDownHandler): void;
  /** Fires when the user releases a key.
   */
  on(name: 'key-up', handler: KeyUpHandler): void;
  /** Fires when an entity is pinned or unpinned.
   */
  on(name: 'pin', handler: PinHandler): void;
  /** Fires when a pointer presses down on the timeline.
   */
  on(name: 'pointer-down', handler: PointerDownHandler): void;
  /** Fires when the pointer is released.
   */
  on(name: 'pointer-up', handler: PointerUpHandler): void;
  /** Fires continuously as the pointer moves on the timeline, or the timeline moves beneath the pointer.
Default action:
    * * On an entity row - Highlights the entity row and displays available controls (pin or focus).
    * * On a time series chart - Highlights the nearest data point.
   */
  on(name: 'pointer-move', handler: PointerMoveHandler): void;
  /** Fires when the time range shown in the timeline changes.
   */
  on(name: 'range', handler: RangeHandler): void;
  /** Fires continuously while the user is vertically or horizontally scrolling.
Default actions:
    * * Vertical scrolling on the background -  Zooms the timeline.
    * * Vertical scrolling on the lens - Scrolls the lens up or down.
    * * Horizontal scrolling - Pans the timeline.
   */
  on(name: 'wheel', handler: WheelHandler): void;
  /** Gets the current timeline options.
   * @returns The currently specified options.
   */
  options(): Required<TimelineOptions>;
  /** Sets the timeline options.
   * @param options Specifies the options to set.
   * @returns The currently specified options.
   */
  options(options: TimelineOptions): Required<TimelineOptions>;
  /** Pans the timeline in the specified direction. The panning range is limited and depends on the timeline data.
   * @param direction Specifies the direction to pan the timeline in.
   * @param amount How far to pan the timeline. The distance is measured as a multiple of the current timeline range. Default is 0.3.
   */
  pan(direction: PanDirection, amount?: number): void;
  /** Pins or unpins the specified entities. Pinned entities are always shown separately from entity groups.
   * @param entityId The id or ids of the entities to set the pin state for.
   * @param pinned Controls if the entities should be pinned or unpinned. Default is true.
   */
  pin(entityId: string | string[], pinned?: boolean): void;
  /** Adds an animated effect to a specified event or events, and then removes it again.
   * @param id The id or ids of the events to ping.
   * @param options Options to control the animation.
   */
  ping(id: string | string[], options?: PingOptions): void;
  /** Gets the range of time currently shown in the timeline. When the scale is wrapped, this is relative to the base range - see `Scale_Wrapping` .
   * @returns An object containing the range of visible times:
   * * `start` the start of the visible time range, as a Date object.
   * * `end` the end of the visible time range, as a Date object.
   * * `startNanoseconds` the number of nanoseconds to add to `start`.
   * * `endNanoseconds` the number of nanoseconds to add to `end`.
   */
  range(): { start: Date; end: Date; startNanoseconds: number; endNanoseconds: number };
  /** Sets the range of times currently shown by the timeline. When the scale is wrapped, this is relative to the base range - see `Scale_Wrapping` . There are limits to the range that can be set, which depend on the timeline data.
   * @param start The start of the range as a Date in local time, or a millisecond number in UTC.
   * @param end The end of the range as a Date in local time, or a millisecond number in UTC.
   * @param startNanoseconds The number of nanoseconds to add to start.
   * @param endNanoseconds The number of nanoseconds to add to end.
   * @returns An object containing the range of visible times:
   * * `start` the start of the visible time range, as a Date object.
   * * `end` the end of the visible time range, as a Date object.
   * * `startNanoseconds` the number of nanoseconds to add to `start`.
   * * `endNanoseconds` the number of nanoseconds to add to `end`.
   */
  range(
    start: Date | number,
    end: Date | number,
    startNanoseconds?: number,
    endNanoseconds?: number,
  ): { start: Date; end: Date; startNanoseconds: number; endNanoseconds: number };
  /** Gets the event ids of all revealed events.
   * @returns The ids of the revealed events.
   */
  reveal(): string[];
  /** Sets the underlying events to be revealed when the heatmap view is shown.
   * @param revealIds The id or ids of the events to reveal.
   * @returns The ids of the revealed events.
   */
  reveal(revealIds: string | string[]): string[];
  /** Replaces the timeline data with the new data specified. Any existing items in the timeline will be removed. See `dataformats` .
   * @param data The data to load into the timeline.
   */
  set(data: TimelineData): void;
  /** Sets the type of entity ordering to use in the timeline.
   * @param orderingName The name of the ordering to use.
   */
  setOrdering(orderingName: OrderingName): void;
  /** Zoom the timeline in the manner specified. The zooming range is limited and depends on the timeline data.
   * @param direction Specifies how to zoom the timeline.
   */
  zoom(direction: ZoomDirection): void;
}

/** Defines options for the row controls.
 */
export interface ControlOptions {
  /** Whether to show the control.
   * @defaultValue true */
  show?: boolean;
}

/** Defines options for the row controls.
 */
export interface ControlsOptions {
  /** Options for the focus control on entity rows. */
  focus?: ControlOptions;
  /** Options for the pin control on entity rows. */
  pin?: ControlOptions;
}

/** Defines options for the vertical line drawn at the cursor position.
 */
export interface ScaleGuideOptions {
  /** The color of the line.
   * @defaultValue '#e5e8eb' */
  lineColor?: string;
  /** Controls if the bottom time readout and scale guide line is shown.
   * @defaultValue false */
  showAtBottom?: boolean;
  /** Controls if the top time readout and scale guide line is shown.
   * @defaultValue false */
  showAtTop?: boolean;
  /** The distance in pixels to snap the line to events. Set to 0 to disable snapping.
   * @defaultValue 10 */
  snapDistance?: number;
  /** The color of the text.
   * @defaultValue '#e5e8eb' */
  textColor?: string;
  /** The date and time format. Set to auto to have the scale precision adapt to the current visible range. See `Localization` for more details.
   * @defaultValue 'auto' */
  textFormat?: string;
  /** The width of the line in pixels.
   * @defaultValue 1 */
  width?: number;
}

/** Defines date and time formats for the timeline scale.
 */
export interface DateTimeFormats {
  /** 1/100 of a second. */
  centiseconds?: string;
  /** Year, month, and day of month. */
  date?: string;
  /** Month, and day of month. */
  dateNoYear?: string;
  /** Month, day of month, hour, and minutes. */
  dateNoYearTime?: string;
  /** Month, day of month, hour, minutes, and seconds. */
  dateNoYearTimeSeconds?: string;
  /** Year, month, day of month, hour, minutes, and seconds. */
  dateTimeSeconds?: string;
  /** Day of month. */
  dayOfMonth?: string;
  /** Day of month, hour, and minutes. */
  dayOfMonthTime?: string;
  /** Day of month, hour, minutes, and seconds. */
  dayOfMonthTimeSeconds?: string;
  /** Full day of week. */
  fullDayOfWeek?: string;
  /** Full day of week, hour, and minutes. */
  fullDayOfWeekTime?: string;
  /** Full day of week, hour, minutes, and seconds. */
  fullDayOfWeekTimeSeconds?: string;
  /** Full month. */
  fullMonth?: string;
  /** Year and full month */
  fullMonthYear?: string;
  /** 0.0001 of a second */
  hundredMicroseconds?: string;
  /** 0.0000001 of a second */
  hundredNanoseconds?: string;
  /** 0.000001 of a second */
  microseconds?: string;
  /** 1/1000 of a second */
  milliseconds?: string;
  /** 0.000000001 of a second */
  nanoseconds?: string;
  /** Short day of week. */
  shortDayOfWeek?: string;
  /** Short month. */
  shortMonth?: string;
  /** 0.00001 of a second */
  tenMicroseconds?: string;
  /** 0.00000001 of a second */
  tenNanoseconds?: string;
  /** Hours and minutes. */
  time?: string;
  /** Hour, minutes, seconds, and 1/1000000 of seconds. */
  timeMicroseconds?: string;
  /** Hour, minutes, seconds, and 1/1000 of seconds. */
  timeMilliseconds?: string;
  /** Hour, minutes, seconds, and 1/1000000000 of seconds. */
  timeNanoseconds?: string;
  /** Hour, minutes, and seconds. */
  timeSeconds?: string;
  /** Hour, minutes, seconds, and 1/10 of seconds. */
  timeSecondsTenths?: string;
  /** Full year. */
  year?: string;
}

/** Defines date and time names for the timeline scale.
 */
export interface DateTimeNames {
  /** The names of the AM and PM symbols. */
  ampmNames?: string[];
  /** The full names of days of the week, starting with Sunday. */
  fullDayOfWeekNames?: string[];
  /** The full names of months, starting with January. */
  fullMonthNames?: string[];
  /** The full names of months as part of a date, starting with January. */
  fullMonthNamesInDate?: string[];
  /** The short names of days of the week, starting with Sunday. */
  shortDayOfWeekNames?: string[];
  /** The short names of months, starting with January. */
  shortMonthNames?: string[];
}

/** Defines options for the timeline entities.
 */
export interface EntitiesOptions {
  /** The position of the glyph.
   * @defaultValue 'left' */
  glyphPosition?: 'left' | 'right';
  /** The color to use for the background of entity labels. If null, {@link TimelineOptions.backgroundColor} is used.
   * @defaultValue null */
  labelBackgroundColor?: string | null;
  /** Whether to show circles at the start of entity lines.
   * @deprecated true
   * @defaultValue false */
  showCircles?: boolean;
  /** Controls when to show entity lines:
   * * 'always' - Always show entity lines.
   * * 'individualEvents' - Show entity lines with individual events only, not with the heatmap.
   * * 'never' - Never show entity lines.
   * @defaultValue 'individualEvents' */
  showLines?: 'always' | 'individualEvents' | 'never';
  /** Standard height of entity rows in px, with a minimum value of 14.
   * @defaultValue 24 */
  standardRowHeight?: number;
  /** The number of characters to truncate entity labels at. Set to 0 to disable truncation. Only applies when the label area width mode is set to auto.
   * @defaultValue 40 */
  truncateLabelsAt?: number;
}

/** Defines options for the timeline events.
 */
export interface EventsOptions {
  /** The color to apply to the heatmap:
   * * null - Cells use the average color of their underlying events, with an alpha applied based on the cell's value.
   * * string - All cells will use the color specified, with an alpha applied based on the cell's value.
   * * string[] - The array of colors specified will be used to assign colors based on each cell's value within the distribution of the cells in the visible range.
   * * heatmapColorStep[] - Colors are assigned to cells based on the step values provided.
   * * heatmapEventTypePriority[] - Colors are assigned to cells if they include an event of the specified event type. Event types are prioritised by the index values of the array; the first index is given the highest priority.
   * @defaultValue null */
  heatmapColor?: HeatmapColor;
  /** The direction of the joins at each entity row for the underlying events that the heatmap will show:
   * * 'any' - Shows a heatmap for all underlying event directions.
   * * 'from' - Only shows a heatmap for entity rows that are the source of their underlying events.
   * * 'to' - Only shows a heatmap for entity rows that are the target of their underlying events.
   * @defaultValue 'any' */
  heatmapDirection?: HeatmapDirection;
  /** Whether to apply padding to heatmap cells.
   * @defaultValue true */
  heatmapPadding?: boolean;
  /** The number of visible events when the heatmap starts fading in.
   * @defaultValue 100 */
  heatmapThreshold?: number;
  /** If a string, the value of the corresponding property on the event's {@link Event.data} object is used for the heatmap. If null, the underlying event count is used.
   * @defaultValue null */
  heatmapValue?: string | null;
  /** Controls how events are drawn:
   * * 'auto' - Automatically chooses the clearest way of drawing each event. Multi-directional events are drawn as a vertical line with horizontal arrowheads indicating the source/target role of each entity row, whereas uni-directional events are drawn as a single vertical arrow.
   * * 'horizontal' - All events are drawn as a vertical line with horizontal arrowheads indicating the source/target role of each entity row.
   * @defaultValue 'auto' */
  joinStyle?: 'auto' | 'horizontal';
  /** Alpha applied to fade out rows that have no revealed events.
   * @defaultValue 1 */
  revealHeatmapAlpha?: number;
  /** Whether to show openable folds for events that occur at the same time. See the `Event_Folds` docs for details.
   * @defaultValue true */
  showEventFolds?: boolean;
  /** Controls when to show event lines:
   * * 'all' - Show event lines for all individual events.
   * * 'focus' - Only show event lines for focused entities.
   * @defaultValue 'all' */
  showLines?: 'all' | 'focus';
}

/** Defines options for how the timeline focus behaves.
 */
export interface FocusOptions {
  /** The background color to use for focused items.
   * @defaultValue '#8b041b' */
  backgroundColor?: string;
  /** Whether to reorder the entities on focus when the ordering is set to 'shorteneventlines'.
   * @defaultValue true */
  reorder?: boolean;
  /** Controls if all events on neighbors of focused entities should be shown. For example, if entity A is focused and is linked to entity B via an event, this option controls if all events involving entity B should be shown.
   * @defaultValue false */
  showEventsOnNeighbors?: boolean;
}

/** Defines options for the timeline scale.
 */
export interface ScalesOptions {
  /** The color of the background of the scale. If null, {@link TimelineOptions.backgroundColor} is used.
   * @defaultValue null */
  backgroundColor?: string | null;
  /** The color of the scale borders. If null, {@link TimelineOptions.backgroundColor} is used.
   * @defaultValue '#e5e8eb' */
  borderColor?: string | null;
  /** The order of dates:
   * * 'dmy' - For day-month-year.
   * * 'mdy' - For month-day-year.
   * @defaultValue 'mdy' */
  dateOrder?: 'dmy' | 'mdy';
  /** Specifies the formats for displaying dates and times in the scale. See `Localization` for more details. */
  dateTimeFormats?: DateTimeFormats;
  /** Specifies names to use when displaying dates and times in the scale. See `Localization` for more details. */
  dateTimeNames?: DateTimeNames;
  /** Controls how far the user can pan.
   * * 'auto' - Limits the range the user can pan so data is always in view.
   * * 'off' - Allows the user to pan to anywhere on the timeline. Use this option for [lazy loading](https://developer.mozilla.org/en-US/docs/Web/Performance/Lazy_loading) content.
   * @defaultValue 'auto' */
  panLimit?: 'auto' | 'off';
  /** Controls if the scale at the bottom of the timeline is shown.
   * @defaultValue true */
  showAtBottom?: boolean;
  /** Controls if the scale at the top of the timeline is shown.
   * @defaultValue true */
  showAtTop?: boolean;
  /** The color of the scale's text. Also changes the color of the markers and their labels.
   * @defaultValue '#e5e8eb' */
  textColor?: string;
  /** The text size of the scale.
   * @defaultValue 14 */
  textSize?: number;
  /** Whether a 12-hour clock should be used. False specifies a 24-hour clock.
   * @defaultValue true */
  twelveHourClock?: boolean;
  /** Controls `Scale_Wrapping,` i.e. the way time is wrapped in the scale:
   * * 'off' - No wrapping, the scale shows time in a linear way.
   * * 'day' - The scale shows the time since the start of the day.
   * * 'week' - The scale shows the time since the start of the week.
   * * 'month' - The scale shows the time since the start of the month.
   * * 'year' - The scale shows the time since the start of the year.
   * @defaultValue 'off' */
  wrapping?: ScaleWrapping;
  /** Sets a limit for how far a user can zoom out. 
      * * 'auto' - The limit is set by KronoGraph
      Use the parameters to specify the limit. Can be used for [lazy loading](https://developer.mozilla.org/en-US/docs/Web/Performance/Lazy_loading) content to improve performance and loading times for large datasets.
    * @defaultValue 'auto' */
  zoomOutLimit?: 'auto' | ZoomOutLimitOptions;
}

/** Defines options for time series charts.
 */
export interface TimeSeriesChartsOptions {
  /** Position of time series charts in relation to the timeline.
   * @defaultValue 'top' */
  position?: 'top' | 'bottom';
  /** Percentage of the view height allocated to time series charts.
   * @defaultValue 25 */
  sizePercent?: number;
}

/** Defines options for the timeline.
 */
export interface TimelineOptions {
  /** The color of the timeline background.
   * @defaultValue '#242c32' */
  backgroundColor?: string;
  /** Options relating to row controls. */
  controls?: ControlsOptions;
  /** Options relating to entities. */
  entities?: EntitiesOptions;
  /** Options relating to events. */
  events?: EventsOptions;
  /** Options relating to focus behavior. */
  focus?: FocusOptions;
  /** The name of the font family to use across the timeline.
   * @defaultValue 'sans-serif' */
  fontFamily?: string;
  /** The color to use for the background of highlighted entities, highlighted scale intervals and the marquee drag area. A translucent version of this color will be applied.
   * @defaultValue '#515f6c' */
  highlightColor?: string;
  /** The number of milliseconds delay before the hover event is triggered.
   * @defaultValue 150 */
  hover?: number;
  /** Options relating to the scale guide. */
  scaleGuide?: ScaleGuideOptions;
  /** Options relating to the timeline scales. */
  scales?: ScalesOptions;
  /** Controls whether the lens highlight is shown.
   * @defaultValue true */
  showLensHighlight?: boolean;
  /** Controls if timeline warning messages are displayed in the console.
   * @defaultValue true */
  showWarnings?: boolean;
  /** Options relating to time series charts */
  timeSeriesCharts?: TimeSeriesChartsOptions;
}

/** A range of time.
 */
export interface TimeRange {
  /** The end of the time range as a Date in local time, or a millisecond number in UTC. */
  end: Date | number;
  /** The number of nanoseconds to add to end. */
  endNanoseconds?: number;
  /** The start of the time range as a Date in local time, or a millisecond number in UTC. */
  start: Date | number;
  /** The number of nanoseconds to add to start. */
  startNanoseconds?: number;
}

/** Defines the options for returning in range items.
 */
export interface InRangeItemsOptions {
  /** If there is an entity that is focused, then this option defines whether to include just the focused entity and its neighbors. Otherwise all events and entities in the current range are included.
   * @defaultValue true */
  focus?: boolean;
}

/** An object describing the 'wheel' event.
 */
export type WheelEvent = TimelineWheelEvent;

/** Defines the handler function for 'wheel' events.
 * @param event An object with details of the wheel event.
 */
export type WheelHandler = (event: WheelEvent) => void;

/** The direction to zoom the timeline.
 */
export type ZoomDirection = 'in' | 'out';

/** Defines options to limit the maximum zoomed out size of the scale.
 */
export interface ZoomOutLimitOptions {
  /** Sets the time interval of the limit. */
  unit:
    | 'year'
    | 'month'
    | 'week'
    | 'day'
    | 'hour'
    | 'minute'
    | 'second'
    | 'millisecond'
    | 'microsecond'
    | 'nanosecond';
  /** Sets the multiple of the time interval.
   * @defaultValue 1 */
  value?: number;
}
