import type { OwnerDraft, OwnerView } from '@humagent/contracts/owner';
import {
  FEEDBACK_MODES,
  instructionTool,
  LIMITS,
  REVIEW_LABELS,
} from '@humagent/shared';

import type { DraftAvailability, SendFlowView } from '#browser/core/send';
import {
  type OwnerSession,
  type OwnerState,
  showWriteError,
  writeBlock,
} from '#browser/core/session';
import { createElement, isComposing, setText } from '#browser/dom';
import { reviewItems } from '#browser/reviews';

import {
  autosize,
  button,
  type ControlEvents,
  feedbackInput,
  tooltipAnchor,
} from './kit/controls';
import { icon } from './kit/icons';
import { displayedResponse, renderSummary } from './summary';

const [COLLECT, LIVE] = FEEDBACK_MODES;

interface ComposerActions extends Pick<
  OwnerSession,
  'clearCompleted' | 'setFeedbackMode'
> {
  readonly feedback: SendFlowView;
  readonly retry: () => void;
  readonly withdraw: (item: string) => void;
  readonly delete: (draft: OwnerDraft) => void;
  readonly open: (id: string, source: HTMLElement) => void;
  readonly editable: (review: OwnerDraft) => boolean;
  readonly highlight: (id?: string) => void;
  readonly toolLabel: (id: string) => string;
  readonly toggle: () => void;
}

interface Row {
  readonly element: HTMLLIElement;
  readonly number: HTMLElement;
  readonly title: HTMLElement;
  readonly edit: HTMLButtonElement;
  readonly remove: HTMLButtonElement;
  readonly summary: HTMLElement;
  readonly status: HTMLElement;
  draft?: OwnerDraft;
}

interface Composer {
  readonly root: ShadowRoot;
  readonly session: OwnerState;
  readonly on: ControlEvents;
  readonly actions: ComposerActions;
  readonly element: HTMLElement;
  readonly details: HTMLElement;
  readonly toggle: HTMLButtonElement;
  readonly toggleDot: HTMLElement;
  readonly count: HTMLElement;
  readonly heading: HTMLElement;
  readonly mode: HTMLButtonElement;
  readonly dot: HTMLElement;
  readonly hint: HTMLElement;
  readonly results: HTMLElement;
  readonly progress: HTMLElement;
  readonly history: HTMLOListElement;
  readonly clear: HTMLButtonElement;
  shown?: OwnerView;
  resultsWritable?: boolean;
  readonly notices: HTMLElement;
  readonly message: HTMLElement;
  readonly retry: HTMLButtonElement;
  readonly pending: HTMLElement;
  readonly list: HTMLOListElement;
  readonly instruction: HTMLTextAreaElement;
  readonly send: HTMLButtonElement;
  readonly saved: HTMLElement;
  composing: boolean;
  readonly delivered: HTMLElement;
  readonly rows: Map<string, Row>;
  hoveredRow?: string;
}

const GIVE_FEEDBACK = 'Give feedback';
const AGENT_LABELS = {
  idle: 'No agent connected',
  connected: 'Agent connected',
  sent: 'Feedback queued',
  working: 'Agent working',
  offline: 'Connection unavailable',
  connecting: 'Connecting…',
};
const SEND_ICONS = {
  Send: 'send',
  'Sending…': 'spinner',
  Sent: 'check',
} as const;

function dot(className = '') {
  return createElement('span', {
    className: 'agent-dot ' + className,
    ariaHidden: 'true',
  });
}

function statusFor(
  { missing, covered, hidden, otherPage }: DraftAvailability,
  id: string,
) {
  if (missing.has(id)) return 'Not found on this page';
  if (covered.has(id)) return 'Hidden by another draft';
  if (hidden.has(id)) return 'Hidden';
  return otherPage.has(id) ? 'Other page' : '';
}

function highlightRow(view: Composer) {
  if (view.element.dataset.open !== 'true') return;
  const row = view.root.activeElement?.closest<HTMLElement>('.review');
  view.actions.highlight(view.hoveredRow ?? row?.dataset.reviewId);
}

