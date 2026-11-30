import type { Input, OwnerBootstrap } from '@/protocol';
import type { Context, PageResolution, SavedReview } from '@/session';
import { createElement } from '@/shared/dom';
import type { MarkerPosition } from '@/shared/marker';
import { findTarget } from './targets';

type PageLookup = NonNullable<Input<'send'>['resolution']>;

// Bound each draft's contribution to Send independently of its target count.
const LOOKUP_INDEX_LIMIT = 16;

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

function visiblePoint(element: Element, point?: MarkerPosition) {
  const { left, top, width, height } = element.getBoundingClientRect();
  if (
    !width ||
    !height ||
    element.checkVisibility?.({
      visibilityProperty: true,
      opacityProperty: true,
    }) === false
  )
    return;
  const x = left + Math.max(0, Math.min(width, point?.x ?? width / 2));
  const y = top + Math.max(0, Math.min(height, point?.y ?? height / 2));
  if (x >= 0 && x < innerWidth && y >= 0 && y < innerHeight) return { x, y };
}

export function inspectPage(
  { page, revision }: OwnerBootstrap,
  reviews: readonly SavedReview[],
) {
  const points = new Map<string, MarkerPosition>();
  const results: [string, PageResolution['reviews'][string]][] = [];
  for (const review of reviews) {
    if (review.context.page !== page) continue;
    const targets = review.targets.map((target, index) => {
      const element = findTarget(target, review.context.revision === revision);
      if (index === 0 && element) {
        const point = visiblePoint(element, review.marker ?? target.point);
        if (point) points.set(review.id, point);
      }
      return { target, found: element !== undefined };
    });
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
  revision: string,
): PageLookup['reviews'][string] {
  const unresolved: number[] = [];
  const entry = {
    draftVersion: draft.draftVersion,
    revision: draft.context.revision,
    unresolved,
  };
  const sameRevision = entry.revision === revision;
  for (const [index, target] of draft.targets.entries()) {
    if (findTarget(target, sameRevision)) continue;
    if (unresolved.length === LOOKUP_INDEX_LIMIT)
      return { ...entry, partial: true };
    unresolved.push(index);
  }
  return entry;
}

export function lookupPage(
  { page, revision }: OwnerBootstrap,
  drafts: readonly SavedReview[],
): PageLookup {
  const reviews = drafts
    .filter((draft) => draft.context.page === page)
    .map((draft) => [draft.id, lookupDraft(draft, revision)] as const);
  return { page, revision, reviews: Object.fromEntries(reviews) };
}

export function watchPage(update: () => void) {
  let frame: number | undefined;
  const schedule = () => {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      update();
    });
  };
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  new ResizeObserver(schedule).observe(document.body);
}
