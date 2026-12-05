import type { OwnerDraft } from '@humagent/contracts/owner';
import type { Context, MarkerPosition } from '@humagent/contracts/review';
import {
  errorMessage,
  formTool,
  LIMITS,
  REVIEW_LABELS,
} from '@humagent/shared';

import { comment } from '#browser/comment';
import {
  busy,
  confirmBlock,
  confirmInteraction,
  type DraftController,
  type DraftEditor,
  draftIsPending,
  removeDraft,
  TARGET_UNAVAILABLE,
} from '#browser/core/drafts';
import { reviewReplyAction, withdrawAction } from '#browser/core/item-actions';
import type { DraftAvailability, SendFlowView } from '#browser/core/send';
import { type OwnerState, writeBlock } from '#browser/core/session';
import { createElement, isComposing, setText } from '#browser/dom';
import {
  type FieldEntries,
  type FormModel,
  formModel,
} from '#browser/forms/model';
import { pluginApi } from '#browser/page/changes';
import {
  type Page,
  type PageClick,
  type SelectionContext,
} from '#browser/page/page';
import type { Selection } from '#browser/page/targets';
import type {
  ChangeInput,
  DraftInput,
  Plugin,
  ViewContext,
} from '#browser/plugin-api';
import {
  draftForView,
  findReviewItem,
  pluginFailure,
  reviewContentOf,
  type ReviewEntry,
  type ReviewIngress,
  reviewItems,
} from '#browser/reviews';
import { effect, type Signal, signal } from '#browser/signal';

import { createComposer, updateComposer } from './composer';
import {
  autosize,
  button,
  type ControlEvents,
  controlEvents,
  feedbackInput,
  tooltipAnchor,
} from './kit/controls';
import { icon } from './kit/icons';
import { installTooltips } from './kit/tooltips';
import { displayedResponse, summaryText } from './summary';

import pluginViewCss from './plugin-view.css?inline';

const MARGIN = 12;
const GAP = 10;
const EDITABLE = 'input,textarea,select';
const COMMENT_PLACEHOLDER = 'Add a comment…';

/** An open tool editor. Its targets are the selection. */
interface Editor extends DraftEditor {
  form?: FormModel;
  /** Aborts when the view closes. */
  controller?: AbortController;
  cleanup?: () => void;
  inline?: HTMLElement;
  baseline?: string;
  save?: { readonly input: DraftInput | undefined; readonly label: string };
}

type OpenPanel = Editor | { readonly review: ReviewEntry };

/** The open tool editor. A sent review opens read-only, without one. */
function editorOf(view: { readonly open: () => OpenPanel | undefined }) {
  const current = view.open();
  return current && 'plugin' in current ? current : undefined;
}

/** Marker points, the element of each selected target, and the status of each draft. */
type PageInspection = NonNullable<ReturnType<Page['inspect']>>;
const NO_DRAFTS: ReadonlySet<string> = new Set();
const NO_AVAILABILITY: DraftAvailability = {
  missing: NO_DRAFTS,
  hidden: NO_DRAFTS,
  covered: NO_DRAFTS,
  otherPage: NO_DRAFTS,
};
const NO_FIELDS: FieldEntries = new Map();

interface Actions {
  readonly feedback: SendFlowView;
  readonly retry: () => void;
  readonly drafts: DraftController;
}

interface Overlay {
  readonly session: OwnerState;
  readonly actions: Actions;
  readonly page: Page;
  readonly ingress: ReviewIngress;
  readonly on: ControlEvents;
  readonly expanded: Signal<boolean>;
  readonly selection: Signal<SelectionContext | undefined>;
  readonly open: Signal<OpenPanel | undefined>;
  readonly dock: HTMLElement;
  readonly plugins: ReadonlyMap<string, Plugin>;
  readonly tools: ReadonlyMap<string, HTMLButtonElement>;
  readonly boxes: HTMLElement;
  readonly inspection: Signal<PageInspection | undefined>;
  readonly updateTooltip: (control: HTMLElement) => void;
  readonly hint: HTMLElement;
  readonly composer: ReturnType<typeof createComposer>;
  readonly toolbar: HTMLElement;
  readonly count: HTMLElement;
  readonly remove: HTMLButtonElement;
  readonly row: Signal<string | undefined>;
  readonly markerFocus: Signal<string | undefined>;
  cursor?: SelectionContext;
  /** The position of the keyboard cursor among the candidates when the arrow key moved it. */
  cursorAt?: { readonly index: number; readonly count: number };
  restoreFocus?: HTMLElement;
  outsidePress: boolean;
  warned: boolean;
  readonly panel: HTMLElement;
  readonly field: HTMLTextAreaElement;
  readonly custom: {
    readonly host: HTMLElement;
    readonly root: ShadowRoot;
    readonly content: HTMLElement;
    readonly styles: CSSStyleSheet;
  };
  readonly sheets: ReadonlyMap<string, CSSStyleSheet>;
  readonly detail: HTMLParagraphElement;
  readonly reply: HTMLButtonElement;
  readonly withdraw: HTMLButtonElement;
  readonly error: HTMLParagraphElement;
  readonly close: HTMLButtonElement;
  readonly save: HTMLButtonElement;
  readonly markers: HTMLElement;
  readonly markerNodes: Map<string, HTMLButtonElement>;
  rendered?: OpenPanel;
}

