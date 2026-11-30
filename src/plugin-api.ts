/** Public types for plugins. Humagent supplies the runtime API in context. */
import type { ChangeInput, Summary } from '@/session';
import type { Json } from '@/shared/json';

export type { ChangeInput, Json, Summary };

export interface Target {
  readonly id?: string;
  readonly selector?: string;
  readonly text?: string;
  readonly anchor?: {
    readonly start?: number;
    readonly end?: number;
    readonly quote?: string;
    readonly prefix?: string;
    readonly suffix?: string;
  };
  readonly point?: { readonly x: number; readonly y: number };
  readonly found?: false;
}

export interface DraftInput {
  readonly changes?: readonly ChangeInput[];
  readonly data?: Json;
  readonly comment?: string;
}

export interface Draft extends DraftInput {
  readonly id: string;
  readonly changes: readonly ChangeInput[];
}

interface ApiContext {
  readonly api: PluginApi;
}

export interface ViewContext extends ApiContext {
  readonly elements: () => readonly Element[];
  readonly draft: Draft | undefined;
  readonly textNode?: Text;
  /** Replace the selected text node with an editor until this view closes. */
  inline(editor: HTMLElement): void;
  /** Show the host Save button. It is enabled when an input is ready to save. */
  setSave(input: DraftInput | undefined, label?: string): void;
  submit(input?: DraftInput): Promise<boolean>;
  cancel(): void;
}

export interface ChangeValues<Value extends Json = Json> extends ApiContext {
  readonly value: Value;
  readonly oldValue?: Json;
}

export interface ChangeContext<
  Value extends Json = Json,
> extends ChangeValues<Value> {
  readonly element: Element;
  readonly textNode?: Text;
  readonly textNodeIndex?: number;
}

export type TextKey = `text:${number}`;
export type StyleKey = `style:${string}`;
export type AttributeKey = `attribute:${string}`;
export type PropertyKey = TextKey | StyleKey | AttributeKey | 'children';

export interface PreparedChange {
  readonly keys: readonly PropertyKey[];
  /** Apply only the winning keys and return an undo for those writes. */
  apply(keys: ReadonlySet<PropertyKey>): () => void;
}

export interface ChangeType<Value extends Json = Json> {
  validate(value: Json, context: ApiContext): value is Value;
  describe(change: ChangeValues<Value>): Summary['items'][number];
  prepare(change: ChangeContext<Value>): PreparedChange | undefined;
}

export interface Plugin {
  readonly id: string;
  readonly label: string;
  /** SVG markup supplied by the plugin for its toolbar button. */
  readonly icon?: string;
  readonly trigger?: 'dblclick';
  readonly target?: 'element' | 'text';
  readonly guidance?: string;
  readonly changes?: Readonly<Record<string, ChangeType>>;
  readonly comment?: false;
  view?(context: ViewContext): Node | readonly Node[] | void;
  summary?(draft: DraftInput, summary: Summary, context: ApiContext): Summary;
  onMount?(context: ApiContext & { readonly document: Document }): void;
}

export interface PluginApi {
  readonly changes: {
    readonly text: ChangeType<string>;
    readonly style: ChangeType<{ readonly [property: string]: string }>;
    readonly attribute: ChangeType<{
      readonly name: string;
      readonly value: string | null;
    }>;
    readonly html: ChangeType<string>;
    readonly remove: ChangeType<boolean>;
  };
  readonly keys: {
    readonly children: 'children';
    text(index: number): TextKey;
    style(name: string): StyleKey;
    attribute(name: string): AttributeKey;
  };
  validateText(value: unknown): value is string;
}
