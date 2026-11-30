/** Capture and find a locator on the source page. */
import type { Plugin } from '@/plugin-api';
import type { Target } from '@/session';
import { clickPoint } from '@/shared/dom';
import { LIMITS } from '@/shared/limits';
import type { MarkerPosition } from '@/shared/marker';
import {
  anchorFromRange,
  anchorOffsets,
  captureAnchor,
  restoreRange,
  snapshotRange,
  textRuns,
} from './anchors';

const UI_HOST = '[data-humagent-ui]';
const POSITIONAL =
  /(?<!\\):(?:nth-(?:last-)?|first-|last-|only-)(?:child|of-type)\b/i;
const GENERATED_POSITION = /(?<!\\):nth-of-type\(\d+\)/g;
const EDITOR_BLOCK =
  '[contenteditable]:not([contenteditable="false"]),input,textarea,select,option';
const bindings = new Map<string, WeakRef<Element>>();

export function isTarget(
  value: EventTarget | null | undefined,
): value is Element {
  return (
    value instanceof Element &&
    value.isConnected &&
    value !== document.documentElement &&
    value !== document.body &&
    !value.closest(UI_HOST + ',head,script,style')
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
    const siblings = [...(node.parentElement?.children ?? [])].filter(
      (sibling) => sibling.localName === localName,
    );
    parts.unshift(
      siblings.length > 1
        ? tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')'
        : tag,
    );
  }
  return parts.join(' > ');
}

export const normalizeText = (text: string) =>
  text.trim().replace(/\s+/g, ' ').slice(0, 4000);

function matches(selector: string) {
  try {
    return [...document.querySelectorAll(selector)].filter(isTarget);
  } catch {
    return [];
  }
}

function textMatches(
  selector: string,
  text: string | undefined,
  read: ReadText,
) {
  return matches(selector.replace(GENERATED_POSITION, '')).filter(
    (element) => normalizeText(read(element)) === text,
  );
}

function captureLocator(
  element: Element,
  path: string,
  text: string,
  read: ReadText,
) {
  const elementKey = crypto.randomUUID();
  bindings.set(elementKey, new WeakRef(element));
  return { elementKey, uniqueText: textMatches(path, text, read).length === 1 };
}

type ReadText = (element: Element) => string;
const domText: ReadText = (element) => element.textContent ?? '';

