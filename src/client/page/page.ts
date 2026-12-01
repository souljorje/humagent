import { createElement } from '@/client/dom';
import type { Plugin } from '@/plugin-api';
import type { Context, PageResolution, SavedReview, Target } from '@/session';
import type { MarkerPosition } from '@/shared/marker';

import type { ReviewIngress } from '../reviews';
import { restoreAnchor, textRuns } from './anchors';
import { invalidates, watchLocator } from './invalidation';
import { readPageMutations, watchPage, writePage } from './mutations';
import { previewContent } from './plugin-styles';
import { applyPreviews, type PreviewChange, undoPreviews } from './previews';
import type { PageRoute } from './route';
import {
  findTarget,
  isTarget,
  pickTarget,
  resolveTargetText,
  type Selection,
} from './targets';

import css from './page.css?inline';

// Bound each draft's contribution to Send independently of its target count.
const LOOKUP_INDEX_LIMIT = 16;
const HIGHLIGHT = 'humagent-draft';
// Later dirty passes in one frame wait for the frame callback.
const MICROTASK_PASSES = 4;

export interface LocatedTarget {
  readonly element: Element;
  readonly content: ReturnType<typeof resolveTargetText>;
}

/**
 * The state of one target on the page.
 * - `found`: the page shows the target.
 * - `hidden`: the source has the target, but the app hides it.
 * - `covered`: the source has the target, but the preview of another draft hides it.
 * - `missing`: the source lookup did not find the target.
 * - `missing-text`: the page shows the element, but the source lookup did not find its text.
 */
type TargetState = 'found' | 'hidden' | 'covered' | 'missing' | 'missing-text';

type DraftStatus = 'missing' | 'covered' | 'hidden';

interface ResolutionReport {
  readonly missing: ReadonlySet<string>;
  readonly hidden: ReadonlySet<string>;
  readonly covered: ReadonlySet<string>;
  readonly otherPage: ReadonlySet<string>;
  readonly resolution: PageResolution;
}

interface LocatedReview {
  readonly targets: readonly (LocatedTarget | undefined)[];
  readonly textTargets: ReadonlySet<number>;
  /** Marker position in document coordinates before previews. */
  readonly sourcePoint?: MarkerPosition;
  readonly removals: Set<number>;
  /** Targets that a preview of another draft can hide. */
  covered: ReadonlySet<number>;
}

interface PreviewOwner {
  readonly id: string;
  readonly element: Element;
}

/** The captured targets and the source context used to resolve them. */
export interface SelectionContext {
  readonly context: Context;
  readonly selections: readonly Selection[];
  readonly capturedAt: number;
  readonly invalidated?: boolean;
}

interface PageState {
  readonly ingress: ReviewIngress;
  readonly sheets: ReadonlyMap<string, CSSStyleSheet>;
  readonly route: PageRoute;
  readonly editors: Map<Node, Text>;
  readonly update: () => void;
  pending: readonly SavedReview[];
  sent: readonly SavedReview[];
  page: string;
  elements: ReadonlySet<Element>;
  locators: readonly ReturnType<typeof watchLocator>[];
  located: Map<string, LocatedReview>;
  /** The owner's selection, and its element of each target, found again by the target rule. */
  selection?: SelectionContext;
  selected: readonly (Element | undefined)[];
  undos: readonly (() => void)[];
  dirty: boolean;
  /** The source lookup may match by position. */
  readonly positional: boolean;
}

export function mountOverlay(styles: readonly CSSStyleSheet[]) {
  const host = createElement('div', { dataset: { humagentUi: '' } });
  host.popover = 'manual';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [...styles];
  // The top layer keeps the host fixed to the viewport even if html is transformed.
  document.documentElement.append(host);
  host.showPopover();
  return shadow;
}

