import type { ItemLifecycle } from '@humagent/contracts/stored';

import { ensure } from '#errors';

import type { Artifact } from './types';

export const NEW_ITEM: ItemLifecycle = {
  conversation: [],
  state: { kind: 'queued' },
};

export function expired({ state }: ItemLifecycle, at: number) {
  return state.kind === 'completed' && state.expiresAt <= at;
}

export function retainedItems(artifact: Artifact, at: number) {
  return artifact.items.values().filter((item) => !expired(item, at));
}

export function requireItem(artifact: Artifact, id: string, at: number) {
  const item = retainedItems(artifact, at).find((item) => item.id === id);
  ensure(item, 'Item is missing or expired', 'ITEM_NOT_FOUND');
  return item;
}

export function isWithdrawable({ acquiredBy, state }: ItemLifecycle) {
  return !acquiredBy && state.kind === 'queued';
}

export function updateItems(
  artifact: Artifact,
  ids: Iterable<string>,
  update: (item: ItemLifecycle) => ItemLifecycle,
): Artifact {
  const selected = new Set(ids);
  if (!selected.size) return artifact;
  return {
    ...artifact,
    items: artifact.items.map((item) =>
      selected.has(item.id) ? { ...item, ...update(item) } : item,
    ),
  };
}
