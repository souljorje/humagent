import type { OwnerSession } from '@/client/core/session';
import type { Submissions } from '@/client/core/submissions';
import { FORM_TOOL, isMarkedFormAnswers } from '@/client/forms/answers';
import type { SavedReview } from '@/session';
import { cloneJson, type Json, type ObjectValue } from '@/shared/json';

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
const CONTROLS = 'fieldset,input,textarea,select,optgroup,option';
const ASSOCIATED = 'input[form],textarea[form],select[form]';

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
  input?: { readonly target: EventTarget | null; readonly fingerprint: string };
}

interface Binding {
  readonly session: OwnerSession;
  readonly submissions: Submissions;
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
    showStatus(form, shown.has(key) ? '' : binding.submissions.failure(key));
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
    records = [],
    associated,
  }: {
    initial?: boolean;
    routeChanged?: boolean;
    records?: readonly MutationRecord[];
    associated?: ReadonlyMap<HTMLFormElement, ReadonlySet<string>>;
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
      const controlsChanged = records.some((record) =>
        Node.prototype.contains.call(form, record.target),
      );
      if (changed || (!reading && (routeChanged || controlsChanged)))
        restore(form, available, reading);
      else {
        const names = associated?.get(form);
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
  const { route, submissions, session } = binding;
  syncRoute(binding, session.snapshot()?.session.pending);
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
  const job = submissions.submit(key, async () => {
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
    const summary = {
      title: answers.title,
      items: answers.items,
      ...(comment ? { comment } : {}),
    };
    const fingerprint = JSON.stringify([
      answers.values,
      answers.partitions,
      summary,
    ]);
    const previous = state.input;
    state.input = undefined;
    // An unchanged blur keeps the result of its input, including a refusal.
    if (
      type === 'change' &&
      previous?.target === target &&
      previous.fingerprint === fingerprint
    )
      return;
    if (type === 'input' || type === 'compositionend')
      state.input = { target, fingerprint };

    return async (current) => {
      if (!key.trim()) throw new Error('The form needs a key.');
      if (answers.error) throw new Error(answers.error);
      for (let active = session.writing(); active; active = session.writing())
        await active;
      if (!current()) return false;
      let error = '';
      const saved = await session.saveDraft(
        {
          key,
          ...(answers.partitions
            ? { local: cloneJson({ formPartitions: answers.partitions }) }
            : {}),
          review: {
            data: cloneJson(answers.values),
            summary,
            changes: [],
            targets: [],
            tool: FORM_TOOL,
            context,
          },
        },
        (message) => {
          error = message;
        },
      );
      if (!saved)
        throw new Error(
          error || session.error() || 'The draft could not be saved.',
        );
      return true;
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
  const inForm =
    target instanceof Element && !!Element.prototype.closest.call(target, FORM);
  if (type === 'attributes')
    return (
      attributeName === KEY ||
      (inForm &&
        Element.prototype.matches.call(target, CONTROLS) &&
        ['name', 'multiple', 'disabled'].includes(attributeName ?? '')) ||
      (inForm &&
        attributeName === 'value' &&
        Element.prototype.matches.call(target, 'option'))
    );
  if (type !== 'childList') return false;
  const changed = [...addedNodes, ...removedNodes];
  return (
    changed.some((node) => containsElement(node, FORM)) ||
    (inForm && changed.some((node) => containsElement(node, CONTROLS)))
  );
}

function addAssociatedField(
  fields: Map<HTMLFormElement, Set<string>>,
  node: Node,
) {
  if (!isAnswer(node) || !node.form || formKey(node.form) === null) return;
  const names = fields.get(node.form) ?? new Set<string>();
  names.add(node.name);
  fields.set(node.form, names);
}

function associatedFields(records: readonly MutationRecord[]) {
  const fields = new Map<HTMLFormElement, Set<string>>();
  for (const { type, target, addedNodes, attributeName } of records) {
    if (attributeName === 'form') addAssociatedField(fields, target);
    if (type !== 'childList') continue;
    for (const node of addedNodes) {
      if (!(node instanceof Element)) continue;
      if (Element.prototype.matches.call(node, ASSOCIATED))
        addAssociatedField(fields, node);
      const controls = Element.prototype.querySelectorAll.call(
        node,
        ASSOCIATED,
      );
      for (const control of controls) addAssociatedField(fields, control);
    }
  }
  return fields;
}

export function bindMarkedForms(
  session: OwnerSession,
  submissions: Submissions,
  route: PageRoute,
) {
  const binding: Binding = {
    session,
    submissions,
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
    const relevant = records.filter(affectsForms);
    const associated = associatedFields(records);
    if (relevant.length || associated.size)
      reconcile(binding, { records: relevant, associated });
  });
  route.watch(() => {
    if (syncRoute(binding, session.snapshot()?.session.pending))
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