function placePanel(
  panel: HTMLElement,
  { x, y }: MarkerPosition,
  dock: DOMRect,
  viewport: { width: number; height: number },
) {
  const width = panel.offsetWidth;
  const left = Math.max(
    MARGIN,
    Math.min(x + GAP, viewport.width - width - MARGIN),
  );
  const below = y + GAP;
  const bottom =
    left + width >= dock.left ? dock.top - GAP : viewport.height - MARGIN;
  panel.style.maxHeight = Math.max(0, bottom - MARGIN) + 'px';
  const height = panel.offsetHeight;
  const top = Math.min(
    bottom - height,
    Math.max(MARGIN, below + height <= bottom ? below : y - height - GAP),
  );
  panel.style.left = Math.round(left) + 'px';
  panel.style.top = Math.round(top) + 'px';
}

function closePanel(view: Overlay, focus = true) {
  const { open, custom, field } = view;
  const current = open();
  if (
    !current ||
    ('plugin' in current &&
      current.submitting &&
      draftIsPending(view.session, current))
  )
    return false;
  open.set(undefined);
  if ('plugin' in current) {
    current.controller?.abort();
    current.cleanup?.();
    view.page.clearPreview(current);
  }
  custom.host.after(field);
  custom.host.hidden = true;
  custom.content.replaceChildren();
  custom.root.adoptedStyleSheets = [custom.styles];
  view.selection.set(undefined);
  view.page.clearHover();
  view.warned = false;
  view.panel.classList.remove('shake');
  if (focus) {
    const control = view.restoreFocus;
    (control?.isConnected && !control.matches(':disabled')
      ? control
      : view.composer.toggle
    ).focus({ preventScroll: true });
  }
  view.restoreFocus = undefined;
  return true;
}

function editorValues(view: Overlay, editor: Editor) {
  let values: unknown;
  try {
    values = editor.form?.values();
  } catch (cause) {
    values = errorMessage(cause);
  }
  return JSON.stringify([
    view.field.value.trim(),
    values,
    editor.inline?.innerText,
    editor.save?.input,
  ]);
}

function dirty(view: Overlay, current: Editor) {
  return (
    !!view.page.proposed(current) ||
    current.baseline !== editorValues(view, current)
  );
}

function selecting(view: Overlay) {
  return view.expanded() && view.session.connection() !== 'stopped';
}

function protectInput(view: Overlay) {
  const current = editorOf(view);
  if (!current) return false;
  if (busy(current)) return true;
  if (!dirty(view, current) || view.warned) return false;
  view.warned = true;
  (current.inline ?? (view.field.hidden ? view.panel : view.field)).focus({
    preventScroll: true,
  });
  view.panel.classList.remove('shake');
  // Restart the short feedback animation on the next guarded edit.
  view.panel.getBoundingClientRect();
  view.panel.classList.add('shake');
  return true;
}

function freezeEditor(view: Overlay, current: Editor) {
  updateEditorSave(view, current);
  const editable = current.inline?.getAttribute('contenteditable');
  if (editable != null)
    current.inline?.setAttribute('contenteditable', 'false');
  return () => {
    updateEditorSave(view, current);
    if (editable != null)
      current.inline?.setAttribute('contenteditable', editable);
  };
}

function confirm(view: Overlay, current: Editor, input: DraftInput = {}) {
  if (view.open() !== current || busy(current)) return Promise.resolve(false);
  const baseline = editorValues(view, current);
  const changes = input.changes ?? view.page.proposed(current);
  return confirmInteraction(
    view.actions.drafts,
    current,
    { ...input, changes },
    {
      active: () => editorOf(view),
      selection: view.selection,
      comment: () => view.field.value,
      data: () => current.form?.values(),
      freeze: () => freezeEditor(view, current),
      accepted: () => {
        view.page.clearPreview(current);
        current.baseline = baseline;
        updatePanel(view);
      },
    },
  );
}

async function confirmAndClose(
  view: Overlay,
  current: Editor,
  input: DraftInput,
) {
  if (
    (await confirm(view, current, input)) &&
    view.open() === current &&
    !dirty(view, current)
  )
    closePanel(view);
}

function preview(
  view: Overlay,
  current: Editor,
  changes: readonly ChangeInput[],
) {
  const selection = view.selection();
  if (view.open() !== current || busy(current) || !selection) return false;
  const fail = (cause: unknown) =>
    current.error.set(pluginFailure(current.plugin.label, cause));
  try {
    current.error.set('');
    view.warned = false;
    const shown = view.page.preview({
      owner: current,
      selection,
      plugin: current.plugin,
      changes,
      fail,
      draft: current.draft,
    });
    if (!shown && !current.error()) current.error.set(TARGET_UNAVAILABLE);
    updateEditorSave(view, current);
    return shown;
  } catch (cause) {
    fail(cause);
    return false;
  }
}

function editorSaveState(view: Overlay, current: Editor) {
  const comment = current.plugin.comment !== false;
  const visible = !!(current.save || current.form || comment);
  const label =
    (current.replyTarget ? 'Reply' : current.save?.label) ||
    (view.session.feedbackMode() === 'live' ? 'Confirm and send' : 'Save');
  let input: DraftInput | undefined;
  if (
    !busy(current) &&
    (draftIsPending(view.session, current) || !!current.confirmation) &&
    !confirmBlock(view.session, view.selection()) &&
    (!current.draft || dirty(view, current))
  ) {
    if (current.save) input = current.save.input;
    else if (current.form || (comment && view.field.value.trim())) input = {};
  }
  return { visible, label, input };
}

function saveEditor(view: Overlay, event?: Event) {
  const current = editorOf(view);
  if (!current) return;
  const { visible, input } = editorSaveState(view, current);
  if (!visible) return;
  if (
    event &&
    (!(event instanceof KeyboardEvent) ||
      isComposing(event) ||
      event.key !== 'Enter' ||
      event.shiftKey)
  )
    return;
  event?.preventDefault();
  if (input) confirmAndClose(view, current, input);
}

