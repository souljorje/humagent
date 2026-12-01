import type { Json, ObjectValue } from '@/shared/json';

const FORM_LIMITS = { label: 500, labelFields: 100 };

export interface Answers {
  readonly values: ObjectValue;
  readonly partitions?: ObjectValue;
}

export type FormControl =
  HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
function hasTag<K extends keyof HTMLElementTagNameMap>(
  el: Element,
  tag: K,
): el is HTMLElementTagNameMap[K] {
  return el.tagName === tag.toUpperCase();
}
const isInput = <Type extends string>(
  el: FormControl,
  type: Type,
): el is HTMLInputElement & { type: Type } =>
  hasTag(el, 'input') && el.type === type;
const isMultiple = (
  el: FormControl,
): el is HTMLSelectElement & { multiple: true } =>
  hasTag(el, 'select') && el.multiple;

export function isAnswer(el: EventTarget | null): el is FormControl {
  return (
    el instanceof Element &&
    (hasTag(el, 'input') || hasTag(el, 'textarea') || hasTag(el, 'select')) &&
    !!el.name &&
    !el.matches(':disabled') &&
    ![
      'password',
      'file',
      'hidden',
      'submit',
      'button',
      'reset',
      'image',
    ].includes(el.type)
  );
}

function controls(form: HTMLFormElement) {
  // Named controls can shadow properties on HTMLFormElement.
  const elements = Reflect.get(
    HTMLFormElement.prototype,
    'elements',
    form,
  ) as HTMLFormControlsCollection;
  return Array.from(elements).filter(isAnswer);
}
const clip = (value: string) =>
  value.length > FORM_LIMITS.label
    ? `${value.slice(0, FORM_LIMITS.label - 1)}…`
    : value;
