import type { OwnerDraft, OwnerReviewItem } from '@humagent/contracts/owner';
import type {
  Change,
  ChangeInput,
  Context,
  MarkerPosition,
  Target,
} from '@humagent/contracts/review';

import { createElement } from '#browser/dom';
import type { Plugin } from '#browser/plugin-api';
import {
  pluginFailure,
  reviewContentOf,
  type ReviewEntry,
  type ReviewIngress,
} from '#browser/reviews';
import { textDiff } from '#browser/text-diff';

import { restoreAnchor, textRuns } from './anchors';
import { invalidates, watchLocator } from './invalidation';
import { readPageMutations, watchPage, writePage } from './mutations';
import { styledWrapper } from './plugin-styles';
import { applyPreviews, type PreviewChange, undoPreviews } from './previews';
import type { PageRoute } from './route';
import {
  allowsRange,
  findTarget,
  isTarget,
  keyboardTarget,
  pickTarget,
  resolveTargetText,
  type Selection,
  TARGET_ID_ATTRIBUTE,
} from './targets';

import css from './page.css?inline';

/** Every resolved text anchor of the drafts, unstyled. Browser tests read it to check anchor resolution. */
const HIGHLIGHT = 'humagent-draft';
/** The text of the draft that the owner points at. */
const ACTIVE_HIGHLIGHT = 'humagent-draft-active';
const CANDIDATES = `h1,h2,h3,h4,p,li,td,th,img,a,button,input,select,textarea,label,[${TARGET_ID_ATTRIBUTE}],[role]`;
const PREVIEW_MEASURE = 'humagent:preview';
// Later dirty passes in one frame wait for the frame callback.
const MICROTASK_PASSES = 4;
const PROPOSAL = Symbol();

interface LocatedTarget {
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
  readonly invalidated?: boolean;
}

interface Proposal extends ReturnType<ReviewIngress['proposedChanges']> {
  readonly owner: object;
  readonly selection: SelectionContext;
  readonly tool: string;
  readonly draft?: ReviewEntry;
  readonly fail: (cause: unknown) => void;
}

type PreviewRequest = Omit<Proposal, 'tool' | 'validated' | 'changes'> & {
  readonly plugin: Plugin;
  readonly changes: readonly ChangeInput[];
};

