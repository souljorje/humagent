import type { ChangeContext, ChangeType } from '@/plugin-api';

export interface PreviewChange {
  readonly order: number;
  readonly type: ChangeType;
  readonly context: ChangeContext;
}

/** A children replacement competes with text and nested replacements in its subtree. */
function overlapsChildren(
  claimed: ReadonlyMap<Element, ReadonlySet<string>>,
  element: Element,
  property: string,
) {
  const replacesChildren = property === 'children';
  if (!replacesChildren && !property.startsWith('text:')) return false;
  for (const [other, properties] of claimed) {
    if (properties.has('children') && other.contains(element)) return true;
    if (!replacesChildren || !element.contains(other)) continue;
    for (const key of properties)
      if (key === 'children' || key.startsWith('text:')) return true;
  }
  return false;
}

/** Select winners per property on each resolved element, then apply in session order. */
export function applyPreviews(changes: readonly PreviewChange[]) {
  const claimed = new Map<Element, Set<string>>();
  const winners = changes
    .toSorted((a, b) => b.order - a.order)
    .flatMap((change) => {
      const { context, type } = change;
      const element = context.element;
      const seen = claimed.get(element) ?? new Set<string>();
      claimed.set(element, seen);
      const properties = new Set(
        type
          .properties(context)
          .filter(
            (property) =>
              !seen.has(property) &&
              !overlapsChildren(claimed, element, property),
          ),
      );
      for (const property of properties) seen.add(property);
      return properties.size ? [{ ...change, properties }] : [];
    });
  return winners
    .reverse()
    .map(({ context, type, properties }) => type.apply(context, properties));
}

export function undoPreviews(undos: readonly (() => void)[]) {
  for (const undo of undos.toReversed()) undo();
}
