import type { ChangeContext, ChangeType, Plugin } from '@/plugin-api';
import type { Input, OwnerBootstrap } from '@/protocol';
import type { Context, PageResolution, SavedReview, Target } from '@/session';
import { createElement } from '@/shared/dom';
import type { MarkerPosition } from '@/shared/marker';
import {
  anchorOffsets,
  resolveAnchor,
  restoreRange,
  snapshotRange,
  textRuns,
  type RangeSnapshot,
} from './anchors';
import { builtInChanges } from './changes';
import css from './page.css?inline';
import { applyPreviews, undoPreviews, type PreviewChange } from './previews';
import {
  findTarget,
  isTarget,
  pickTarget,
  resolveTextNode,
  type Selection,
} from './targets';

type PageLookup = NonNullable<Input<'send'>['resolution']>;

// Bound each draft's contribution to Send independently of its target count.
const LOOKUP_INDEX_LIMIT = 16;
const HIGHLIGHT = 'humagent-draft';

interface LocatedTarget {
  readonly element: Element;
  readonly text?: ReturnType<typeof resolveTextNode>;
  readonly range?: RangeSnapshot;
}

interface LocatedReview {
  readonly targets: readonly (LocatedTarget | undefined)[];
  /** Marker position in document coordinates before previews. */
  readonly sourcePoint?: MarkerPosition;
}

interface PageState {
  readonly bootstrap: OwnerBootstrap;
  readonly plugins: ReadonlyMap<string, Plugin>;
  readonly observer: MutationObserver;
  readonly editors: Map<Node, Text>;
  reviews: readonly SavedReview[];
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

export function changeType(
  plugin: Plugin | undefined,
  name: string,
): ChangeType | undefined {
  if (Object.hasOwn(builtInChanges, name)) return builtInChanges[name];
  const types = plugin?.changes;
  if (types && Object.hasOwn(types, name)) return types[name];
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
  const element = first?.element;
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

function sourceMutation({ target }: MutationRecord) {
  const element = target instanceof Element ? target : target.parentElement;
  return !element?.closest('[data-humagent-ui]');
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
  read: (element: Element) => string,
): LocatedTarget | undefined {
  const element = findTarget(target, read);
  if (!element) return;
  const text = resolveTextNode(element, target, state.editors);
  if (typeof target.textNode === 'number' && !text) return;
  if (!target.anchor || text) return { element, text };
  if (!anchorOffsets(read(element), target.anchor)) return;
  const range = resolveAnchor(textRuns(element, state.editors), target.anchor);
  return { element, range: range && snapshotRange(range) };
}

function collectChanges(
  state: PageState,
  review: SavedReview,
  targets: readonly (LocatedTarget | undefined)[],
) {
  const plugin = state.plugins.get(review.tool);
  return review.changes.flatMap((change): PreviewChange[] => {
    const type = changeType(plugin, change.type);
    const match = targets[change.target];
    const target = review.targets[change.target];
    if (!type || !match || !target || !type.validate(change.value)) return [];
    const context: ChangeContext = {
      element: match.element,
      target,
      textNode: match.text?.node,
      textNodeIndex: match.text?.index,
      value: change.value,
      oldValue: change.oldValue,
    };
    return [{ type, context, order: change.order }];
  });
}

function highlightRange(
  { element, text, range: bounds }: LocatedTarget,
  target: Target,
) {
  if (!target.anchor) return;
  if (text?.node.isConnected) {
    const range = document.createRange();
    range.selectNodeContents(text.node);
    return range;
  }
  return bounds && restoreRange(element, bounds);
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
      const locatedTarget = match.targets[index];
      const range = locatedTarget && highlightRange(locatedTarget, target);
      if (range) highlight.add(range);
    }
  }
  CSS.highlights.set(HIGHLIGHT, highlight);
}

function drawSource(state: PageState) {
  const read = (element: Element) => readText(state.editors, element);
  const located: PageState['located'] = new Map();
  const previews: PreviewChange[] = [];
  for (const review of state.reviews) {
    if (review.context.page !== state.bootstrap.page) continue;
    const targets = review.targets.map((target) => locate(state, target, read));
    const first = targets[0];
    const sourcePoint =
      first && pointOnSource(first.element, markerOffset(review));
    located.set(review.id, { targets, sourcePoint });
    for (const preview of collectChanges(state, review, targets))
      previews.push(preview);
  }
  state.located = located;
  state.undos = applyPreviews(previews);
  showHighlights(state.reviews, located);
}