function selectTarget(
  target: Target,
  bound: Element | undefined,
  read: ReadText,
) {
  const { id, selector, text, uniqueText } = target;
  if (id) {
    const escaped = CSS.escape(id);
    const ids = matches(
      '#' + escaped + ',[data-humagent-id="' + escaped + '"]',
    );
    return ids.length === 1 ? ids[0] : undefined;
  }
  if (!selector) return;
  const exact = matches(selector);
  if (!POSITIONAL.test(selector)) {
    const candidates =
      exact.length > 1 && text
        ? exact.filter((element) => normalizeText(read(element)) === text)
        : exact;
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  if (bound && exact.length === 1 && exact[0] === bound) return bound;
  if (!text || POSITIONAL.test(selector.replace(GENERATED_POSITION, '')))
    return;
  const candidates = textMatches(selector, text, read);
  if (candidates.length !== 1) return;
  if (uniqueText === true) return candidates[0];
  // Legacy edits also require the saved child index and exact original run.
  const legacy =
    uniqueText === undefined &&
    target.elementKey === undefined &&
    typeof target.textNode === 'number' &&
    target.anchor?.start === undefined &&
    !!target.anchor?.quote;
  if (legacy && exact.length === 1 && exact[0] === candidates[0])
    return exact[0];
}

export function findTarget(target: Target, read: ReadText = domText) {
  const { text, elementKey } = target;
  const key = typeof elementKey === 'string' ? elementKey : undefined;
  const binding = key ? bindings.get(key) : undefined;
  const element = selectTarget(target, binding?.deref(), read);
  if (
    !element ||
    (binding && binding.deref() !== element) ||
    (text !== undefined && text !== normalizeText(read(element)))
  )
    return;
  if (key && !binding) bindings.set(key, new WeakRef(element));
  return element;
}

export function resolveTextNode(
  element: Element,
  target: Target,
  editors?: ReadonlyMap<Node, Text>,
) {
  const direct = Array.from(
    element.childNodes,
    (node) => editors?.get(node) ?? node,
  );
  const index = target.textNode;
  if (typeof index === 'number' && !Number.isSafeInteger(index)) return;
  const anchor = target.anchor;
  // Legacy edits record the direct child index and its original text.
  if (typeof index === 'number' && anchor?.start === undefined) {
    const node = direct[index];
    if (node instanceof Text && (!anchor?.quote || node.data === anchor.quote))
      return { node, index };
    return;
  }

  if (anchor?.quote) {
    const runs = textRuns(element, editors);
    const offsets = anchorOffsets(
      runs.map((node) => node.data).join(''),
      anchor,
    );
    if (!offsets) return;
    let start = offsets.start;
    let end = offsets.end;
    for (const node of runs) {
      if (start === 0 && end === node.length) {
        const index = direct.indexOf(node);
        if (index >= 0) return { node, index };
      }
      start -= node.length;
      end -= node.length;
    }
    return;
  }

  const candidates = direct.filter(
    (node): node is Text => node instanceof Text && !!node.data.trim(),
  );
  if (candidates.length === 1 && candidates[0])
    return { node: candidates[0], index: direct.indexOf(candidates[0]) };
}

export interface Selection {
  readonly element: Element;
  readonly target: Target;
  readonly anchor: MarkerPosition;
  readonly textNode?: Text;
}

function capture(
  event: MouseEvent,
  element: Element,
  editors: ReadonlyMap<Node, Text>,
  textNode?: Text,
  range?: Range,
): Selection {
  const runs = textRuns(element, editors);
  const raw = runs.map((node) => node.data).join('');
  const read = (candidate: Element) =>
    candidate === element
      ? raw
      : textRuns(candidate, editors)
          .map((node) => node.data)
          .join('');
  const text = normalizeText(raw);
  const id = element.id || element.getAttribute('data-humagent-id');
  const path = selector(element);
  const { left, top, width, height } = element.getBoundingClientRect();
  const point = clickPoint(event) ?? {
    x: left + width / 2,
    y: top + height / 2,
  };
  const start = textNode
    ? runs
        .slice(0, runs.indexOf(textNode))
        .reduce((sum, node) => sum + node.length, 0)
    : 0;
  const anchor = textNode
    ? captureAnchor(raw, start, start + textNode.length)
    : range && anchorFromRange(element, range, raw);
  return {
    element,
    textNode,
    anchor: { x: point.x, y: top + height },
    target: {
      ...(id ? { id } : {}),
      selector: path,
      text,
      ...captureLocator(element, path, text, read),
      ...(anchor ? { anchor } : {}),
      ...(textNode
        ? { textNode: [...element.childNodes].indexOf(textNode) }
        : {}),
      point: { x: Math.round(point.x - left), y: Math.round(point.y - top) },
    },
  };
}

function editableText(node: Node | null | undefined): node is Text {
  return (
    node instanceof Text &&
    isTarget(node.parentElement) &&
    !node.parentElement.closest(EDITOR_BLOCK) &&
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

export function pickTarget(
  event: MouseEvent,
  plugin: Plugin,
  editors: ReadonlyMap<Node, Text>,
  withSource: <T>(read: () => T) => T,
) {
  if (event.button !== 0 || !isTarget(event.target)) return;
  const element = event.target;
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
  const container = range?.commonAncestorContainer;
  const common =
    container instanceof Element ? container : container?.parentElement;
  const direct = [...element.childNodes].filter(editableText);
  const node =
    plugin.trigger === 'dblclick'
      ? (caretText(event, element) ??
        (direct.length === 1 ? direct[0] : undefined))
      : undefined;
  if (plugin.onPick?.({ element, textNode: node }) === false) return;
  const rangeTarget =
    range && !range.collapsed && isTarget(common) && common.contains(element)
      ? common
      : element;
  const bounds = range && !range.collapsed ? snapshotRange(range) : undefined;
  const target = withSource(() => {
    if (node)
      return editableText(node)
        ? capture(event, node.parentElement!, editors, node)
        : undefined;
    const sourceRange = bounds && restoreRange(rangeTarget, bounds);
    return capture(event, rangeTarget, editors, undefined, sourceRange);
  });
  if (!target) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  selection?.removeAllRanges();
  return target;
}
