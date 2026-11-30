import type {
  ChangeContext,
  ChangeInput,
  ChangeType,
  Plugin,
} from '@/plugin-api';
import type { OwnerBootstrap } from '@/protocol';
import type { Context, PageResolution, SavedReview, Target } from '@/session';
import { createElement } from '@/shared/dom';
import type { MarkerPosition } from '@/shared/marker';
import { restoreAnchor, textRuns } from './anchors';
import { pluginApi } from './changes';
import css from './page.css?inline';
import { applyPreviews, undoPreviews, type PreviewChange } from './previews';
import {
  findTarget,
  isTarget,
  pickTarget,
  resolveTargetText,
  type Selection,
} from './targets';

// Bound each draft's contribution to Send independently of its target count.
const LOOKUP_INDEX_LIMIT = 16;
const HIGHLIGHT = 'humagent-draft';

export interface LocatedTarget {
  readonly element: Element;
  readonly content: ReturnType<typeof resolveTargetText>;
}

interface ResolutionReport {
  readonly missing: ReadonlySet<string>;
  readonly resolution: PageResolution;
}

interface LocatedReview {
  readonly targets: readonly (LocatedTarget | undefined)[];
  readonly textTargets: ReadonlySet<number>;
  /** Marker position in document coordinates before previews. */
  readonly sourcePoint?: MarkerPosition;
}

interface PageState {
  readonly bootstrap: OwnerBootstrap;
  readonly plugins: ReadonlyMap<string, Plugin>;
  readonly observer: MutationObserver;
  readonly editors: Map<Node, Text>;
  readonly update: () => void;
  pending: readonly SavedReview[];
  sent: readonly SavedReview[];
  report: ResolutionReport;
  located: Map<string, LocatedReview>;
  undos: readonly (() => void)[];
  dirty: boolean;
}

export function mountOverlay(styles: CSSStyleSheet) {
  const host = createElement('div', { dataset: { humagentUi: '' } });
  host.popover = 'manual';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [styles];
  // The top layer keeps the host fixed to the viewport even if html is transformed.
  document.documentElement.append(host);
  host.showPopover();
  return shadow;
}

export function pageContext({ page, revision }: OwnerBootstrap): Context {
  return {
    page,
    revision,
    title: document.title,
    viewport: { width: innerWidth, height: innerHeight },
  };
}

function changeType(
  plugin: Plugin | undefined,
  name: string,
): ChangeType | undefined {
  const builtIn: Readonly<Record<string, ChangeType>> = pluginApi.changes;
  if (Object.hasOwn(builtIn, name)) return builtIn[name];
  const types = plugin?.changes;
  if (types && Object.hasOwn(types, name)) return types[name];
}

