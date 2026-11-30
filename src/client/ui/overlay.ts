import type { Plugin } from '@/plugin-api';
import type { Context, SavedReview, Target } from '@/session';
import { autosize, createElement, setText } from '@/shared/dom';
import { LIMITS } from '@/shared/limits';
import type { MarkerPosition } from '@/shared/marker';
import { effect, signal, type Signal } from '@/shared/signal';
import { installTooltips } from '@/shared/tooltips';
import { canWrite, type OwnerState } from '../core/session';
import type { inspectPage } from '../page/page';
import type { Selection } from '../page/targets';
import { createComposer, updateComposer } from './composer';
import { button, controlEvents, type ControlEvents } from './controls';

const MARGIN = 12;
const GAP = 10;

interface Draft {
  readonly target: Target;
  readonly anchor: MarkerPosition;
  readonly context: Context;
}

type OpenPanel = Draft | { readonly review: SavedReview };
type Inspect = (
  reviews: readonly SavedReview[],
) => ReturnType<typeof inspectPage>;

interface Actions {
  readonly save: (
    target: Target,
    context: Context,
    comment: string,
  ) => Promise<boolean>;
  readonly setInstruction: (instruction: string) => void;
  readonly send: (instruction: string | undefined) => void;
}

interface Overlay {
  readonly session: OwnerState;
  readonly actions: Actions;
  readonly inspect: Inspect;
  readonly on: ControlEvents;
  readonly active: Signal<boolean>;
  readonly open: Signal<OpenPanel | undefined>;
  readonly dock: HTMLElement;
  readonly toolButton: HTMLButtonElement;
  readonly hint: HTMLElement;
  readonly composer: ReturnType<typeof createComposer>;
  readonly panel: HTMLElement;
  readonly field: HTMLTextAreaElement;
  readonly detail: HTMLParagraphElement;
  readonly error: HTMLParagraphElement;
  readonly close: HTMLButtonElement;
  readonly save: HTMLButtonElement;
  readonly markers: HTMLElement;
  readonly markerNodes: Map<string, HTMLButtonElement>;
}

