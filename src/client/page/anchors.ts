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

export function captureAnchor(text: string, start: number, end: number) {
  return {
    start,
    end,
    quote: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - CONTEXT), start),
    suffix: text.slice(end, end + CONTEXT),
  };
}

export function anchorOffsets(text: string, { quote, prefix, suffix }: Anchor) {
  if (!quote) return;
  const matches = (at: number) =>
    (!prefix || text.slice(at - prefix.length, at) === prefix) &&
    (!suffix || text.startsWith(suffix, at + quote.length));
  const first = text.indexOf(quote);
  let offset = first;
  let found: number | undefined;
  let count = 0;
  while (offset !== -1) {
    count++;
    if (matches(offset)) {
      if (found !== undefined) return;
      found = offset;
    }
    offset = text.indexOf(quote, offset + 1);
  }
  const start = found ?? (count === 1 ? first : undefined);
  if (start !== undefined) return { start, end: start + quote.length };
}

interface ResolvedAnchor extends RangeSnapshot<Text> {
  readonly anchor: Anchor;
}

export function resolveAnchor(
  runs: readonly Text[],
  anchor: Anchor,
): ResolvedAnchor | undefined {
  if (!anchor.quote) return;
  const offsets = anchorOffsets(runs.map((node) => node.data).join(''), anchor);
  if (!offsets) return;
  let start = offsets.start;
  let end = offsets.end;
  let first: Endpoint<Text> | undefined;
  for (const run of runs) {
    if (!first && start < run.length) first = endpoint(run, start);
    if (first && end <= run.length)
      return {
        start: first,
        end: endpoint(run, end),
        quote: anchor.quote,
        anchor,
      };
    start -= run.length;
    end -= run.length;
  }
}

export function resolveIndexedAnchor(node: Text, anchor: Anchor) {
  const { quote } = anchor;
  if (!quote) return;
  const start =
    anchorOffsets(node.data, anchor)?.start ?? node.data.indexOf(quote);
  if (start < 0) return;
  return {
    start: endpoint(node, start),
    end: endpoint(node, start + quote.length),
    quote,
    anchor,
  };
}

interface Endpoint<T extends Node> {
  readonly node: T;
  readonly offset: number;
  readonly text?: string;
}

export interface RangeSnapshot<T extends Node = Node> {
  readonly start: Endpoint<T>;
  readonly end: Endpoint<T>;
  readonly quote: string;
}

function endpoint<T extends Node>(node: T, offset: number): Endpoint<T> {
  return { node, offset, text: node instanceof Text ? node.data : undefined };
}

export function snapshotRange(range: Range): RangeSnapshot {
  return {
    start: endpoint(range.startContainer, range.startOffset),
    end: endpoint(range.endContainer, range.endOffset),
    quote: range.toString(),
  };
}

function alignedOffset(
  shorter: string,
  longer: string,
  at: number,
  direction: 1 | -1,
) {
  let index = direction === 1 ? 0 : shorter.length - 1;
  for (
    let offset = direction === 1 ? 0 : longer.length - 1;
    offset >= 0 && offset < longer.length;
    offset += direction
  ) {
    if (shorter[index] !== longer[offset]) continue;
    if (index === at) return offset;
    index += direction;
  }
}

function unchangedStart(
  before: string,
  after: string,
  start: number,
  end: number,
) {
  if (before === after) return start;
  const size = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < size && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < size &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  )
    suffix++;
  // A rewritten middle can leave an inserted copy at a matching edge.
  if (prefix + suffix < size) return;
  const shift = after.length - before.length;
  const retained =
    end <= prefix
      ? start
      : start >= before.length - suffix
        ? start + shift
        : undefined;
  if (retained === undefined || !size) return;

  const [shorter, longer] = shift > 0 ? [before, after] : [after, before];
  const [shortStart, longStart] =
    shift > 0 ? [start, retained] : [retained, start];
  const first = Math.min(shortStart, size - 1);
  const last = Math.max(first, shortStart + end - start - 1);
  const difference = longStart - shortStart;
  // All alignments must keep the span between the same two offsets.
  if (
    alignedOffset(shorter, longer, first, 1) === first + difference &&
    alignedOffset(shorter, longer, last, -1) === last + difference
  )
    return retained;
}

function rangeAtOffsets(
  element: Element,
  { start, end, quote }: RangeSnapshot,
  from: number,
  to: number,
) {
  if (!quote || !element.contains(start.node) || !element.contains(end.node))
    return;
  const length = (node: Node) =>
    node instanceof CharacterData ? node.length : node.childNodes.length;
  if (from > length(start.node) || to > length(end.node)) return;
  const range = document.createRange();
  range.setStart(start.node, from);
  range.setEnd(end.node, to);
  if (range.toString() === quote) return range;
}

function retainedOffset(
  { node, offset, text }: Endpoint<Node>,
  start: number,
  end: number,
) {
  if (!(node instanceof Text) || text === undefined) return offset;
  const retained = unchangedStart(text, node.data, start, end);
  if (retained !== undefined) return offset + retained - start;
}

export function restoreRange(element: Element, bounds: RangeSnapshot) {
  const { start, end } = bounds;
  if (start.node === end.node) {
    const from = retainedOffset(start, start.offset, end.offset);
    if (from !== undefined)
      return rangeAtOffsets(
        element,
        bounds,
        from,
        from + end.offset - start.offset,
      );
    return;
  }
  const from = retainedOffset(
    start,
    start.offset,
    start.text?.length ?? start.offset,
  );
  const to = retainedOffset(end, 0, end.offset);
  if (from !== undefined && to !== undefined)
    return rangeAtOffsets(element, bounds, from, to);
}

export function restoreAnchor(element: Element, bounds: ResolvedAnchor) {
  const retained = restoreRange(element, bounds);
  if (retained) return retained;
  if (
    !element.contains(bounds.start.node) ||
    !element.contains(bounds.end.node)
  )
    return;
  const current = resolveAnchor(textRuns(element), bounds.anchor);
  if (
    current?.start.node === bounds.start.node &&
    current.end.node === bounds.end.node
  )
    return rangeAtOffsets(
      element,
      current,
      current.start.offset,
      current.end.offset,
    );
}

export function restoreSelection(element: Element, bounds: RangeSnapshot) {
  const retained = restoreRange(element, bounds);
  if (retained) return retained;
  const { start, end, quote } = bounds;
  if (
    start.node !== end.node ||
    !(start.node instanceof Text) ||
    start.text === undefined ||
    !element.contains(start.node)
  )
    return;
  // A new selection has no source anchor yet. Map an excerpt unique in both.
  const anchor = { quote };
  if (anchorOffsets(start.text, anchor)?.start !== start.offset) return;
  const offsets = anchorOffsets(start.node.data, anchor);
  if (offsets)
    return rangeAtOffsets(element, bounds, offsets.start, offsets.end);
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