export function validateChange(
  plugin: Plugin | undefined,
  change: ChangeInput,
  { element, content }: LocatedTarget,
) {
  const type = changeType(plugin, change.type);
  const { value, oldValue } = change;
  const values = { api: pluginApi, value, oldValue };
  if (!type?.validate(value, values)) return;
  const context: ChangeContext = {
    ...values,
    element,
    textNode: content?.text?.node,
    textNodeIndex: content?.text?.index,
  };
  return { type, values, context };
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
  const element = first?.content && first.element;
  if (!element?.isConnected) return;
  const rect = element.getBoundingClientRect();
  const point =
    rect.width && rect.height
      ? isVisible(element) && pointInRect(rect, offset)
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

function ownNode(node: Node) {
  const element = node instanceof Element ? node : node.parentElement;
  return !!element?.closest('[data-humagent-ui]');
}

function sourceMutation(record: MutationRecord) {
  if (ownNode(record.target)) return false;
  return (
    record.type !== 'childList' ||
    [...record.addedNodes, ...record.removedNodes].some(
      (node) => !ownNode(node),
    )
  );
}

function noteMutations(state: PageState, records: readonly MutationRecord[]) {
  state.dirty ||= records.some(sourceMutation);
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
  equalRevision: boolean,
  read: (element: Element) => string,
): LocatedTarget | undefined {
  const element = findTarget(target, equalRevision, read);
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
  targets: readonly (LocatedTarget | undefined)[],
) {
  const plugin = state.plugins.get(review.tool);
  return review.changes.flatMap((change): PreviewChange[] => {
    const match = targets[change.target];
    if (!match) return [];
    const validated = validateChange(plugin, change, match);
    if (!validated) return [];
    const prepared = validated.type.prepare(validated.context);
    return prepared
      ? [{ prepared, element: match.element, order: change.order }]
      : [];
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
  const { page, revision } = state.bootstrap;
  const read = (element: Element) => readText(state.editors, element);
  const located: PageState['located'] = new Map();
  const missing = new Set<string>();
  const entries: [string, PageResolution['reviews'][string]][] = [];
  const previews: PreviewChange[] = [];
  const reviews = [...state.pending, ...state.sent];
  for (const [index, review] of reviews.entries()) {
    if (review.context.page !== page) continue;
    const equalRevision = review.context.revision === revision;
    const textTargets = new Set(
      review.changes.flatMap((change) =>
        change.type === 'text' ? [change.target] : [],
      ),
    );
    const targets = review.targets.map((target) =>
      locate(state, target, equalRevision, read),
    );
    const first = targets[0];
    const sourcePoint =
      first?.content && pointOnSource(first.element, markerOffset(review));
    const match = { targets, textTargets, sourcePoint };
    located.set(review.id, match);
    if (index < state.pending.length) {
      const entry = lookupDraft(review, match);
      if (entry.unresolved.length) missing.add(review.id);
      entries.push([review.id, entry]);
    }
    for (const preview of collectChanges(state, review, targets))
      previews.push(preview);
  }
  state.located = located;
  state.report = {
    missing,
    resolution: { page, revision, reviews: Object.fromEntries(entries) },
  };
  state.undos = applyPreviews(previews);
  showHighlights(reviews, located);
}

function withSource<T>(state: PageState, read: () => T, notify = false) {
  noteMutations(state, state.observer.takeRecords());
  undoPreviews(state.undos);
  try {
    return read();
  } finally {
    drawSource(state);
    // Preview writes are synchronous and belong to this pass.
    state.observer.takeRecords();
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
  noteMutations(state, state.observer.takeRecords());
  if (
    !state.dirty &&
    sameReviews(state.pending, pending) &&
    sameReviews(state.sent, sent)
  )
    return false;
  state.pending = pending;
  state.sent = sent;
  withSource(state, () => {});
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
    if (!located) continue;
    const point = visiblePoint(located, markerOffset(review));
    if (point) points.set(review.id, point);
  }
  return { points, missing: state.report.missing };
}

function lookupDraft(
  draft: SavedReview,
  { targets, textTargets }: LocatedReview,
): PageResolution['reviews'][string] {
  const unresolved: number[] = [];
  const entry = {
    draftVersion: draft.draftVersion,
    revision: draft.context.revision,
    unresolved,
  };
  for (const [index, target] of targets.entries()) {
    if (draftContent(target, textTargets.has(index))) continue;
    if (unresolved.length === LOOKUP_INDEX_LIMIT)
      return { ...entry, partial: true };
    unresolved.push(index);
  }
  return entry;
}

function savedSelection(
  state: PageState,
  draft: SavedReview,
): Selection | undefined {
  const [target] = draft.targets;
  const located = state.located.get(draft.id);
  if (!located) return;
  const match = located.targets[0];
  if (!target || !match?.element.isConnected) return;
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
      const match = locate(
        state,
        selection.target,
        revision === state.bootstrap.revision,
        (element) => readText(state.editors, element),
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
  noteMutations(state, state.observer.takeRecords());
  state.editors.set(editor, node);
  node.replaceWith(editor);
  state.observer.takeRecords();
  state.update();
  return () => {
    noteMutations(state, state.observer.takeRecords());
    if (editor.parentNode === parent) editor.replaceWith(node);
    state.editors.delete(editor);
    state.observer.takeRecords();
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
  plugins: ReadonlyMap<string, Plugin>,
  update: () => void,
) {
  let frame: number | undefined;
  const schedule = () => {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      update();
    });
  };
  const observer = new MutationObserver((records) => {
    noteMutations(state, records);
    if (state.dirty) schedule();
  });
  const state: PageState = {
    bootstrap,
    plugins,
    observer,
    update: schedule,
    editors: new Map(),
    pending: [],
    sent: [],
    report: {
      missing: new Set(),
      resolution: {
        page: bootstrap.page,
        revision: bootstrap.revision,
        reviews: {},
      },
    },
    located: new Map(),
    undos: [],
    dirty: true,
  };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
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
      return state.report;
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
