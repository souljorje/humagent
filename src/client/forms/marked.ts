import type { OwnerSession } from '@/client/core/session';
import type { Submissions } from '@/client/core/submissions';
import type { Context, SavedReview } from '@/session';
import { errorMessage } from '@/shared/errors';
import { cloneJson, type Json, type ObjectValue } from '@/shared/json';

import { fill, isAnswer, readForm } from './marked-controls';

export const FORM_TOOL = 'form';

const KEY = 'data-humagent-form';
const COMMENT = 'data-humagent-form-comment';
const FORM = `form[${KEY}]`;
const STATUS = '[data-humagent-form-status]';

interface FormState {
  readonly failures: Map<string, number>;
  readonly edited: Set<string>;
  latest?: Promise<void>;
  input?: {
    readonly target: EventTarget | null;
    readonly fingerprint: string;
    readonly result: Promise<void>;
  };
}

interface Binding {
  readonly session: OwnerSession;
  readonly submissions: Submissions;
  readonly context: () => Context;
  readonly states: WeakMap<HTMLFormElement, FormState>;
  restored: boolean;
}

export function isMarkedFormAnswers(
  data: Json | undefined,
): data is ObjectValue {
  return (
    !!data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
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
  output.value = message;
  output.hidden = !message;
}

function submitForm(
  { session, submissions, context }: Binding,
  form: HTMLFormElement,
  key: string,
  state: FormState,
  { target, type }: Event,
) {
  const result: Promise<void> = submissions.submit(
    key,
    state.failures,
    async () => {
      // Queue now for Send. Read after page handlers and the native reset action.
      if (state.latest !== result) return false;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (state.latest !== result) return false;

      const previous = state.input;
      state.input = undefined;
      if (!key.trim()) throw new Error('The form needs a key.');
      const { values, title, items } = readForm(form, key);
      const comment = Element.prototype.getAttribute.call(form, COMMENT);
      const summary = { title, items, ...(comment ? { comment } : {}) };
      const fingerprint = JSON.stringify([key, values, summary]);
      // Blurring an unchanged field must keep the result of its input save.
      if (
        type === 'change' &&
        previous?.target === target &&
        previous.fingerprint === fingerprint
      ) {
        await previous.result;
        return false;
      }
      if (type === 'input' || type === 'compositionend')
        state.input = { target, fingerprint, result };

      for (let active = session.writing(); active; active = session.writing())
        await active;
      const saved = await session.saveDraft({
        key,
        review: {
          data: cloneJson(values),
          summary,
          changes: [],
          targets: [],
          tool: FORM_TOOL,
          context: context(),
        },
      });
      if (!saved)
        throw new Error(session.error() || 'The draft could not be saved.');
      return true;
    },
  );
  state.latest = result;
  void result.then(
    () => {
      if (state.latest === result) showStatus(form, '');
    },
    (error: unknown) => {
      if (state.latest === result) showStatus(form, errorMessage(error));
    },
  );
}

function onFormEvent(binding: Binding, event: Event) {
  const { target, type } = event;
  const control = isAnswer(target) ? target : undefined;
  const form =
    type === 'submit' || type === 'reset'
      ? target instanceof HTMLFormElement && target
      : control?.form;
  if (!form) return;
  const key = Element.prototype.getAttribute.call(form, KEY);
  if (key === null) return;
  if (type === 'submit') {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  const state: FormState = binding.states.get(form) ?? {
    failures: new Map(),
    edited: new Set(),
  };
  binding.states.set(form, state);
  if (!binding.restored && control && type !== 'invalid')
    state.edited.add(control.name);
  if (event instanceof InputEvent && event.isComposing) return;
  submitForm(binding, form, key, state, event);
}

function restore(binding: Binding, drafts: readonly SavedReview[]) {
  binding.restored = true;
  const pending = new Map(drafts.map((draft) => [draft.key, draft.data]));
  for (const form of document.querySelectorAll<HTMLFormElement>(FORM)) {
    const key = Element.prototype.getAttribute.call(form, KEY);
    if (key === null) continue;
    const data = pending.get(key);
    const edited = binding.states.get(form)?.edited;
    if (isMarkedFormAnswers(data)) fill(form, data, edited);
    edited?.clear();
  }
}

export function bindMarkedForms(
  session: OwnerSession,
  submissions: Submissions,
  context: () => Context,
) {
  const binding: Binding = {
    session,
    submissions,
    context,
    states: new WeakMap(),
    restored: false,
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
  return (drafts: readonly SavedReview[]) => restore(binding, drafts);
}