function setExpanded(view: Overlay, expanded: boolean) {
  if (protectInput(view)) return;
  if (view.open()) closePanel(view, false);
  clearCursor(view);
  view.page.clearHover();
  view.row.set(undefined);
  view.expanded.set(expanded);
  view.composer.toggle.focus({ preventScroll: true });
}

function isEditable(target: EventTarget | undefined) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches(EDITABLE))
  );
}

function stopKey(event: KeyboardEvent) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

function clearCursor(view: Overlay) {
  view.cursor = undefined;
  view.cursorAt = undefined;
  view.hint.hidden = true;
}

const ARROWS = new Map([
  ['ArrowDown', 1],
  ['ArrowRight', 1],
  ['ArrowUp', -1],
  ['ArrowLeft', -1],
]);

function keyCommand(view: Overlay, event: KeyboardEvent) {
  if (isComposing(event)) return;
  if (event.key === 'Escape') {
    if (view.open()) closePanel(view);
    else if (view.cursor) {
      clearCursor(view);
      view.page.clearHover();
      updateBoxes(view);
    } else {
      if (!view.expanded()) return;
      setExpanded(view, false);
    }
    return stopKey(event);
  }
  const origin = event.composedPath()[0];
  if (isEditable(origin)) return;
  if (
    event.code === 'KeyS' &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  ) {
    setExpanded(view, !view.expanded());
    return stopKey(event);
  }
  if (
    !selecting(view) ||
    view.open() ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  const direction = ARROWS.get(event.key);
  if (
    direction !== undefined &&
    (!(origin instanceof Node) ||
      !view.composer.element.contains(origin) ||
      origin === view.composer.toggle)
  ) {
    const candidates = view.page.candidates();
    if (!candidates.length) return;
    const [element] = view.cursor ? view.page.elements(view.cursor) : [];
    const current = element ? candidates.indexOf(element) : -1;
    const index =
      current < 0 && direction < 0
        ? candidates.length - 1
        : (current + direction + candidates.length) % candidates.length;
    const picked = view.page.keyboardPick(candidates[index]!);
    if (!picked) return;
    view.cursor = captureSelection(view.page.route.context(), [picked]);
    view.cursorAt = { index, count: candidates.length };
    picked.element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    updatePage(view, true);
    return stopKey(event);
  }
  if (
    event.key === 'Enter' &&
    view.cursor &&
    !writeBlock(view.session) &&
    (origin === view.composer.toggle ||
      !event.composedPath().includes(view.composer.element))
  ) {
    const { context, selections } = view.cursor;
    const [element] = view.page.elements(view.cursor);
    if (!element || !view.page.isKeyboardTarget(element)) {
      clearCursor(view);
      updateBoxes(view);
      return;
    }
    pick(
      view,
      { action: 'select', add: false },
      { ...selections[0]!, element },
      context,
    );
    return stopKey(event);
  }
}

function fits({ target = 'element' }: Plugin, selected: number, text: boolean) {
  if (target === 'text') return selected === 1 && text;
  if (target === 'element') return selected === 1;
  return selected > 0;
}

const STOP: PageClick = { action: 'stop' };
const KEEP_DEFAULT: PageClick = { action: 'stop', allowDefault: true };
const RANGE: PageClick = { action: 'range' };

function defaultPill(
  view: Overlay,
  current: OpenPanel | undefined,
): current is Editor {
  return (
    !!current &&
    'plugin' in current &&
    current.plugin === comment &&
    !current.draft &&
    !!view.selection()?.selections.length &&
    !view.selection()?.invalidated
  );
}

function clickFor(
  view: Overlay,
  event: MouseEvent,
  targetable: boolean,
  ui: Element | null,
): PageClick | undefined {
  const select = selecting(view);
  const blocked = select ? STOP : undefined;
  const current = view.open();
  if (
    event.type === 'pointerdown' ||
    (event.type === 'click' && event.detail === 0)
  )
    view.outsidePress = false;
  if (view.outsidePress) return STOP;
  if (ui) {
    if (editorOf(view)?.inline === ui) return select ? KEEP_DEFAULT : undefined;
    if (
      !current ||
      event.button !== 0 ||
      event.composedPath().includes(view.panel) ||
      (event.type !== 'pointerdown' && event.type !== 'mousedown')
    )
      return;
    const editor = editorOf(view);
    const guarded = !!editor && (busy(editor) || dirty(view, editor));
    if (!protectInput(view)) closePanel(view, false);
    if (guarded) {
      view.outsidePress = true;
      return STOP;
    }
    return;
  }
  if (event.button !== 0) return blocked;
  const extend =
    select &&
    event.shiftKey &&
    defaultPill(view, current) &&
    !current.submitting;
  const cleanPick =
    select &&
    defaultPill(view, current) &&
    !dirty(view, current) &&
    !current.submitting &&
    !current.deleting &&
    view.selection()?.selections.at(-1)?.element === event.target;
  // Only mousedown has the browser's click count. Keep that event available.
  if (
    event instanceof PointerEvent &&
    event.type === 'pointerdown' &&
    event.pointerType === 'mouse' &&
    cleanPick &&
    !extend
  )
    return KEEP_DEFAULT;
  if (
    (event.type === 'pointerdown' ||
      (event.type === 'mousedown' && !(cleanPick && event.detail === 2))) &&
    current &&
    !extend
  ) {
    view.outsidePress = true;
    if (!protectInput(view)) closePanel(view);
    return STOP;
  }
  if (!targetable) return blocked;
  const writable = !writeBlock(view.session);
  if (event.type === 'dblclick') {
    const plugin =
      writable &&
      !event.shiftKey &&
      (!current || cleanPick) &&
      [...view.plugins.values()].find((tool) => tool.trigger === 'dblclick');
    return plugin ? { action: 'open', plugin, block: select } : blocked;
  }
  if (
    (event.type === 'pointerdown' || event.type === 'mousedown') &&
    select &&
    !current &&
    writable &&
    !event.shiftKey
  )
    return RANGE;
  if (
    event.type === 'mouseup' &&
    select &&
    !current &&
    writable &&
    !event.shiftKey
  )
    return { action: 'select', add: false, rangeOnly: true };
  if (event.type !== 'click' || !select || !writable) return blocked;
  if (current && !extend) return STOP;
  return { action: 'select', add: event.shiftKey };
}

/** While Shift is held, presses pass through the comment editor to add the element below it. */
function passThrough(view: Overlay, event: Event) {
  const shift = event instanceof KeyboardEvent && event.shiftKey;
  view.panel.toggleAttribute(
    'data-pass-through',
    shift && selecting(view) && defaultPill(view, view.open()),
  );
}

/** Find the picked element in the selection by the element of each target now. */
function selectedIndex(view: Overlay, picked: Selection) {
  return view.page.elements(view.selection()).indexOf(picked.element);
}

function clearSelectionOnRouteChange(view: Overlay, destination: string) {
  const editing = view.selection();
  const selection = editing ?? view.cursor;
  if (
    !selection ||
    selection.invalidated ||
    selection.context.page === destination
  )
    return;
  clearCursor(view);
  if (!editing) return;
  // Keep the editor and its input open, but invalidate its targets.
  view.selection.set(
    editorOf(view) ? { ...selection, invalidated: true } : undefined,
  );
}

function captureSelection(
  context: Context,
  selections: readonly Selection[],
): SelectionContext {
  return { context, selections };
}

function pick(
  view: Overlay,
  click: PageClick,
  picked: Selection,
  context: Context,
) {
  if (
    context.page !== view.page.route.address() ||
    click.action === 'stop' ||
    click.action === 'range'
  )
    return;
  clearCursor(view);
  const current = view.open();
  if (click.action === 'select' && click.add && defaultPill(view, current)) {
    const selection = view.selection()!;
    const index = selectedIndex(view, picked);
    const selections =
      index < 0
        ? [...selection.selections, picked]
        : selection.selections.toSpliced(index, 1);
    if (selections.length) view.selection.set({ ...selection, selections });
    else if (!protectInput(view)) closePanel(view);
    return;
  }
  const plugin = click.action === 'open' ? click.plugin : comment;
  if (!fits(plugin, 1, !!picked.textNode)) return;
  if (current && (protectInput(view) || !closePanel(view, false))) return;
  openEditor(
    view,
    { plugin, error: signal('') },
    captureSelection(context, [picked]),
  );
}

function useTool(view: Overlay, plugin: Plugin) {
  const current = view.open();
  const selection = view.selection();
  if (
    !current ||
    !('plugin' in current) ||
    current.plugin === plugin ||
    !selection ||
    protectInput(view)
  )
    return;
  const source = view.restoreFocus;
  if (!closePanel(view, false)) return;
  view.restoreFocus = source;
  openEditor(view, { plugin, error: signal('') }, selection);
}

function openReview(view: Overlay, id: string, source: HTMLElement) {
  const artifact = view.session.snapshot()?.artifact;
  const review =
    artifact?.pending.find((item) => item.id === id) ??
    findReviewItem(artifact, id);
  if (!review || protectInput(view)) return;
  if (view.open() && !closePanel(view, false)) return;
  view.restoreFocus = source;
  const edit = !writeBlock(view.session) && editSelection(view, review);
  if (edit) {
    edit.selection.selections[0]?.element.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    });
    openEditor(view, edit.editor, edit.selection);
  } else view.open.set({ review });
}

