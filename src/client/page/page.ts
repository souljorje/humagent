import type { Plugin } from '@/plugin-api';
import type { OwnerBootstrap } from '@/protocol';
import type { PageResolution, SavedReview, Target } from '@/session';
import { createElement } from '@/shared/dom';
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

interface PageState {
  readonly bootstrap: OwnerBootstrap;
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
  const positional = state.positional && revision === state.bootstrap.revision;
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

function drawSource(state: PageState) {
  const { page } = state;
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

function inspectPage(
  state: PageState,
  pending: readonly SavedReview[],
  sent: readonly SavedReview[],
  measure: boolean,
) {
  if (!refresh(state, pending, sent) && !measure) return;
  const points = new Map<string, MarkerPosition>();
  for (const review of [...pending, ...sent]) {
    const located = state.located.get(review.id);
    if (!located || !hasMarker(targetState(state, located, 0))) continue;
    const point = visiblePoint(located, markerOffset(review));
    if (point) points.set(review.id, point);
  }
  return { points, ...resolutionReport(state) };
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
      revision: state.bootstrap.revision,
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

function savedSelection(
  state: PageState,
  draft: SavedReview,
): Selection | undefined {
  const [target] = draft.targets;
  const located = state.located.get(draft.id);
  if (!located) return;
  const match = located.targets[0];
  if (!target || !match || targetState(state, located, 0) !== 'found') return;
  const content = draftContent(match, located.textTargets.has(0));
  if (!content) return;
  const { element } = match;
  const { left, top, width, height } = element.getBoundingClientRect();
  return {
    element,
    target,
    textNode: content.text?.node,
    anchor: { x: left + width / 2, y: top + height },
  };
}

function resolveSelection(
  state: PageState,
  selection: Selection,
  revision: string,
) {
  return withSource(
    state,
    () => {
      const match = locate(state, selection.target, revision, (element) =>
        readText(state.editors, element),
      );
      if (
        match?.element === selection.element &&
        !!match.content &&
        (!selection.textNode || match.content.text?.node === selection.textNode)
      )
        return match;
    },
    true,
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

function listenForTools(
  state: PageState,
  pluginFor: (event: MouseEvent) => Plugin | undefined,
  open: (plugin: Plugin, selection: Selection) => void,
  refuse: () => void,
) {
  for (const type of ['click', 'dblclick'] as const)
    window.addEventListener(
      type,
      (event) => {
        const plugin = pluginFor(event);
        if (!plugin || !isTarget(event.target)) return;
        const selection = pickTarget(event, plugin, state.editors, (read) =>
          withSource(state, read, true),
        );
        if (selection === 'unavailable') refuse();
        else if (selection) open(plugin, selection);
      },
      true,
    );
}

export function createPage(
  bootstrap: OwnerBootstrap,
  route: PageRoute,
  ingress: ReviewIngress,
  sheets: ReadonlyMap<string, CSSStyleSheet>,
  update: () => void,
) {
  let frame: number | undefined;
  let passes = 0;
  const schedule = () => {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      update();
    });
  };
  const state: PageState = {
    bootstrap,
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
    undos: [],
    dirty: true,
    positional: route.file,
  };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  let queued = false;
  // A page that reverts foreign DOM changes in its own observer could loop forever in microtasks.
  const updateBeforePaint = () => {
    if (queued) return;
    if (passes >= MICROTASK_PASSES) return schedule();
    if (passes++ === 0)
      requestAnimationFrame(() => {
        passes = 0;
      });
    queued = true;
    queueMicrotask(() => {
      queued = false;
      update();
    });
  };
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
    inspect: (
      pending: readonly SavedReview[],
      sent: readonly SavedReview[],
      measure: boolean,
    ) => inspectPage(state, pending, sent, measure),
    lookup(drafts: readonly SavedReview[], sent: readonly SavedReview[]) {
      if (refresh(state, drafts, sent)) schedule();
      return resolutionReport(state);
    },
    resolveSelection: (selection: Selection, revision: string) =>
      resolveSelection(state, selection, revision),
    selection(
      draft: SavedReview,
      pending: readonly SavedReview[],
      sent: readonly SavedReview[],
    ) {
      if (refresh(state, pending, sent)) schedule();
      return savedSelection(state, draft);
    },
    inline: (node: Text, editor: HTMLElement) =>
      mountInline(state, node, editor),
    listen: (
      pluginFor: Parameters<typeof listenForTools>[1],
      open: Parameters<typeof listenForTools>[2],
      refuse: Parameters<typeof listenForTools>[3],
    ) => listenForTools(state, pluginFor, open, refuse),
  };
}

export type Page = ReturnType<typeof createPage>;