const text = (node: Node | null | undefined) =>
  (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
/** Visible label text, without the text of controls inside the label. */
function labelText(label: Element | null | undefined) {
  if (!label) return '';
  const copy = label.cloneNode(true) as Element;
  copy
    .querySelectorAll('input,select,textarea,button')
    .forEach((control) => control.remove());
  return text(copy);
}
function accessibleName(el: Element | null | undefined) {
  if (!el) return '';
  const ids =
    Element.prototype.getAttribute.call(el, 'aria-labelledby')?.split(/\s+/) ??
    [];
  return (
    Element.prototype.getAttribute.call(el, 'aria-label')?.trim() ||
    ids
      .map((id) => text(document.getElementById(id)))
      .join(' ')
      .trim()
  );
}
/** A radio or checkbox group is named by its fieldset. */
function groupName(el: FormControl) {
  const fieldset = el.closest('fieldset');
  return accessibleName(fieldset) || text(fieldset?.querySelector('legend'));
}
const ownLabel = (el: FormControl) =>
  accessibleName(el) || labelText(el.labels?.[0]);

function classify(group: FormControl[]) {
  if (group.every((el) => isInput(el, 'radio')))
    return { shape: 'radio' as const, group };
  if (group.every((el) => isInput(el, 'checkbox')))
    return {
      shape:
        group.length === 1 ? ('checkbox' as const) : ('checkboxes' as const),
      group,
    };
  if (group.length === 1 && !isMultiple(group[0]!))
    return { shape: 'scalar' as const, group };
  return { shape: 'values' as const, group };
}

type FieldGroup = ReturnType<typeof classify>;

/** The controls of each field name, in page order. */
function groupsOf(answers: readonly FormControl[]) {
  const groups = new Map<string, FormControl[]>();
  for (const el of answers) {
    const group = groups.get(el.name);
    if (group) group.push(el);
    else groups.set(el.name, [el]);
  }
  return Array.from(groups, ([name, group]) => ({ name, ...classify(group) }));
}

function readGroup(field: FieldGroup) {
  const { group, shape } = field;
  if (shape === 'checkbox') {
    const checked = group[0]!.checked;
    return { value: checked, shown: checked ? 'Yes' : 'No' };
  }
  if (shape === 'radio' || shape === 'checkboxes') {
    const checked = group.filter((el) => el.checked);
    return {
      value:
        shape === 'radio'
          ? (checked[0]?.value ?? null)
          : checked.map((el) => el.value),
      shown: checked.map((el) => ownLabel(el) || el.value).join(', '),
    };
  }
  return {
    value:
      shape === 'scalar'
        ? group[0]!.value
        : group.flatMap((el) =>
            isMultiple(el)
              ? Array.from(el.selectedOptions, (option) => option.value)
              : [el.value],
          ),
    shown: group
      .flatMap((el) =>
        hasTag(el, 'select')
          ? Array.from(el.selectedOptions, (option) => option.label)
          : [el.value],
      )
      .join(', '),
  };
}

function readField(field: FieldGroup & { readonly name: string }) {
  const { name, group, shape } = field;
  const first = group[0]!;
  const { value, shown } = readGroup(field);
  // A single control has its own label. A group has the label of its fieldset.
  const single = group.length === 1 && shape !== 'radio';
  const label = (single ? ownLabel(first) : groupName(first)) || name;
  const partitions =
    group.filter(isMultiple).length > 1
      ? group.map((el) => (isMultiple(el) ? el.selectedOptions.length : 1))
      : undefined;
  return {
    name,
    value,
    partitions,
    label: { label: clip(label), value: clip(shown) },
  };
}

/** Read named values for the agent and readable labels for the bar. */
export function readForm(form: HTMLFormElement, key: string) {
  const answers = controls(form);
  const fields = groupsOf(answers).map(readField);
  const partitions = fields.flatMap(({ name, partitions }) =>
    partitions ? [[name, partitions] as const] : [],
  );
  const invalid = answers.find((el) => el.willValidate && !el.validity.valid);
  return {
    values: Object.fromEntries(fields.map(({ name, value }) => [name, value])),
    partitions: partitions.length ? Object.fromEntries(partitions) : undefined,
    error:
      invalid &&
      `${ownLabel(invalid) || invalid.name}: ${invalid.validationMessage}`,
    title: clip(accessibleName(form) || key),
    items: fields.slice(0, FORM_LIMITS.labelFields).map(({ label }) => label),
  };
}

function fillCheckbox(el: HTMLInputElement, value: Json) {
  el.checked = Array.isArray(value) ? value.includes(el.value) : value === true;
}

function selectOptions(el: HTMLSelectElement, selected: Map<string, number>) {
  for (const option of el.options) {
    const count = selected.get(option.value) ?? 0;
    option.selected = count > 0;
    if (count > 0) selected.set(option.value, count - 1);
  }
}

function fillSelect(
  el: HTMLSelectElement,
  values: readonly Json[],
  index: number,
  end: number,
  later: ReadonlySet<string>,
) {
  const available = new Map<string, number>();
  for (const { value } of el.options)
    available.set(value, (available.get(value) ?? 0) + 1);

  // An entry only this select can restore anchors its part of a legacy array.
  let anchor = end - 1;
  for (; anchor > index; anchor--) {
    const value = values[anchor];
    if (typeof value === 'string' && available.has(value) && !later.has(value))
      break;
  }

  // Consume the select's entries in saved order, even if its options moved.
  const selected = new Map<string, number>();
  while (index < end) {
    const value = values[index];
    if (typeof value !== 'string') break;
    const count = selected.get(value) ?? 0;
    if (count >= (available.get(value) ?? 0)) {
      if (index >= anchor && later.has(value)) {
        // A repeat can mark the next select after an option disappeared here.
        const repeat = values.indexOf(value, index + 1);
        if (
          available.has(value) ||
          repeat < 0 ||
          repeat >= end ||
          !values
            .slice(index + 1, repeat)
            .some(
              (next) =>
                typeof next === 'string' &&
                (available.get(next) ?? 0) > (selected.get(next) ?? 0),
            )
        )
          break;
      }
      index++;
      continue;
    }
    selected.set(value, count + 1);
    index++;
  }
  selectOptions(el, selected);
  return index;
}

function fillValues(
  group: FormControl[],
  values: readonly Json[],
  partitions?: Json,
) {
  const lengths =
    Array.isArray(partitions) &&
    partitions.length === group.length &&
    partitions.every(
      (value) =>
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    ) &&
    partitions.reduce((total, value) => total + value, 0) === values.length
      ? partitions
      : undefined;
  let scalars = group.filter((el) => !isMultiple(el)).length;
  let selects = group.length - scalars;
  let index = 0;
  for (const [position, el] of group.entries()) {
    const length = lengths?.[position];
    if (isMultiple(el)) {
      // Reserve one entry for each later scalar. The last select gets the rest.
      const end =
        length === undefined ? values.length - scalars : index + length;
      if (--selects === 0 || length !== undefined) {
        const selected = new Map<string, number>();
        for (; index < end; index++) {
          const value = values[index];
          if (typeof value === 'string')
            selected.set(value, (selected.get(value) ?? 0) + 1);
        }
        selectOptions(el, selected);
      } else {
        const later = new Set(
          group
            .slice(position + 1)
            .filter(isMultiple)
            .flatMap((next) => Array.from(next.options, ({ value }) => value)),
        );
        index = fillSelect(el, values, index, end, later);
      }
    } else {
      const value = values[index++];
      scalars--;
      if (isInput(el, 'checkbox')) el.checked = values.includes(el.value);
      else if (isInput(el, 'radio')) el.checked = false;
      else el.value = String(value ?? '');
    }
  }
}

function fillGroup(field: FieldGroup, value: Json, partitions?: Json) {
  const { shape, group } = field;
  if (shape === 'radio') {
    for (const el of group) el.checked = value === el.value;
  } else if (shape === 'checkbox' || shape === 'checkboxes') {
    for (const el of group) fillCheckbox(el, value);
  } else if (Array.isArray(value)) {
    fillValues(group, value, partitions);
  } else {
    for (const el of group) {
      if (isInput(el, 'checkbox')) fillCheckbox(el, value);
      else if (isInput(el, 'radio')) el.checked = value === el.value;
      else if (isMultiple(el)) {
        for (const option of el.options) option.selected = false;
      } else el.value = String(value ?? '');
    }
  }
}

export function fill(
  form: HTMLFormElement,
  { values, partitions }: Answers,
  edited?: ReadonlySet<string>,
  names?: ReadonlySet<string>,
) {
  for (const field of groupsOf(controls(form))) {
    if (edited?.has(field.name) || (names && !names.has(field.name))) continue;
    const value = Object.hasOwn(values, field.name)
      ? values[field.name]
      : undefined;
    if (value !== undefined) fillGroup(field, value, partitions?.[field.name]);
  }
}