function updateMarkers(
  view: Overlay,
  reviews: readonly ReviewEntry[],
  pendingCount: number,
  points: PageInspection['points'],
) {
  const { markerNodes, markers, on } = view;
  for (const [id, marker] of markerNodes) {
    if (points.has(id)) continue;
    marker.remove();
    markerNodes.delete(id);
    // A removed marker gets no blur event, so it stops highlighting here.
    if (view.markerFocus() === id) view.markerFocus.set(undefined);
  }
  reviews.forEach((review, index) => {
    const { id } = review;
    const { tool, summary } = reviewContentOf(review);
    const point = points.get(id);
    if (!point) return;
    let marker = markerNodes.get(id);
    if (!marker) {
      marker = button('', undefined, 'marker glass-surface');
      marker.dataset.reviewId = id;
      markerNodes.set(id, marker);
      markers.append(marker);
      const control = marker;
      on('click', control, () => openReview(view, id, control));
      // A marker that is pointed at or focused highlights its draft.
      const point = () =>
        view.markerFocus.set(
          control.matches(':hover, :focus') ? id : undefined,
        );
      for (const type of ['pointerenter', 'pointerleave', 'focus', 'blur'])
        control.addEventListener(type, point);
    }
    const sent = index >= pendingCount;
    marker.dataset.sent = String(sent);
    const outcomeLabel =
      'state' in review ? REVIEW_LABELS[review.state.kind] : '';
    marker.dataset.outcome = outcomeLabel;
    const label = `Review ${index + 1}: ${toolLabel(view, tool)}${outcomeLabel ? ' · ' + outcomeLabel : ''}`;
    marker.ariaDescription = summaryText(summary);
    setText(marker, String(index + 1));
    marker.style.left = Math.round(point.x) + 'px';
    marker.style.top = Math.round(point.y) + 'px';
    if (marker.ariaLabel !== label) {
      marker.ariaLabel = label;
      view.updateTooltip(marker);
    }
  });
}

