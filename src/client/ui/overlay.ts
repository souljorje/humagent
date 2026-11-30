import type { DraftInput, Plugin, ViewContext } from '@/plugin-api';
import type { SavedReview } from '@/session';
import { autosize, createElement, setText } from '@/shared/dom';
import { errorMessage } from '@/shared/errors';
import { LIMITS } from '@/shared/limits';
import type { MarkerPosition } from '@/shared/marker';
import { effect, signal, type Signal } from '@/shared/signal';
import { installTooltips } from '@/shared/tooltips';
import { refuseWrite, writeBlock, type OwnerState } from '../core/session';
import type { Page } from '../page/page';
import type { Selection } from '../page/targets';
import {
  createComposer,
  updateComposer,
  type ComposerActions,
} from './composer';
import {
  button,
  controlEvents,
  tooltipAnchor,
  type ControlEvents,
} from './controls';
import { summaryText } from './summary';

const MARGIN = 12;
const GAP = 10;

interface Editor {
  readonly plugin: Plugin;
  readonly selection: Selection;
  readonly draft?: SavedReview;
  cleanup?: () => void;
  submitting?: boolean;
  updateWriteAvailability?: (writable: boolean) => void;
}

type OpenPanel = Editor | { readonly review: SavedReview };

interface Actions extends ComposerActions {
  readonly save: (
    plugin: Plugin,
    selection: Selection,
    input: DraftInput,
    draft?: SavedReview,
  ) => Promise<boolean>;
}

interface Overlay {
  readonly session: OwnerState;
  readonly actions: Actions;
  readonly page: Page;
  readonly on: ControlEvents;
  readonly active: Signal<Plugin | undefined>;
  readonly open: Signal<OpenPanel | undefined>;
  readonly dock: HTMLElement;
  readonly tools: ReadonlyMap<Plugin, HTMLButtonElement>;
  readonly fallback: HTMLButtonElement | undefined;
  readonly hint: HTMLElement;
  readonly composer: ReturnType<typeof createComposer>;
  readonly panel: HTMLElement;
  readonly field: HTMLTextAreaElement;
  readonly custom: HTMLElement;
  readonly detail: HTMLParagraphElement;
  readonly error: HTMLParagraphElement;
  readonly close: HTMLButtonElement;
  readonly save: HTMLButtonElement;
  readonly edit: HTMLButtonElement;
  readonly markers: HTMLElement;
  readonly markerNodes: Map<string, HTMLButtonElement>;
  readonly onUpdate: () => void;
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
  panel.style.left = Math.round(left) + 'px';
  panel.style.top = Math.round(top) + 'px';
}

function closePanel(view: Overlay) {
  const { open, session, markerNodes, tools, fallback, custom } = view;
  const current = open();
  if (!current || ('plugin' in current && current.submitting)) return;
  if ('plugin' in current) current.cleanup?.();
  open.set(undefined);
  custom.replaceChildren();
  const id = 'review' in current ? current.review.id : current.draft?.id;
  const marker = id && markerNodes.get(id);
  const tool = 'plugin' in current ? tools.get(current.plugin) : fallback;
  if (tool) tool.disabled = !!writeBlock(session);
  if (marker) marker.focus({ preventScroll: true });
  else tool?.focus({ preventScroll: true });
}

async function submit(view: Overlay, current: Editor, input: DraftInput = {}) {
  if (
    view.open() !== current ||
    refuseWrite(view.session) ||
    current.submitting
  )
    return false;
  const comment =
    current.plugin.comment === false
      ? ''
      : (input.comment ?? view.field.value).trim();
  current.submitting = true;
  let saved: boolean;
  try {
    saved = await view.actions.save(
      current.plugin,
      current.selection,
      {
        ...input,
        ...(comment ? { comment } : { comment: undefined }),
      },
      current.draft,
    );
  } catch (cause) {
    view.session.error.set(
      errorMessage(cause) || 'The draft could not be saved.',
    );
    return false;
  } finally {
    current.submitting = false;
  }
  if (saved) closePanel(view);
  return saved;
}

function saveComment(view: Overlay) {
  const current = view.open();
  if (
    current &&
    'plugin' in current &&
    !view.save.hidden &&
    view.field.value.trim()
  )
    void submit(view, current);
}

function commentKey(view: Overlay, event: Event) {
  if (
    !(event instanceof KeyboardEvent) ||
    event.isComposing ||
    event.key !== 'Enter' ||
    event.shiftKey ||
    view.save.hidden
  )
    return;
  event.preventDefault();
  saveComment(view);
}

