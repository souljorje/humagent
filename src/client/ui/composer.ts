import type { SavedReview } from '@/session';
import { autosize, createElement, setText } from '@/shared/dom';
import { LIMITS } from '@/shared/limits';

import { type OwnerState, writeBlock } from '../core/session';
import { button, type ControlEvents, tooltipAnchor } from './controls';
import { summaryText } from './summary';

interface DraftRow {
  readonly element: HTMLLIElement;
  readonly check: HTMLInputElement;
  readonly summary: HTMLSpanElement;
  readonly status: HTMLElement;
  readonly remove: HTMLButtonElement;
  draftVersion?: number;
  label: string;
  checked: boolean;
  choice?: boolean;
}

export interface ComposerActions {
  readonly setInstruction: (instruction: string) => void;
  readonly send: (
    choiceFor: (id: string) => boolean | undefined,
    instruction: string | undefined,
  ) => void;
  readonly pending: () => boolean;
  readonly sending: () => boolean;
  readonly remove: (id: string) => void;
}

export interface DraftAvailability {
  readonly missing: ReadonlySet<string>;
  readonly hidden: ReadonlySet<string>;
  readonly covered: ReadonlySet<string>;
  readonly otherPage: ReadonlySet<string>;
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
  readonly on: ControlEvents;
  readonly remove: (id: string) => void;
  readonly pending: () => boolean;
  readonly sending: () => boolean;
  sessionId?: string;
  dirty: boolean;
  writable?: boolean;
}

const selectionKey = (id: string) => 'humagent.draft-selection.' + id;

function loadChoices(sessionId: string) {
  const choices = new Map<string, boolean>();
  try {
    const stored = JSON.parse(
      sessionStorage.getItem(selectionKey(sessionId)) ?? '{}',
    ) as Record<string, unknown>;
    for (const [id, value] of Object.entries(stored))
      if (typeof value === 'boolean') choices.set(id, value);
  } catch {
    // The current document still keeps choices if storage is unavailable.
  }
  return choices;
}

function saveChoices({ sessionId, rows }: Composer) {
  if (!sessionId) return;
  const entries = [...rows].flatMap(([id, row]) =>
    row.choice === undefined ? [] : [[id, row.choice] as const],
  );
  try {
    const key = selectionKey(sessionId);
    if (entries.length)
      sessionStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
    else sessionStorage.removeItem(key);
  } catch {
    // Keep in-memory choices.
  }
}

export function isDraftSelected(missing: boolean, choice?: boolean) {
  return choice ?? !missing;
}

function draftStatus(
  { missing, covered, hidden, otherPage }: DraftAvailability,
  id: string,
) {
  if (missing.has(id)) return 'Not found on this page';
  if (covered.has(id)) return 'Hidden by another draft';
  if (hidden.has(id)) return 'Hidden';
  return otherPage.has(id) ? 'Other page' : '';
}

function hasSelectedDraft({ rows }: Composer) {
  for (const row of rows.values()) if (row.checked) return true;
  return false;
}

function createRow(view: Composer, id: string): DraftRow {
  const element = createElement('li');
  const check = createElement('input', { type: 'checkbox' });
  const summary = createElement('span', { className: 'draft-summary' });
  const label = createElement('label', { className: 'draft-choice' });
  label.append(check, summary);
  const status = createElement('small', { className: 'draft-missing' });
  status.id = 'draft-status-' + id;
  const remove = button('Remove');
  remove.disabled = !view.writable;
  element.append(label, tooltipAnchor(remove), status);
  const row: DraftRow = {
    element,
    check,
    summary,
    status,
    remove,
    label: '',
    checked: false,
  };
  view.on('click', check, () => {
    row.choice = row.checked = check.checked;
    saveChoices(view);
    syncActions(view);
  });
  view.on('click', remove, () => view.remove(id));
  return row;
}

