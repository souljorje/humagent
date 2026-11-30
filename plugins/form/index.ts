import type { FieldValues, Json, MountContext, Plugin } from 'humagent/plugin';
import { fill, isAnswer, readForm } from './controls';

const KEY = 'data-humagent-form';
const COMMENT = 'data-humagent-form-comment';
const FORM = `form[${KEY}]`;
const STATUS = '[data-humagent-form-status]';

interface FormState {
  latest?: Promise<void>;
  input?: {
    readonly target: EventTarget | null;
    readonly fingerprint: string;
    readonly result: Promise<void>;
  };
}

function isValues(data: Json | undefined): data is FieldValues {
  return !!data && typeof data === 'object' && !Array.isArray(data) &&
    Object.values(data).every((value) =>
      value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (Array.isArray(value) && value.every((item) => typeof item === 'string')));
}

function showStatus(
  document: Document,
  form: HTMLFormElement,
  message: string,
) {
  let output = Element.prototype.querySelector.call(form, STATUS) as
    | HTMLOutputElement
    | null;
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
  context: MountContext,
  form: HTMLFormElement,
  key: string,
  state: FormState,
  { target, type }: Event,
) {
  const result: Promise<void> = context.submit(
    async () => {
      // Queue now for Send. Read after page handlers and the native reset action.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const previous = state.input;
      state.input = undefined;
      if (!key.trim()) throw new Error('The form needs a key.');
      const { values, title, items } = readForm(form, key);
      const comment = Element.prototype.getAttribute.call(form, COMMENT);
      const input = {
        data: values,
        summary: { title, items },
        ...(comment ? { comment } : {}),
      };
      const fingerprint = JSON.stringify([key, input]);
      // Blurring an unchanged field must keep the result of its input save.
      if (
        type === 'change' &&
        previous?.target === target &&
        previous.fingerprint === fingerprint
      ) {
        await previous.result;
        return;
      }
      if (type === 'input' || type === 'compositionend')
        state.input = { target, fingerprint, result };
      return input;
    },
    { key, source: form },
  );
  state.latest = result;
  void result.then(
    () => {
      if (state.latest === result) showStatus(context.document, form, '');
    },
    (error: unknown) => {
      if (state.latest === result)
        showStatus(
          context.document,
          form,
          error instanceof Error ? error.message : String(error),
        );
    },
  );
}

function onFormEvent(
  context: MountContext,
  states: WeakMap<HTMLFormElement, FormState>,
  event: Event,
) {
  const { target, type } = event;
  if (event instanceof InputEvent && event.isComposing) return;
  const form =
    type === 'submit' || type === 'reset'
      ? target instanceof HTMLFormElement && target
      : isAnswer(target) && target.form;
  if (!form) return;
  const key = Element.prototype.getAttribute.call(form, KEY);
  if (key === null) return;
  if (type === 'submit') {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  const state = states.get(form) ?? {};
  states.set(form, state);
  submitForm(context, form, key, state, event);
}

function mount(context: MountContext) {
  const { document, drafts } = context;
  const states = new WeakMap<HTMLFormElement, FormState>();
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
      (event) => onFormEvent(context, states, event),
      true,
    );
  void drafts.then((pending) => {
    for (const form of document.querySelectorAll<HTMLFormElement>(FORM)) {
      if (states.has(form)) continue;
      const formKey = Element.prototype.getAttribute.call(form, KEY);
      const draft = pending.find(({ key }) => key === formKey);
      if (isValues(draft?.data)) fill(form, draft.data);
    }
  });
}

export default {
  id: 'form',
  label: 'Form',
  toolbar: false,
  guidance:
    'Read answers by HTML field name in data. Read the visible labels and answers in summary.items. Use summary.comment for any additional instructions.',
  validate({ data }, { targets }) {
    if (targets.length || !isValues(data)) return 'Invalid form answers.';
  },
  onMount: mount,
} satisfies Plugin;