function createRow(view: Composer, id: string): Row {
  const { actions, on } = view;
  const element = createElement('li', {
    className: 'review',
    dataset: { reviewId: id },
  });
  // A button over the whole row opens the draft.
  const edit = createElement('button', {
    type: 'button',
    className: 'review-open',
  });
  const remove = button('', 'trash', 'compact-icon');
  const number = createElement('span', { className: 'review-number' });
  const title = createElement('strong');
  const heading = createElement('div', { className: 'review-title' });
  const summary = createElement('div', { className: 'review-summary' });
  const status = createElement('small', {
    className: 'review-status',
    id: 'draft-status-' + id,
  });
  heading.append(number, title, tooltipAnchor(remove));
  element.append(tooltipAnchor(edit), heading, summary, status);
  const row: Row = { element, edit, remove, number, title, summary, status };
  on('click', edit, () => actions.open(id, edit));
  on('click', remove, () => {
    if (row.draft) actions.delete(row.draft);
  });
  element.addEventListener('pointerenter', () => {
    view.hoveredRow = id;
    highlightRow(view);
  });
  element.addEventListener('pointerleave', () => {
    if (view.hoveredRow === id) view.hoveredRow = undefined;
    highlightRow(view);
  });
  element.addEventListener('focusin', () => highlightRow(view));
  element.addEventListener('focusout', () =>
    queueMicrotask(() => highlightRow(view)),
  );
  return row;
}

function showRows(
  view: Composer,
  drafts: readonly OwnerDraft[],
  availability: DraftAvailability,
  writable: boolean,
) {
  const ids = new Set(drafts.map(({ id }) => id));
  for (const [id, row] of view.rows) {
    if (ids.has(id)) continue;
    row.element.remove();
    view.rows.delete(id);
    if (view.hoveredRow === id) view.hoveredRow = undefined;
  }
  for (const [index, draft] of drafts.entries()) {
    const { id, draftVersion } = draft;
    const row = view.rows.get(id) ?? createRow(view, id);
    view.rows.set(id, row);
    if (view.list.children[index] !== row.element)
      view.list.insertBefore(row.element, view.list.children[index] ?? null);
    const number = index + 1;
    setText(row.number, String(number));
    setText(
      row.title,
      draft.summary.title || view.actions.toolLabel(draft.tool),
    );
    row.edit.ariaLabel = `Edit review ${number}`;
    row.remove.ariaLabel = `Delete review ${number}`;
    const active = view.root.activeElement;
    const status = statusFor(availability, id);
    const canOpen = !status && view.actions.editable(draft);
    row.edit.disabled = !canOpen;
    row.element.toggleAttribute('data-editable', canOpen);
    row.remove.disabled = !writable;
    if (active === row.edit && row.edit.disabled)
      row.remove.focus({ preventScroll: true });
    if (row.draft?.draftVersion !== draftVersion) {
      renderSummary(row.summary, draft.summary);
    }
    row.draft = draft;
    row.edit.dataset.tooltip = status || 'Edit review';
    if (status) row.edit.setAttribute('aria-describedby', row.status.id);
    else row.edit.removeAttribute('aria-describedby');
    row.status.hidden = !status;
    setText(row.status, status);
  }
}

function showResults(
  view: Composer,
  snapshot: OwnerView | undefined,
  writable: boolean,
) {
  const progress = snapshot?.progress;
  view.results.hidden = !progress?.total;
  view.clear.hidden = !progress?.completed;
  view.clear.disabled = !writable;
  if (
    !snapshot ||
    (view.shown === snapshot && view.resultsWritable === writable)
  )
    return;
  view.shown = snapshot;
  view.resultsWritable = writable;
  const { total, queued, processing } = snapshot.progress;
  setText(view.progress, `Outcomes (${total - queued - processing}/${total})`);
  const items = reviewItems(snapshot).map(
    ({ id, content: { summary }, state }, index) => {
      const label = REVIEW_LABELS[state.kind];
      const open = button(`${index + 1}. ${summary.title} · ${label}`);
      view.on('click', open, () => view.actions.open(id, open));
      const item = createElement('li', { className: 'result' });
      item.append(open);
      return item;
    },
  );
  for (const entry of snapshot.reviews) {
    const { id, content, state } = entry;
    if (content.tool !== instructionTool.id) continue;
    const label = REVIEW_LABELS[state.kind];
    const row = createElement('li', {
      className: 'result',
      textContent: [
        `${content.summary.title} · ${label}`,
        content.summary.comment,
        displayedResponse(entry),
      ]
        .filter(Boolean)
        .join(' — '),
    });
    if (entry.withdrawable) {
      const withdraw = button('Withdraw');
      withdraw.disabled = !writable;
      view.on('click', withdraw, () => view.actions.withdraw(id));
      row.append(withdraw);
    }
    items.push(row);
  }
  view.history.replaceChildren(...items);
}

