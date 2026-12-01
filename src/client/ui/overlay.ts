import type { DraftInput, Plugin, ViewContext } from '@/plugin-api';
import type { Context, SavedReview } from '@/session';
import { createElement, setText } from '@/shared/dom';
import { errorMessage } from '@/shared/errors';
import { LIMITS } from '@/shared/limits';
import type { MarkerPosition } from '@/shared/marker';
import { effect, type Signal, signal } from '@/shared/signal';
import { installTooltips } from '@/shared/tooltips';

import { type OwnerState, refuseWrite, writeBlock } from '../core/session';
import { type FieldEntries, type FormModel, formModel } from '../forms/model';
import { pluginApi } from '../page/changes';
import type { Page, PageClick, SelectionContext } from '../page/page';
import type { Selection } from '../page/targets';
import { draftForView, type ReviewIngress } from '../reviews';
import {
  type ComposerActions,
  createComposer,
  type DraftAvailability,
  updateComposer,
} from './composer';
import {
  autosize,
  button,
  type ControlEvents,
  controlEvents,
  feedbackInput,
  tooltipAnchor,
} from './kit/controls';
import { summaryText } from './summary';

import pluginViewCss from './plugin-view.css?inline';

const MARGIN = 12;
const GAP = 10;
/** The built-in tool of a general comment. */
const GENERAL_TOOL = 'comment';
const EDITABLE = 'input,textarea,select';

/** Browse passes page clicks through. Select takes each primary click to select. */
type Mode = 'browse' | 'select';

/** An open tool editor. Its targets are the selection. A general comment has none. */
interface Editor {
  readonly plugin: Plugin;
  readonly draft?: SavedReview;
  form?: FormModel;
  cleanup?: () => void;
  inline?: HTMLElement;
  submitting?: boolean;
  save?: { readonly input: DraftInput | undefined; readonly label: string };
}

type OpenPanel = Editor | { readonly review: SavedReview };
interface PageInspection {
  readonly points: ReadonlyMap<string, MarkerPosition>;
  readonly pending: readonly SavedReview[];
  /** The element of each selected target, found again by the target rule. */
  readonly selected: readonly (Element | undefined)[];
}
const NO_DRAFTS: ReadonlySet<string> = new Set();
const NO_FIELDS: FieldEntries = new Map();

interface Actions extends ComposerActions {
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
  readonly active: Signal<Plugin | undefined>;
  readonly mode: Signal<Mode>;
  readonly selection: Signal<SelectionContext | undefined>;
  readonly open: Signal<OpenPanel | undefined>;
  readonly dock: HTMLElement;
  readonly plugins: ReadonlyMap<string, Plugin>;
  readonly tools: ReadonlyMap<string, HTMLButtonElement>;
  readonly modes: ReadonlyMap<Mode, HTMLButtonElement>;
  readonly boxes: HTMLElement;
  readonly inspection: Signal<PageInspection | undefined>;
  readonly availability: Signal<DraftAvailability>;
  readonly updateTooltip: (control: HTMLElement) => void;
  readonly fallback: HTMLButtonElement | undefined;
  readonly hint: HTMLElement;
  readonly composer: ReturnType<typeof createComposer>;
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
  readonly saveLabel: Text;
  readonly saveAnchor: HTMLElement;
  readonly edit: HTMLButtonElement;
  readonly markers: HTMLElement;
  readonly markerNodes: Map<string, HTMLButtonElement>;
  clickStart?: {
    readonly target: EventTarget | null;
    readonly selected: number;
  };
  rendered?: OpenPanel;
}

function placePanel(
  panel: HTMLElement,
  { x, y }: MarkerPosition,
  dock: DOMRect,
) {
  const width = panel.offsetWidth;
  const left = Math.max(MARGIN, Math.min(x + GAP, innerWidth - width - MARGIN));
  const below = y + GAP;
  const bottom =
    left + width >= dock.left ? dock.top - GAP : innerHeight - MARGIN;
  panel.style.maxHeight = Math.max(0, bottom - MARGIN) + 'px';
  const height = panel.offsetHeight;
  const top = Math.min(
    bottom - height,
    Math.max(MARGIN, below + height <= bottom ? below : y - height - GAP),
  );
  panel.style.left = Math.round(left) + 'px';
  panel.style.top = Math.round(top) + 'px';
}