function canEditReview(view: Overlay, plugin: Plugin, draft: OwnerDraft) {
  const targets = draft.targets.length;
  return (
    fits(plugin, targets, plugin.target === 'text') &&
    view.ingress.editable(draft)
  );
}

function editSelection(view: Overlay, review: ReviewEntry) {
  const artifact = view.session.snapshot()?.artifact;
  const draft = artifact?.pending.find(({ id }) => review.id === id);
  const plugin = draft && view.plugins.get(draft.tool);
  if (!artifact || !draft || !plugin || !canEditReview(view, plugin, draft))
    return;
  const selections = view.page.selections(
    draft,
    artifact.pending,
    reviewItems(artifact),
    plugin.target === 'text',
  );
  if (selections)
    return {
      editor: { plugin, draft, error: signal('') },
      selection: captureSelection(draft.context, selections),
    };
}

function replyToReview(view: Overlay) {
  const current = view.open();
  if (!current || !('review' in current) || writeBlock(view.session)) return;
  const context = view.page.route.context();
  const review = findReviewItem(
    view.session.snapshot()?.artifact,
    current.review.id,
  );
  const action = reviewReplyAction(review, context.page);
  if (!action) return;
  const selections =
    action.kind === 'related'
      ? action.review.content.targets.length
        ? view.page.relatedSelections(action.review)
        : []
      : undefined;
  if (action.kind === 'related' && !selections) {
    view.session.error.set(TARGET_UNAVAILABLE);
    return;
  }
  const source = view.restoreFocus;
  if (!closePanel(view, false)) return;
  view.restoreFocus = source;
  const error = signal('');
  if (action.kind === 'reply')
    openEditor(view, { plugin: comment, replyTarget: action.target, error });
  else if (selections)
    openEditor(
      view,
      { plugin: comment, relatedTo: action.review.id, error },
      captureSelection(context, selections),
    );
}

function dockPoint({ dock, panel }: Overlay): MarkerPosition {
  const { right, top } = dock.getBoundingClientRect();
  return { x: right - panel.offsetWidth - GAP, y: top - GAP };
}

function panelPoint(view: Overlay, current: OpenPanel) {
  if ('review' in current)
    return view.inspection()?.points.get(current.review.id) ?? dockPoint(view);
  const selection = view.selection()?.selections.at(-1);
  const element = view.inspection()?.selected.at(-1);
  if (!selection || !element?.isConnected) return dockPoint(view);
  return view.page.pillPoint(element, selection);
}

function placeOpenPanel(view: Overlay) {
  const current = view.open();
  if (!current || view.panel.hidden) return;
  const point = panelPoint(view, current);
  if (point)
    placePanel(
      view.panel,
      point,
      view.dock.getBoundingClientRect(),
      view.page.viewport(),
    );
}

function updateEditorSave(view: Overlay, current: Editor) {
  const { save } = view;
  const { visible, label, input } = editorSaveState(view, current);
  save.hidden = !visible;
  save.disabled = !input;
  // A new draft shows the check icon. A saved one, or another label, shows text.
  const text = label !== 'Save' || !!current.draft;
  if (save.ariaLabel === label && save.dataset.text === String(text)) return;
  save.ariaLabel = label;
  save.dataset.text = String(text);
  if (text) setText(save, label);
  else save.innerHTML = icon('check');
}

function toolLabel(view: Overlay, id: string) {
  return (
    view.plugins.get(id)?.label ?? (id === formTool.id ? formTool.label : id)
  );
}

function updatePanel(view: Overlay) {
  const { detail, close, field, error, panel, save, session, remove, count } =
    view;
  const current = view.open();
  const opening = current !== view.rendered;
  view.rendered = current;
  panel.hidden = !current;
  if (!current) return;
  let focus: HTMLElement | undefined;
  const selection = view.selection();
  const selected = selection?.selections.length ?? 0;
  const text = !!selection?.selections[0]?.textNode;
  const editing = 'plugin' in current;
  const blocked = writeBlock(session);
  view.toolbar.hidden = !editing || !selected || !!current.draft;
  count.hidden = selected < 2;
  setText(count, `${selected} selected`);
  for (const [id, control] of view.tools) {
    const plugin = view.plugins.get(id)!;
    control.hidden = !fits(plugin, selected, text);
    control.ariaPressed = String(editing && current.plugin === plugin);
    control.disabled = !!blocked;
  }
  panel.toggleAttribute('data-inline', editing && !!current.cleanup);
  panel.toggleAttribute('data-readonly', !editing);
  panel.toggleAttribute('data-draft', editing && !!current.draft);
  close.ariaLabel = editing ? 'Cancel' : 'Close';
  close.disabled = editing && !!(current.submitting || current.deleting);
  remove.hidden = !editing || !current.draft;
  remove.disabled = !!blocked;
  detail.hidden = editing;
  const accepted = editing
    ? undefined
    : findReviewItem(session.snapshot()?.artifact, current.review.id);
  view.reply.hidden = !accepted;
  const action = reviewReplyAction(accepted, view.page.route.address());
  view.reply.disabled = !!blocked || !action;
  setText(view.reply, action?.kind === 'reply' ? 'Reply' : 'Reply with review');
  view.withdraw.hidden = !accepted?.withdrawable;
  view.withdraw.disabled = !!blocked;
  if (!editing) {
    const { review } = current;
    const { tool, summary } = reviewContentOf(review);
    panel.ariaLabel = toolLabel(view, tool);
    field.hidden = true;
    save.hidden = true;
    const label =
      'state' in review ? REVIEW_LABELS[review.state.kind] : undefined;
    const response = 'state' in review ? displayedResponse(review) : undefined;
    setText(
      detail,
      [label, response, summaryText(summary)].filter(Boolean).join('\n'),
    );
    error.hidden = true;
    focus = close;
  } else {
    const { plugin } = current;
    panel.ariaLabel = current.draft ? 'Edit ' + plugin.label : plugin.label;
    field.ariaLabel =
      plugin.view || current.form ? 'Review comment' : plugin.label;
    field.placeholder = current.inline
      ? 'Add an optional comment…'
      : COMMENT_PLACEHOLDER;
    field.hidden = plugin.comment === false;
    field.readOnly =
      !!blocked ||
      !!selection?.invalidated ||
      (!draftIsPending(view.session, current) &&
        current.confirmation?.intent !== 'publish');
    updateEditorSave(view, current);
    const message = selection?.invalidated
      ? TARGET_UNAVAILABLE
      : current.error() ||
        (current.submitting || session.connection() !== 'connected'
          ? blocked
          : '') ||
        '';
    setText(error, message);
    error.hidden = !message;
    if (opening && !current.inline) {
      const firstField = view.custom.content.querySelector<HTMLElement>(
        'input,select,textarea,button',
      );
      focus =
        (current.form ? firstField : null) ??
        (!field.hidden ? field : (firstField ?? close));
    }
  }
  if (!field.hidden) autosize(field);
  placeOpenPanel(view);
  if (opening) focus?.focus({ preventScroll: true });
}

