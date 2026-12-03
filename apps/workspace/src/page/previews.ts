import type { PreparedChange, PropertyKey } from '#workspace/plugin-api';

import { writePage } from './mutations';

export interface PreviewChange {
  readonly owner: string | symbol;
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

/**
 * Select winners per property on each resolved element, then apply in session order.
 * A draft's changes apply together: when one throws, the draft's applied changes undo.
 */
export function applyPreviews(
  changes: readonly PreviewChange[],
  fail: (owner: PreviewChange['owner'], cause: unknown) => void,
) {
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
  return writePage(() => {
    const applied: {
      readonly owner: PreviewChange['owner'];
      readonly undo: () => void;
    }[] = [];
    const failed = new Set<PreviewChange['owner']>();
    for (const { change, properties } of winners.reverse()) {
      const { owner } = change;
      if (failed.has(owner)) continue;
      try {
        applied.push({ owner, undo: change.prepared.apply(properties) });
        change.applied?.(properties);
      } catch (cause) {
        failed.add(owner);
        for (const step of applied.toReversed())
          if (step.owner === owner) step.undo();
        fail(owner, cause);
      }
    }
    return applied.flatMap(({ owner, undo }) =>
      failed.has(owner) ? [] : [undo],
    );
  });
}

export function undoPreviews(undos: readonly (() => void)[]) {
  writePage(() => {
    for (const undo of undos.toReversed()) undo();
  });
}