function pointInRect(
  { left, top, width, height }: DOMRect,
  point?: MarkerPosition,
) {
  const x = left + Math.max(0, Math.min(width, point?.x ?? width / 2));
  const y = top + Math.max(0, Math.min(height, point?.y ?? height / 2));
  return { x, y };
}

function isVisible(element: Element) {
  return (
    element.checkVisibility?.({
      visibilityProperty: true,
      opacityProperty: true,
    }) !== false
  );
}

function hasVisibleBox(element: Element | null) {
  while (element && getComputedStyle(element).display === 'contents')
    element = element.parentElement;
  return !element || isVisible(element);
}

function markerOffset(review: SavedReview) {
  return review.marker ?? review.targets[0]?.point;
}

function pointOnSource(element: Element, offset?: MarkerPosition) {
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height || !isVisible(element)) return;
  const { x, y } = pointInRect(rect, offset);
  return { x: x + scrollX, y: y + scrollY };
}

function visiblePoint(
  { targets: [first], sourcePoint }: LocatedReview,
  offset?: MarkerPosition,
) {
  const element = first?.element;
  if (!element) return;
  const rect = element.getBoundingClientRect();
  const point =
    rect.width && rect.height && isVisible(element)
      ? pointInRect(rect, offset)
      : sourcePoint && {
          x: sourcePoint.x - scrollX,
          y: sourcePoint.y - scrollY,
        };
  if (
    point &&
    point.x >= 0 &&
    point.x < innerWidth &&
    point.y >= 0 &&
    point.y < innerHeight
  )
    return point;
}

function textNodes({ content }: LocatedTarget, textTarget: boolean): Node[] {
  const range = content?.range;
  const text = content?.text;
  if (range) return [range.start.node, range.end.node];
  return text && textTarget ? [text.node] : [];
}

function visibleTarget(
  state: PageState,
  { targets, textTargets, removals }: LocatedReview,
  index: number,
) {
  const target = targets[index];
  if (!target?.element.isConnected || !target.content) return false;
  const { element } = target;
  const nodes = textNodes(target, textTargets.has(index));
  const visible = isVisible(element);
  for (const node of nodes) {
    const container = element.contains(node)
      ? node.parentElement
      : [...state.editors].find(
          ([editor, source]) => source === node && element.contains(editor),
        )?.[0];
    if (
      !(container instanceof Element) ||
      (visible && container !== element && !hasVisibleBox(container))
    )
      return false;
  }
  // A removal may keep its own marker as long as its ancestors are visible.
  return (
    visible || (removals.has(index) && hasVisibleBox(element.parentElement))
  );
}

function targetState(
  state: PageState,
  located: LocatedReview,
  index: number,
): TargetState {
  const target = located.targets[index];
  if (!target?.content) return 'missing';
  const shown = visibleTarget(state, located, index);
  if (located.textTargets.has(index) && !target.content.text)
    return shown ? 'missing-text' : 'missing';
  if (shown) return 'found';
  return located.covered.has(index) ? 'covered' : 'hidden';
}

function hasMarker(state: TargetState) {
  return state === 'found' || state === 'missing-text';
}

/** Find the targets that a preview of another draft contains. Call it before previews apply. */
function coveredTargets(
  id: string,
  { targets, textTargets }: LocatedReview,
  owners: readonly PreviewOwner[],
) {
  const covered = new Set<number>();
  for (const [index, target] of targets.entries()) {
    if (!target) continue;
    const nodes = [
      target.element,
      ...textNodes(target, textTargets.has(index)),
    ];
    if (
      owners.some(
        (owner) =>
          owner.id !== id &&
          nodes.some((node) =>
            Node.prototype.contains.call(owner.element, node),
          ),
      )
    )
      covered.add(index);
  }
  return covered;
}

function readText(editors: ReadonlyMap<Node, Text>, element: Element) {
  return editors.size
    ? textRuns(element, editors)
        .map((node) => node.data)
        .join('')
    : (element.textContent ?? '');
}

