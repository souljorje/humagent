import type {
  DraftInput,
  FormContext,
  Plugin,
  ViewContext,
} from '@/plugin-api';
import type { SavedReview } from '@/session';
import { autosize, createElement, setText } from '@/shared/dom';
import { errorMessage } from '@/shared/errors';
import { LIMITS } from '@/shared/limits';
import type { MarkerPosition } from '@/shared/marker';
import { effect, signal, type Signal } from '@/shared/signal';
import { installTooltips } from '@/shared/tooltips';
import { refuseWrite, writeBlock, type OwnerState } from '../core/session';
import { formModel } from '../forms/model';
import { pluginApi } from '../page/changes';
import type { Page } from '../page/page';
import type { Selection } from '../page/targets';
import { draftForView, type ReviewIngress } from '../reviews';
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
import pluginViewCss from './plugin-view.css?inline';
import { summaryText } from './summary';

const MARGIN = 12;
const GAP = 10;

interface Editor {
  readonly plugin: Plugin;
  readonly selection: Selection;
  readonly draft?: SavedReview;
  form?: FormContext;
  cleanup?: () => void;
  inline?: HTMLElement;
  submitting?: boolean;
  save?: { readonly input: DraftInput | undefined; readonly label: string };
}

type OpenPanel = Editor | { readonly review: SavedReview };
interface PageInspection {
  readonly points: ReadonlyMap<string, MarkerPosition>;
  readonly pending: readonly SavedReview[];
}
const NO_DRAFTS: ReadonlySet<string> = new Set();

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
  readonly ingress: ReviewIngress;
  readonly on: ControlEvents;
  readonly active: Signal<Plugin | undefined>;
  readonly open: Signal<OpenPanel | undefined>;
  readonly dock: HTMLElement;
  readonly plugins: ReadonlyMap<string, Plugin>;
  readonly tools: ReadonlyMap<string, HTMLButtonElement>;
  readonly inspection: Signal<PageInspection | undefined>;
  readonly missing: Signal<ReadonlySet<string>>;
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
  rendered?: OpenPanel;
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
  const { open, session, markerNodes, tools, fallback, custom, field } = view;
  const current = open();
  if (!current || ('plugin' in current && current.submitting)) return;
  if ('plugin' in current) current.cleanup?.();
  open.set(undefined);
  custom.host.after(field);
  custom.host.hidden = true;
  custom.content.replaceChildren();
  custom.content.removeAttribute('data-humagent-plugin');
  custom.root.adoptedStyleSheets = [custom.styles];
  const id = 'review' in current ? current.review.id : current.draft?.id;
  const marker = id && markerNodes.get(id);
  const tool = 'plugin' in current ? tools.get(current.plugin.id) : fallback;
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
      current.selection,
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
    updateEditorSave(view, current, writeBlock(view.session));
    if (editable != null)
      current.inline?.setAttribute('contenteditable', editable);
  }
  if (saved) closePanel(view);
  return saved;
}

function saveEditor(view: Overlay) {
  const current = view.open();
  if (!current || !('plugin' in current) || view.save.hidden) return;
  if (current.plugin.view) {
    if (current.save?.input || (!current.save && current.form))
      void submit(view, current, current.save?.input);
  } else if (current.form || view.field.value.trim())
    void submit(view, current);
}

