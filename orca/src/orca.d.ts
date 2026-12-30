// The parts of Orca's two modules that the plugin uses, cut from what `orca plugin types` writes (Orca 1.4.323).
declare module 'orca/worker' {
  export type StatusBarItem = { text: string; tone: 'neutral' | 'warning'; tooltip: string };
  export type OrcaWorkerApi = {
    readonly host: { call(method: 'statusBar.update', params: { id: string } & StatusBarItem): Promise<unknown> };
    readonly settings: { get(key: string): Promise<unknown>; set(key: string, value: string): Promise<void>; onDidChange(listener: (change: { key: string }) => void): unknown };
    readonly secrets: { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void>; delete(key: string): Promise<void> };
    readonly panels: { handle(name: string, handler: (input: any) => unknown): unknown; post(event: string): void };
    log(message: string): void;
  };
}

declare module 'orca' {
  export type OrcaNode = object | string | null | OrcaNode[];
  export type Atom<T> = { readonly __orcaAtom: T };
  export function h(type: unknown, props: object | null, ...children: OrcaNode[]): object;
  export function atom<T>(initial: T): Atom<T>;
  export function read<T>(atom: Atom<T>): T;
  export function set<T>(atom: Atom<T>, value: T): void;
  export const plugin: { request(name: string, input?: object | string): Promise<any>; on(event: string, handler: () => void): { dispose(): void } };
  /** Orca refuses it outside a press on one of the panel's controls. */
  export const shell: { openExternal(url: string): Promise<{ opened: boolean; reason?: string }> };
  export const Button: unique symbol;
  export const Callout: unique symbol;
  export const Card: unique symbol;
  export const Code: unique symbol;
  export const EmptyState: unique symbol;
  export const Heading: unique symbol;
  export const Input: unique symbol;
  export const RelativeTime: unique symbol;
  export const Row: unique symbol;
  export const Separator: unique symbol;
  export const Spinner: unique symbol;
  export const Stack: unique symbol;
  export const Text: unique symbol;
}
