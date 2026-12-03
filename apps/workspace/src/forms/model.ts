import { isReservedJsonKey } from '@humagent/contracts/values';

import type {
  FieldSpec,
  FieldValues,
  FormContext,
  FormSpec,
  Json,
  Summary,
} from '#workspace/plugin-api';

function empty(value: Json) {
  return (
    value === null ||
    (typeof value === 'string' && !value.trim()) ||
    (Array.isArray(value) && !value.length)
  );
}

function fieldValues(value: Json | undefined): FieldValues | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as FieldValues;
}

export function resolveFields(spec: FormSpec) {
  const entries = new Map<string, FieldSpec>();
  for (const [name, field] of Object.entries(spec)) {
    if (!name || isReservedJsonKey(name))
      throw new Error('Invalid field name.');
    entries.set(name, field);
  }
  return entries;
}

export type FieldEntries = ReadonlyMap<string, FieldSpec>;

export function validateFields(fields: FieldEntries, data: Json | undefined) {
  const values = fieldValues(data);
  if (!values || Object.keys(values).length !== fields.size)
    throw new Error('Invalid form values.');
  return Array.from(fields, ([name, field]) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined || (field.required && empty(value)))
      throw new Error(`${field.label} is required.`);
    const message = field.type.validate(value, field);
    if (message !== undefined) throw new Error(message);
    return { field, value };
  });
}

export function describeFields(
  values: ReturnType<typeof validateFields>,
): Summary['items'][number][] {
  return values.map(({ field, value }) => ({
    label: field.label,
    value: field.type.describe(value, field),
  }));
}

interface RenderedField {
  readonly label: HTMLLabelElement;
  readonly rendered: ReturnType<FieldSpec['type']['render']>;
}

interface FormState {
  readonly document: Document;
  readonly signal: AbortSignal;
  readonly saved: FieldValues | undefined;
  readonly rendered: Map<string, RenderedField>;
}

function renderField(
  document: Document,
  field: FieldSpec,
  value: Json | undefined,
  signal: AbortSignal,
) {
  const rendered = field.type.render(document, value, field, signal);
  const label = document.createElement('label');
  label.className = 'form-field';
  const title = document.createElement('span');
  title.textContent = field.label;
  label.append(title, rendered.control);
  return { label, rendered };
}

function readField(field: FieldSpec, { rendered }: RenderedField) {
  try {
    return rendered.read();
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`${field.label}: ${message}`);
  }
}

function getField(
  { document, saved, rendered, signal }: FormState,
  name: string,
  field: FieldSpec,
) {
  const existing = rendered.get(name);
  if (existing) return existing;
  const initial =
    saved && Object.hasOwn(saved, name) ? saved[name] : field.initial;
  const node = renderField(document, field, initial, signal);
  rendered.set(name, node);
  return node;
}

export function formModel(
  document: Document,
  fields: FieldEntries,
  data: Json | undefined,
  comment: FormContext['comment'],
  signal: AbortSignal,
) {
  const state: FormState = {
    document,
    signal,
    saved: fieldValues(data),
    rendered: new Map(),
  };
  return {
    values: () =>
      Object.fromEntries(
        Array.from(fields, ([name, field]) => [
          name,
          readField(field, getField(state, name, field)),
        ]),
      ),
    view: {
      field(name) {
        const field = fields.get(name);
        if (!field) throw new Error(`Unknown field: ${name}`);
        return getField(state, name, field).label;
      },
      comment,
    } satisfies FormContext,
  };
}

export type FormModel = ReturnType<typeof formModel>;
