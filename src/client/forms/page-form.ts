import { FORM_TOOL, type KeyedSaves, submitKeyed } from '@/client/core/keyed';
import { containsMatch, watchPage } from '@/client/page/mutations';
import type { PageRoute } from '@/client/page/route';
import type { SavedReview } from '@/session';
import type { Json, ObjectValue } from '@/shared/json';

import {
  type Answers,
  fill,
  type FormControl,
  isAnswer,
  readForm,
} from './page-controls';

const KEY = 'data-humagent-form';
const COMMENT = 'data-humagent-form-comment';
const FORM = `form[${KEY}]`;
const STATUS = '[data-humagent-form-status]';
const ANSWERS = 'input,textarea,select';
// These attributes can give a control a new name or make it an answer.
const ANSWER_ATTRIBUTES = ['name', 'multiple', 'disabled', 'form', 'type'];

/**
 * The input of one form key that the last read has not captured yet.
 * Before the first snapshot, the input stays until that snapshot is restored.
 */
interface FormRecord {
  /** The edited controls. A control that left its form no longer blocks a restore there. */
  readonly edited: Set<FormControl>;
  /** The last reset event. */
  reset?: Event;
  /** The latest form element with this key. */
  form?: HTMLFormElement;
  /** The token of the latest read. A read clears the input only if no later read started. */
  read?: object;
  /** The answers of the last read. */
  recent?: Answers;
}

