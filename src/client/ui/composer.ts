import {
  draftSelection,
  type PageResolution,
  type SavedReview,
} from '@/session';
import { autosize, createElement, setText } from '@/shared/dom';
import { LIMITS } from '@/shared/limits';
import { canWrite, type OwnerState } from '../core/session';
import { button, type ControlEvents } from './controls';
import { summaryText } from './summary';

interface DraftRow {
  readonly element: HTMLLIElement;
  readonly check: HTMLInputElement;
  readonly summary: HTMLSpanElement;
  readonly missing: HTMLElement;
  readonly remove: HTMLButtonElement;
}

export interface ComposerActions {
  readonly setInstruction: (instruction: string) => void;
  readonly send: (
    choices: ReadonlyMap<string, boolean | undefined>,
    instruction: string | undefined,
  ) => void;
  readonly remove: (id: string) => void;
}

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
  readonly rows: Map<string, DraftRow>;
  readonly choices: Map<string, boolean>;
  readonly on: ControlEvents;
  readonly remove: (id: string) => void;
  sessionId?: string;
  dirty: boolean;
}

const selectionKey = (id: string) => 'humagent.draft-selection.' + id;

function loadChoices(view: Composer, sessionId: string) {
  if (view.sessionId === sessionId) return;
  view.sessionId = sessionId;
  view.choices.clear();
  try {
    const stored = JSON.parse(
      sessionStorage.getItem(selectionKey(sessionId)) ?? '{}',
    ) as Record<string, unknown>;
    for (const [id, value] of Object.entries(stored))
      if (typeof value === 'boolean') view.choices.set(id, value);
  } catch {
    // The current document still keeps choices if storage is unavailable.
  }
}

function saveChoices({ sessionId, choices }: Composer) {
  if (!sessionId) return;
  try {
    const key = selectionKey(sessionId);
    if (choices.size)
      sessionStorage.setItem(key, JSON.stringify(Object.fromEntries(choices)));
    else sessionStorage.removeItem(key);
  } catch {
    // Keep in-memory choices.
  }
}

function checkedIds({ rows }: Composer) {
  return [...rows].filter(([, row]) => row.check.checked).map(([id]) => id);
}

function createRow(view: Composer, id: string): DraftRow {
  const element = createElement('li', { dataset: { draftId: id } });
  const check = createElement('input', { type: 'checkbox' });
  const summary = createElement('span', { className: 'draft-summary' });
  const label = createElement('label', { className: 'draft-choice' });
  label.append(check, summary);
  const missing = createElement('small', {
    className: 'draft-missing',
    textContent: 'Not found on this page',
  });
  missing.id = 'missing-' + id;
  const remove = button('Remove');
  element.append(label, remove, missing);
  view.on('click', check, () => {
    view.choices.set(id, check.checked);
    saveChoices(view);
    syncActions(view);
  });
  view.on('click', remove, () => view.remove(id));
  return { element, check, summary, missing, remove };
}

function showDrafts(
  view: Composer,
  drafts: readonly SavedReview[],
  resolution: PageResolution,
) {
  const { rows, choices, list } = view;
  const ids = new Set(drafts.map(({ id }) => id));
  const previousCount = choices.size;
  for (const id of choices.keys()) if (!ids.has(id)) choices.delete(id);
  if (previousCount !== choices.size) saveChoices(view);
  for (const [id, row] of rows) {
    if (ids.has(id)) continue;
    row.element.remove();
    rows.delete(id);
  }
  for (const [index, draft] of drafts.entries()) {
    const { id } = draft;
    const row = rows.get(id) ?? createRow(view, id);
    rows.set(id, row);
    if (list.children[index] !== row.element)
      list.insertBefore(row.element, list.children[index] ?? null);
    const choice = draftSelection(draft, resolution, choices.get(id));
    row.check.checked = choice.checked;
    if (choice.missing)
      row.check.setAttribute('aria-describedby', row.missing.id);
    else row.check.removeAttribute('aria-describedby');
    row.missing.hidden = !choice.missing;
    setText(row.summary, summaryText(draft.summary));
  }
}

function syncActions(view: Composer) {
  const { session, save, send, instruction, dirty, rows } = view;
  const writable = canWrite(session);
  save.disabled = !writable || !dirty;
  send.disabled =
    !writable || (!checkedIds(view).length && !instruction.value.trim());
  instruction.disabled =
    session.connection() === 'stopped' || !!session.snapshot()?.session.ended;
  for (const { remove } of rows.values()) remove.disabled = !writable;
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
  actions: ComposerActions,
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

  const view: Composer = {
    session,
    on,
    element,
    connection,
    list,
    empty,
    instruction,
    error,
    save,
    send,
    rows: new Map(),
    choices: new Map(),
    remove: actions.remove,
    dirty: false,
  };
  on('click', save, () => actions.setInstruction(instruction.value));
  on('click', send, () => {
    const choices = new Map(
      Array.from(view.rows.keys(), (id) => [id, view.choices.get(id)]),
    );
    actions.send(choices, view.dirty ? instruction.value : undefined);
  });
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
  if (snapshot) loadChoices(view, snapshot.id);
  showDrafts(view, drafts, resolution);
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