function closePanel(view: Overlay) {
  const { open, session, markerNodes, tools, fallback, custom, field } = view;
  const current = open();
  if (!current || ('plugin' in current && current.submitting)) return false;
  if ('plugin' in current) current.cleanup?.();
  const selected = view.selection()?.selections.length;
  open.set(undefined);
  custom.host.after(field);
  custom.host.hidden = true;
  custom.content.replaceChildren();
  custom.root.adoptedStyleSheets = [custom.styles];
  view.selection.set(undefined);
  const id = 'review' in current ? current.review.id : current.draft?.id;
  const marker = id && markerNodes.get(id);
  const tool =
    'review' in current
      ? fallback
      : selected
        ? tools.get(current.plugin.id)
        : view.composer.general;
  if (tool) tool.disabled = !!writeBlock(session);
  if (marker) marker.focus({ preventScroll: true });
  else tool?.focus({ preventScroll: true });
  return true;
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
  } catch (cause) {
    view.session.error.set(
      errorMessage(cause) || 'The draft could not be saved.',
    );
    return false;
  } finally {
    current.submitting = false;
    updateEditorSave(view, current);
    if (editable != null)
      current.inline?.setAttribute('contenteditable', editable);
  }
  if (saved) closePanel(view);
  return saved;
}

function editorSaveState(view: Overlay, current: Editor) {
  const comment = current.plugin.comment !== false;
  const visible = !!(current.save || current.form || comment);
  const label = current.save?.label ?? 'Save';
  let input: DraftInput | undefined;
  if (!current.submitting && !writeBlock(view.session)) {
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
      event.isComposing ||
      event.key !== 'Enter' ||
      event.shiftKey ||
      current.plugin.view)
  )
    return;
  event?.preventDefault();
  if (input) submit(view, current, input);
}

/** Close the panel, or disarm the tool, or clear the selection. Report whether one happened. */
function dismiss(view: Overlay) {
  if (view.open()) return closePanel(view);
  if (view.active()) view.active.set(undefined);
  else if (view.selection()) view.selection.set(undefined);
  else return false;
  return true;
}

function setMode(view: Overlay, mode: Mode) {
  view.mode.set(mode);
  if (mode === 'select' || view.open()) return;
  view.selection.set(undefined);
  view.active.set(undefined);
}

function isEditable(target: EventTarget | undefined) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches(EDITABLE))
  );
}