export function createComposer(
  root: ShadowRoot,
  session: OwnerState,
  on: ControlEvents,
  actions: ComposerActions,
): Composer {
  const element = createElement('section', {
    className: 'composer glass-surface',
    ariaLabel: 'Feedback composer',
    dataset: { open: 'false' },
  });
  const notices = createElement('div', { className: 'notices', hidden: true });
  const error = createElement('div', { className: 'error composer-error' });
  const message = createElement('span', { role: 'alert' });
  const retry = button('Retry');
  error.append(message, tooltipAnchor(retry));
  notices.append(error);

  const details = createElement('div', {
    className: 'details',
    inert: true,
    id: 'feedback-details',
  });
  const content = createElement('div', { className: 'details-content' });
  const connection = createElement('div', { className: 'connection-heading' });
  const agent = createElement('div', { className: 'agent-status' });
  const heading = createElement('h2', { role: 'status' });
  const headingDot = dot();
  agent.append(headingDot, heading);
  const mode = button('Collect');
  mode.setAttribute('role', 'switch');
  mode.ariaLabel = 'Live confirmation';
  mode.dataset.tooltip = 'Send each confirmed review in Live mode';
  connection.append(agent, tooltipAnchor(mode));
  const hint = createElement('p', {
    className: 'agent-hint',
    textContent: 'Send feedback for your agent to pick up later.',
  });
  const pending = createElement('h3', { className: 'pending-count' });
  const list = createElement('ol', {
    className: 'pending',
    ariaLabel: 'Pending drafts',
  });
  const results = createElement('section', {
    className: 'results',
    ariaLabel: 'Feedback outcomes',
    hidden: true,
  });
  const progress = createElement('h3', { className: 'pending-count' });
  const history = createElement('ol', {
    className: 'pending',
    ariaLabel: 'Accepted work',
  });
  const clear = button('Clear completed');
  results.append(progress, history, clear);
  content.append(connection, hint, pending, list, results);
  details.append(content);

  const controls = createElement('div', { className: 'composer-controls' });
  const toggle = button('', 'comment', 'composer-toggle round-icon');
  toggle.ariaLabel = GIVE_FEEDBACK;
  toggle.setAttribute('aria-controls', details.id);
  const toggleDot = dot('toggle-dot');
  const count = createElement('span', {
    className: 'toggle-count',
    ariaHidden: 'true',
    hidden: true,
  });
  toggle.append(toggleDot, count);
  const instruction = feedbackInput(LIMITS.instruction, 'Add an instruction…');
  instruction.classList.add('instruction');
  instruction.ariaLabel = 'Instruction';
  const send = button('', 'send', 'send round-icon primary');
  send.ariaLabel = 'Send';
  const saved = createElement('span', { className: 'sr-only', role: 'status' });
  const delivered = createElement('span', {
    className: 'sr-only',
    role: 'status',
  });
  controls.append(
    tooltipAnchor(toggle),
    instruction,
    tooltipAnchor(send),
    saved,
    delivered,
  );
  element.append(notices, details, controls);
  notices.setAttribute('aria-live', 'polite');

  const view: Composer = {
    root,
    session,
    on,
    actions,
    element,
    details,
    toggle,
    toggleDot,
    count,
    heading,
    mode,
    dot: headingDot,
    hint,
    results,
    progress,
    history,
    clear,
    notices,
    message,
    retry,
    pending,
    list,
    instruction,
    send,
    saved,
    delivered,
    rows: new Map(),
    composing: false,
  };
  on('click', retry, actions.retry);
  on('click', toggle, actions.toggle);
  on('click', clear, () =>
    actions.clearCompleted().catch((cause) => showWriteError(session, cause)),
  );
  on('click', mode, () =>
    actions.setFeedbackMode(session.feedbackMode() === LIVE ? COLLECT : LIVE),
  );
  on('click', send, () => actions.feedback.send());
  on('input', instruction, (event) => {
    autosize(instruction);
    if (!(event instanceof InputEvent && event.isComposing))
      actions.feedback.edit(instruction.value);
  });
  instruction.addEventListener('compositionstart', () => {
    view.composing = true;
  });
  instruction.addEventListener('compositionend', () => {
    view.composing = false;
    actions.feedback.edit(instruction.value);
  });
  on('keydown', element, (event) => {
    if (
      !(event instanceof KeyboardEvent) ||
      event.defaultPrevented ||
      isComposing(event) ||
      view.composing ||
      event.key !== 'Enter' ||
      !(event.ctrlKey || event.metaKey) ||
      element.dataset.open !== 'true'
    )
      return;
    event.preventDefault();
    actions.feedback.send();
  });
  return view;
}