function locate(
  state: PageState,
  target: Target,
  revision: string,
  read: (element: Element) => string,
): LocatedTarget | undefined {
  // The revision of a URL source does not change with the DOM, so it cannot prove positions.
  const positional = state.positional && revision === state.route.revision;
  const element = findTarget(target, positional, read);
  if (!element) return;
  return {
    element,
    content: resolveTargetText(element, target, state.editors),
  };
}

function draftContent(match: LocatedTarget | undefined, requiresText: boolean) {
  const content = match?.content;
  if (!requiresText || content?.text) return content;
}

function collectChanges(
  state: PageState,
  review: SavedReview,
  { targets, removals }: LocatedReview,
) {
  const changes = state.ingress.changes(review);
  const sheet = state.sheets.get(review.tool);
  return review.changes.flatMap((change, index): PreviewChange[] => {
    const match = targets[change.target];
    const validated = changes[index];
    if (!match || !validated) return [];
    const { element, content } = match;
    const prepared = validated.type.prepare({
      ...validated.values,
      element,
      textNode: content?.text?.node,
      textNodeIndex: content?.text?.index,
      preview: (node) => previewContent(sheet, node),
    });
    if (!prepared) return [];
    const wasVisible = change.type === 'remove' && isVisible(element);
    return [
      {
        prepared,
        element,
        order: change.order,
        applied: wasVisible
          ? (properties) => {
              if (
                properties.has('attribute:hidden') ||
                properties.has('style:display')
              )
                removals.add(change.target);
            }
          : undefined,
      },
    ];
  });
}

function highlightRange(
  { element, content }: LocatedTarget,
  textEdit: boolean,
) {
  if (!content) return;
  const { text, range: bounds } = content;
  if (textEdit && text?.node.isConnected && element.contains(text.node)) {
    const range = document.createRange();
    range.selectNodeContents(text.node);
    return range;
  }
  return bounds && restoreAnchor(element, bounds);
}

function showHighlights(
  reviews: readonly SavedReview[],
  located: PageState['located'],
) {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return;
  const highlight = new Highlight();
  for (const review of reviews) {
    const match = located.get(review.id);
    if (!match) continue;
    for (const [index, target] of review.targets.entries()) {
      if (!target.anchor) continue;
      const locatedTarget = match.targets[index];
      const range =
        locatedTarget &&
        highlightRange(locatedTarget, match.textTargets.has(index));
      if (range) highlight.add(range);
    }
  }
  CSS.highlights.set(HIGHLIGHT, highlight);
}

function selectionOnPage(
  selection: SelectionContext | undefined,
  page: string,
): selection is SelectionContext {
  return (
    !!selection && !selection.invalidated && selection.context.page === page
  );
}

function drawSource(state: PageState) {
  const { page, selection } = state;
  const read = (element: Element) => readText(state.editors, element);
  const located: PageState['located'] = new Map();
  const elements = new Set<Element>();
  const locators: ReturnType<typeof watchLocator>[] = [];
  const previews: PreviewChange[] = [];
  const owners: PreviewOwner[] = [];
  const reviews = [...state.pending, ...state.sent];
  for (const review of reviews) {
    if (review.context.page !== page) continue;
    const validChanges = state.ingress.changes(review);
    const textTargets = new Set(
      review.changes.flatMap((change, index) =>
        validChanges[index] && change.type === 'text' ? [change.target] : [],
      ),
    );
    const targets = review.targets.map((target) => {
      locators.push(watchLocator(target));
      const match = locate(state, target, review.context.revision, read);
      if (match) elements.add(match.element);
      return match;
    });
    const first = targets[0];
    const sourcePoint =
      first?.content && pointOnSource(first.element, markerOffset(review));
    const match: LocatedReview = {
      targets,
      textTargets,
      sourcePoint,
      removals: new Set<number>(),
      covered: new Set<number>(),
    };
    located.set(review.id, match);
    const changes = collectChanges(state, review, match);
    previews.push(...changes);
    for (const { element } of changes) owners.push({ id: review.id, element });
  }
  for (const [id, match] of located)
    match.covered = coveredTargets(id, match, owners);
  state.selected = selectionOnPage(selection, page)
    ? selection.selections.map((picked) => {
        locators.push(watchLocator(picked.target));
        const element = selectedElement(
          state,
          picked,
          selection.context.revision,
          read,
        );
        if (element) elements.add(element);
        return element;
      })
    : [];
  state.located = located;
  state.elements = elements;
  state.locators = locators;
  state.undos = applyPreviews(previews);
  showHighlights(reviews, located);
}