function commentKey(view: Overlay, event: Event) {
  const current = view.open();
  if (
    !(event instanceof KeyboardEvent) ||
    event.isComposing ||
    event.key !== 'Enter' ||
    event.shiftKey ||
    view.save.hidden ||
    (current && 'plugin' in current && current.plugin.view)
  )
    return;
  event.preventDefault();
  saveEditor(view);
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

function editSelection(view: Overlay, review: SavedReview) {
  const session = view.session.snapshot()?.session;
  const draft = session?.pending.find(({ id }) => review.id === id);
  const plugin = view.plugins.get(review.tool);
  if (!session || !draft || !plugin || !view.ingress.editable(draft)) return;
  const selection = view.page.selection(draft, session.pending, session.sent);
  if (selection) return { plugin, selection, draft };
}

function placeOpenPanel(view: Overlay, point: MarkerPosition) {
  placePanel(view.panel, point, view.dock.getBoundingClientRect());
}

function updateEditorSave(view: Overlay, current: Editor, blocked?: string) {
  const { field, save } = view;
  const custom = !!current.plugin.view;
  save.hidden = custom
    ? !current.save && !current.form
    : field.hidden && !current.form;
  save.disabled =
    !!blocked ||
    !!current.submitting ||
    (custom && current.save
      ? !current.save.input
      : !current.form && !field.value.trim());
  const label = current.save?.label ?? 'Save';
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

  let point: MarkerPosition | undefined;
  let focus: HTMLElement | undefined;
  if ('review' in current) {
    const inspection = view.inspection();
    const review = current.review;
    const plugin = view.plugins.get(review.tool);
    point = inspection?.points.get(review.id);
    panel.removeAttribute('data-inline');
    panel.ariaLabel = plugin?.label ?? review.summary.title;
    field.hidden = true;
    save.hidden = true;
    edit.hidden =
      !plugin ||
      !view.ingress.editable(review) ||
      !point ||
      !inspection?.pending.some(({ id }) => id === review.id);
    detail.hidden = false;
    setText(detail, summaryText(review.summary));
    close.disabled = false;
    setText(close, 'Close');
    error.hidden = true;
    focus = close;
  } else {
    const { plugin, selection } = current;
    const blocked = writeBlock(session);
    point = selection.anchor;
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
    updateEditorSave(view, current, blocked);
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
  placeOpenPanel(view, point);
  if (opening) focus?.focus({ preventScroll: true });
}

function updatePage(view: Overlay, measure: boolean) {
  const owner = view.session.snapshot()?.session;
  const pending = owner?.pending ?? [];
  const sent = owner?.sent ?? [];
  const inspection = view.page.inspect(pending, sent, measure);
  if (!inspection) return;
  updateMarkers(view, [...pending, ...sent], pending.length, inspection.points);
  // The composer can resize the dock before the panel measures it.
  view.missing.set(inspection.missing);
  view.inspection.set({ points: inspection.points, pending });
}

function updateControls(view: Overlay) {
  const { session, active, open, tools, hint, composer } = view;
  const current = open();
  updateComposer(composer, view.missing(), !!current && 'plugin' in current);
  const writable = !writeBlock(session);
  view.edit.disabled = !writable;
  for (const [id, control] of tools) {
    control.disabled = !writable || !!current;
    control.ariaPressed = String(active()?.id === id && writable && !current);
  }
  hint.hidden = !active() || !writable || !!current;
}

function openEditor(view: Overlay, current: Editor) {
  const { active, field, open, custom, page } = view;
  const { content, host, root, styles } = custom;
  const { plugin, selection, draft } = current;
  active.set(undefined);
  field.value = draft?.summary.comment ?? '';
  content.dataset.humagentPlugin = plugin.id;
  const sheet = view.sheets.get(plugin.id);
  root.adoptedStyleSheets = sheet ? [styles, sheet] : [styles];
  const spec = view.ingress.fields(plugin);
  const form = formModel(content.ownerDocument, spec ?? {}, draft?.data, () =>
    plugin.comment === false ? undefined : field,
  );
  if (spec) current.form = form;
  open.set(current);
  if (!plugin.view && spec)
    content.append(...Object.keys(spec).map((name) => form.field(name)));
  const contents = plugin.view?.({
    api: pluginApi,
    elements: () => [selection.element],
    draft: draft && draftForView(draft),
    form,
    textNode: selection.textNode,
    inline(editor) {
      if (!selection.textNode || current.cleanup) return;
      current.inline = editor;
      current.cleanup = page.inline(selection.textNode, editor);
    },
    setSave(input, label = 'Save') {
      current.save = { input, label };
      if (view.rendered === current)
        updateEditorSave(view, current, writeBlock(view.session));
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
  updateEditorSave(view, current, writeBlock(view.session));
  placeOpenPanel(view, current.selection.anchor);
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
    [...plugins.values()]
      .filter(({ toolbar }) => toolbar !== false)
      .map((plugin) => [plugin.id, toolButton(plugin)]),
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
    dataset: { humagentHostControl: '' },
  });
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
  shadow.append(markers, dock, panel);
  const updateTooltip = installTooltips(shadow);

  const view: Overlay = {
    session,
    actions,
    page,
    ingress,
    on,
    active: signal(undefined),
    open: signal(undefined),
    dock,
    plugins,
    tools,
    inspection: signal(undefined),
    missing: signal(NO_DRAFTS),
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
    on('click', control, () =>
      view.active.set(view.active() === plugin ? undefined : plugin),
    );
  }
  on('click', close, () => closePanel(view));
  on('click', edit, () => editReview(view));
  on('click', save, () => saveEditor(view));
  on('input', field, () => updateComment(view));
  on('keydown', field, (event) => commentKey(view, event));
  on('keydown', shadow, (event) => escape(view, event));
  effect(() => updatePage(view, false));
  effect(() => updateControls(view));
  effect(() => updatePanel(view));
  window.addEventListener('resize', () => {
    const current = view.open();
    if (current && 'plugin' in current && !view.panel.hidden)
      placeOpenPanel(view, current.selection.anchor);
  });
  return {
    renderPage: () => updatePage(view, true),
    pluginFor(event: MouseEvent) {
      if (writeBlock(session) || view.open()) return;
      const active = view.active();
      if (event.type === 'click') return active;
      if (!active)
        return [...plugins.values()].find(
          ({ trigger, toolbar }) => toolbar !== false && trigger === 'dblclick',
        );
    },
    open: (plugin: Plugin, selection: Selection) =>
      openEditor(view, { plugin, selection }),
  };
}