interface Binding {
  readonly saves: KeyedSaves;
  readonly route: PageRoute;
  readonly records: Map<string, FormRecord>;
  page: string;
  resetting?: HTMLFormElement;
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

export function isPageFormAnswers(data: Json | undefined): data is ObjectValue {
  return (
    isObject(data) &&
    Object.values(data).every(
      (value) =>
        value === null ||
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        (Array.isArray(value) &&
          value.every((item) => typeof item === 'string')),
    )
  );
}

function readSnapshot(drafts: readonly SavedReview[], page: string) {
  const saved = new Map<string, Answers>();
  for (const { key, tool, context, data, local } of drafts) {
    if (
      key === undefined ||
      tool !== FORM_TOOL ||
      context.page !== page ||
      !isPageFormAnswers(data)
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

function isReset(record: FormRecord | undefined, form?: HTMLFormElement) {
  const reset = record?.reset;
  return !!reset && !reset.defaultPrevented && (!form || reset.target === form);
}

/** The key of a page form, its record, and its saved answers. */
function lookupForm(binding: Binding, form: HTMLFormElement) {
  const key = formKey(form)!;
  const record = binding.records.get(key);
  const saved = isReset(record) ? undefined : binding.saved?.get(key);
  return { key, record, saved };
}

function restore(
  form: HTMLFormElement,
  answers: Answers,
  record?: FormRecord,
  names?: ReadonlySet<string>,
) {
  if (isReset(record, form)) return;
  const edited = new Set<string>();
  for (const control of record?.edited ?? [])
    if (control.form === form) edited.add(control.name);
  fill(form, answers, edited, names);
}

/** Before the first snapshot, every edited name keeps its answer. */
function editedNames(record: FormRecord) {
  return new Set(Array.from(record.edited, (control) => control.name));
}

function restoreInitial(binding: Binding) {
  for (const form of forms()) {
    const { key, record, saved } = lookupForm(binding, form);
    // The last read came from another form element, so this one needs its answers.
    if (record?.recent && record.form !== form)
      restore(form, record.recent, record);
    if (saved) fill(form, saved, record && editedNames(record));
    if (record?.recent) record.recent = readForm(form, key);
  }
  for (const record of binding.records.values())
    if (!record.read) clearInput(record);
  showFailures(binding);
}

/** The page forms that the page added, or that got a new key. */
function newForms(records: readonly MutationRecord[]) {
  const created = new Set<HTMLFormElement>();
  for (const { type, target, attributeName, oldValue, addedNodes } of records) {
    if (type === 'attributes') {
      if (
        attributeName === KEY &&
        target instanceof HTMLFormElement &&
        formKey(target) !== oldValue
      )
        created.add(target);
      continue;
    }
    for (const node of addedNodes) {
      if (!(node instanceof Element)) continue;
      if (Element.prototype.matches.call(node, FORM))
        created.add(node as HTMLFormElement);
      for (const form of Element.prototype.querySelectorAll.call(node, FORM))
        created.add(form as HTMLFormElement);
    }
  }
  return created;
}

function reconcileMutations(
  binding: Binding,
  records: readonly MutationRecord[],
  added: ReadonlyMap<HTMLFormElement, ReadonlySet<string>>,
  routeChanged: boolean,
) {
  const created = newForms(records);
  for (const form of forms()) {
    const { record, saved } = lookupForm(binding, form);
    const available = record?.recent ?? saved;
    if (!available) continue;
    const reading = !!record?.read && record.form === form;
    // Refill a whole form only when it is new. Otherwise fill only the added controls.
    if (created.has(form) || (routeChanged && !reading))
      restore(form, available, record);
    else {
      const names = added.get(form);
      if (names) restore(form, available, record, names);
    }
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

function clearInput(record: FormRecord) {
  record.edited.clear();
  record.reset = undefined;
}

function endRead(binding: Binding, record: FormRecord, read: object) {
  if (record.read !== read) return;
  record.read = undefined;
  // Keep the input before the first snapshot, so that its restoration skips it.
  if (binding.saved) clearInput(record);
}

/** Carry answers from a replaced form to the latest connected form with this key. */
function restoreReplacement(
  record: FormRecord,
  form: HTMLFormElement,
  key: string,
  answers: Answers,
) {
  if (form.isConnected) return;
  const latest =
    record.form?.isConnected && formKey(record.form) === key
      ? record.form
      : [...forms()].findLast((other) => formKey(other) === key);
  if (latest) restore(latest, answers, record);
}

function onFormEvent(binding: Binding, event: Event) {
  const { target, type } = event;
  const control = isAnswer(target) ? target : undefined;
  const form =
    type === 'submit' || type === 'reset'
      ? target instanceof HTMLFormElement && target
      : control?.form;
  if (!form || (type === 'reset' && binding.resetting === form)) return;
  const key = formKey(form);
  if (key === null) return;
  if (type === 'submit') {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  const { route, saves, records } = binding;
  syncRoute(binding, saves.session.snapshot()?.session.pending);
  const context = route.context();
  const record: FormRecord = records.get(key) ?? { edited: new Set() };
  records.set(key, record);
  if (type === 'reset') record.reset = event;
  else if (control && type !== 'invalid') record.edited.add(control);
  record.form = form;
  if (event instanceof InputEvent && event.isComposing) return;
  const read = {};
  record.read = read;
  const job = submitKeyed(saves, key, async () => {
    // Wait for page handlers and the native reset action, even if a write is held.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    endRead(binding, record, read);
    if (formKey(form) !== key || (type === 'reset' && event.defaultPrevented))
      return;
    const answers = readForm(form, key);
    record.recent = answers;
    restoreReplacement(record, form, key, answers);
    const comment = Element.prototype.getAttribute.call(form, COMMENT);
    return {
      type,
      target,
      answers,
      ...(comment ? { comment } : {}),
      context,
    };
  });
  job.then(() => showFailures(binding));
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
    [...addedNodes, ...removedNodes].some((node) => containsMatch(node, FORM))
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

/** The names of the controls that the page added to page forms, or made answers. */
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

function deleteDraft(binding: Binding, id: string) {
  const { saves, route } = binding;
  const draft = saves.session
    .snapshot()
    ?.session.pending.find((draft) => draft.id === id);
  const key =
    draft?.tool === FORM_TOOL && draft.context.page === route.address()
      ? draft.key
      : undefined;
  if (!draft || key === undefined) return saves.session.removeDraft(id);
  return saves.submissions.exclusive(key, async (discard) => {
    const saved = await saves.session.removeDraft(id);
    if (!saved) return false;
    discard();
    saves.inputs.delete(key);
    binding.records.delete(key);
    if (draft.context.page !== route.address()) return true;
    const form = [...forms()].findLast(
      (candidate) => formKey(candidate) === key,
    );
    if (form) {
      binding.resetting = form;
      try {
        HTMLFormElement.prototype.reset.call(form);
      } finally {
        binding.resetting = undefined;
      }
      showStatus(form, '');
    }
    return true;
  });
}

export function bindPageForms(saves: KeyedSaves, route: PageRoute) {
  const binding: Binding = {
    saves,
    route,
    page: route.address(),
    records: new Map(),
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
      )
        showStatus(target, '');
    const added = addedFields(records);
    if (added.size || records.some(affectsForms))
      reconcileMutations(binding, records, added, false);
  });
  route.watch(() => {
    if (syncRoute(binding, saves.session.snapshot()?.session.pending))
      reconcileMutations(binding, [], new Map(), true);
  });
  return {
    accept(drafts: readonly SavedReview[]) {
      const initial = binding.saved === undefined;
      binding.saved = readSnapshot(drafts, route.address());
      if (initial) restoreInitial(binding);
    },
    deleteDraft: (id: string) => deleteDraft(binding, id),
    unfinished: () =>
      !saves.session.snapshot()?.session.ended &&
      // A refused answer counts even after its form left the page.
      (!!saves.submissions.pending() ||
        saves.submissions.failed() ||
        [...binding.records.values()].some(({ edited }) => edited.size > 0)),
    keys: () => new Set([...forms()].map((form) => formKey(form)!)),
  };
}