function withSource<T>(state: PageState, read: () => T, notify = false) {
  undoPreviews(state.undos);
  state.page = state.route.address();
  try {
    return read();
  } finally {
    drawSource(state);
    state.dirty = false;
    if (notify) state.update();
  }
}

function sameReviews(
  previous: readonly SavedReview[],
  next: readonly SavedReview[],
) {
  return (
    previous.length === next.length &&
    previous.every(
      ({ id, draftVersion }, index) =>
        id === next[index]?.id && draftVersion === next[index]?.draftVersion,
    )
  );
}

function refresh(
  state: PageState,
  pending: readonly SavedReview[],
  sent: readonly SavedReview[],
) {
  readPageMutations();
  if (
    state.page === state.route.address() &&
    !state.dirty &&
    sameReviews(state.pending, pending) &&
    sameReviews(state.sent, sent)
  )
    return false;
  state.pending = pending;
  state.sent = sent;
  const start = performance.now();
  withSource(state, () => {});
  // Keep timing entries available to observers without retaining them in the page.
  performance.measure('humagent:preview', { start, end: performance.now() });
  performance.clearMeasures('humagent:preview');
  return true;
}

/** Keep the selection that the next source pass finds again. */
function select(state: PageState, selection: SelectionContext | undefined) {
  if (state.selection === selection) return;
  state.selection = selection;
  state.dirty = true;
}

function inspectPage(
  state: PageState,
  pending: readonly SavedReview[],
  sent: readonly SavedReview[],
  selection: SelectionContext | undefined,
  measure: boolean,
) {
  select(state, selection);
  if (!refresh(state, pending, sent) && !measure) return;
  const points = new Map<string, MarkerPosition>();
  for (const review of [...pending, ...sent]) {
    const located = state.located.get(review.id);
    if (!located || !hasMarker(targetState(state, located, 0))) continue;
    const point = visiblePoint(located, markerOffset(review));
    if (point) points.set(review.id, point);
  }
  return { points, selected: state.selected, ...resolutionReport(state) };
}

/** Find the element of each selected target again. */
function selectedElements(
  state: PageState,
  selection: SelectionContext | undefined,
) {
  select(state, selection);
  if (refresh(state, state.pending, state.sent)) state.update();
  return selectionOnPage(selection, state.route.address())
    ? state.selected
    : [];
}

function resolutionReport(state: PageState): ResolutionReport {
  const statuses = {
    missing: new Set<string>(),
    hidden: new Set<string>(),
    covered: new Set<string>(),
  } satisfies Record<DraftStatus, Set<string>>;
  const otherPage = new Set<string>();
  const entries: [string, PageResolution['reviews'][string]][] = [];
  for (const draft of state.pending) {
    const match = state.located.get(draft.id);
    if (!match) {
      otherPage.add(draft.id);
      continue;
    }
    const { entry, status } = lookupDraft(state, draft, match);
    if (status) statuses[status].add(draft.id);
    entries.push([draft.id, entry]);
  }
  return {
    ...statuses,
    otherPage,
    resolution: {
      page: state.page,
      revision: state.route.revision,
      reviews: Object.fromEntries(entries),
    },
  };
}

