/** Public types for plugins. Humagent supplies the runtime API in context. */
import type { ChangeInput, Json, Summary } from '@humagent/contracts/values';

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

export interface FieldContext {
  readonly label: string;
  readonly required?: boolean;
}

export interface FieldType<
  Value extends Json = Json,
  Control extends HTMLElement = HTMLElement,
> {
  /** `signal` aborts when the view of the control closes. */
  render(
    document: Document,
    value: Value | undefined,
    field: FieldContext,
    signal: AbortSignal,
  ): {
    readonly control: Control;
    /** Throw an error with a message if the control has no readable value. */
    read(): Value;
  };
  /** Return a message to refuse a value. */
  validate(value: Json, field: FieldContext): string | void;
  describe(value: Value, field: FieldContext): Json;
}

export interface FieldSpec<
  Value extends Json = Json,
  Control extends HTMLElement = HTMLElement,
> extends FieldContext {
  readonly type: FieldType<Value, Control>;
  readonly initial?: Value;
}

export type FormSpec = Readonly<Record<string, FieldSpec>>;

export interface FormContext {
  /** Return a labeled field. Repeated calls return the same node. */
  field(name: string): HTMLElement;
  /** Place the host's comment control in a custom layout. */
  comment(): HTMLElement | undefined;
}

export interface ViewContext extends ApiContext {
  /** Return the resolved elements in selection order. Return an empty list if a target is missing. */
  readonly elements: () => readonly Element[];
  readonly draft: Draft | undefined;
  readonly textNode?: Text;
  readonly form: FormContext;
  /** Aborts when the view closes for any reason. Pass it to `fetch` and `addEventListener`. */
  readonly signal: AbortSignal;
  /** Replace the selected text node with an editor until this view closes. */
  inline(editor: HTMLElement): void;
  /**
   * Set the input for the host confirmation button. Pass undefined to disable it.
   * An explicit data value replaces the values from the form.
   */
  setConfirm(input: DraftInput | undefined, label?: string): void;
  /** Show proposed changes locally. Return whether the preview could be applied. */
  preview(changes: readonly ChangeInput[]): boolean;
  /** Confirm using the preview changes by default. Explicit data replaces form values. */
  confirm(input?: DraftInput): Promise<boolean>;
  /** Restore the preceding confirmed preview. The view stays open. */
  cancel(): void;
  /** Dispose of the view and remove its temporary preview. */
  close(): void;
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
  /** Apply plugin styles to plugin-owned content. */
  styledWrapper(content: Node): HTMLElement;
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
  /**
   * Return a message to refuse a value.
   * Humagent passes the context. A ready-made change type does not need it.
   */
  validate(value: Json, context?: ApiContext): string | void;
  describe(change: ChangeValues<Value>): Summary['items'][number];
  prepare(change: ChangeContext<Value>): PreparedChange | undefined;
}

export interface Plugin {
  readonly id: string;
  readonly label: string;
  /** SVG markup supplied by the plugin for its toolbar button. */
  readonly icon?: string;
  readonly trigger?: 'dblclick';
  /**
   * What the tool works on.
   * - `element` (the default): exactly one element.
   * - `elements`: one or more elements.
   * - `text`: one text position supplied by the tool trigger.
   */
  readonly target?: 'element' | 'elements' | 'text';
  readonly guidance?: string;
  readonly styles?: string;
  fields?(context: ApiContext): FormSpec;
  readonly changes?: Readonly<Record<string, ChangeType>>;
  readonly comment?: false;
  view?(context: ViewContext): Node | readonly Node[] | void;
  /** Return a message to refuse a draft. */
  validate?(
    draft: DraftInput,
    context: ApiContext & { readonly targets: readonly Target[] },
  ): string | void;
  summary?(draft: DraftInput, summary: Summary, context: ApiContext): Summary;
}

export interface PluginApi {
  readonly fields: {
    readonly text: FieldType<string, HTMLInputElement>;
    number(options?: {
      readonly min?: number;
      readonly max?: number;
      readonly step?: number;
    }): FieldType<number | null, HTMLInputElement>;
    choice(options: {
      readonly choices: readonly {
        readonly value: string;
        readonly label: string;
      }[];
    }): FieldType<string | null, HTMLSelectElement>;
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
}
