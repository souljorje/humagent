import { createElement, isComposing, setText } from '@/client/dom';
import { effect, type Signal, signal } from '@/client/signal';
import type { DraftInput, Plugin, ViewContext } from '@/plugin-api';
import type { Context, SavedReview } from '@/session';
import { errorMessage } from '@/shared/errors';
import { LIMITS } from '@/shared/limits';
import type { MarkerPosition } from '@/shared/marker';

import type { DraftAvailability, SendFlowView } from '../core/send';
import { type OwnerState, writeBlock } from '../core/session';
import { type FieldEntries, type FormModel, formModel } from '../forms/model';
import { pluginApi } from '../page/changes';
import type { Page, PageClick, SelectionContext } from '../page/page';
import type { Selection } from '../page/targets';
import { draftForView, type ReviewIngress } from '../reviews';
import { createComposer, dismissEnd, updateComposer } from './composer';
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
import { summaryText } from './summary';

import pluginViewCss from './plugin-view.css?inline';

const MARGIN = 12;
const TARGET_UNAVAILABLE =
  'Target unavailable. Cancel this edit and inspect the page.';
const GAP = 10;
/** The built-in tool of a general comment. */
const GENERAL_TOOL = 'comment';
const EDITABLE = 'input,textarea,select';

/** Browse passes page clicks through. Select takes each primary click to select. */

/** An open tool editor. Its targets are the selection. A general comment has none. */
interface Editor {
  readonly plugin: Plugin;
  readonly draft?: SavedReview;
  readonly error: Signal<string>;
  form?: FormModel;
  cleanup?: () => void;
  inline?: HTMLElement;
  submitting?: boolean;
  baseline?: string;
  deleting?: boolean;
  save?: { readonly input: DraftInput | undefined; readonly label: string };
}

type OpenPanel = Editor | { readonly review: SavedReview };
interface PageInspection {
  readonly points: ReadonlyMap<string, MarkerPosition>;
  /** The element of each selected target, found again by the target rule. */
  readonly selected: readonly (Element | undefined)[];
}
const NO_DRAFTS: ReadonlySet<string> = new Set();
const NO_FIELDS: FieldEntries = new Map();

interface Actions {
  readonly feedback: SendFlowView;
  readonly retry: () => void;
  readonly delete: (id: string) => Promise<boolean>;

  readonly save: (
    plugin: Plugin,
    selection: SelectionContext | undefined,
    input: DraftInput,
    draft?: SavedReview,
  ) => Promise<boolean>;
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
  readonly availability: Signal<DraftAvailability>;
  readonly updateTooltip: (control: HTMLElement) => void;
  readonly hint: HTMLElement;
  readonly composer: ReturnType<typeof createComposer>;
  readonly toolbar: HTMLElement;
  readonly count: HTMLElement;
  readonly remove: HTMLButtonElement;
  readonly row: Signal<string | undefined>;
  readonly markerFocus: Signal<string | undefined>;
  cursor?: SelectionContext;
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
    ('plugin' in current && current.submitting && draftIsPending(view, current))
  )
    return false;
  if ('plugin' in current) current.cleanup?.();
  open.set(undefined);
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
  return current.baseline !== editorValues(view, current);
}

function draftIsPending(view: Overlay, { draft }: Editor) {
  return (
    !draft ||
    view.session.snapshot()?.session.pending.some(({ id }) => id === draft.id)
  );
}

function selecting(view: Overlay) {
  return (
    view.expanded() &&
    view.session.connection() !== 'stopped' &&
    !view.session.snapshot()?.session.ended
  );
}

