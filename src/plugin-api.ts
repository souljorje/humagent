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

export type FieldValues = Readonly<Record<string, Json>>;

export interface FieldContext<Options extends Json = Json> {
  readonly label: string;
  readonly required?: boolean;
  readonly options?: Options;
}

export interface FieldType<
  Value extends Json = Json,
  Options extends Json = Json,
> {
  render(
    document: Document,
    value: Value | undefined,
    field: FieldContext<Options>,
  ): HTMLElement;
  read(control: HTMLElement, field: FieldContext<Options>): Json;
  /** Override the form's default check for a missing required answer. */
  isEmpty?(value: Json, field: FieldContext<Options>): boolean;
  validate(value: Json, field: FieldContext<Options>): value is Value;
  describe(value: Value, field: FieldContext<Options>): Json;
}

export interface FieldSpec<
  Options extends Json = Json,
> extends FieldContext<Options> {
  readonly type: FieldType<Json, Options>;
  readonly initial?: Json;
}

export type FormSpec = Readonly<Record<string, FieldSpec>>;

export interface FormContext {
  /** Read the current values, including defaults for unmounted fields. */
  values(): FieldValues;
  /** Return a labeled field. Repeated calls return the same node. */
  field(name: string): HTMLElement;
  /** Place the host's comment control in a custom layout. */
  comment(): HTMLTextAreaElement | undefined;
}

export interface ViewContext extends ApiContext {
  readonly elements: () => readonly Element[];
  readonly draft: Draft | undefined;
  readonly textNode?: Text;
  readonly form: FormContext;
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
  /** Wrap plugin-owned content before inserting it as a preview. */
  preview(content: Node): HTMLElement;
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
  validate(
    value: Json,
    context: ApiContext & { readonly oldValue?: Json },
  ): value is Value;
  describe(change: ChangeValues<Value>): Summary['items'][number];
  prepare(change: ChangeContext<Value>): PreparedChange | undefined;
}

export interface Submission extends DraftInput {
  readonly summary?: Omit<Summary, 'comment'>;
}

export interface MountContext extends ApiContext {
  readonly document: Document;
  /** This plugin's drafts for the current page revision at connection time. */
  readonly drafts: Promise<
    readonly {
      readonly id: string;
      readonly key?: string;
      readonly data?: Json;
    }[]
  >;
  /** Save a targetless draft. Use a stable source when the draft key can change. */
  submit(
    /** Return undefined to skip the write. */
    read: () => Submission | undefined | Promise<Submission | undefined>,
    options: { readonly key: string; readonly source?: object },
  ): Promise<void>;
}

export interface Plugin {
  readonly id: string;
  readonly label: string;
  /** SVG markup supplied by the plugin for its toolbar button. */
  readonly icon?: string;
  readonly trigger?: 'dblclick';
  readonly target?: 'element' | 'text';
  readonly guidance?: string;
  readonly toolbar?: false;
  readonly styles?: string;
  readonly fields?: FormSpec | ((context: ApiContext) => FormSpec);
  readonly changes?: Readonly<Record<string, ChangeType>>;
  readonly comment?: false;
  view?(context: ViewContext): Node | readonly Node[] | void;
  /** Return a message to refuse a draft. */
  validate?(
    draft: DraftInput,
    context: ApiContext & { readonly targets: readonly Target[] },
  ): string | undefined;
  summary?(draft: DraftInput, summary: Summary, context: ApiContext): Summary;
  onMount?(context: MountContext): void;
}

export interface PluginApi {
  readonly fields: {
    readonly text: FieldType<string>;
    readonly number: FieldType<
      number | null,
      { readonly min?: number; readonly max?: number; readonly step?: number }
    >;
    readonly choice: FieldType<
      string | null,
      {
        readonly choices: readonly {
          readonly value: string;
          readonly label: string;
        }[];
      }
    >;
  };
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