function updateBoxes(view: Overlay) {
  const { boxes, inspection } = view;
  const highlighted = view.row() ?? view.markerFocus();
  const current = view.open();
  const opened =
    current && ('review' in current ? current.review.id : current.draft?.id);
  view.page.highlight(highlighted);
  for (const [id, marker] of view.markerNodes) {
    marker.toggleAttribute('data-highlighted', highlighted === id);
    marker.ariaExpanded = String(opened === id);
  }
  const target =
    selecting(view) && !current && !view.cursor
      ? view.page.hovered()
      : undefined;
  const selected = new Set([
    ...(view.selection() || view.cursor ? (inspection()?.selected ?? []) : []),
    ...(highlighted ? view.page.reviewElements(highlighted) : []),
    target,
  ]);
  selected.delete(undefined);
  const rects = Array.from(
    selected,
    (element) => element?.isConnected && element.getBoundingClientRect(),
  );

  while (boxes.children.length > rects.length) boxes.lastElementChild?.remove();
  for (const [index, rect] of rects.entries()) {
    const box =
      boxes.children[index] ??
      boxes.appendChild(createElement('div', { className: 'selection-box' }));
    if (!(box instanceof HTMLElement)) continue;
    box.hidden = !rect || !(rect.width || rect.height);
    if (!rect) continue;
    const { left, top, width, height } = rect;
    box.style.left = Math.round(left) + 'px';
    box.style.top = Math.round(top) + 'px';
    box.style.width = Math.round(width) + 'px';
    box.style.height = Math.round(height) + 'px';
  }
}

function updatePage(view: Overlay, measure: boolean) {
  const artifact = view.session.snapshot()?.artifact;
  const pending = artifact?.pending ?? [];
  const sent = reviewItems(artifact);
  if (view.cursor && !selecting(view)) clearCursor(view);
  const editor = view.open();
  if (editor && 'plugin' in editor) {
    const review = sent.find(({ id }) => id === editor.draft?.id);
    if (review && !editor.confirmation && !dirty(view, editor)) {
      const source = view.restoreFocus;
      if (closePanel(view, false)) {
        view.restoreFocus = source;
        view.open.set({ review });
      }
    }
  }
  const inspection =
    view.page.inspect(
      pending,
      sent,
      view.selection() ?? view.cursor,
      measure,
    ) ?? view.inspection();
  if (!inspection) return;
  const { points, selected } = inspection;
  if (view.cursor) {
    const [element] = selected;
    const at = view.cursorAt;
    if (!at || !element || !view.page.isKeyboardTarget(element))
      clearCursor(view);
    else {
      setText(
        view.hint,
        `Element ${at.index + 1} of ${at.count}. Arrow keys move. Enter opens a review. Escape exits.`,
      );
      view.hint.hidden = false;
    }
  }
  const current = view.open();
  if (current && 'review' in current) {
    const review = [...pending, ...sent].find(
      ({ id }) => id === current.review.id,
    );
    if (!review) closePanel(view);
    else if (current.review !== review) view.open.set({ review });
  }
  updateMarkers(view, [...pending, ...sent], pending.length, points);
  // The bar can resize before the pill measures it.
  view.inspection.set(inspection);
}