function escape(view: Overlay, event: Event) {
  if (!(event instanceof KeyboardEvent) || event.key !== 'Escape') return;
  view.active.set(undefined);
  closePanel(view);
}

function openReview(view: Overlay, id: string) {
  if (view.open()) return;
  const session = view.session.snapshot()?.session;
  const review = [...(session?.pending ?? []), ...(session?.sent ?? [])].find(
    (item) => item.id === id,
  );
  if (!review) return;
  view.active.set(undefined);
  view.open.set({ review });
  view.onUpdate();
  view.close.focus({ preventScroll: true });
}

function updateMarkers(
  view: Overlay,
  reviews: readonly SavedReview[],
  pendingCount: number,
  points: ReturnType<Page['inspect']>['points'],
) {
  const { markerNodes, markers, on } = view;
  for (const [id, marker] of markerNodes) {
    if (points.has(id)) continue;
    marker.remove();
    markerNodes.delete(id);
  }
  reviews.forEach(({ id, summary }, index) => {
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
    marker.ariaLabel =
      (sent ? 'Sent review ' : 'Draft ') +
      (index + 1) +
      ': ' +
      summaryText(summary);
    setText(marker, String(index + 1));
    marker.style.left = Math.round(point.x) + 'px';
    marker.style.top = Math.round(point.y) + 'px';
  });
}

function pluginOf(view: Overlay, review: SavedReview) {
  return [...view.tools.keys()].find(({ id }) => id === review.tool);
}

function editSelection(view: Overlay, review: SavedReview) {
  const pending = view.session
    .snapshot()
    ?.session.pending.find(({ id }) => review.id === id);
  const plugin = pluginOf(view, review);
  if (!pending || !plugin) return;
  const selection = view.page.selection(pending);
  if (selection) return { plugin, selection, draft: pending };
}

function updatePanel(
  view: Overlay,
  current: OpenPanel,
  points: ReturnType<Page['inspect']>['points'],
  writable: boolean,
) {
  const { detail, dock, close, field, error, panel, save, session, edit } =
    view;
  const review = 'review' in current ? current.review : undefined;
  const plugin =
    'plugin' in current ? current.plugin : review && pluginOf(view, review);
  panel.toggleAttribute(
    'data-inline',
    'plugin' in current && !!current.cleanup,
  );
  panel.ariaLabel = plugin?.label ?? review?.summary.title ?? 'Review';
  field.ariaLabel = plugin?.view
    ? 'Review comment'
    : (plugin?.label ?? 'Review comment');
  field.hidden = !!review || plugin?.comment === false;
  save.hidden = !!review || !!plugin?.view || field.hidden;
  edit.hidden = !review || !editSelection(view, review);
  edit.disabled = !writable;
  detail.hidden = !review;
  close.disabled = !review && session.busy();
  setText(close, review ? 'Close' : 'Cancel');
  const message = review ? '' : session.error();
  setText(error, message);
  error.hidden = !message;
  field.readOnly = !writable;
  save.disabled = !writable || !field.value.trim();
  if ('plugin' in current) current.updateWriteAvailability?.(writable);

  if (review) setText(detail, summaryText(review.summary));
  const point =
    'review' in current
      ? points.get(current.review.id)
      : current.selection.anchor;
  if (point) placePanel(panel, point, dock.getBoundingClientRect());
  else closePanel(view);
}

function draw(view: Overlay) {
  const { session, active, open, page, tools, hint, panel, composer } = view;
  const owner = session.snapshot()?.session;
  const pending = owner?.pending ?? [];
  const sent = owner?.sent ?? [];
  const reviews = [...pending, ...sent];
  const { points, missing } = page.inspect(pending, sent);
  updateMarkers(view, reviews, pending.length, points);
  const current = open();
  updateComposer(composer, missing, !!current && 'plugin' in current);
  const writable = !writeBlock(session);
  for (const [plugin, control] of tools) {
    control.disabled = !writable || !!current;
    control.ariaPressed = String(active() === plugin && writable && !current);
  }
  hint.hidden = !active() || !writable || !!current;
  panel.hidden = !current;
  if (current) updatePanel(view, current, points, writable);
}