function showDrafts(
  view: Composer,
  drafts: readonly SavedReview[],
  availability: DraftAvailability,
  sessionId?: string,
) {
  const { rows, list } = view;
  const restored =
    sessionId && sessionId !== view.sessionId
      ? loadChoices(sessionId)
      : undefined;
  if (sessionId) view.sessionId = sessionId;
  const ids = new Set(drafts.map(({ id }) => id));
  let pruneChoices =
    !!restored && [...restored.keys()].some((id) => !ids.has(id));
  for (const [id, row] of rows) {
    if (ids.has(id)) continue;
    row.element.remove();
    rows.delete(id);
    pruneChoices ||= row.choice !== undefined;
  }
  for (const [index, draft] of drafts.entries()) {
    const { id, draftVersion } = draft;
    const row = rows.get(id) ?? createRow(view, id);
    rows.set(id, row);
    if (list.children[index] !== row.element)
      list.insertBefore(row.element, list.children[index] ?? null);
    if (restored) row.choice = restored.get(id);
    if (row.draftVersion !== draftVersion) {
      row.draftVersion = draftVersion;
      row.label = summaryText(draft.summary);
      setText(row.summary, row.label);
    }
    const unavailable = availability.missing.has(id);
    row.checked = isDraftSelected(unavailable, row.choice);
    row.check.checked = row.checked;
    const status = draftStatus(availability, id);
    if (status) row.check.setAttribute('aria-describedby', row.status.id);
    else row.check.removeAttribute('aria-describedby');
    setText(row.status, status);
    row.status.hidden = !status;
  }
  if (pruneChoices) saveChoices(view);
}

function syncActions(view: Composer) {
  const { session, save, send, instruction, dirty, rows } = view;
  const writable = !writeBlock(session);
  save.disabled = !writable || !dirty;
  send.disabled = !!sendBlock(view) || !hasSendContent(view);
  instruction.disabled =
    session.connection() === 'stopped' || !!session.snapshot()?.session.ended;
  if (view.writable !== writable) {
    view.writable = writable;
    for (const { remove } of rows.values()) remove.disabled = !writable;
  }
}

function instructionInput(view: Composer) {
  const { session, instruction } = view;
  view.dirty =
    instruction.value !== (session.snapshot()?.session.instruction ?? '');
  syncActions(view);
  autosize(instruction);
}

function hasSendContent(view: Composer) {
  return (
    view.pending() || hasSelectedDraft(view) || !!view.instruction.value.trim()
  );
}

function sendBlock(view: Composer) {
  if (view.sending()) return 'Send is in progress.';
  return writeBlock(view.session, view.pending());
}

function sendFeedback(view: Composer, send: ComposerActions['send']) {
  const blocked = sendBlock(view);
  if (blocked) {
    view.session.error.set(blocked);
    return;
  }
  if (!hasSendContent(view)) return;
  send(
    (id) => view.rows.get(id)?.choice,
    view.dirty ? view.instruction.value : undefined,
  );
}

function instructionKey(
  event: Event,
  view: Composer,
  send: ComposerActions['send'],
) {
  if (
    !(event instanceof KeyboardEvent) ||
    event.isComposing ||
    event.key !== 'Enter' ||
    !(event.metaKey || event.ctrlKey)
  )
    return;
  event.preventDefault();
  sendFeedback(view, send);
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
  buttons.append(tooltipAnchor(save), tooltipAnchor(send));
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
    remove: actions.remove,
    pending: actions.pending,
    sending: actions.sending,
    dirty: false,
  };
  on('click', save, () => actions.setInstruction(instruction.value));
  on('click', send, () => sendFeedback(view, actions.send));
  on('input', instruction, () => instructionInput(view));
  on('keydown', instruction, (event) =>
    instructionKey(event, view, actions.send),
  );
  return view;
}

export function updateComposer(
  view: Composer,
  availability: DraftAvailability,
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
  showDrafts(view, drafts, availability, snapshot?.id);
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
