import { type KeyedSaves, submitKeyed } from '@/client/core/keyed';
import { FORM_TOOL, isMarkedFormAnswers } from '@/client/forms/answers';
import type { SavedReview } from '@/session';
import type { Json, ObjectValue } from '@/shared/json';

import {
  type Answers,
  fill,
  type FormControl,
  isAnswer,
  readForm,
} from './marked-controls';
import { watchPage } from './mutations';
import type { PageRoute } from './route';

const KEY = 'data-humagent-form';
const COMMENT = 'data-humagent-form-comment';
const FORM = `form[${KEY}]`;
const STATUS = '[data-humagent-form-status]';
const ANSWERS = 'input,textarea,select';
// These attributes can give a control a new name or make it an answer.
const ANSWER_ATTRIBUTES = ['name', 'multiple', 'disabled', 'form', 'type'];

interface FormRead {
  readonly form: HTMLFormElement;
  readonly edited: Set<FormControl>;
  pending: number;
  reset?: Event;
  next?: FormRead;
}

interface FormState {
  readonly edited: Set<string>;
  reset?: Event;
  reading?: FormRead;
  recent?: Answers;
}

interface Binding {
  readonly saves: KeyedSaves;
  readonly route: PageRoute;
  readonly states: Map<string, FormState>;
  readonly mounted: WeakMap<HTMLFormElement, string>;
  page: string;
  saved?: ReadonlyMap<string, Answers>;
}

function forms() {
  return document.querySelectorAll<HTMLFormElement>(FORM);
}

function formKey(form: HTMLFormElement) {
  return Element.prototype.getAttribute.call(form, KEY);
}

function showStatus(form: HTMLFormElement, message: string) {
  let output = Element.prototype.querySelector.call(
    form,
    STATUS,
  ) as HTMLOutputElement | null;
  if (!output && !message) return;
  if (!output) {
    output = document.createElement('output');
    output.setAttribute('role', 'status');
    output.dataset.humagentFormStatus = '';
    output.dataset.humagentUi = '';
    Node.prototype.appendChild.call(form, output);
  }
  if (output.value !== message) output.value = message;
  output.hidden = !message;
}

function showFailures(binding: Binding) {
  const shown = new Set<string>();
  for (const form of forms()) {
    const key = formKey(form)!;
    showStatus(
      form,
      shown.has(key) ? '' : binding.saves.submissions.failure(key),
    );
    shown.add(key);
  }
}

