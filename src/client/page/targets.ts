/** Capture and find a locator on the source page. */
import { clickPoint } from '@/client/dom';
import type { Plugin } from '@/plugin-api';
import type { Target, TargetInput } from '@/session';
import { LIMITS } from '@/shared/limits';
import type { MarkerPosition } from '@/shared/marker';

import {
  anchorFromRange,
  captureAnchor,
  resolveAnchor,
  resolveIndexedAnchor,
  restoreSelection,
  snapshotRange,
  textRuns,
} from './anchors';

const UI_HOST = '[data-humagent-ui]';
const SELECTOR_TOKEN =
  /\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\/\*[\s\S]*?\*\/|(:nth-(?:last-)?(?:child|of-type)\()|(:(?:first|last|only)-(?:child|of-type)(?![\w-]))|[[\]()]/gi;
const EDITOR_BLOCK =
  '[contenteditable]:not([contenteditable="false"]),input,textarea,select,option';

export function isTarget(
  value: EventTarget | null | undefined,
): value is Element {
  return (
    value instanceof Element &&
    value.isConnected &&
    value !== document.documentElement &&
    value !== document.body &&
    !Element.prototype.closest.call(value, UI_HOST + ',head,script,style')
  );
}

function selector(element: Element) {
  const parts: string[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    const { localName } = node;
    const tag = CSS.escape(localName);
    if (node.id) {
      parts.unshift(tag + '#' + CSS.escape(node.id));
      break;
    }
    let position = 1;
    for (
      let sibling = node.previousElementSibling;
      sibling;
      sibling = sibling.previousElementSibling
    )
      if (
        sibling.localName === localName &&
        sibling.namespaceURI === node.namespaceURI
      )
        position++;
    parts.unshift(tag + ':nth-of-type(' + position + ')');
  }
  return parts.join(' > ');
}

export const normalizeText = (text: string) =>
  text.trim().replace(/\s+/g, ' ').slice(0, 4000);

function matches(selector: string) {
  try {
    return [...document.querySelectorAll(selector)].filter(isTarget);
  } catch {
    return undefined;
  }
}

function withoutPositions(selector: string) {
  let depth = 0;
  let attribute = false;
  let stripping = false;
  let keepFrom = 0;
  let path = '';
  for (const match of selector.matchAll(SELECTOR_TOKEN)) {
    const [token, nth, position] = match;
    if (token === '[') attribute = true;
    else if (token === ']') attribute = false;
    if (attribute) continue;

    if (!depth && (nth || position)) {
      path += selector.slice(keepFrom, match.index);
      if (nth) stripping = true;
      else keepFrom = match.index + token.length;
    }
    if (nth || token === '(') depth++;
    else if (token === ')' && --depth === 0 && stripping) {
      keepFrom = match.index + 1;
      stripping = false;
    }
  }
  return path + selector.slice(keepFrom);
}

type ReadText = (element: Element) => string;
const domText: ReadText = (element) => element.textContent ?? '';

export function findTarget(
  { id, selector, text }: Target,
  equalRevision = false,
  read: ReadText = domText,
) {
  const matchesText = (element: Element) =>
    text === undefined || normalizeText(read(element)) === text;
  if (id) {
    const escaped = CSS.escape(id);
    const ids = matches(
      '#' + escaped + ',[data-humagent-id="' + escaped + '"]',
    );
    if (ids?.length === 1 && matchesText(ids[0]!)) return ids[0];
  }
  if (!selector) return;

  const exact = matches(selector);
  if (!exact) return;
  if (exact.length === 1 && matchesText(exact[0]!)) return exact[0];
  const unpositioned = withoutPositions(selector);
  if (unpositioned === selector || text === undefined) return;

  const candidates = matches(unpositioned)?.filter(matchesText);
  if (candidates?.length === 1) return candidates[0];
  if (equalRevision && candidates) {
    const positional = candidates.filter((element) => exact.includes(element));
    if (positional.length === 1) return positional[0];
  }
}

export function resolveTargetText(
  element: Element,
  target: Target,
  editors: ReadonlyMap<Node, Text>,
) {
  const direct = Array.from(
    element.childNodes,
    (node) => editors.get(node) ?? node,
  );
  const index = target.textNode;
  const anchor = target.anchor;
  const legacy = typeof index === 'number' && anchor?.start === undefined;

  if (anchor?.quote) {
    if (legacy) {
      const node = direct[index];
      if (node instanceof Text) {
        const range = resolveIndexedAnchor(node, anchor);
        if (range)
          return node.data === anchor.quote
            ? { text: { node, index }, range }
            : { range };
      }
      // A shifted legacy index can still show a uniquely located excerpt.
      const unique = resolveAnchor(textRuns(element, editors), {
        quote: anchor.quote,
      });
      return unique && { range: unique };
    }
    const range = resolveAnchor(textRuns(element, editors), anchor);
    if (!range) return;
    const { node, offset } = range.start;
    if (
      offset === 0 &&
      range.end.node === node &&
      range.end.offset === node.length
    ) {
      const resolvedIndex = direct.indexOf(node);
      if (resolvedIndex >= 0)
        return { text: { node, index: resolvedIndex }, range };
    }
    return { range };
  }
  if (legacy) {
    const node = direct[index];
    if (node instanceof Text) return { text: { node, index } };
    return;
  }

  const candidates = direct.filter(
    (node): node is Text => node instanceof Text && !!node.data.trim(),
  );
  const node = candidates.length === 1 ? candidates[0] : undefined;
  if (anchor && !node) return;
  return { text: node && { node, index: direct.indexOf(node) } };
}

export type Selection = {
  readonly element: Element;
  readonly anchor: MarkerPosition;
  readonly textNode?: Text;
} & (
  | { readonly captured: true; readonly target: TargetInput }
  | { readonly captured?: false; readonly target: Target }
);

function capture(
  event: MouseEvent | undefined,
  element: Element,
  editors: ReadonlyMap<Node, Text>,
  textNode?: Text,
  range?: Range,
): Selection | undefined {
  const runs = textNode || editors.size ? textRuns(element, editors) : [];
  const raw = runs.length
    ? runs.map((node) => node.data).join('')
    : (element.textContent ?? '');
  const text = normalizeText(raw);
  const id = element.id || element.getAttribute('data-humagent-id');
  const path = selector(element);
  const { left, top, width, height } = element.getBoundingClientRect();
  const point = (event && clickPoint(event)) ?? {
    x: left + width / 2,
    y: top + height / 2,
  };
  const index = textNode ? runs.indexOf(textNode) : -1;
  if (textNode && index < 0) return;
  const start =
    index < 0
      ? 0
      : runs.slice(0, index).reduce((sum, node) => sum + node.length, 0);
  const anchor = textNode
    ? captureAnchor(raw, start, start + textNode.length)
    : range && anchorFromRange(element, range, raw);
  if (range && !anchor) return;
  return {
    captured: true,
    element,
    textNode,
    anchor: { x: point.x, y: top + height },
    target: {
      ...(id ? { id } : {}),
      selector: path,
      text,
      ...(anchor ? { anchor } : {}),
      point: { x: Math.round(point.x - left), y: Math.round(point.y - top) },
    },
  };
}

function editableText(node: Node | null | undefined): node is Text {
  return (
    node instanceof Text &&
    isTarget(node.parentElement) &&
    !Element.prototype.closest.call(node.parentElement, EDITOR_BLOCK) &&
    node.data.trim().length > 0 &&
    node.length <= LIMITS.text
  );
}

function caretText(event: MouseEvent, element: Element) {
  const { clientX: x, clientY: y } = event;
  const node =
    document.caretPositionFromPoint?.(x, y)?.offsetNode ??
    document.caretRangeFromPoint?.(x, y)?.startContainer;
  if (!editableText(node) || !element.contains(node)) return;
  const range = document.createRange();
  range.selectNodeContents(node);
  if (
    [...range.getClientRects()].some(
      (rect) =>
        x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
    )
  )
    return node;
}

export function keyboardTarget(element: Element) {
  return capture(undefined, element, new Map());
}

export function allowsRange(event: MouseEvent) {
  return isTarget(event.target) && !!caretText(event, event.target);
}

function selectsTarget(range: Range, element: Element) {
  if (range.collapsed || !range.intersectsNode(element)) return false;
  const overlap = document.createRange();
  overlap.selectNodeContents(element);
  if (range.compareBoundaryPoints(Range.START_TO_START, overlap) > 0)
    overlap.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, overlap) < 0)
    overlap.setEnd(range.endContainer, range.endOffset);
  if (overlap.toString()) return true;
  // A selection can cover a replaced element such as an image without text.
  overlap.selectNode(element);
  return (
    range.compareBoundaryPoints(Range.START_TO_START, overlap) <= 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, overlap) >= 0 &&
    !!range.toString()
  );
}