function openEditor(
  view: Overlay,
  current: Editor,
  captured?: SelectionContext,
) {
  const { field, open, custom, page } = view;
  const selection =
    captured ??
    (current.replyTarget
      ? undefined
      : captureSelection(
          current.draft
            ? reviewContentOf(current.draft).context
            : page.route.context(),
          [],
        ));
  if (
    selection &&
    (selection.invalidated || selection.context.page !== page.route.address())
  )
    return;
  const { content, host, root, styles } = custom;
  const { plugin, draft } = current;
  view.warned = false;
  view.session.error.set('');
  view.selection.set(selection);
  const saved = draft && reviewContentOf(draft);
  field.value = saved?.summary.comment ?? '';
  const sheet = view.sheets.get(plugin.id);
  root.adoptedStyleSheets = sheet ? [styles, sheet] : [styles];
  const controller = new AbortController();
  current.controller = controller;
  const fields = view.ingress.fields(plugin);
  const form = formModel(
    content.ownerDocument,
    fields ?? NO_FIELDS,
    saved?.data,
    () => (plugin.comment === false ? undefined : field),
    controller.signal,
  );
  if (fields) current.form = form;
  open.set(current);
  let failure = view.ingress.failure(plugin);
  if (!failure && selection)
    try {
      renderView(view, current, form, selection);
    } catch (cause) {
      failure = pluginFailure(plugin.label, cause);
    }
  if (open() !== current) return;
  if (failure) {
    // The panel shows the error. Save stays disabled, and Cancel still closes the view.
    current.cleanup?.();
    controller.abort();
    page.clearPreview(current);
    current.cleanup = undefined;
    current.inline = undefined;
    current.form = undefined;
    content.replaceChildren();
    current.save = { input: undefined, label: 'Save' };
    current.error.set(failure);
  }
  host.hidden = !content.hasChildNodes();
  current.baseline = editorValues(view, current);
}

/** Render the plugin's fields or view into the panel. Plugin code can throw. */
function renderView(
  view: Overlay,
  current: Editor,
  form: FormModel,
  selection: SelectionContext,
) {
  const { field, custom, page } = view;
  const { content, host } = custom;
  const { plugin } = current;
  const [first] = selection.selections;
  const fields = view.ingress.fields(plugin);
  if (!plugin.view && fields)
    content.append(...Array.from(fields.keys(), form.view.field));
  const contents = plugin.view?.({
    api: pluginApi,
    elements() {
      if (view.open() !== current) return [];
      const elements = page.elements(view.selection());
      return elements.every((element) => element !== undefined) ? elements : [];
    },
    get draft() {
      return current.draft && draftForView(current.draft);
    },
    form: form.view,
    signal: current.controller!.signal,
    textNode: first?.textNode,
    inline(editor) {
      if (!first?.textNode || current.cleanup || view.open() !== current)
        return;
      current.inline = editor;
      current.cleanup = page.inline(first.textNode, editor);
      editor.addEventListener(
        'input',
        () => {
          view.warned = false;
        },
        { signal: current.controller!.signal },
      );
    },
    setConfirm(input, label = '') {
      if (view.open() !== current) return;
      current.save = { input, label };
      if (view.rendered === current) updateEditorSave(view, current);
    },
    preview: (changes) => preview(view, current, changes),
    confirm: (input) => confirm(view, current, input),
    cancel() {
      if (view.open() !== current || busy(current)) return;
      page.clearPreview(current);
      current.error.set('');
      updateEditorSave(view, current);
    },
    close() {
      if (view.open() === current) closePanel(view);
    },
  } satisfies ViewContext);
  if (contents && view.open() === current) {
    const fragment = document.createDocumentFragment();
    fragment.append(...(contents instanceof Node ? [contents] : contents));
    // Keep the comment in the overlay's style tree and project it into the layout.
    // Trusted plugin CSS can still override the comment with ::slotted(*) and !important.
    if (fragment.contains(field)) {
      field.replaceWith(document.createElement('slot'));
      host.append(field);
    }
    for (const control of fragment.querySelectorAll<HTMLButtonElement>(
      'button:not(.marker)',
    ))
      tooltipAnchor(control);
    content.append(fragment);
  }
}

function updateComment(view: Overlay) {
  const current = editorOf(view);
  if (!current) return;
  view.warned = false;
  autosize(view.field);
  updateEditorSave(view, current);
  placeOpenPanel(view);
}

function deleteReview(view: Overlay, draft: OwnerDraft) {
  removeDraft(
    view.actions.drafts,
    draft,
    () => editorOf(view),
    () => closePanel(view),
  );
}

/** A tool without an icon shows the first letter of its label, so it never looks like another tool. */
function toolButton(plugin: Plugin) {
  const control = button('', undefined, 'compact-icon');
  control.ariaLabel = plugin.label;
  if (plugin.icon) control.insertAdjacentHTML('afterbegin', plugin.icon);
  else
    control.append(
      createElement('span', {
        className: 'tool-letter',
        textContent: plugin.label.trim().charAt(0).toUpperCase(),
      }),
    );
  return control;
}