function openEditor(view: Overlay, current: Editor) {
  const { active, field, open, custom, page, on } = view;
  const { plugin, selection, draft } = current;
  active.set(undefined);
  field.value = draft?.summary.comment ?? '';
  open.set(current);
  const context: ViewContext = {
    elements: () => [selection.element],
    draft,
    form: { comment: () => field.value },
    textNode: selection.textNode,
    onWriteAvailability(update) {
      current.updateWriteAvailability = update;
    },
    inline(editor) {
      if (!selection.textNode || current.cleanup) return;
      current.cleanup = page.inline(selection.textNode, editor);
    },
    on,
    submit: (input) => submit(view, current, input),
    cancel: () => closePanel(view),
  };
  const contents = plugin.view?.(context);
  if (contents) {
    const fragment = document.createDocumentFragment();
    fragment.append(...(contents instanceof Node ? [contents] : contents));
    for (const control of fragment.querySelectorAll<HTMLButtonElement>(
      'button:not(.marker)',
    ))
      tooltipAnchor(control);
    custom.append(fragment);
  }
  view.onUpdate();
  if (field.hidden) {
    if (!current.cleanup)
      custom
        .querySelector<HTMLElement>('input,textarea,button')
        ?.focus({ preventScroll: true });
  } else {
    autosize(field);
    view.onUpdate();
    field.focus({ preventScroll: true });
  }
}

function editReview(view: Overlay) {
  const current = view.open();
  if (!current || !('review' in current) || writeBlock(view.session)) return;
  const editor = editSelection(view, current.review);
  if (editor) openEditor(view, editor);
}

function toolButton(plugin: Plugin) {
  const control = button(plugin.label);
  // Plugins supply trusted artwork. Draft values use textContent.
  if (plugin.icon) control.insertAdjacentHTML('afterbegin', plugin.icon);
  return control;
}

export function createOverlay(
  shadow: ShadowRoot,
  plugins: ReadonlyMap<string, Plugin>,
  session: OwnerState,
  page: Page,
  actions: Actions,
) {
  const on = controlEvents(shadow);
  const dock = createElement('div', { className: 'dock' });
  const toolbar = createElement('div', {
    className: 'toolbar',
    role: 'toolbar',
    ariaLabel: 'Humagent tools',
  });
  const tools = new Map(
    [...plugins.values()].map((plugin) => [plugin, toolButton(plugin)]),
  );
  const hint = createElement('span', {
    role: 'status',
    textContent: 'Click an element',
    hidden: true,
  });
  toolbar.append(...Array.from(tools.values(), tooltipAnchor), hint);
  const composer = createComposer(session, on, actions);
  dock.append(toolbar, composer.element);

  const panel = createElement('section', {
    className: 'panel glass-surface',
    role: 'dialog',
    hidden: true,
  });
  const field = createElement('textarea', {
    className: 'feedback-input',
    placeholder: 'Add a comment…',
    rows: 1,
    maxLength: LIMITS.comment,
  });
  const detail = createElement('p', {
    className: 'review-detail',
    hidden: true,
  });
  const custom = createElement('div', { className: 'plugin-view' });
  const error = createElement('p', {
    className: 'error',
    role: 'alert',
    hidden: true,
  });
  const close = button('Cancel');
  const save = button('Save', 'check', 'primary');
  const edit = button('Edit');
  const panelActions = createElement('div', { className: 'actions' });
  panelActions.append(
    tooltipAnchor(close),
    tooltipAnchor(edit),
    tooltipAnchor(save),
  );
  panel.append(field, detail, custom, error, panelActions);

  const markers = createElement('div', { className: 'markers' });
  shadow.append(markers, dock, panel);
  installTooltips(shadow);

  const view: Overlay = {
    session,
    actions,
    page,
    on,
    active: signal(undefined),
    open: signal(undefined),
    dock,
    tools,
    fallback: tools.values().next().value,
    hint,
    composer,
    panel,
    field,
    detail,
    custom,
    error,
    close,
    save,
    edit,
    markers,
    markerNodes: new Map(),
    onUpdate: () => draw(view),
  };
  for (const [plugin, control] of tools)
    on('click', control, () =>
      view.active.set(view.active() === plugin ? undefined : plugin),
    );
  on('click', close, () => closePanel(view));
  on('click', edit, () => editReview(view));
  on('click', save, () => saveComment(view));
  on('input', field, () => {
    autosize(field);
    view.onUpdate();
  });
  on('keydown', field, (event) => commentKey(view, event));
  on('keydown', shadow, (event) => escape(view, event));
  return {
    render: effect(view.onUpdate),
    pluginFor(event: MouseEvent) {
      if (writeBlock(session) || view.open()) return;
      const active = view.active();
      if (event.type === 'click') return active;
      if (!active)
        return [...plugins.values()].find(
          ({ trigger }) => trigger === 'dblclick',
        );
    },
    open: (plugin: Plugin, selection: Selection) =>
      openEditor(view, { plugin, selection }),
  };
}