/**
 * Capture the clicked element, or its text node for a text target.
 * `ranged` also captures the text that the page selection covers.
 */
export function pickTarget(
  event: MouseEvent,
  kind: Plugin['target'],
  ranged: boolean,
  editors: ReadonlyMap<Node, Text>,
  withSource: <T>(read: () => T) => T,
  rangeOnly = false,
) {
  if (event.button !== 0 || !isTarget(event.target)) return;
  const element = event.target;
  const node = kind === 'text' ? caretText(event, element) : undefined;
  if (kind === 'text' && !node) return;
  const selection = document.getSelection();
  const range =
    ranged && !node && selection?.rangeCount
      ? selection.getRangeAt(0)
      : undefined;
  const bounds =
    range && selectsTarget(range, element) ? snapshotRange(range) : undefined;
  if (rangeOnly && !bounds) return;
  const target = withSource(() => {
    if (node)
      return editableText(node)
        ? capture(event, node.parentElement!, editors, node)
        : undefined;
    if (!isTarget(element)) return;
    const sourceRange = bounds && restoreSelection(element, bounds);
    if (bounds && !sourceRange) return;
    return capture(event, element, editors, undefined, sourceRange);
  });
  event.preventDefault();
  event.stopImmediatePropagation();
  selection?.removeAllRanges();
  return target ?? 'unavailable';
}