function withSource<T>(state: PageState, read: () => T) {
  noteMutations(state, state.observer.takeRecords());
  undoPreviews(state.undos);
  try {
    return read();
  } finally {
    drawSource(state);
    // Preview writes are synchronous and belong to this pass.
    state.observer.takeRecords();
    state.dirty = false;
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

function refresh(state: PageState, reviews: readonly SavedReview[]) {
  noteMutations(state, state.observer.takeRecords());
  if (!state.dirty && sameReviews(state.reviews, reviews)) return;
  state.reviews = reviews;
  withSource(state, () => {});
}

function inspectPage(state: PageState, reviews: readonly SavedReview[]) {
  refresh(state, reviews);
  const { page, revision } = state.bootstrap;
  const points = new Map<string, MarkerPosition>();
  const results: [string, PageResolution['reviews'][string]][] = [];
  for (const review of reviews) {
    const located = state.located.get(review.id);
    if (!located) continue;
    const point = visiblePoint(located, markerOffset(review));
    if (point) points.set(review.id, point);
    const targets = review.targets.map((target, index) => ({
      target,
      found: !!located.targets[index],
    }));
    results.push([review.id, { revision: review.context.revision, targets }]);
  }
  const resolution: PageResolution = {
    page,
    revision,
    reviews: Object.fromEntries(results),
  };
  return { resolution, points };
}

function lookupDraft(
  draft: SavedReview,
  targets: readonly (LocatedTarget | undefined)[],
): PageLookup['reviews'][string] {
  const unresolved: number[] = [];
  const entry = {
    draftVersion: draft.draftVersion,
    revision: draft.context.revision,
    unresolved,
  };
  for (const [index, target] of targets.entries()) {
    if (target) continue;
    if (unresolved.length === LOOKUP_INDEX_LIMIT)
      return { ...entry, partial: true };
    unresolved.push(index);
  }
  return entry;
}

function lookupPage(
  state: PageState,
  drafts: readonly SavedReview[],
  sent: readonly SavedReview[],
): PageLookup {
  refresh(state, [...drafts, ...sent]);
  const { page, revision } = state.bootstrap;
  const reviews = drafts.flatMap((draft) => {
    const match = state.located.get(draft.id);
    return match
      ? [[draft.id, lookupDraft(draft, match.targets)] as const]
      : [];
  });
  return { page, revision, reviews: Object.fromEntries(reviews) };
}

function savedSelection(
  state: PageState,
  draft: SavedReview,
): Selection | undefined {
  const [target] = draft.targets;
  const match = state.located.get(draft.id)?.targets[0];
  if (!target || !match?.element.isConnected) return;
  const { element, text } = match;
  const { left, top, width, height } = element.getBoundingClientRect();
  return {
    element,
    target,
    textNode: text?.node,
    anchor: { x: left + width / 2, y: top + height },
  };
}

function matchesSelection(state: PageState, selection: Selection) {
  return withSource(state, () => {
    const match = locate(state, selection.target, (element) =>
      readText(state.editors, element),
    );
    return (
      match?.element === selection.element &&
      (!selection.textNode || match.text?.node === selection.textNode)
    );
  });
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
  return () => {
    noteMutations(state, state.observer.takeRecords());
    if (editor.parentNode === parent) editor.replaceWith(node);
    state.editors.delete(editor);
    state.observer.takeRecords();
    state.dirty = true;
  };
}

function listenForTools(
  state: PageState,
  pluginFor: (event: MouseEvent) => Plugin | undefined,
  open: (plugin: Plugin, selection: Selection) => void,
) {
  for (const type of ['click', 'dblclick'] as const)
    window.addEventListener(
      type,
      (event) => {
        const plugin = pluginFor(event);
        if (!plugin || !isTarget(event.target)) return;
        const selection = pickTarget(event, plugin, state.editors, (read) =>
          withSource(state, read),
        );
        if (selection) open(plugin, selection);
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
    editors: new Map(),
    reviews: [],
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
    inspect: (reviews: readonly SavedReview[]) => inspectPage(state, reviews),
    lookup(drafts: readonly SavedReview[], sent: readonly SavedReview[]) {
      schedule();
      return lookupPage(state, drafts, sent);
    },
    matchesSelection: (selection: Selection) =>
      matchesSelection(state, selection),
    selection: (draft: SavedReview) => savedSelection(state, draft),
    inline: (node: Text, editor: HTMLElement) =>
      mountInline(state, node, editor),
    listen: (
      pluginFor: Parameters<typeof listenForTools>[1],
      open: Parameters<typeof listenForTools>[2],
    ) => listenForTools(state, pluginFor, open),
  };
}

export type Page = ReturnType<typeof createPage>;
