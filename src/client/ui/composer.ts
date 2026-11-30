import {
  draftSelection,
  type PageResolution,
  type SavedReview,
} from '@/session';
import { autosize, createElement, setText } from '@/shared/dom';
import { LIMITS } from '@/shared/limits';
import { canWrite, type OwnerState } from '../core/session';
import { button, type ControlEvents } from './controls';

interface Composer {
  readonly session: OwnerState;
  readonly element: HTMLElement;
  readonly connection: HTMLElement;
  readonly list: HTMLOListElement;
  readonly empty: HTMLParagraphElement;
  readonly instruction: HTMLTextAreaElement;
  readonly error: HTMLParagraphElement;
  readonly save: HTMLButtonElement;
  readonly send: HTMLButtonElement;
  dirty: boolean;
  selected: number;
}

function draftLabel(review: SavedReview, missing: boolean) {
  const text = review.summary.comment || review.summary.title;
  return missing ? `${text} · Target out of view` : text;
}

function showDrafts(list: HTMLOListElement, labels: readonly string[]) {
  if (
    list.children.length === labels.length &&
    labels.every((label, index) => list.children[index]?.textContent === label)
  )
    return;
  list.replaceChildren(
    ...labels.map((textContent) => createElement('li', { textContent })),
  );
}

function syncActions({
  session,
  save,
  send,
  instruction,
  dirty,
  selected,
}: Composer) {
  const writable = canWrite(session);
  save.disabled = !writable || !dirty;
  send.disabled = !writable || (!selected && !instruction.value.trim());
  instruction.disabled =
    session.connection() === 'stopped' || !!session.snapshot()?.session.ended;
}

function instructionInput(view: Composer) {
  const { session, instruction } = view;
  view.dirty =
    instruction.value !== (session.snapshot()?.session.instruction ?? '');
  syncActions(view);
  autosize(instruction);
}

function instructionKey(event: Event, send: HTMLButtonElement) {
  if (
    !(event instanceof KeyboardEvent) ||
    event.isComposing ||
    event.key !== 'Enter' ||
    !(event.metaKey || event.ctrlKey)
  )
    return;
  event.preventDefault();
  send.click();
}

export function createComposer(
  session: OwnerState,
  on: ControlEvents,
  actions: {
    readonly setInstruction: (instruction: string) => void;
    readonly send: (instruction: string | undefined) => void;
  },
): Composer {
  const element = createElement('section', {
    className: 'composer glass-surface',
    ariaLabel: 'Feedback composer',
  });
  const title = createElement('h2', { textContent: 'Drafts' });
  const connection = createElement('span', {
    role: 'status',
    className: 'connection',
  });
  const heading = createElement('div', { className: 'composer-heading' });
  heading.append(title, connection);
  const list = createElement('ol', { className: 'drafts' });
  const empty = createElement('p', {
    className: 'empty',
    textContent: 'No drafts yet.',
  });
  const label = createElement('label', { textContent: 'Instruction' });
  const instruction = createElement('textarea', {
    className: 'feedback-input',
    maxLength: LIMITS.instruction,
    rows: 1,
  });
  label.append(instruction);
  const error = createElement('p', {
    role: 'alert',
    className: 'error',
    hidden: true,
  });
  const save = button('Save instruction');
  const send = button('Send', 'send', 'primary');
  const buttons = createElement('div', { className: 'actions' });
  buttons.append(save, send);
  element.append(heading, list, empty, label, error, buttons);

  const view = {
    session,
    element,
    connection,
    list,
    empty,
    instruction,
    error,
    save,
    send,
    dirty: false,
    selected: 0,
  };
  on('click', save, () => actions.setInstruction(instruction.value));
  on('click', send, () =>
    actions.send(view.dirty ? instruction.value : undefined),
  );
  on('input', instruction, () => instructionInput(view));
  on('keydown', instruction, (event) => instructionKey(event, send));
  return view;
}

export function updateComposer(
  view: Composer,
  resolution: PageResolution,
  panelOpen: boolean,
) {
  const { session, connection, list, empty, instruction, error } = view;
  const state = session.connection();
  connection.dataset.state = state;
  setText(
    connection,
    {
      connecting: 'Connecting…',
      connected: 'Connected',
      reconnecting: 'Reconnecting…',
      stopped: 'Disconnected',
    }[state],
  );
  const snapshot = session.snapshot()?.session;
  const drafts = snapshot?.pending ?? [];
  const choices = drafts.map((draft) => draftSelection(draft, resolution));
  view.selected = choices.filter(({ checked }) => checked).length;
  showDrafts(
    list,
    drafts.map((draft, index) =>
      draftLabel(draft, choices[index]?.missing === true),
    ),
  );
  list.hidden = drafts.length === 0;
  empty.hidden = drafts.length > 0;
  const saved = snapshot?.instruction ?? '';
  if (view.dirty && instruction.value === saved) view.dirty = false;
  if (!view.dirty && instruction.value !== saved) {
    instruction.value = saved;
    autosize(instruction);
  }
  const message = panelOpen ? '' : session.error();
  setText(error, message);
  error.hidden = !message;
  syncActions(view);
}