/** List the targets that the source lookup did not find, and give the status of the draft. */
function lookupDraft(
  state: PageState,
  draft: SavedReview,
  match: LocatedReview,
): { entry: PageResolution['reviews'][string]; status?: DraftStatus } {
  const unresolved: number[] = [];
  const entry = {
    draftVersion: draft.draftVersion,
    revision: draft.context.revision,
    unresolved,
  };
  let status: DraftStatus | undefined;
  for (const index of match.targets.keys()) {
    const target = targetState(state, match, index);
    if (target === 'covered') status = 'covered';
    else if (target === 'hidden') status ??= 'hidden';
    if (target !== 'missing' && target !== 'missing-text') continue;
    if (unresolved.length === LOOKUP_INDEX_LIMIT)
      return { entry: { ...entry, partial: true }, status: 'missing' };
    unresolved.push(index);
  }
  return { entry, status: unresolved.length ? 'missing' : status };
}

/** Select every target of a draft, or nothing unless the page shows them all. */
function savedSelections(
  state: PageState,
  draft: SavedReview,
  text: boolean,
): Selection[] | undefined {
  const located = state.located.get(draft.id);
  if (!located || !draft.targets.length) return;
  const selections: Selection[] = [];
  for (const [index, target] of draft.targets.entries()) {
    const match = located.targets[index];
    if (!match || targetState(state, located, index) !== 'found') return;
    const content = draftContent(match, text || located.textTargets.has(index));
    if (!content) return;
    const { element } = match;
    const { left, top, width, height } = element.getBoundingClientRect();
    selections.push({
      element,
      target,
      textNode: text ? content.text?.node : undefined,
      anchor: { x: left + width / 2, y: top + height },
    });
  }
  return selections;
}

function selectedElement(
  state: PageState,
  selection: Selection,
  revision: string,
  read: (element: Element) => string,
) {
  const match = locate(state, selection.target, revision, read);
  if (!match?.content) return;
  // An inline editor replaced a text node of the clicked element, so both must stay.
  if (
    !selection.textNode ||
    (match.element === selection.element &&
      match.content.text?.node === selection.textNode)
  )
    return match.element;
}

/** Check that the source still resolves each selected target. */
function resolveSelections(state: PageState, selection: SelectionContext) {
  if (!selectionOnPage(selection, state.route.address())) return false;
  if (!selection.selections.length) return true;
  select(state, selection);
  withSource(state, () => {}, true);
  return (
    selectionOnPage(selection, state.route.address()) &&
    state.selected.length === selection.selections.length &&
    state.selected.every((element) => element !== undefined)
  );
}

function mountInline(state: PageState, node: Text, editor: HTMLElement) {
  const parent = node.parentNode;
  if (!parent || !node.isConnected) return () => {};
  editor.dataset.humagentUi = '';
  editor.dataset.humagentInline = '';
  state.editors.set(editor, node);
  writePage(() => node.replaceWith(editor));
  state.update();
  return () => {
    if (editor.parentNode === parent) writePage(() => editor.replaceWith(node));
    state.editors.delete(editor);
    state.dirty = true;
    state.update();
  };
}

/**
 * What Humagent does with a page pointer event.
 * - `open`: open the tool's editor with the clicked element.
 * - `select`: change the selection. `add` adds or removes the element.
 * - `stop`: keep the event from the page and do nothing else.
 */
export type PageClick =
  | {
      readonly action: 'open';
      readonly plugin: Plugin;
      readonly block: boolean;
    }
  | { readonly action: 'select'; readonly add: boolean }
  | { readonly action: 'stop' };

function stopPageEvent(event: MouseEvent) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

