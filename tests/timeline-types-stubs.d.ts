declare module 'react' {
  export interface CSSProperties { [property: string]: string | number | undefined }
  export interface ReactElement { readonly type: unknown; readonly props: unknown; readonly key: string | null }
}

declare module 'react/jsx-runtime' {
  export function jsx(type: unknown, props: unknown, key?: string): JSX.Element;
  export function jsxs(type: unknown, props: unknown, key?: string): JSX.Element;
  export const Fragment: unknown;
}

declare namespace JSX {
  interface Element { readonly type: unknown; readonly props: unknown; readonly key: string | null }
  interface IntrinsicElements { [element: string]: Record<string, unknown> }
}

declare module 'vue' {
  export interface DefineComponent<Props = Record<string, unknown>> { readonly __props?: Props }
}

declare module '@angular/core' {
  export interface AfterViewInit { ngAfterViewInit(): void }
  export interface OnChanges { ngOnChanges(changes: SimpleChanges): void }
  export interface OnDestroy { ngOnDestroy(): void }
  export class ElementRef<T> { nativeElement: T }
  export class EventEmitter<T> { emit(value: T): void }
  export interface SimpleChanges { [property: string]: unknown }
  export function Component(metadata: unknown): ClassDecorator;
  export function Directive(metadata?: unknown): ClassDecorator;
  export function Input(): PropertyDecorator;
  export function Output(): PropertyDecorator;
  export function ViewChild(selector: string, options?: unknown): PropertyDecorator;
}
