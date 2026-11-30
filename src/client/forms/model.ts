import type {
  FieldValues,
  FieldSpec,
  FormContext,
  FormSpec,
  Json,
  Summary,
} from '@/plugin-api';
import { isReservedJsonKey } from '@/shared/json';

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

function fieldNames(spec: FormSpec) {
  const names = Object.keys(spec);
  if (names.some((name) => !name || isReservedJsonKey(name)))
    throw new Error('Invalid field name.');
  return names;
}

export function validateFields(spec: FormSpec, data: Json | undefined) {
  const values = fieldValues(data);
  const names = fieldNames(spec);
  if (!values || Object.keys(values).length !== names.length)
    throw new Error('Invalid form values.');
  return names.map((name) => {
    const field = spec[name]!;
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (
      value === undefined ||
      (field.required && (field.type.isEmpty?.(value, field) ?? empty(value)))
    )
      throw new Error(`${field.label} is required.`);
    if (!field.type.validate(value, field))
      throw new Error(`Enter a valid value for ${field.label}.`);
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
  readonly control: HTMLElement;
}

interface FormState {
  readonly document: Document;
  readonly spec: FormSpec;
  readonly saved: FieldValues | undefined;
  readonly rendered: Map<string, RenderedField>;
}

function renderField(
  document: Document,
  field: FieldSpec,
  value: Json | undefined,
) {
  const control = field.type.render(document, value, field);
  const label = document.createElement('label');
  label.className = 'form-field';
  const title = document.createElement('span');
  title.textContent = field.label;
  label.append(title, control);
  return { label, control };
}

function readField(field: FieldSpec, control: HTMLElement) {
  try {
    return field.type.read(control, field);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`${field.label}: ${message}`);
  }
}

function getField(
  { document, spec, saved, rendered }: FormState,
  name: string,
) {
  if (!Object.hasOwn(spec, name)) throw new Error(`Unknown field: ${name}`);
  const field = spec[name]!;
  const initial =
    saved && Object.hasOwn(saved, name) ? saved[name] : field.initial;
  const node = rendered.get(name) ?? renderField(document, field, initial);
  rendered.set(name, node);
  return node;
}

export function formModel(
  document: Document,
  spec: FormSpec,
  data: Json | undefined,
  comment: FormContext['comment'],
): FormContext {
  const names = fieldNames(spec);
  const state = {
    document,
    spec,
    saved: fieldValues(data),
    rendered: new Map(),
  };
  return {
    values: () =>
      Object.fromEntries(
        names.map((name) => [
          name,
          readField(spec[name]!, getField(state, name).control),
        ]),
      ),
    field: (name) => getField(state, name).label,
    comment,
  };
}
