/** Public types for plugins. Factories receive their runtime API from Humagent. */
import type { ChangeInput, SavedReview, Summary, Target } from '@/session';
import type { Json } from '@/shared/json';

export type { ChangeInput, Json, SavedReview, Summary, Target };

export interface FieldType<Value extends Json = Json> {
  validate(value: Json): value is Value;
}

export interface Field<Value extends Json = Json> {
  readonly label: string;
  readonly type: FieldType<Value>;
  readonly initial?: Value;
  readonly required?: boolean;
}

export interface DraftInput {
  readonly changes?: readonly ChangeInput[];
  readonly data?: Json;
  readonly comment?: string;
}

export interface FormContext {
  readonly comment: () => string;
}

export interface ViewContext {
  readonly elements: () => readonly Element[];
  readonly draft: SavedReview | undefined;
  readonly form: FormContext;
  readonly textNode?: Text;
  /** Receive write availability while this view is open. */
  onWriteAvailability(update: (writable: boolean) => void): void;
  /** Replace the selected text node with an editor until this view closes. */
  inline(editor: HTMLElement): void;
  /** Register a shadow control before source-page event handlers can intercept it. */
  on(
    type: 'click' | 'input' | 'keydown',
    target: EventTarget,
    handler: (event: Event) => void,
  ): void;
  submit(input?: DraftInput): Promise<boolean>;
  cancel(): void;
}

export interface ChangeContext<Value extends Json = Json> {
  readonly element: Element;
  readonly target: Target;
  readonly textNode?: Text;
  readonly textNodeIndex?: number;
  readonly value: Value;
  readonly oldValue?: Json;
}

export interface ChangeType<Value extends Json = Json> {
  validate(value: Json): value is Value;
  describe(change: ChangeContext<Value>): Summary['items'][number];
  properties(change: ChangeContext<Value>): readonly string[];
  /** Apply only the properties that still win. Return an undo for those writes. */
  apply(
    change: ChangeContext<Value>,
    properties: ReadonlySet<string>,
  ): () => void;
}

interface PluginOptions {
  readonly id: string;
  readonly label: string;
  /** SVG markup supplied by the plugin for its toolbar button. */
  readonly icon?: string;
  readonly trigger?: 'dblclick';
  readonly guidance?: string;
  readonly changes?: Readonly<Record<string, ChangeType>>;
  readonly comment?: false;
  summary?(draft: DraftInput, summary: Summary): Summary;
  onPick?(context: {
    readonly element: Element;
    readonly textNode?: Text;
  }): boolean;
  onMount?(context: { readonly document: Document }): void;
}

export type Plugin = PluginOptions &
  (
    | {
        readonly fields: Readonly<Record<string, Field>>;
        readonly view?: never;
      }
    | {
        view(context: ViewContext): Node | readonly Node[] | void;
        readonly fields?: never;
      }
  );

export interface PluginApi {
  readonly textChange: ChangeType<string>;
  readonly styleChange: ChangeType<{ readonly [property: string]: string }>;
  readonly attributeChange: ChangeType<{
    readonly name: string;
    readonly value: string | null;
  }>;
  readonly htmlChange: ChangeType<string>;
  readonly removeChange: ChangeType<boolean>;
  readonly textLimit: number;
}

export type PluginFactory = (api: PluginApi) => Plugin;
export type PluginModule = Plugin | PluginFactory;
