import { createElement, isComposing, setText } from '@/client/dom';
import type { SavedReview } from '@/session';
import { LIMITS } from '@/shared/limits';

import type { DraftAvailability, SendFlowView } from '../core/send';
import { type OwnerState, writeBlock } from '../core/session';
import {
  autosize,
  button,
  type ControlEvents,
  feedbackInput,
  tooltipAnchor,
} from './kit/controls';
import { icon } from './kit/icons';
import { renderSummary } from './summary';

export interface ComposerActions {
  readonly feedback: SendFlowView;
  readonly comment?: () => void;
  readonly retry: () => void;
  readonly delete: (id: string) => void;
  readonly open: (id: string, source: HTMLElement) => void;
  readonly editable: (review: SavedReview) => boolean;
  readonly highlight: (id?: string) => void;
  readonly toolLabel: (id: string) => string;
  readonly toggle: () => void;
}

interface Row {
  readonly element: HTMLLIElement;
  readonly number: HTMLElement;
  readonly title: HTMLElement;
  readonly check: HTMLInputElement;
  readonly edit: HTMLButtonElement;
  readonly remove: HTMLButtonElement;
  readonly summary: HTMLElement;
  readonly status: HTMLElement;
  draftVersion?: number;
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
  readonly dot: HTMLElement;
  readonly hint: HTMLElement;
  readonly end: HTMLButtonElement;
  readonly confirm: HTMLElement;
  readonly question: HTMLElement;
  readonly confirmEnd: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
  readonly notices: HTMLElement;
  readonly message: HTMLElement;
  readonly retry: HTMLButtonElement;
  readonly pending: HTMLElement;
  readonly list: HTMLOListElement;
  readonly general: HTMLButtonElement;
  readonly instruction: HTMLTextAreaElement;
  readonly send: HTMLButtonElement;
  readonly saved: HTMLElement;
  composing: boolean;
  readonly delivered: HTMLElement;
  readonly rows: Map<string, Row>;
  availability?: DraftAvailability;
  hoveredRow?: string;
  confirming: boolean;
}

const AGENT_LABELS = {
  idle: 'No agent connected',
  connected: 'Agent connected',
  sent: 'Feedback sent',
  working: 'Agent working',
  offline: 'Connection unavailable',
  ended: 'Session ended',
  connecting: 'Connecting…',
};
function activityLabel(agent: string | undefined) {
  if (agent === 'connected' || agent === 'sent' || agent === 'working')
    return agent;
  return 'idle';
}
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
  const check = createElement('input', {
    type: 'checkbox',
    className: 'draft-check',
  });
  const edit = button('', 'edit', 'review-edit compact-icon');
  const remove = button('', 'trash', 'compact-icon');
  const number = createElement('span', { className: 'review-number' });
  const title = createElement('strong');
  const heading = createElement('div', { className: 'review-title' });
  const summary = createElement('div', { className: 'review-summary' });
  const status = createElement('small', {
    className: 'review-status',
    id: 'draft-status-' + id,
  });
  heading.append(
    number,
    title,
    check,
    tooltipAnchor(edit),
    tooltipAnchor(remove),
  );
  element.append(heading, summary, status);
  const row = { element, check, edit, remove, number, title, summary, status };
  on('input', check, () => actions.feedback.choose(id, check.checked));
  on('click', edit, () => actions.open(id, edit));
  on('click', remove, () => actions.delete(id));
  on('click', element, (event) => {
    if (
      !edit.disabled &&
      event.target instanceof Node &&
      !event
        .composedPath()
        .some(
          (part) =>
            part instanceof HTMLElement &&
            part.matches('button,input,.tooltip-anchor'),
        )
    )
      actions.open(id, edit);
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
  drafts: readonly SavedReview[],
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
    setText(row.title, view.actions.toolLabel(draft.tool));
    row.check.ariaLabel = `Include draft ${number}: ${draft.summary.title}`;
    row.edit.ariaLabel = `Edit review ${number}`;
    row.remove.ariaLabel = `Delete review ${number}`;
    const active = view.root.activeElement;
    const canOpen = view.actions.editable(draft);
    row.edit.disabled = !canOpen;
    row.element.toggleAttribute('data-editable', canOpen);
    row.remove.disabled = !writable;
    if (active === row.edit && row.edit.disabled)
      (row.remove.disabled ? row.check : row.remove).focus({
        preventScroll: true,
      });
    if (row.draftVersion !== draftVersion) {
      row.draftVersion = draftVersion;
      renderSummary(
        row.summary,
        draft.summary,
        view.actions.toolLabel(draft.tool),
      );
    }
    row.check.checked = view.actions.feedback.checked(id, availability.missing);
    const status = statusFor(availability, id);
    if (status) row.check.setAttribute('aria-describedby', row.status.id);
    else row.check.removeAttribute('aria-describedby');
    row.status.hidden = !status;
    setText(row.status, status);
  }
}

