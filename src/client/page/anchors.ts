import type { Target } from '@/session';
import { LIMITS } from '@/shared/limits';

type Anchor = NonNullable<Target['anchor']>;
const CONTEXT = 32;

export function textRuns(
  root: Node,
  editors?: ReadonlyMap<Node, Text>,
): Text[] {
  const original = editors?.get(root);
  if (original) return [original];
  return root instanceof Text
    ? [root]
    : Array.from(root.childNodes).flatMap((child) => textRuns(child, editors));
}

export function captureAnchor(
  text: string,
  start: number,
  end: number,
): Anchor {
  return {
    start,
    end,
    quote: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - CONTEXT), start),
    suffix: text.slice(end, end + CONTEXT),
  };
}

export function anchorOffsets(
  text: string,
  { start, end, quote, prefix, suffix }: Anchor,
) {
  if (!quote) return;
  const matches = (at: number) =>
    (!prefix || text.slice(at - prefix.length, at) === prefix) &&
    (!suffix || text.startsWith(suffix, at + quote.length));
  if (
    start !== undefined &&
    Number.isSafeInteger(start) &&
    start >= 0 &&
    end === start + quote.length &&
    text.startsWith(quote, start) &&
    matches(start)
  )
    return { start, end };

  let offset = text.indexOf(quote);
  let found: number | undefined;
  while (offset !== -1) {
    if (matches(offset)) {
      if (found !== undefined) return;
      found = offset;
    }
    offset = text.indexOf(quote, offset + 1);
  }
  if (found !== undefined) return { start: found, end: found + quote.length };
}

export function resolveAnchor(
  runs: readonly Text[],
  anchor: Anchor,
): Range | undefined {
  const offsets = anchorOffsets(runs.map((node) => node.data).join(''), anchor);
  if (!offsets) return;
  let start = offsets.start;
  let end = offsets.end;
  const range = document.createRange();
  let started = false;
  for (const run of runs) {
    if (!started && start < run.length) {
      if (!run.isConnected) return;
      range.setStart(run, start);
      started = true;
    }
    if (started && end <= run.length) {
      if (!run.isConnected) return;
      range.setEnd(run, end);
      return range;
    }
    start -= run.length;
    end -= run.length;
  }
}

export function snapshotRange(range: Range) {
  return {
    start: { node: range.startContainer, offset: range.startOffset },
    end: { node: range.endContainer, offset: range.endOffset },
    quote: range.toString(),
  };
}

export type RangeSnapshot = ReturnType<typeof snapshotRange>;

export function restoreRange(
  element: Element,
  { start, end, quote }: RangeSnapshot,
) {
  if (!quote || !element.contains(start.node) || !element.contains(end.node))
    return;
  const length = (node: Node) =>
    node instanceof CharacterData ? node.length : node.childNodes.length;
  if (start.offset <= length(start.node) && end.offset <= length(end.node)) {
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    if (range.toString() === quote) return range;
  }
  if (start.node === end.node && start.node instanceof Text)
    return resolveAnchor([start.node], { quote });
}

export function anchorFromRange(element: Element, range: Range, text: string) {
  if (range.collapsed || !element.contains(range.commonAncestorContainer))
    return;
  const before = document.createRange();
  before.selectNodeContents(element);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  const quote = range.toString();
  if (
    quote &&
    quote.length <= LIMITS.text &&
    text.slice(start, start + quote.length) === quote
  )
    return captureAnchor(text, start, start + quote.length);
}