function placePanel(
  panel: HTMLElement,
  { x, y }: MarkerPosition,
  dock: DOMRect,
) {
  const { offsetWidth: width, offsetHeight: height } = panel;
  const left = Math.max(MARGIN, Math.min(x + GAP, innerWidth - width - MARGIN));
  const below = y + GAP;
  const bottom =
    left + width >= dock.left ? dock.top - GAP : innerHeight - MARGIN;
  const top = Math.max(
    MARGIN,
    Math.min(
      below + height <= bottom ? below : y - height - GAP,
      bottom - height,
    ),
  );
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

function closePanel({ open, session, markerNodes, toolButton }: Overlay) {
  const current = open();
  if (!current || (session.busy() && 'target' in current)) return;
  open.set(undefined);
  const marker =
    'review' in current ? markerNodes.get(current.review.id) : undefined;
  // Make the toolbar focusable before returning focus from a new draft.
  if (!marker) toolButton.disabled = !canWrite(session);
  (marker ?? toolButton).focus({ preventScroll: true });
}

async function saveComment(view: Overlay) {
  const { actions, open, field } = view;
  const current = open();
  const comment = field.value.trim();
  if (!current || !('target' in current) || !comment) return;
  if (await actions.save(current.target, current.context, comment))
    closePanel(view);
}

function commentKey(view: Overlay, event: Event) {
  if (
    !(event instanceof KeyboardEvent) ||
    event.isComposing ||
    event.key !== 'Enter' ||
    event.shiftKey
  )
    return;
  event.preventDefault();
  if (!view.save.disabled) void saveComment(view);
}

function escape(view: Overlay, event: Event) {
  if (!(event instanceof KeyboardEvent) || event.key !== 'Escape') return;
  view.active.set(false);
  closePanel(view);
}

function openReview(view: Overlay, id: string) {
  if (view.open()) return;
  const session = view.session.snapshot()?.session;
  const review = [...(session?.pending ?? []), ...(session?.sent ?? [])].find(
    (item) => item.id === id,
  );
  if (!review) return;
  view.active.set(false);
  view.open.set({ review });
  draw(view);
  view.close.focus({ preventScroll: true });
}

function updateMarkers(
  view: Overlay,
  reviews: readonly SavedReview[],
  pendingCount: number,
  points: ReturnType<Inspect>['points'],
) {
  const { markerNodes, markers, on } = view;
  for (const [id, marker] of markerNodes) {
    if (points.has(id)) continue;
    marker.remove();
    markerNodes.delete(id);
  }
  reviews.forEach(({ id }, index) => {
    const point = points.get(id);
    if (!point) return;
    let marker = markerNodes.get(id);
    if (!marker) {
      marker = button('', undefined, 'marker glass-surface');
      marker.dataset.reviewId = id;
      markerNodes.set(id, marker);
      markers.append(marker);
      on('click', marker, () => openReview(view, id));
    }
    const sent = index >= pendingCount;
    marker.dataset.sent = String(sent);
    marker.ariaLabel = `${sent ? 'Sent review' : 'Draft'} ${index + 1}`;
    setText(marker, String(index + 1));
    marker.style.left = `${Math.round(point.x)}px`;
    marker.style.top = `${Math.round(point.y)}px`;
  });
}

function updatePanel(
  view: Overlay,
  current: OpenPanel,
  points: ReturnType<Inspect>['points'],
  writable: boolean,
) {
  const { detail, dock, close, field, error, panel, save, session } = view;
  const reviewing = 'review' in current;
  field.hidden = reviewing;
  save.hidden = reviewing;
  detail.hidden = !reviewing;
  close.disabled = !reviewing && session.busy();
  setText(close, reviewing ? 'Close' : 'Cancel');
  const message = reviewing ? '' : session.error();
  setText(error, message);
  error.hidden = !message;
  field.readOnly = !writable;
  save.disabled = !writable || !field.value.trim();

  if (reviewing)
    setText(
      detail,
      current.review.summary.comment ?? current.review.summary.title,
    );
  const point = reviewing ? points.get(current.review.id) : current.anchor;
  if (point) placePanel(panel, point, dock.getBoundingClientRect());
  else closePanel(view);
}

function draw(view: Overlay) {
  const { session, active, open, inspect, toolButton, hint, panel, composer } =
    view;
  const owner = session.snapshot()?.session;
  const pending = owner?.pending ?? [];
  const reviews = [...pending, ...(owner?.sent ?? [])];
  const { points, resolution } = inspect(reviews);
  updateMarkers(view, reviews, pending.length, points);
  const current = open();
  updateComposer(composer, resolution, !!current && 'target' in current);
  const writable = canWrite(session);
  toolButton.disabled = !writable || !!current;
  toolButton.ariaPressed = String(active() && writable && !current);
  hint.hidden = toolButton.ariaPressed !== 'true';
  panel.hidden = !current;
  if (current) updatePanel(view, current, points, writable);
}

function openComment(view: Overlay, selection: Selection, context: Context) {
  const { active, field, open } = view;
  active.set(false);
  field.value = '';
  open.set({ ...selection, context });
  draw(view);
  autosize(field);
  draw(view);
  field.focus({ preventScroll: true });
}

export function createOverlay(
  shadow: ShadowRoot,
  tool: Plugin,
  session: OwnerState,
  inspect: Inspect,
  watch: (update: () => void) => void,
  actions: Actions,
) {
  const on = controlEvents(shadow);
  const dock = createElement('div', { className: 'dock' });
  const toolbar = createElement('div', {
    className: 'toolbar',
    role: 'toolbar',
    ariaLabel: 'Humagent tools',
  });
  const toolButton = button(tool.label, tool.icon);
  const hint = createElement('span', {
    role: 'status',
    textContent: 'Click an element',
    hidden: true,
  });
  toolbar.append(toolButton, hint);
  const composer = createComposer(session, on, actions);
  dock.append(toolbar, composer.element);

  const panel = createElement('section', {
    className: 'panel glass-surface',
    role: 'dialog',
    ariaLabel: tool.label,
    hidden: true,
  });
  const field = createElement('textarea', {
    className: 'feedback-input',
    ariaLabel: tool.label,
    placeholder: 'Add a comment…',
    rows: 1,
    maxLength: LIMITS.comment,
  });
  const detail = createElement('p', {
    className: 'review-detail',
    hidden: true,
  });
  const error = createElement('p', {
    className: 'error',
    role: 'alert',
    hidden: true,
  });
  const close = button('Cancel');
  const save = button('Save', 'check', 'primary');
  const panelActions = createElement('div', { className: 'actions' });
  panelActions.append(close, save);
  panel.append(field, detail, error, panelActions);

  const markers = createElement('div', { className: 'markers' });
  shadow.append(markers, dock, panel);
  installTooltips(shadow);

  const view: Overlay = {
    session,
    actions,
    inspect,
    on,
    active: signal(false),
    open: signal(undefined),
    dock,
    toolButton,
    hint,
    composer,
    panel,
    field,
    detail,
    error,
    close,
    save,
    markers,
    markerNodes: new Map(),
  };
  on('click', toolButton, () => view.active.set(!view.active()));
  on('click', close, () => closePanel(view));
  on('click', save, () => void saveComment(view));
  on('input', field, () => {
    autosize(field);
    draw(view);
  });
  on('keydown', field, (event) => commentKey(view, event));
  on('keydown', shadow, (event) => escape(view, event));
  const render = effect(() => draw(view));
  watch(render);

  return {
    selecting: () => view.active() && canWrite(session),
    comment: (selection: Selection, context: Context) =>
      openComment(view, selection, context),
  };
}