export function createOverlay(
  shadow: ShadowRoot,
  plugins: ReadonlyMap<string, Plugin>,
  session: OwnerState,
  page: Page,
  ingress: ReviewIngress,
  sheets: ReadonlyMap<string, CSSStyleSheet>,
  actions: Actions,
) {
  const on = controlEvents(shadow);
  const tools = new Map(
    Array.from(plugins, ([id, plugin]) => [id, toolButton(plugin)]),
  );
  const hint = createElement('span', {
    role: 'status',
    className: 'keyboard-hint',
    hidden: true,
  });
  const withdrawItem = withdrawAction(actions.drafts.session);
  const composer = createComposer(shadow, session, on, {
    ...actions,
    clearCompleted: actions.drafts.session.clearCompleted,
    setFeedbackMode: actions.drafts.session.setFeedbackMode,
    withdraw: withdrawItem,
    delete: (draft) => {
      deleteReview(view, draft);
    },
    open: (id, source) => openReview(view, id, source),
    editable: (draft) => {
      const plugin = plugins.get(draft.tool);
      return (
        !!plugin && canEditReview(view, plugin, draft) && !writeBlock(session)
      );
    },
    highlight: (id) => view.row.set(id),
    toolLabel: (id) => toolLabel(view, id),
    toggle: () => setExpanded(view, !view.expanded()),
  });
  const dock = composer.element;
  const toolbar = createElement('div', {
    className: 'toolbar',
    role: 'toolbar',
    ariaLabel: 'Humagent tools',
  });
  const count = createElement('span', { className: 'selection-count' });
  toolbar.append(...Array.from(tools.values(), tooltipAnchor), count);

  const panel = createElement('section', {
    className: 'panel glass-surface',
    role: 'dialog',
    tabIndex: -1,
    hidden: true,
  });
  const field = feedbackInput(LIMITS.comment, COMMENT_PLACEHOLDER);
  field.dataset.humagentHostControl = '';
  const detail = createElement('p', {
    className: 'review-detail',
    hidden: true,
  });
  const host = createElement('div', { className: 'plugin-host', hidden: true });
  const root = host.attachShadow({ mode: 'open' });
  const styles = new CSSStyleSheet();
  styles.replaceSync(pluginViewCss);
  const content = createElement('div', { className: 'plugin-view' });
  root.append(content);
  const error = createElement('p', {
    className: 'error',
    role: 'alert',
    hidden: true,
  });
  const reply = button('Reply with review');
  const withdraw = button('Withdraw');
  const close = button('', 'close', 'pill-close compact-icon');
  const save = button('', 'check', 'pill-save round-icon primary');
  const remove = button('', 'trash', 'pill-delete compact-icon');
  remove.ariaLabel = 'Delete draft';
  const panelActions = createElement('div', { className: 'pill-actions' });
  panelActions.append(
    tooltipAnchor(remove),
    tooltipAnchor(reply),
    tooltipAnchor(withdraw),
    tooltipAnchor(close),
    tooltipAnchor(save),
  );
  panel.append(toolbar, host, field, detail, panelActions, error);

  const markers = createElement('div', { className: 'markers' });
  const boxes = createElement('div', { className: 'boxes' });
  shadow.append(boxes, markers, dock, panel, hint);
  const updateTooltip = installTooltips(
    shadow,
    (control) => control.parentElement === markers,
    (control) => (control.closest('.composer-controls') ? dock : null),
  );

  const view: Overlay = {
    session,
    actions,
    page,
    ingress,
    on,
    expanded: signal(false),
    selection: signal<SelectionContext | undefined>(undefined),
    open: signal(undefined),
    dock,
    plugins,
    tools,
    boxes,
    inspection: signal(undefined),
    updateTooltip,
    hint,
    composer,
    toolbar,
    count,
    remove,
    row: signal(undefined),
    markerFocus: signal(undefined),
    outsidePress: false,
    warned: false,
    panel,
    field,
    detail,
    reply,
    withdraw,
    custom: { host, root, content, styles },
    sheets,
    error,
    close,
    save,
    markers,
    markerNodes: new Map(),
  };
  for (const [id, control] of tools) {
    const plugin = plugins.get(id)!;
    on('click', control, () => useTool(view, plugin));
  }
  panel.addEventListener('animationend', (event) => {
    if (event.animationName === 'shake') panel.classList.remove('shake');
  });
  on('click', close, () => closePanel(view));
  on('click', reply, () => replyToReview(view));
  on('click', withdraw, () => {
    const current = view.open();
    if (current && 'review' in current) withdrawItem(current.review.id);
  });
  on('click', remove, () => {
    const draft = editorOf(view)?.draft;
    if (draft && !('state' in draft)) deleteReview(view, draft);
  });
  on('click', save, () => saveEditor(view));
  on('input', panel, () => updateComment(view));
  on('keydown', field, (event) => saveEditor(view, event));
  for (const type of ['keydown', 'keyup', 'blur'])
    window.addEventListener(type, (event) => passThrough(view, event), true);
  page.route.watch((destination) => {
    clearSelectionOnRouteChange(view, destination);
    const current = view.open();
    if (current && 'review' in current) updatePanel(view);
  });
  effect(() => updatePage(view, false));
  effect(() => updateBoxes(view));
  effect(() => {
    updateComposer(
      composer,
      view.inspection() ?? NO_AVAILABILITY,
      view.expanded(),
      updateTooltip,
    );
  });
  effect(() => updatePanel(view));
  const resize = new ResizeObserver(() => placeOpenPanel(view));
  resize.observe(panel);
  resize.observe(dock);
  window.addEventListener('resize', () => placeOpenPanel(view));
  // Leaving the page also closes the view for its plugin.
  window.addEventListener('pagehide', () =>
    editorOf(view)?.controller?.abort(),
  );
  return {
    renderPage() {
      updatePage(view, true);
      const viewport = page.viewport();
      dock.style.setProperty(
        '--page-right',
        Math.max(0, innerWidth - viewport.width) + 'px',
      );
      dock.style.setProperty(
        '--page-bottom',
        Math.max(0, innerHeight - viewport.height) + 'px',
      );
      updateBoxes(view);
      placeOpenPanel(view);
    },
    movePointer() {
      if (view.cursor) clearCursor(view);
      updateBoxes(view);
    },
    /** The drafts that the latest page inspection did not find. */
    missing: () => view.inspection()?.missing ?? NO_DRAFTS,
    /** Whether the instruction holds text that IME composition has not committed yet. */
    composing: () => view.composer.composing,
    /** Whether a tool editor is open. Effects can depend on it. */
    editing: () => !!editorOf(view),
    dirty() {
      const current = editorOf(view);
      return !!current && (dirty(view, current) || !!current.submitting);
    },
    clickFor: (event: MouseEvent, targetable: boolean, ui: Element | null) =>
      clickFor(view, event, targetable, ui),
    keyCommand: (event: KeyboardEvent) => keyCommand(view, event),
    pick: (click: PageClick, picked: Selection, context: Context) =>
      pick(view, click, picked, context),
  };
}