function askEnd(view: Composer, confirming: boolean, focus = true) {
  view.confirming = confirming;
  view.confirm.hidden = !confirming;
  if (focus)
    (confirming ? view.cancel : view.end).focus({ preventScroll: true });
}

export function dismissEnd(view: Composer) {
  if (!view.confirming) return false;
  askEnd(view, false);
  return true;
}

function sendFromComposer(view: Composer) {
  if (view.availability && !view.send.disabled)
    view.actions.feedback.send(view.availability.missing);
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
  const end = button('', 'power', 'end round-icon');
  end.ariaLabel = 'End session';
  agent.append(headingDot, heading);
  connection.append(agent, tooltipAnchor(end));
  const hint = createElement('p', { className: 'agent-hint' });
  hint.append(
    'Start ',
    createElement('code', { textContent: '/humagent' }),
    ' in your agent chat to connect.',
  );
  const confirm = createElement('div', {
    className: 'confirm',
    role: 'group',
    ariaLabel: 'End session',
    hidden: true,
  });
  const question = createElement('p');
  const cancel = button('Cancel');
  const confirmEnd = button('End session', undefined, 'primary');
  const confirmActions = createElement('div', { className: 'actions' });
  confirmActions.append(tooltipAnchor(cancel), tooltipAnchor(confirmEnd));
  confirm.append(question, confirmActions);
  const pending = createElement('h3', { className: 'pending-count' });
  const pendingHeading = createElement('div', { className: 'pending-heading' });
  const list = createElement('ol', {
    className: 'pending',
    ariaLabel: 'Pending drafts',
  });
  const general = button('Comment on page');
  general.hidden = !actions.comment;
  pendingHeading.append(pending, tooltipAnchor(general));
  content.append(connection, confirm, hint, pendingHeading, list);
  details.append(content);

  const controls = createElement('div', { className: 'composer-controls' });
  const toggle = button('', 'comment', 'composer-toggle round-icon');
  toggle.ariaLabel = 'Give feedback';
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
    dot: headingDot,
    hint,
    end,
    confirm,
    question,
    confirmEnd,
    cancel,
    notices,
    message,
    retry,
    pending,
    list,
    general,
    instruction,
    send,
    saved,
    delivered,
    rows: new Map(),
    confirming: false,
    composing: false,
  };
  if (actions.comment) on('click', general, actions.comment);
  on('click', retry, actions.retry);
  on('click', toggle, actions.toggle);
  on('click', end, () => askEnd(view, true));
  on('click', cancel, () => askEnd(view, false));
  on('click', confirmEnd, () => {
    askEnd(view, false);
    actions.feedback.end();
  });
  on('click', send, () => sendFromComposer(view));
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
      event.key !== 'Enter' ||
      !(event.ctrlKey || event.metaKey) ||
      view.send.disabled ||
      element.dataset.open !== 'true'
    )
      return;
    event.preventDefault();
    sendFromComposer(view);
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
  const snapshot = session.snapshot()?.session;
  const transport = session.connection();
  const writable = !writeBlock(session);
  const agent: keyof typeof AGENT_LABELS = snapshot?.ended
    ? 'ended'
    : transport === 'connecting'
      ? 'connecting'
      : transport !== 'connected'
        ? 'offline'
        : activityLabel(session.activity()?.agent);
  view.availability = availability;
  element.dataset.open = String(open);
  element.dataset.connection = transport;
  if (!open) view.hoveredRow = undefined;
  view.details.inert = !open;
  view.details.ariaHidden = String(!open);
  toggle.ariaExpanded = String(open);
  toggle.dataset.tooltip = open ? 'Stop selecting' : 'Give feedback';
  view.dot.dataset.state = view.toggleDot.dataset.state = agent;
  setText(view.heading, AGENT_LABELS[agent]);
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
  view.end.disabled = !writable;
  view.confirmEnd.disabled = !writable;
  if (view.confirming && (!open || transport === 'stopped' || snapshot?.ended))
    askEnd(view, false, false);
  setText(
    view.question,
    drafts.length
      ? `End the session and discard ${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'}?`
      : 'End the session?',
  );
  view.general.disabled = !writable;
  showRows(view, drafts, availability, writable);
  highlightRow(view);
  const value = feedback.instruction();
  if (instruction.value !== value && !view.composing) instruction.value = value;
  instruction.disabled = transport === 'stopped' || !!snapshot?.ended;
  if (open) autosize(instruction);
  setText(view.saved, feedback.status());
  const state = feedback.state();
  if (send.dataset.state !== state) {
    send.dataset.state = state;
    send.innerHTML = icon(SEND_ICONS[state]);
    send.ariaBusy = String(state === 'Sending…');
  }
  setText(view.delivered, state === 'Send' ? '' : state);
  const blocked = feedback.blocked(availability.missing);
  send.disabled = !!blocked;
  const tooltip = blocked ?? 'Send your feedback to your agent';
  if (send.dataset.tooltip !== tooltip) {
    send.dataset.tooltip = tooltip;
    updateTooltip(send);
  }
}