interface PageState {
  readonly ingress: ReviewIngress;
  readonly sheets: ReadonlyMap<string, CSSStyleSheet>;
  readonly route: PageRoute;
  readonly editors: Map<Node, Text>;
  readonly update: () => void;
  /** Show an error of plugin code. */
  readonly fail: (message: string) => void;
  /** The draft version of each draft whose preview failed. It stays without preview until it changes. */
  readonly broken: Map<string, number>;
  pending: readonly OwnerDraft[];
  sent: readonly OwnerReviewItem[];
  page: string;
  elements: ReadonlySet<Element>;
  locators: readonly ReturnType<typeof watchLocator>[];
  located: Map<string, LocatedReview>;
  /** The owner's selection, and its element of each target, found again by the target rule. */
  selection?: SelectionContext;
  selected: readonly (Element | undefined)[];
  undos: readonly (() => void)[];
  proposal?: Proposal;
  dirty: boolean;
  /** The source lookup may match by position. */
  readonly positional: boolean;
  /** The draft whose row or marker the owner points at. */
  highlighted?: string;
  /** The selection of the last inspection that the overlay received. */
  inspected?: SelectionContext;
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

/** Arrow keys visit the elements that the owner can see and point at. */
function isKeyboardTarget(element: Element) {
  if (!element.matches(CANDIDATES) || !isTarget(element) || !isVisible(element))
    return false;
  const { width, height } = element.getBoundingClientRect();
  return width > 0 && height > 0;
}

function isVisible(element: Element) {
  return element.checkVisibility({
    visibilityProperty: true,
    opacityProperty: true,
  });
}

function hasVisibleBox(element: Element | null) {
  while (element && getComputedStyle(element).display === 'contents')
    element = element.parentElement;
  return !element || isVisible(element);
}

function markerOffset(review: ReviewEntry) {
  return review.marker ?? reviewContentOf(review).targets[0]?.point;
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

function failPreview(state: PageState, review: ReviewEntry, cause: unknown) {
  state.broken.set(review.id, review.draftVersion);
  const message = pluginFailure(
    state.ingress.label(reviewContentOf(review).tool),
    cause,
  );
  // Report after the page write ends.
  queueMicrotask(() => state.fail(message));
}

/** Prepare the preview of each change of a draft. A failure drops all of them. */
function collectChanges(
  state: PageState,
  review: ReviewEntry,
  located: LocatedReview,
) {
  if (state.broken.get(review.id) === review.draftVersion) return [];
  const { tool, changes } = reviewContentOf(review);
  try {
    return prepareChanges(
      state,
      review.id,
      tool,
      changes,
      state.ingress.changes(review),
      located,
    );
  } catch (cause) {
    failPreview(state, review, cause);
    return [];
  }
}

function prepareChanges(
  state: PageState,
  owner: PreviewChange['owner'],
  tool: string,
  changes: readonly Change[],
  validated: ReturnType<ReviewIngress['changes']>,
  { targets, removals }: Pick<LocatedReview, 'targets' | 'removals'>,
) {
  const sheet = state.sheets.get(tool);
  return changes.flatMap((change, index): PreviewChange[] => {
    const match = targets[change.target];
    const entry = validated[index];
    if (!match || !entry) return [];
    const { element, content } = match;
    const prepared = entry.type.prepare({
      ...entry.values,
      element,
      textNode: content?.text?.node,
      textNodeIndex: content?.text?.index,
      styledWrapper: (node) => styledWrapper(sheet, node),
    });
    if (!prepared) return [];
    const wasVisible = change.type === 'remove' && isVisible(element);
    return [
      {
        owner,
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

function prepareProposal(
  state: PageState,
  targets: readonly (LocatedTarget | undefined)[],
) {
  const { proposal, selection } = state;
  if (
    !proposal ||
    proposal.selection !== selection ||
    !selectionOnPage(selection, state.page)
  )
    return;
  if (proposal.draft && !proposalDraftIsPending(state, proposal.draft)) return;
  if (!targets.every(Boolean)) return;
  try {
    const changes = proposal.changes.map((change, index) => ({
      ...change,
      order: index,
    }));
    return {
      draft: proposal.draft?.id,
      changes: prepareChanges(
        state,
        PROPOSAL,
        proposal.tool,
        changes,
        proposal.validated,
        { targets, removals: new Set() },
      ),
    };
  } catch (cause) {
    state.proposal = undefined;
    proposal.fail(cause);
  }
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

/** The ranges of the words that a text edit adds, as its pending row marks them. */
function editedRanges(node: Text, before: string) {
  const ranges: Range[] = [];
  let offset = 0;
  for (const { kind, text } of textDiff(before, node.data)) {
    if (kind === 'remove') continue;
    const end = Math.min(node.length, offset + text.length);
    // The words without the spaces around them.
    const start = offset + text.length - text.trimStart().length;
    const stop = end - (text.length - text.trimEnd().length);
    if (kind === 'add' && stop > start) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, stop);
      ranges.push(range);
    }
    offset = end;
  }
  return ranges;
}

/**
 * The text ranges of one draft's anchored targets.
 * `edited` narrows a text edit to the words it adds.
 */
function draftRanges(state: PageState, review: ReviewEntry, edited = false) {
  const match = state.located.get(review.id);
  if (!match) return [];
  return reviewContentOf(review).targets.flatMap((target, index) => {
    const located = target.anchor ? match.targets[index] : undefined;
    const textEdit = match.textTargets.has(index);
    const range = located && highlightRange(located, textEdit);
    if (!range) return [];
    const node = range.startContainer;
    const before = target.anchor?.quote;
    return edited && textEdit && node instanceof Text && before !== undefined
      ? editedRanges(node, before)
      : [range];
  });
}

function showHighlights(state: PageState) {
  const all = [...state.pending, ...state.sent].flatMap((review) =>
    draftRanges(state, review),
  );
  CSS.highlights.set(HIGHLIGHT, new Highlight(...all));
  showActiveHighlight(state);
}

function showActiveHighlight(state: PageState) {
  const { highlighted } = state;
  const review =
    highlighted &&
    [...state.pending, ...state.sent].find(({ id }) => id === highlighted);
  const ranges = review ? draftRanges(state, review, true) : [];
  if (ranges.length)
    CSS.highlights.set(ACTIVE_HIGHLIGHT, new Highlight(...ranges));
  else CSS.highlights.delete(ACTIVE_HIGHLIGHT);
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
  const selected = selectionOnPage(selection, page)
    ? selection.selections.map((picked) => {
        locators.push(watchLocator(picked.target));
        const match = selectedTarget(
          state,
          picked,
          selection.context.revision,
          read,
        );
        if (match) elements.add(match.element);
        return match;
      })
    : [];
  const proposed = prepareProposal(state, selected);
  for (const review of reviews) {
    const {
      context,
      changes: proposedChanges,
      targets: captured,
    } = reviewContentOf(review);
    if (context.page !== page) continue;
    const validChanges = state.ingress.changes(review);
    const textTargets = new Set(
      proposedChanges.flatMap((change, index) =>
        validChanges[index] && change.type === 'text' ? [change.target] : [],
      ),
    );
    const targets = captured.map((target) => {
      locators.push(watchLocator(target));
      const match = locate(state, target, context.revision, read);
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
    const changes =
      !previewable(review) || review.id === proposed?.draft
        ? []
        : collectChanges(state, review, match);
    previews.push(...changes);
    for (const { element } of changes) owners.push({ id: review.id, element });
  }
  for (const [id, match] of located)
    match.covered = coveredTargets(id, match, owners);
  state.selected = selected.map((match) => match?.element);
  state.located = located;
  state.elements = elements;
  state.locators = locators;
  if (proposed) {
    const order =
      previews.reduce((max, change) => Math.max(max, change.order), 0) + 1;
    previews.push(
      ...proposed.changes.map((change) => ({
        ...change,
        order: order + change.order,
      })),
    );
  }
  let proposalFailed = false;
  state.undos = applyPreviews(previews, (id, cause) => {
    if (id === PROPOSAL) {
      proposalFailed = true;
      state.proposal?.fail(cause);
      state.proposal = undefined;
    } else
      failPreview(
        state,
        reviews.find((review) => review.id === id)!,
        cause,
      );
  });
  if (proposalFailed) {
    undoPreviews(state.undos);
    drawSource(state);
    return;
  }
  showHighlights(state);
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

function previewable(review: ReviewEntry) {
  return (
    !('state' in review) ||
    review.state.kind === 'queued' ||
    review.state.kind === 'processing'
  );
}

function sameReviews(
  previous: readonly ReviewEntry[],
  next: readonly ReviewEntry[],
) {
  return (
    previous.length === next.length &&
    previous.every(
      (review, index) =>
        review.id === next[index]?.id &&
        review.draftVersion === next[index]?.draftVersion &&
        previewable(review) === previewable(next[index]!),
    )
  );
}

function refresh(
  state: PageState,
  pending: readonly OwnerDraft[],
  sent: readonly OwnerReviewItem[],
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
  performance.measure(PREVIEW_MEASURE, { start, end: performance.now() });
  performance.clearMeasures(PREVIEW_MEASURE);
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
  pending: readonly OwnerDraft[],
  sent: readonly OwnerReviewItem[],
  selection: SelectionContext | undefined,
  measure: boolean,
) {
  select(state, selection);
  // `elements()` can resolve a new selection first, so compare with the last inspection.
  const reselected = state.inspected !== selection;
  state.inspected = selection;
  if (!refresh(state, pending, sent) && !measure && !reselected) return;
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
  for (const draft of state.pending) {
    const match = state.located.get(draft.id);
    if (!match) {
      otherPage.add(draft.id);
      continue;
    }
    const status = draftStatus(state, match);
    if (status) statuses[status].add(draft.id);
  }
  return { ...statuses, otherPage };
}

/** A draft is missing if the source lookup did not find one of its targets. */
function draftStatus(
  state: PageState,
  match: LocatedReview,
): DraftStatus | undefined {
  let status: DraftStatus | undefined;
  for (const index of match.targets.keys()) {
    const target = targetState(state, match, index);
    if (target === 'missing' || target === 'missing-text') return 'missing';
    if (target === 'covered') status = 'covered';
    else if (target === 'hidden') status ??= 'hidden';
  }
  return status;
}

/** Select every target of a draft, or nothing unless the page shows them all. */
function savedSelections(
  state: PageState,
  draft: ReviewEntry,
  text: boolean,
): Selection[] | undefined {
  const located = state.located.get(draft.id);
  const { targets } = reviewContentOf(draft);
  if (!located || !targets.length) return;
  const selections: Selection[] = [];
  for (const [index, target] of targets.entries()) {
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

function selectedTarget(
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
    return match;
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

function preview(
  state: PageState,
  { plugin, changes, ...request }: PreviewRequest,
) {
  const { selection, owner, draft } = request;
  if (!selectionOnPage(selection, state.route.address())) return false;
  const proposal: Proposal = {
    ...request,
    ...state.ingress.proposedChanges(
      plugin,
      changes,
      selection.selections.map(({ target }) => target),
    ),
    tool: plugin.id,
  };
  if (draft && !proposalDraftIsPending(state, draft)) return false;
  select(state, selection);
  state.proposal = proposal;
  withSource(state, () => {}, true);
  if (state.selected.every(Boolean)) return state.proposal === proposal;
  clearPreview(state, owner);
  return false;
}

function proposalDraftIsPending(state: PageState, draft: ReviewEntry) {
  return state.pending.some(
    ({ id, draftVersion }) =>
      id === draft.id && draftVersion === draft.draftVersion,
  );
}

function clearPreview(state: PageState, owner: object) {
  if (state.proposal?.owner !== owner) return;
  state.proposal = undefined;
  withSource(state, () => {}, true);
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
  | {
      readonly action: 'select';
      readonly add: boolean;
      readonly rangeOnly?: boolean;
    }
  | { readonly action: 'range' }
  | { readonly action: 'stop'; readonly allowDefault?: boolean };

function stopPageEvent(event: MouseEvent, allowDefault = false) {
  if (!allowDefault) event.preventDefault();
  event.stopImmediatePropagation();
}

function onPageClick(
  state: PageState,
  event: MouseEvent,
  clickFor: (
    event: MouseEvent,
    targetable: boolean,
    ui: Element | null,
  ) => PageClick | undefined,
  pick: (click: PageClick, selection: Selection, context: Context) => void,
  refuse: () => void,
) {
  const ui =
    event.target instanceof Element
      ? Element.prototype.closest.call(event.target, '[data-humagent-ui]')
      : null;
  const click = clickFor(event, !ui && isTarget(event.target), ui);
  if (!click) return;
  if (click.action === 'stop') return stopPageEvent(event, click.allowDefault);
  if (click.action === 'range') return stopPageEvent(event, allowsRange(event));
  const open = click.action === 'open';
  const context = state.route.context();
  // Shift with a click extends the page selection, which is not a text target.
  const rangeOnly = click.action === 'select' && click.rangeOnly;
  const selection = pickTarget(
    event,
    open ? click.plugin.target : 'element',
    open || !click.add,
    state.editors,
    (read) => withSource(state, read, true),
    rangeOnly,
  );
  if (selection === 'unavailable') refuse();
  else if (selection) pick(click, selection, context);
  else if (!open || click.block) stopPageEvent(event);
}

function listenForPageEvents(
  state: PageState,
  clickFor: Parameters<typeof onPageClick>[2],
  pick: Parameters<typeof onPageClick>[3],
  refuse: () => void,
  keyCommand: (event: KeyboardEvent) => void,
) {
  window.__humagentCapture!((event) => {
    if (event instanceof KeyboardEvent) return keyCommand(event);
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
  fail: (message: string) => void,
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
    fail,
    broken: new Map(),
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
  let pointer: MarkerPosition | undefined;
  return {
    viewport: () => ({
      width: document.documentElement.clientWidth || innerWidth,
      height: document.documentElement.clientHeight || innerHeight,
    }),
    trackPointer(move: () => void) {
      const redraw = coalesce(requestAnimationFrame, move);
      window.addEventListener(
        'pointermove',
        ({ clientX, clientY }) => {
          pointer = { x: clientX, y: clientY };
          redraw();
        },
        true,
      );
      document.documentElement.addEventListener('pointerleave', () => {
        pointer = undefined;
        redraw();
      });
    },
    clearHover() {
      pointer = undefined;
    },
    hovered() {
      if (!pointer) return;
      const element = document.elementFromPoint(pointer.x, pointer.y);
      if (isTarget(element)) return element;
    },
    candidates() {
      const targets: Element[] = [];
      for (const element of document.querySelectorAll(CANDIDATES)) {
        if (!isKeyboardTarget(element)) continue;
        targets.push(element);
        if (targets.length === 2000) break;
      }
      return targets;
    },
    isKeyboardTarget,
    keyboardPick(element: Element) {
      return withSource(
        state,
        () => (isTarget(element) ? keyboardTarget(element) : undefined),
        true,
      );
    },
    pillPoint(element: Element, { target, textNode }: Selection) {
      const rect = element.getBoundingClientRect();
      const { x, y } = pointInRect(rect, target.point);
      return {
        x,
        y: Math.min(innerHeight, textNode && target.point ? y : rect.bottom),
      };
    },
    /** Highlight the text of one draft, or of none. */
    highlight(id: string | undefined) {
      if (state.highlighted === id) return;
      state.highlighted = id;
      showActiveHighlight(state);
    },
    reviewElements(id: string) {
      const review = state.located.get(id);
      return (
        review?.targets.map((target, index) =>
          target && targetState(state, review, index) === 'found'
            ? target.element
            : undefined,
        ) ?? []
      );
    },
    route,
    inspect: (
      pending: readonly OwnerDraft[],
      sent: readonly OwnerReviewItem[],
      selection: SelectionContext | undefined,
      measure: boolean,
    ) => inspectPage(state, pending, sent, selection, measure),
    elements: (selection: SelectionContext | undefined) =>
      selectedElements(state, selection),
    lookup(drafts: readonly OwnerDraft[], sent: readonly OwnerReviewItem[]) {
      if (refresh(state, drafts, sent)) schedule();
      return resolutionReport(state);
    },
    resolveSelections: (selection: SelectionContext) =>
      resolveSelections(state, selection),
    preview: (request: PreviewRequest) => preview(state, request),
    proposed: (owner: object) =>
      state.proposal?.owner === owner ? state.proposal.changes : undefined,
    clearPreview: (owner: object) => clearPreview(state, owner),
    selections(
      draft: OwnerDraft,
      pending: readonly OwnerDraft[],
      sent: readonly OwnerReviewItem[],
      text: boolean,
    ) {
      if (refresh(state, pending, sent)) schedule();
      return savedSelections(state, draft, text);
    },
    relatedSelections(review: OwnerReviewItem) {
      return withSource(state, () => {
        const selections = savedSelections(state, review, false);
        const captured = selections?.flatMap(({ element }) => {
          const target = keyboardTarget(element);
          return target ? [target] : [];
        });
        return captured?.length === review.content.targets.length
          ? captured
          : undefined;
      });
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