function protectInput(view: Overlay) {
  const current = view.open();
  if (!current || !('plugin' in current)) return false;
  if (current.submitting || current.deleting) return true;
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

async function submit(view: Overlay, current: Editor, input: DraftInput = {}) {
  if (
    view.open() !== current ||
    current.submitting ||
    current.deleting ||
    !draftIsPending(view, current)
  )
    return false;
  const blocked = writeBlock(view.session);
  if (blocked || view.selection()?.invalidated) {
    current.error.set(blocked ?? TARGET_UNAVAILABLE);
    return false;
  }
  current.error.set('');
  const comment =
    current.plugin.comment === false
      ? current.draft?.summary.comment
      : view.field.value.trim();
  current.submitting = true;
  updateEditorSave(view, current);
  const editable = current.inline?.getAttribute('contenteditable');
  if (editable != null)
    current.inline?.setAttribute('contenteditable', 'false');
  let saved: boolean;
  try {
    const data = input.data === undefined ? current.form?.values() : input.data;
    saved = await view.actions.save(
      current.plugin,
      view.selection(),
      {
        ...input,
        data,
        comment,
      },
      current.draft,
    );
    if (!saved) {
      const message = view.session.error();
      current.error.set(message || 'The draft could not be saved.');
      if (
        view.session.connection() === 'connected' &&
        !view.session.snapshot()?.session.ended
      )
        view.session.error.set('');
    }
  } catch (cause) {
    current.error.set(errorMessage(cause) || 'The draft could not be saved.');
    return false;
  } finally {
    current.submitting = false;
    updateEditorSave(view, current);
    if (editable != null)
      current.inline?.setAttribute('contenteditable', editable);
  }
  if (saved && view.open() === current) closePanel(view);
  return saved;
}

function editorSaveState(view: Overlay, current: Editor) {
  const comment = current.plugin.comment !== false;
  const visible = !!(current.save || current.form || comment);
  const label = current.save?.label ?? 'Save';
  let input: DraftInput | undefined;
  if (
    !current.submitting &&
    !current.deleting &&
    draftIsPending(view, current) &&
    !writeBlock(view.session) &&
    !view.selection()?.invalidated &&
    (!current.draft || dirty(view, current))
  ) {
    if (current.save) input = current.save.input;
    else if (current.form || (comment && view.field.value.trim())) input = {};
  }
  return { visible, label, input };
}

function saveEditor(view: Overlay, event?: Event) {
  const current = view.open();
  if (!current || !('plugin' in current)) return;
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
  if (input) submit(view, current, input);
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
    } else if (!dismissEnd(view.composer)) {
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
    if (!element || !view.page.candidates().includes(element)) {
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
    current.plugin.id === GENERAL_TOOL &&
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
    if (current && 'plugin' in current && current.inline === ui)
      return select ? KEEP_DEFAULT : undefined;
    if (
      !current ||
      event.button !== 0 ||
      event.composedPath().includes(view.panel) ||
      (event.type !== 'pointerdown' && event.type !== 'mousedown')
    )
      return;
    const guarded =
      'plugin' in current &&
      (current.submitting || current.deleting || dirty(view, current));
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

/** Find the picked element in the selection by the element of each target now. */
function selectedIndex(view: Overlay, picked: Selection) {
  return view.page.elements(view.selection()).indexOf(picked.element);
}

function clearSelectionOnRouteChange(
  view: Overlay,
  destination: string,
  hashChangeAt?: number,
) {
  const editing = view.selection();
  const selection = editing ?? view.cursor;
  if (!selection || selection.invalidated) return;
  const stillCurrent =
    hashChangeAt === undefined
      ? selection.context.page === destination
      : selection.capturedAt >= hashChangeAt;
  if (stillCurrent) return;
  clearCursor(view);
  if (!editing) return;
  const current = view.open();
  // Keep the editor and its input open, but invalidate its targets.
  view.selection.set(
    current && 'plugin' in current
      ? { ...selection, invalidated: true }
      : undefined,
  );
}

function captureSelection(
  context: Context,
  selections: readonly Selection[],
): SelectionContext {
  return { context, selections, capturedAt: performance.now() };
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
  const plugin =
    click.action === 'open' ? click.plugin : view.plugins.get(GENERAL_TOOL);
  if (!plugin || !fits(plugin, 1, !!picked.textNode)) return;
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

function openGeneral(view: Overlay) {
  const plugin = view.plugins.get(GENERAL_TOOL);
  if (!plugin || writeBlock(view.session) || protectInput(view)) return;
  if (view.open() && !closePanel(view, false)) return;
  view.restoreFocus = view.composer.general;
  openEditor(view, { plugin, error: signal('') });
}

function openReview(view: Overlay, id: string, source: HTMLElement) {
  const session = view.session.snapshot()?.session;
  const review = [...(session?.pending ?? []), ...(session?.sent ?? [])].find(
    (item) => item.id === id,
  );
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
  reviews: readonly SavedReview[],
  pendingCount: number,
  points: PageInspection['points'],
) {
  const { markerNodes, markers, on } = view;
  for (const [id, marker] of markerNodes) {
    if (points.has(id)) continue;
    marker.remove();
    markerNodes.delete(id);
  }
  reviews.forEach(({ id, tool, summary }, index) => {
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
      control.addEventListener('pointerenter', () => view.markerFocus.set(id));
      control.addEventListener('pointerleave', () => {
        if (!control.matches(':focus')) view.markerFocus.set(undefined);
      });
      control.addEventListener('focus', () => view.markerFocus.set(id));
      control.addEventListener('blur', () => {
        if (!control.matches(':hover')) view.markerFocus.set(undefined);
      });
    }
    const sent = index >= pendingCount;
    marker.dataset.sent = String(sent);
    const label = `Review ${index + 1}: ${toolLabel(view, tool)}`;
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

function canEditReview(view: Overlay, plugin: Plugin, draft: SavedReview) {
  const targets = draft.targets.length;
  return (
    fits(plugin, targets, plugin.target === 'text') &&
    view.ingress.editable(draft)
  );
}

function editSelection(view: Overlay, review: SavedReview) {
  const session = view.session.snapshot()?.session;
  const draft = session?.pending.find(({ id }) => review.id === id);
  const plugin = view.plugins.get(review.tool);
  if (!session || !draft || !plugin || !canEditReview(view, plugin, draft))
    return;
  const selections = view.page.selections(
    draft,
    session.pending,
    session.sent,
    plugin.target === 'text',
  );
  if (selections)
    return {
      editor: { plugin, draft, error: signal('') },
      selection: captureSelection(draft.context, selections),
    };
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
  if (
    save.ariaLabel === label &&
    save.dataset.text === String(label !== 'Save' || !!current.draft)
  )
    return;
  save.ariaLabel = label;
  const text = label !== 'Save' || !!current.draft;
  save.dataset.text = String(text);
  if (text) setText(save, label);
  else save.innerHTML = icon('check');
}

function toolLabel(view: Overlay, id: string) {
  return view.plugins.get(id)?.label ?? (id === 'form' ? 'Form' : id);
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
  // As in 0.4.0, one target needs no count.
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
  if (!editing) {
    panel.ariaLabel = toolLabel(view, current.review.tool);
    field.hidden = true;
    save.hidden = true;
    setText(detail, summaryText(current.review.summary));
    error.hidden = true;
    focus = close;
  } else {
    const { plugin } = current;
    panel.ariaLabel = current.draft ? 'Edit ' + plugin.label : plugin.label;
    field.ariaLabel =
      plugin.view || current.form ? 'Review comment' : plugin.label;
    field.placeholder = current.inline
      ? 'Add an optional comment…'
      : 'Add a comment…';
    field.hidden = plugin.comment === false;
    field.readOnly =
      !!blocked || !!selection?.invalidated || !draftIsPending(view, current);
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
  const elements = [...selected];

  while (boxes.children.length > elements.length)
    boxes.lastElementChild?.remove();
  for (const [index, element] of elements.entries()) {
    const box =
      boxes.children[index] ??
      boxes.appendChild(createElement('div', { className: 'selection-box' }));
    if (!(box instanceof HTMLElement)) continue;
    const rect = element?.isConnected && element.getBoundingClientRect();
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
  const owner = view.session.snapshot()?.session;
  const pending = owner?.pending ?? [];
  const sent = owner?.sent ?? [];
  if (view.cursor && !selecting(view)) clearCursor(view);
  const editor = view.open();
  if (editor && 'plugin' in editor) {
    const review = sent.find(({ id }) => id === editor.draft?.id);
    if (review) {
      const source = view.restoreFocus;
      if (closePanel(view, false)) {
        view.restoreFocus = source;
        view.open.set({ review });
      }
    } else if (owner?.ended) closePanel(view);
  }
  const inspection = view.page.inspect(
    pending,
    sent,
    view.selection() ?? view.cursor,
    measure,
  );
  if (!inspection) return;
  const { points, selected } = inspection;
  if (view.cursor) {
    const [element] = selected;
    const candidates = view.page.candidates();
    const index = element ? candidates.indexOf(element) : -1;
    if (index < 0) clearCursor(view);
    else {
      setText(
        view.hint,
        `Element ${index + 1} of ${candidates.length}. Arrow keys move. Enter opens a review. Escape exits.`,
      );
      view.hint.hidden = false;
    }
  }
  const current = view.open();
  if (
    current &&
    'review' in current &&
    ![...pending, ...sent].some(({ id }) => id === current.review.id)
  )
    closePanel(view);
  updateMarkers(view, [...pending, ...sent], pending.length, points);
  // The bar can resize before the pill measures it.
  view.availability.set(inspection);
  view.inspection.set({ points, selected });
}

function openEditor(
  view: Overlay,
  current: Editor,
  selection = captureSelection(
    current.draft?.context ?? view.page.route.context(),
    [],
  ),
) {
  const { field, open, custom, page } = view;
  if (selection.invalidated || selection.context.page !== page.route.address())
    return;
  const { content, host, root, styles } = custom;
  const { plugin, draft } = current;
  const [first] = selection.selections;
  view.warned = false;
  view.session.error.set('');
  view.selection.set(selection);
  field.value = draft?.summary.comment ?? '';
  const sheet = view.sheets.get(plugin.id);
  root.adoptedStyleSheets = sheet ? [styles, sheet] : [styles];
  const fields = view.ingress.fields(plugin);
  const form = formModel(
    content.ownerDocument,
    fields ?? NO_FIELDS,
    draft?.data,
    () => (plugin.comment === false ? undefined : field),
  );
  if (fields) current.form = form;
  open.set(current);
  if (!plugin.view && fields)
    content.append(...Array.from(fields.keys(), form.view.field));
  const contents = plugin.view?.({
    api: pluginApi,
    elements() {
      if (view.open() !== current) return [];
      const elements = page.elements(view.selection());
      return elements.every((element) => element !== undefined) ? elements : [];
    },
    draft: draft && draftForView(draft),
    form: form.view,
    textNode: first?.textNode,
    inline(editor) {
      if (!first?.textNode || current.cleanup) return;
      current.inline = editor;
      current.cleanup = page.inline(first.textNode, editor);
      editor.addEventListener('input', () => {
        view.warned = false;
      });
    },
    setSave(input, label = 'Save') {
      current.save = { input, label };
      if (view.rendered === current) updateEditorSave(view, current);
    },
    submit: (input) => submit(view, current, input),
    cancel: () => closePanel(view),
  } satisfies ViewContext);
  if (contents) {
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
  host.hidden = !content.hasChildNodes();
  current.baseline = editorValues(view, current);
}

function updateComment(view: Overlay) {
  const current = view.open();
  if (!current || !('plugin' in current)) return;
  view.warned = false;
  autosize(view.field);
  updateEditorSave(view, current);
  placeOpenPanel(view);
}

async function deleteReview(view: Overlay, id: string) {
  const current = view.open();
  if (
    current &&
    'plugin' in current &&
    (current.submitting || current.deleting)
  )
    return;
  const editor =
    current && 'plugin' in current && current.draft?.id === id
      ? current
      : undefined;
  if (editor) editor.deleting = true;
  let saved: boolean;
  try {
    saved = await view.actions.delete(id);
  } finally {
    if (editor) editor.deleting = false;
  }
  if (
    saved &&
    view.open() === current &&
    current &&
    'plugin' in current &&
    current.draft?.id === id
  )
    closePanel(view);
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
  const composer = createComposer(shadow, session, on, {
    ...actions,
    delete: (id) => {
      deleteReview(view, id);
    },
    open: (id, source) => openReview(view, id, source),
    editable: (draft) => {
      const plugin = plugins.get(draft.tool);
      return (
        !!plugin &&
        canEditReview(view, plugin, draft) &&
        !writeBlock(session) &&
        !Object.values(view.availability()).some(
          (ids) => ids instanceof Set && ids.has(draft.id),
        )
      );
    },
    highlight: (id) => view.row.set(id),
    toolLabel: (id) => toolLabel(view, id),
    comment: plugins.has(GENERAL_TOOL) ? () => openGeneral(view) : undefined,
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
  const field = feedbackInput(LIMITS.comment, 'Add a comment…');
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
  const close = button('', 'close', 'pill-close compact-icon');
  const save = button('', 'check', 'pill-save round-icon primary');
  const remove = button('', 'trash', 'pill-delete compact-icon');
  remove.ariaLabel = 'Delete draft';
  const panelActions = createElement('div', { className: 'pill-actions' });
  panelActions.append(
    tooltipAnchor(remove),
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
    availability: signal({
      missing: NO_DRAFTS,
      hidden: NO_DRAFTS,
      covered: NO_DRAFTS,
      otherPage: NO_DRAFTS,
    }),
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
  on('click', remove, () => {
    const current = view.open();
    if (current && 'plugin' in current && current.draft)
      deleteReview(view, current.draft.id);
  });
  on('click', save, () => saveEditor(view));
  on('input', panel, () => updateComment(view));
  on('keydown', field, (event) => saveEditor(view, event));
  page.route.watch((destination, hashChangeAt) =>
    clearSelectionOnRouteChange(view, destination, hashChangeAt),
  );
  effect(() => updatePage(view, false));
  effect(() => updateBoxes(view));
  effect(() => {
    updateComposer(
      composer,
      view.availability(),
      view.expanded(),
      updateTooltip,
    );
  });
  effect(() => updatePanel(view));
  const resize = new ResizeObserver(() => placeOpenPanel(view));
  resize.observe(panel);
  resize.observe(dock);
  window.addEventListener('resize', () => placeOpenPanel(view));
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
    /** Whether the instruction holds text that IME composition has not committed yet. */
    composing: () => view.composer.composing,
    dirty() {
      const current = view.open();
      return (
        !!current &&
        'plugin' in current &&
        (dirty(view, current) || !!current.submitting)
      );
    },
    clickFor: (event: MouseEvent, targetable: boolean, ui: Element | null) =>
      clickFor(view, event, targetable, ui),
    keyCommand: (event: KeyboardEvent) => keyCommand(view, event),
    pick: (click: PageClick, picked: Selection, context: Context) =>
      pick(view, click, picked, context),
  };
}