function isObject(value: Json | undefined): value is ObjectValue {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readSnapshot(drafts: readonly SavedReview[], page: string) {
  const saved = new Map<string, Answers>();
  for (const { key, tool, context, data, local } of drafts) {
    if (
      key === undefined ||
      tool !== FORM_TOOL ||
      context.page !== page ||
      !isMarkedFormAnswers(data)
    )
      continue;
    const metadata = isObject(local) ? local.formPartitions : undefined;
    saved.set(key, {
      values: data,
      partitions: isObject(metadata) ? metadata : undefined,
    });
  }
  return saved;
}

function restore(
  form: HTMLFormElement,
  answers: Answers,
  reading?: FormRead,
  names?: ReadonlySet<string>,
) {
  if (reading?.reset && !reading.reset.defaultPrevented) return;
  const edited = new Set<string>();
  for (const control of reading?.edited ?? [])
    if (control.form === form) edited.add(control.name);
  fill(form, answers, edited, names);
}

function reconcile(
  binding: Binding,
  {
    initial = false,
    routeChanged = false,
    added,
  }: {
    initial?: boolean;
    routeChanged?: boolean;
    added?: ReadonlyMap<HTMLFormElement, ReadonlySet<string>>;
  } = {},
) {
  const { mounted, saved, states } = binding;
  for (const form of forms()) {
    const key = formKey(form)!;
    const changed = mounted.get(form) !== key;
    mounted.set(form, key);
    const state = states.get(key);
    const recent = state?.recent;
    const answers =
      !state?.reset || state.reset.defaultPrevented
        ? saved?.get(key)
        : undefined;
    const reading = state?.reading?.form === form ? state.reading : undefined;
    if (!initial) {
      const available = recent ?? answers;
      if (!available) continue;
      // Refill a whole form only when it is new. Otherwise fill only the added controls.
      if (changed || (!reading && routeChanged))
        restore(form, available, reading);
      else {
        const names = added?.get(form);
        if (names) restore(form, available, reading, names);
      }
      continue;
    }
    if (changed && recent) restore(form, recent, reading);
    if (answers) fill(form, answers, state?.edited);
    if (recent) state.recent = readForm(form, key);
  }
  showFailures(binding);
}

function syncRoute(
  binding: Binding,
  drafts: readonly SavedReview[] | undefined,
) {
  const page = binding.route.address();
  if (binding.page === page) return false;
  binding.page = page;
  binding.saved = drafts && readSnapshot(drafts, page);
  return true;
}

function startRead(state: FormState, form: HTMLFormElement) {
  const previous = state.reading;
  if (previous?.form === form) return previous;
  const reading: FormRead = { form, edited: new Set(), pending: 0 };
  if (previous) previous.next = reading;
  state.reading = reading;
  return reading;
}

function restoreReplacement(reading: FormRead, key: string, answers: Answers) {
  if (reading.form.isConnected) return;
  // Carry answers through replacements in event order, even if they are already detached.
  for (let next = reading.next; next; next = next.next) {
    if (formKey(next.form) !== key) continue;
    restore(next.form, answers, next);
    return;
  }
  for (const form of forms()) if (formKey(form) === key) fill(form, answers);
}

function onFormEvent(binding: Binding, event: Event) {
  const { target, type } = event;
  const control = isAnswer(target) ? target : undefined;
  const form =
    type === 'submit' || type === 'reset'
      ? target instanceof HTMLFormElement && target
      : control?.form;
  if (!form) return;
  const key = formKey(form);
  if (key === null) return;
  if (type === 'submit') {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  const { route, saves } = binding;
  syncRoute(binding, saves.session.snapshot()?.session.pending);
  const context = route.context();
  const state: FormState = binding.states.get(key) ?? { edited: new Set() };
  binding.states.set(key, state);
  const edited = type !== 'invalid' ? control : undefined;
  if (!binding.saved) {
    if (type === 'reset') state.reset = event;
    else if (edited) state.edited.add(edited.name);
  }
  if (event instanceof InputEvent && event.isComposing) return;
  if (binding.mounted.has(form)) binding.mounted.set(form, key);
  const reading = startRead(state, form);
  if (type === 'reset') reading.reset = event;
  else if (edited) reading.edited.add(edited);
  reading.pending++;
  const job = submitKeyed(saves, key, async () => {
    // Wait for page handlers and the native reset action, even if a write is held.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (--reading.pending === 0 && state.reading === reading)
      state.reading = undefined;
    if (formKey(form) !== key || (type === 'reset' && event.defaultPrevented))
      return;
    const answers = readForm(form, key);
    state.recent = answers;
    restoreReplacement(reading, key, answers);
    const comment = Element.prototype.getAttribute.call(form, COMMENT);
    return {
      type,
      target,
      answers,
      ...(comment ? { comment } : {}),
      context,
    };
  });
  void job.then(() => showFailures(binding));
}

function containsElement(node: Node, selector: string) {
  return (
    node instanceof Element &&
    (Element.prototype.matches.call(node, selector) ||
      !!Element.prototype.querySelector.call(node, selector))
  );
}

function affectsForms({
  type,
  target,
  attributeName,
  addedNodes,
  removedNodes,
}: MutationRecord) {
  if (type === 'attributes')
    return attributeName === KEY && target instanceof HTMLFormElement;
  return (
    type === 'childList' &&
    [...addedNodes, ...removedNodes].some((node) => containsElement(node, FORM))
  );
}

function addAnswers(fields: Map<HTMLFormElement, Set<string>>, node: Node) {
  if (!(node instanceof Element)) return;
  const nodes = [
    ...(Element.prototype.matches.call(node, ANSWERS) ? [node] : []),
    ...Element.prototype.querySelectorAll.call(node, ANSWERS),
  ];
  for (const control of nodes) {
    if (!isAnswer(control) || !control.form || formKey(control.form) === null)
      continue;
    const names = fields.get(control.form) ?? new Set<string>();
    names.add(control.name);
    fields.set(control.form, names);
  }
}

/** The names of the controls that the page added to marked forms, or made answers. */
function addedFields(records: readonly MutationRecord[]) {
  const fields = new Map<HTMLFormElement, Set<string>>();
  for (const { type, target, addedNodes, attributeName } of records) {
    if (type === 'childList')
      for (const node of addedNodes) addAnswers(fields, node);
    else if (ANSWER_ATTRIBUTES.includes(attributeName ?? ''))
      addAnswers(fields, target);
  }
  return fields;
}

export function bindMarkedForms(saves: KeyedSaves, route: PageRoute) {
  const binding: Binding = {
    saves,
    route,
    page: route.address(),
    states: new Map(),
    mounted: new WeakMap(),
  };
  for (const type of [
    'input',
    'change',
    'compositionend',
    'invalid',
    'reset',
    'submit',
  ])
    document.addEventListener(
      type,
      (event) => onFormEvent(binding, event),
      true,
    );
  watchPage((records) => {
    for (const { target, attributeName } of records)
      if (
        attributeName === KEY &&
        target instanceof HTMLFormElement &&
        formKey(target) === null
      ) {
        binding.mounted.delete(target);
        showStatus(target, '');
      }
    const added = addedFields(records);
    if (added.size || records.some(affectsForms)) reconcile(binding, { added });
  });
  route.watch(() => {
    if (syncRoute(binding, saves.session.snapshot()?.session.pending))
      reconcile(binding, { routeChanged: true });
  });
  return {
    accept(drafts: readonly SavedReview[]) {
      const initial = binding.saved === undefined;
      binding.saved = readSnapshot(drafts, route.address());
      if (initial) reconcile(binding, { initial });
    },
    keys: () => new Set([...forms()].map((form) => formKey(form)!)),
  };
}
