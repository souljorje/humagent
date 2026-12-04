import { LIMITS } from '@humagent/shared';

import { ensure, INACTIVE_ATTEMPT } from '#errors';

import {
  currentMember,
  heldItems,
  type ItemEntry,
  itemKey,
  items,
  itemState,
  roundOf,
  updateItems,
} from './items';
import type { Artifact, Receipt, WriteOf } from './types';

export function attemptOf(artifact: Artifact, id: string) {
  ensure(artifact.attempt?.id === id, INACTIVE_ATTEMPT, 'STALE_ATTEMPT');
  return artifact.attempt;
}

function nextGeneration(artifact: Artifact) {
  const generation = artifact.attemptGeneration + 1;
  ensure(Number.isSafeInteger(generation), 'Processing attempt limit reached');
  return generation;
}

export function nextAttemptId(artifact: Artifact, nonce: string) {
  return `${nextGeneration(artifact)}-${nonce}`;
}

function assignAttempt(
  artifact: Artifact,
  id: string,
  receipts: readonly Receipt[] = [],
): Artifact {
  const generation = nextGeneration(artifact);
  const prefix = `${generation}-`;
  ensure(
    id.startsWith(prefix) && id.length > prefix.length,
    `New attempt ID ${JSON.stringify(id)} must start with ${prefix} and include a suffix`,
    'STALE_ATTEMPT',
  );
  return {
    ...artifact,
    attemptGeneration: generation,
    attempt: { id, receipts },
  };
}

export function claim(artifact: Artifact, id: string) {
  if (!artifact.attempt) return assignAttempt(artifact, id);
  attemptOf(artifact, id);
  return artifact;
}

export function receiptOf(artifact: Artifact, id: string) {
  const receipt = artifact.attempt?.receipts.find((entry) => entry.id === id);
  ensure(
    receipt,
    'Receipt is unknown or superseded for this artifact',
    'STALE_RECEIPT',
  );
  return receipt;
}

function activeReceipts(artifact: Artifact) {
  const pending = new Map(
    items(artifact)
      .filter(({ lifecycle }) => !lifecycle.decision)
      .map(({ item, lifecycle }) => [itemKey(item), lifecycle] as const),
  );
  return (artifact.attempt?.receipts ?? [])
    .values()
    .map((receipt) => ({
      ...receipt,
      items: receipt.items.filter((member) => {
        const lifecycle = pending.get(itemKey(member));
        return lifecycle && currentMember(member, lifecycle);
      }),
    }))
    .filter(({ items }) => items.length > 0);
}

export function hasUnfinishedReceipts(artifact: Artifact) {
  return !activeReceipts(artifact).next().done;
}

export function hasPendingItems(artifact: Artifact) {
  return items(artifact).some(({ lifecycle }) => !lifecycle.decision);
}

function markAcquired(
  artifact: Artifact,
  acquiredBy: string,
  entries: readonly ItemEntry[],
) {
  return updateItems(
    artifact,
    entries.filter(({ lifecycle }) => lifecycle.acquiredBy !== acquiredBy),
    (lifecycle) => ({ ...lifecycle, acquiredBy }),
  );
}

export function release(
  artifact: Artifact,
  { attempt, replacement }: WriteOf<'release'>,
) {
  attemptOf(artifact, attempt);
  if (!replacement) return { ...artifact, attempt: undefined };
  const receipts = activeReceipts(artifact)
    .map((receipt, index) => ({
      ...receipt,
      id: `${replacement.receipt}-${index}`,
    }))
    .toArray();
  const moved = new Set(receipts.flatMap(({ items }) => items.map(itemKey)));
  const entries = items(artifact)
    .filter(({ item }) => moved.has(itemKey(item)))
    .toArray();
  return assignAttempt(
    markAcquired(artifact, replacement.id, entries),
    replacement.id,
    receipts,
  );
}

export function take(artifact: Artifact, id: string, resume: boolean) {
  const attempt = artifact.attempt;
  ensure(attempt, 'No active processing attempt', 'STALE_ATTEMPT');
  const held = heldItems(artifact);
  const queued = items(artifact)
    .filter((entry) => itemState(entry, held) === 'queued')
    .take(LIMITS.feedbackPerReceipt)
    .toArray();
  if (!queued.length)
    return {
      artifact,
      receipt: resume ? activeReceipts(artifact).next().value : undefined,
    };
  const receipt: Receipt = {
    id,
    items: queued.map(({ item, lifecycle }) => ({
      ...item,
      round: roundOf(lifecycle),
    })),
  };
  return {
    artifact: {
      ...markAcquired(artifact, attempt.id, queued),
      attempt: { ...attempt, receipts: [...attempt.receipts, receipt] },
    },
    receipt,
  };
}
