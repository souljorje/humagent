import type { PreparedChange, PropertyKey } from '@/plugin-api';

import { readPageMutations, writePage } from './mutations';

export interface PreviewChange {
  readonly order: number;
  readonly element: Element;
  readonly prepared: PreparedChange;
  readonly applied?: (properties: ReadonlySet<PropertyKey>) => void;
}

/** A children replacement competes with text and nested replacements in its subtree. */
function overlapsChildren(
  claimed: ReadonlyMap<Element, ReadonlySet<PropertyKey>>,
  element: Element,
  property: PropertyKey,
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
  const claimed = new Map<Element, Set<PropertyKey>>();
  const winners = changes
    .toSorted((a, b) => b.order - a.order)
    .flatMap((change) => {
      const { element, prepared } = change;
      const seen = claimed.get(element) ?? new Set<PropertyKey>();
      claimed.set(element, seen);
      const properties = new Set(
        prepared.keys.filter(
          (property) =>
            !seen.has(property) &&
            !overlapsChildren(claimed, element, property),
        ),
      );
      for (const property of properties) seen.add(property);
      return properties.size ? [{ change, properties }] : [];
    });
  readPageMutations();
  return writePage(() =>
    winners.reverse().map(({ change, properties }) => {
      const undo = change.prepared.apply(properties);
      change.applied?.(properties);
      return undo;
    }),
  );
}

export function undoPreviews(undos: readonly (() => void)[]) {
  readPageMutations();
  writePage(() => {
    for (const undo of undos.toReversed()) undo();
  });
}
