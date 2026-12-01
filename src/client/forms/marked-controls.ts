import type { Json, ObjectValue } from '@/shared/json';

const FORM_LIMITS = { label: 500, labelFields: 100 };

type FormControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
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
  return { name, value, label: { label: clip(label), value: clip(shown) } };
}

/** Read named values for the agent and readable labels for the bar. */
export function readForm(form: HTMLFormElement, key: string) {
  const answers = controls(form);
  for (const el of answers)
    if (el.willValidate && !el.validity.valid)
      throw new Error(`${ownLabel(el) || el.name}: ${el.validationMessage}`);
  const fields = groupsOf(answers).map(readField);
  return {
    values: Object.fromEntries(fields.map(({ name, value }) => [name, value])),
    title: clip(accessibleName(form) || key),
    items: fields.slice(0, FORM_LIMITS.labelFields).map(({ label }) => label),
  };
}

function fillCheckbox(el: HTMLInputElement, value: Json) {
  el.checked = Array.isArray(value) ? value.includes(el.value) : value === true;
}

function fillSelect(
  el: HTMLSelectElement,
  values: readonly Json[],
  index: number,
  end: number,
) {
  const available = new Map<string, number>();
  for (const { value } of el.options)
    available.set(value, (available.get(value) ?? 0) + 1);

  // Consume the select's entries in saved order, even if its options moved.
  const selected = new Map<string, number>();
  while (index < end) {
    const value = values[index];
    if (typeof value !== 'string') break;
    const count = selected.get(value) ?? 0;
    if (count >= (available.get(value) ?? 0)) break;
    selected.set(value, count + 1);
    index++;
  }
  for (const option of el.options) {
    const count = selected.get(option.value) ?? 0;
    option.selected = count > 0;
    if (count > 0) selected.set(option.value, count - 1);
  }
  return index;
}

function fillValues(group: FormControl[], values: readonly Json[]) {
  let scalars = group.filter((el) => !isMultiple(el)).length;
  let selects = group.length - scalars;
  let index = 0;
  for (const el of group) {
    if (isMultiple(el)) {
      // Reserve one entry for each later scalar. The last select gets the rest.
      const end = values.length - scalars;
      if (--selects === 0) {
        const selected = values.slice(index, Math.max(index, end));
        for (const option of el.options)
          option.selected = selected.includes(option.value);
        index += selected.length;
      } else index = fillSelect(el, values, index, end);
    } else {
      const value = values[index++];
      scalars--;
      if (isInput(el, 'checkbox')) el.checked = values.includes(el.value);
      else if (isInput(el, 'radio')) el.checked = false;
      else el.value = String(value ?? '');
    }
  }
}

function fillGroup(field: FieldGroup, value: Json) {
  const { shape, group } = field;
  if (shape === 'radio') {
    for (const el of group) el.checked = value === el.value;
  } else if (shape === 'checkbox' || shape === 'checkboxes') {
    for (const el of group) fillCheckbox(el, value);
  } else if (Array.isArray(value)) {
    fillValues(group, value);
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
  values: ObjectValue,
  edited?: ReadonlySet<string>,
) {
  for (const field of groupsOf(controls(form))) {
    if (edited?.has(field.name)) continue;
    const value = Object.hasOwn(values, field.name)
      ? values[field.name]
      : undefined;
    if (value !== undefined) fillGroup(field, value);
  }
}