export function updateComposer(
  view: Composer,
  availability: DraftAvailability,
  open: boolean,
  updateTooltip: (control: HTMLElement) => void,
) {
  const { session, actions, instruction, send, toggle, element } = view;
  const { feedback } = actions;
  const snapshot = session.snapshot()?.artifact;
  const transport = session.connection();
  const writable = !writeBlock(session);
  const agent: keyof typeof AGENT_LABELS =
    transport === 'connecting'
      ? 'connecting'
      : transport !== 'connected'
        ? 'offline'
        : (session.activity()?.agent ?? 'idle');
  element.dataset.open = String(open);
  element.dataset.connection = transport;
  if (!open) view.hoveredRow = undefined;
  view.details.inert = !open;
  view.details.ariaHidden = String(!open);
  toggle.ariaExpanded = String(open);
  toggle.dataset.tooltip = open ? 'Stop selecting' : GIVE_FEEDBACK;
  view.dot.dataset.state = view.toggleDot.dataset.state = agent;
  setText(view.heading, AGENT_LABELS[agent]);
  const live = session.feedbackMode() === LIVE;
  view.mode.disabled =
    !writable || !snapshot || feedback.state() === 'Sending…';
  view.mode.ariaChecked = String(live);
  setText(view.mode, live ? 'Live' : 'Collect');
  view.hint.hidden = agent !== 'idle';
  const reconnecting = transport === 'reconnecting';
  const message = reconnecting
    ? 'Connection lost. Reconnecting…'
    : session.error();
  view.notices.hidden = !message;
  view.retry.hidden = !reconnecting;
  setText(view.message, message);
  const drafts = snapshot?.pending ?? [];
  view.count.hidden = view.pending.hidden = view.list.hidden = !drafts.length;
  setText(view.count, String(drafts.length));
  setText(view.pending, `Pending (${drafts.length})`);
  showResults(view, snapshot, writable);
  showRows(view, drafts, availability, writable);
  highlightRow(view);
  const value = feedback.instruction();
  if (instruction.value !== value && !view.composing) instruction.value = value;
  instruction.disabled = transport === 'stopped';
  if (open) autosize(instruction);
  setText(view.saved, feedback.status());
  const state = feedback.state();
  if (send.dataset.state !== state) {
    send.dataset.state = state;
    send.innerHTML = icon(SEND_ICONS[state]);
    send.ariaBusy = String(state === 'Sending…');
  }
  setText(view.delivered, state === 'Send' ? '' : state);
  const blocked = feedback.blocked();
  send.disabled = !!blocked;
  send.ariaLabel = feedback.uncertain() ? 'Retry Send' : 'Send';
  const tooltip =
    blocked ??
    (feedback.uncertain() ? 'Repeat the previous Send' : 'Send feedback');
  if (send.dataset.tooltip !== tooltip) {
    send.dataset.tooltip = tooltip;
    updateTooltip(send);
  }
}