function keyCommand(view: Overlay, event: Event) {
  if (!(event instanceof KeyboardEvent) || event.isComposing) return;
  if (event.key === 'Escape') {
    // An Escape that Humagent used does not also close something of the page.
    if (!dismiss(view)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  // The code names the key on every keyboard layout.
  if (
    event.code !== 'KeyS' ||
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    isEditable(event.composedPath()[0])
  )
    return;
  event.preventDefault();
  setMode(view, view.mode() === 'select' ? 'browse' : 'select');
}

/** Decide whether a tool works on a selection of this many elements. */
function fits({ target = 'element' }: Plugin, selected: number) {
  if (target === 'elements') return true;
  return selected <= (target === 'element' ? 1 : 0);
}

const STOP: PageClick = { action: 'stop' };

/** Decide what Humagent does with a page pointer event, or let it pass. */
function clickFor(
  view: Overlay,
  event: MouseEvent,
  targetable: boolean,
): PageClick | undefined {
  // In Select mode, no pointer event reaches the page, also while a panel is open.
  const blocked = view.mode() === 'select' ? STOP : undefined;
  if (view.open() || !targetable || event.button !== 0) return blocked;
  const writable = !writeBlock(view.session);
  if (event.type === 'dblclick') {
    const start = view.clickStart;
    view.clickStart = undefined;
    // In Select mode, the preceding clicks can change the selection.
    const selected =
      event.detail === 2 && start && start.target === event.target
        ? start.selected
        : (view.selection()?.selections.length ?? 0);
    const plugin =
      writable && !view.active()
        ? [...view.plugins.values()].find(
            (tool) => tool.trigger === 'dblclick' && fits(tool, selected),
          )
        : undefined;
    return plugin ? { action: 'open', plugin, block: !!blocked } : blocked;
  }
  if (event.type !== 'click') return blocked;
  if (event.detail < 2)
    view.clickStart = {
      target: event.target,
      selected: view.selection()?.selections.length ?? 0,
    };
  const active = view.active();
  // Shift with a click extends the selection only for a tool that takes several elements.
  const add = event.shiftKey && (!active || fits(active, 2));
  if (active && !add)
    return writable
      ? { action: 'open', plugin: active, block: !!blocked }
      : blocked;
  if ((writable && active) || blocked) return { action: 'select', add };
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
  const selection = view.selection();
  if (!selection || selection.invalidated) return;
  const stillCurrent =
    hashChangeAt === undefined
      ? selection.context.page === destination
      : selection.capturedAt >= hashChangeAt;
  if (stillCurrent) return;
  view.clickStart = undefined;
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

function select(
  view: Overlay,
  picked: Selection,
  add: boolean,
  context: Context,
) {
  const current = view.selection();
  if (!add || !current) {
    view.selection.set(captureSelection(context, [picked]));
    return;
  }
  const index = selectedIndex(view, picked);
  const selections =
    index < 0
      ? [...current.selections, picked]
      : current.selections.toSpliced(index, 1);
  view.selection.set(
    selections.length ? { ...current, selections } : undefined,
  );
}

function pick(
  view: Overlay,
  click: PageClick,
  picked: Selection,
  context: Context,
) {
  if (context.page !== view.page.route.address() || click.action === 'stop')
    return;
  if (click.action === 'select')
    return select(view, picked, click.add, context);
  const { plugin } = click;
  const current = view.selection();
  const selections = current?.selections ?? [];
  const extended =
    selectedIndex(view, picked) < 0 ? [...selections, picked] : selections;
  const captured = captureSelection(context, [picked]);
  const selection = fits(plugin, extended.length)
    ? { ...(current ?? captured), selections: extended }
    : captured;
  openEditor(view, { plugin }, selection);
}

/** Open the tool for the selection, or arm it for the next click. */
function useTool(view: Overlay, plugin: Plugin) {
  const selection = view.selection();
  if (!fits(plugin, selection?.selections.length ?? 0)) return;
  if (selection) return openEditor(view, { plugin }, selection);
  view.active.set(view.active() === plugin ? undefined : plugin);
}

function openGeneral(view: Overlay) {
  const plugin = view.plugins.get(GENERAL_TOOL);
  if (!plugin || view.open() || writeBlock(view.session)) return;
  openEditor(view, { plugin });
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
    const label =
      (sent ? 'Sent review ' : 'Draft ') +
      (index + 1) +
      ': ' +
      summaryText(summary);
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
    (targets === 1 || fits(plugin, targets)) && view.ingress.editable(draft)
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
      editor: { plugin, draft },
      selection: captureSelection(draft.context, selections),
    };
}

/** Place a panel without a target beside the dock. */
function dockPoint({ dock, panel }: Overlay): MarkerPosition {
  return {
    x: dock.getBoundingClientRect().left - 2 * GAP - panel.offsetWidth,
    y: innerHeight - MARGIN - GAP - panel.offsetHeight,
  };
}

function panelPoint(view: Overlay, current: OpenPanel) {
  if ('review' in current)
    return view.inspection()?.points.get(current.review.id);
  return view.selection()?.selections.at(-1)?.anchor ?? dockPoint(view);
}

function placeOpenPanel(view: Overlay) {
  const current = view.open();
  if (!current || view.panel.hidden) return;
  const point = panelPoint(view, current);
  if (point) placePanel(view.panel, point, view.dock.getBoundingClientRect());
}

function updateEditorSave(view: Overlay, current: Editor) {
  const { save } = view;
  const { visible, label, input } = editorSaveState(view, current);
  save.hidden = !visible;
  save.disabled = !input;
  if (save.ariaLabel !== label) {
    save.ariaLabel = label;
    view.saveLabel.data = label;
  }
}

function updatePanel(view: Overlay) {
  const { detail, close, field, error, panel, save, session, edit } = view;
  const current = view.open();
  const opening = current !== view.rendered;
  view.rendered = current;
  panel.hidden = !current;
  if (!current) return;

  const point = panelPoint(view, current);
  let focus: HTMLElement | undefined;
  if ('review' in current) {
    const inspection = view.inspection();
    const review = current.review;
    const plugin = view.plugins.get(review.tool);
    panel.removeAttribute('data-inline');
    panel.ariaLabel = plugin?.label ?? review.summary.title;
    field.hidden = true;
    save.hidden = true;
    edit.hidden =
      !plugin ||
      !canEditReview(view, plugin, review) ||
      !point ||
      !inspection?.pending.some(({ id }) => id === review.id);
    detail.hidden = false;
    setText(detail, summaryText(review.summary));
    close.disabled = false;
    setText(close, 'Close');
    error.hidden = true;
    focus = close;
  } else {
    const { plugin } = current;
    const blocked = writeBlock(session);
    panel.toggleAttribute('data-inline', !!current.cleanup);
    if (opening) {
      if (current.cleanup)
        view.saveAnchor.parentElement?.prepend(view.saveAnchor);
      else view.saveAnchor.parentElement?.append(view.saveAnchor);
    }
    panel.ariaLabel = plugin.label;
    field.ariaLabel =
      plugin.view || current.form ? 'Review comment' : plugin.label;
    field.hidden = plugin.comment === false;
    field.readOnly = !!blocked;
    updateEditorSave(view, current);
    edit.hidden = true;
    detail.hidden = true;
    close.disabled = session.busy();
    setText(close, 'Cancel');
    const message = blocked ?? session.error();
    setText(error, message);
    error.hidden = !message;
    if (opening) {
      const firstField = view.custom.content.querySelector<HTMLElement>(
        'input,select,textarea,button',
      );
      if (current.form && firstField) focus = firstField;
      else if (!field.hidden) {
        autosize(field);
        focus = field;
      } else if (!current.cleanup)
        focus =
          view.custom.content.querySelector<HTMLElement>(
            'input,textarea,button',
          ) ?? undefined;
    }
  }

  if (!point) return closePanel(view);
  placeOpenPanel(view);
  if (opening) focus?.focus({ preventScroll: true });
}

function updateBoxes({ boxes, inspection }: Overlay) {
  const selected = inspection()?.selected ?? [];
  while (boxes.children.length > selected.length)
    boxes.lastElementChild?.remove();
  for (const [index, element] of selected.entries()) {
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
  const inspection = view.page.inspect(
    pending,
    sent,
    view.selection(),
    measure,
  );
  if (!inspection) return;
  const { points, selected } = inspection;
  updateMarkers(view, [...pending, ...sent], pending.length, points);
  // The composer can resize the dock before the panel measures it.
  view.availability.set(inspection);
  view.inspection.set({ points, pending, selected });
}

function updateControls(view: Overlay) {
  const { session, active, open, tools, hint, composer, modes } = view;
  const current = open();
  const selected = view.selection()?.selections.length ?? 0;
  const mode = view.mode();
  updateComposer(
    composer,
    view.availability(),
    !!current && 'plugin' in current,
  );
  const writable = !writeBlock(session);
  view.edit.disabled = !writable;
  for (const [id, control] of tools) {
    const plugin = view.plugins.get(id)!;
    control.disabled = !writable || !!current || !fits(plugin, selected);
    control.ariaPressed = String(active()?.id === id && writable && !current);
  }
  for (const [name, control] of modes)
    control.ariaPressed = String(mode === name);
  const armed = writable && !!active();
  hint.hidden = !!current || !(armed || mode === 'select' || selected);
  setText(hint, selected ? selected + ' selected' : 'Click an element');
}

function openEditor(
  view: Overlay,
  current: Editor,
  selection = captureSelection(
    current.draft?.context ?? view.page.route.context(),
    [],
  ),
) {
  const { active, field, open, custom, page } = view;
  if (selection.invalidated || selection.context.page !== page.route.address())
    return;
  const { content, host, root, styles } = custom;
  const { plugin, draft } = current;
  const [first] = selection.selections;
  active.set(undefined);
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
}

function updateComment(view: Overlay) {
  const current = view.open();
  if (!current || !('plugin' in current)) return;
  autosize(view.field);
  updateEditorSave(view, current);
  placeOpenPanel(view);
}

function editReview(view: Overlay) {
  const current = view.open();
  if (!current || !('review' in current) || writeBlock(view.session)) return;
  const found = editSelection(view, current.review);
  if (found) openEditor(view, found.editor, found.selection);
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
  ingress: ReviewIngress,
  sheets: ReadonlyMap<string, CSSStyleSheet>,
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
    Array.from(plugins, ([id, plugin]) => [id, toolButton(plugin)]),
  );
  const modes = new Map<Mode, HTMLButtonElement>([
    ['browse', button('Browse')],
    ['select', button('Select')],
  ]);
  const hint = createElement('span', {
    role: 'status',
    textContent: 'Click an element',
    hidden: true,
  });
  // Each group keeps its row when the toolbar wraps.
  const modeGroup = createElement('div', { className: 'modes' });
  modeGroup.append(...Array.from(modes.values(), tooltipAnchor));
  const toolGroup = createElement('div', { className: 'tools' });
  toolGroup.append(...Array.from(tools.values(), tooltipAnchor), hint);
  toolbar.append(modeGroup, toolGroup);
  const composer = createComposer(session, on, {
    ...actions,
    comment: plugins.has(GENERAL_TOOL) ? () => openGeneral(view) : undefined,
  });
  dock.append(toolbar, composer.element);

  const panel = createElement('section', {
    className: 'panel glass-surface',
    role: 'dialog',
    hidden: true,
  });
  const field = feedbackInput(LIMITS.comment, 'Add a comment…');
  field.dataset.humagentHostControl = '';
  const detail = createElement('p', {
    className: 'review-detail',
    hidden: true,
  });
  const host = createElement('div', { hidden: true });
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
  const close = button('Cancel');
  const save = button('', 'check', 'primary');
  const saveLabel = document.createTextNode('Save');
  save.append(saveLabel);
  const edit = button('Edit');
  const panelActions = createElement('div', { className: 'actions' });
  const saveAnchor = tooltipAnchor(save);
  panelActions.append(tooltipAnchor(close), tooltipAnchor(edit), saveAnchor);
  panel.append(host, field, detail, error, panelActions);

  const markers = createElement('div', { className: 'markers' });
  const boxes = createElement('div', { className: 'boxes' });
  shadow.append(boxes, markers, dock, panel);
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
    active: signal(undefined),
    mode: signal<Mode>('browse'),
    selection: signal<SelectionContext | undefined>(undefined),
    open: signal(undefined),
    dock,
    plugins,
    tools,
    modes,
    boxes,
    inspection: signal(undefined),
    availability: signal({
      missing: NO_DRAFTS,
      hidden: NO_DRAFTS,
      covered: NO_DRAFTS,
      otherPage: NO_DRAFTS,
    }),
    updateTooltip,
    fallback: tools.values().next().value,
    hint,
    composer,
    panel,
    field,
    detail,
    custom: { host, root, content, styles },
    sheets,
    error,
    close,
    save,
    saveLabel,
    saveAnchor,
    edit,
    markers,
    markerNodes: new Map(),
  };
  for (const [id, control] of tools) {
    const plugin = plugins.get(id)!;
    on('click', control, () => useTool(view, plugin));
  }
  for (const [mode, control] of modes)
    on('click', control, () => setMode(view, mode));
  on('click', close, () => closePanel(view));
  on('click', edit, () => editReview(view));
  on('click', save, () => saveEditor(view));
  on('input', field, () => updateComment(view));
  on('keydown', field, (event) => saveEditor(view, event));
  page.route.watch((destination, hashChangeAt) =>
    clearSelectionOnRouteChange(view, destination, hashChangeAt),
  );
  effect(() => updatePage(view, false));
  effect(() => updateBoxes(view));
  effect(() => updateControls(view));
  effect(() => updatePanel(view));
  const resize = new ResizeObserver(() => placeOpenPanel(view));
  resize.observe(panel);
  resize.observe(dock);
  window.addEventListener('resize', () => placeOpenPanel(view));
  return {
    renderPage() {
      updatePage(view, true);
      updateBoxes(view);
    },
    clickFor: (event: MouseEvent, targetable: boolean) =>
      clickFor(view, event, targetable),
    keyCommand: (event: KeyboardEvent) => keyCommand(view, event),
    pick: (click: PageClick, picked: Selection, context: Context) =>
      pick(view, click, picked, context),
  };
}