function onPageClick(
  state: PageState,
  event: MouseEvent,
  clickFor: (event: MouseEvent, targetable: boolean) => PageClick | undefined,
  pick: (click: PageClick, selection: Selection, context: Context) => void,
  refuse: () => void,
) {
  const click = clickFor(event, isTarget(event.target));
  if (!click) return;
  if (click.action === 'stop') return stopPageEvent(event);
  const open = click.action === 'open';
  const context = state.route.context();
  // Shift with a click extends the page selection, which is not a text target.
  const selection = pickTarget(
    event,
    open ? click.plugin.target : 'element',
    open || !click.add,
    state.editors,
    (read) => withSource(state, read, true),
  );
  if (selection === 'unavailable') refuse();
  else if (selection) pick(click, selection, context);
  else if (open && click.block) stopPageEvent(event);
}

function listenForPageEvents(
  state: PageState,
  clickFor: Parameters<typeof onPageClick>[2],
  pick: Parameters<typeof onPageClick>[3],
  refuse: () => void,
  keyCommand: (event: KeyboardEvent) => void,
) {
  window.__humagentCapture!((event) => {
    if (event instanceof PopStateEvent) return state.route.sync();
    if (event instanceof KeyboardEvent) return keyCommand(event);
    if (
      event.target instanceof Element &&
      Element.prototype.closest.call(event.target, '[data-humagent-ui]')
    )
      return;
    onPageClick(state, event, clickFor, pick, refuse);
  });
}

/** Run `run` once in the next turn of `queue`, however often the result is called before. */
function coalesce(queue: (callback: () => void) => unknown, run: () => void) {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    queue(() => {
      queued = false;
      run();
    });
  };
}

export function createPage(
  route: PageRoute,
  ingress: ReviewIngress,
  sheets: ReadonlyMap<string, CSSStyleSheet>,
  update: () => void,
) {
  const schedule = coalesce(requestAnimationFrame, update);
  let passes = 0;
  const microtask = coalesce(queueMicrotask, () => {
    if (passes++ === 0)
      requestAnimationFrame(() => {
        passes = 0;
      });
    update();
  });
  // A page that reverts foreign DOM changes in its own observer could loop forever in microtasks.
  const updateBeforePaint = () =>
    passes < MICROTASK_PASSES ? microtask() : schedule();
  const state: PageState = {
    route,
    ingress,
    sheets,
    update: schedule,
    editors: new Map(),
    pending: [],
    sent: [],
    page: route.address(),
    elements: new Set(),
    locators: [],
    located: new Map(),
    selected: [],
    undos: [],
    dirty: true,
    positional: route.file,
  };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  watchPage((records) => {
    state.dirty ||= invalidates(records, state.elements, state.locators);
    if (state.dirty) updateBeforePaint();
    else schedule();
  });
  route.watch(updateBeforePaint);
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  if (document.body) new ResizeObserver(schedule).observe(document.body);
  return {
    route,
    inspect: (
      pending: readonly SavedReview[],
      sent: readonly SavedReview[],
      selection: SelectionContext | undefined,
      measure: boolean,
    ) => inspectPage(state, pending, sent, selection, measure),
    elements: (selection: SelectionContext | undefined) =>
      selectedElements(state, selection),
    lookup(drafts: readonly SavedReview[], sent: readonly SavedReview[]) {
      if (refresh(state, drafts, sent)) schedule();
      return resolutionReport(state);
    },
    resolveSelections: (selection: SelectionContext) =>
      resolveSelections(state, selection),
    selections(
      draft: SavedReview,
      pending: readonly SavedReview[],
      sent: readonly SavedReview[],
      text: boolean,
    ) {
      if (refresh(state, pending, sent)) schedule();
      return savedSelections(state, draft, text);
    },
    inline: (node: Text, editor: HTMLElement) =>
      mountInline(state, node, editor),
    listen: (
      clickFor: Parameters<typeof listenForPageEvents>[1],
      pick: Parameters<typeof listenForPageEvents>[2],
      refuse: Parameters<typeof listenForPageEvents>[3],
      keyCommand: Parameters<typeof listenForPageEvents>[4],
    ) => listenForPageEvents(state, clickFor, pick, refuse, keyCommand),
  };
}

export type Page = ReturnType<typeof createPage>;
