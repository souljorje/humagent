/** Capture and find a locator on the source page. */
import type { Target } from '@/session';
import { clickPoint } from '@/shared/dom';
import type { MarkerPosition } from '@/shared/marker';

const UI_HOST = '[data-humagent-ui]';
const POSITIONAL =
  /(?<!\\):(?:nth-(?:last-)?|first-|last-|only-)(?:child|of-type)\b/i;
const bindings = new Map<string, WeakRef<Element>>();

function isTarget(value: EventTarget | null): value is Element {
  return (
    value instanceof Element &&
    value !== document.documentElement &&
    value !== document.body &&
    !value.closest(`${UI_HOST},head,script,style`)
  );
}

function selector(element: Element) {
  const parts: string[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    const { localName } = node;
    const tag = CSS.escape(localName);
    if (node.id) {
      parts.unshift(`${tag}#${CSS.escape(node.id)}`);
      break;
    }
    const siblings = [...(node.parentElement?.children ?? [])].filter(
      (sibling) => sibling.localName === localName,
    );
    parts.unshift(
      siblings.length > 1
        ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})`
        : tag,
    );
  }
  return parts.join(' > ');
}

const normalizedText = (element: Element) =>
  (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 4000);

function findUnique(selector: string) {
  try {
    const matches = document.querySelectorAll(selector);
    const match = matches.item(0);
    return matches.length === 1 && isTarget(match) ? match : undefined;
  } catch {
    return undefined;
  }
}

function uniqueTextMatch(selector: string, text: string | undefined) {
  const path = selector.replace(/(?<!\\):nth-of-type\(\d+\)/g, '');
  try {
    return (
      [...document.querySelectorAll(path)].filter(
        (element) => isTarget(element) && normalizedText(element) === text,
      ).length === 1
    );
  } catch {
    return false;
  }
}

function captureLocator(element: Element, selector: string, text: string) {
  const elementKey = crypto.randomUUID();
  bindings.set(elementKey, new WeakRef(element));
  return { elementKey, uniqueText: uniqueTextMatch(selector, text) };
}

export function findTarget(
  { id, selector, text, elementKey, uniqueText }: Target,
  sameRevision: boolean,
) {
  const byId = id
    ? findUnique(`#${CSS.escape(id)},[data-humagent-id=${CSS.escape(id)}]`)
    : undefined;
  const element = byId ?? (selector && findUnique(selector));
  if (!element || (text !== undefined && text !== normalizedText(element)))
    return;
  const key = typeof elementKey === 'string' ? elementKey : undefined;
  const bound = key ? bindings.get(key) : undefined;
  if (bound) return bound.deref() === element ? element : undefined;
  // An index can name a different node after DOM edits. Restore it only when
  // the text distinguished it at capture and still does in the same revision.
  if (
    !byId &&
    selector &&
    POSITIONAL.test(selector) &&
    !(sameRevision && uniqueText === true && uniqueTextMatch(selector, text))
  )
    return;
  if (key) bindings.set(key, new WeakRef(element));
  return element;
}

export interface Selection {
  readonly target: Target;
  readonly anchor: MarkerPosition;
}

function pick(
  event: MouseEvent,
  active: () => boolean,
  onSelect: (selection: Selection) => void,
) {
  if (!active() || event.button !== 0 || !isTarget(event.target)) return;
  const element = event.target;
  const id = element.id || element.getAttribute('data-humagent-id');
  const path = selector(element);
  const text = normalizedText(element);
  const { left, top, width, height } = element.getBoundingClientRect();
  const point = clickPoint(event) ?? {
    x: left + width / 2,
    y: top + height / 2,
  };
  event.preventDefault();
  event.stopImmediatePropagation();
  onSelect({
    anchor: { x: point.x, y: top + height },
    target: {
      ...(id ? { id } : {}),
      selector: path,
      text,
      ...captureLocator(element, path, text),
      point: { x: Math.round(point.x - left), y: Math.round(point.y - top) },
    },
  });
}

/** Observe one click while a tool is active. Capture precedes source-page click handlers. */
export function listenForSelection(
  active: () => boolean,
  onSelect: (selection: Selection) => void,
) {
  window.addEventListener(
    'click',
    (event) => pick(event, active, onSelect),
    true,
  );
}
