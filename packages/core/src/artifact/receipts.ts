import type { ItemLifecycle } from '@humagent/contracts/schemas';
import { LIMITS } from '@humagent/shared';

import { ensure, INACTIVE_ATTEMPT } from '#errors';

import { type ItemEntry, itemKey, items, updateItems } from './items';
import type { Artifact, Membership, Receipt, WriteOf } from './types';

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

function roundOf({ conversation }: ItemLifecycle) {
  return conversation.reduce(
    (round, entry) => round + Number(entry.kind === 'clarification'),
    0,
  );
}

export type ReceiptMembers = ReadonlyMap<string, Membership>;

export function receiptMembers(receipt: Receipt): ReceiptMembers {
  return new Map(receipt.items.map((member) => [itemKey(member), member]));
}

function sameRound(member: Membership, lifecycle: ItemLifecycle) {
  return member.round === roundOf(lifecycle);
}

export function currentMembership(
  members: ReceiptMembers,
  { item, lifecycle }: ItemEntry,
) {
  const member = members.get(itemKey(item));
  return !!member && sameRound(member, lifecycle);
}

export function heldItems(artifact: Artifact): ReceiptMembers {
  const held = new Map<string, Membership>();
  for (const receipt of artifact.attempt?.receipts ?? [])
    for (const member of receipt.items) held.set(itemKey(member), member);
  return held;
}

export function validReceiptReferences(artifact: Artifact) {
  const { attempt } = artifact;
  if (!attempt) return true;
  const retained = new Map(
    items(artifact).map(
      ({ item, lifecycle }) => [itemKey(item), lifecycle] as const,
    ),
  );
  return attempt.receipts.every((receipt) => {
    const members = receiptMembers(receipt);
    return (
      members.size === receipt.items.length &&
      members.entries().every(([key, member]) => {
        const lifecycle = retained.get(key);
        return (
          lifecycle?.acquiredBy === attempt.id &&
          member.round <= roundOf(lifecycle)
        );
      })
    );
  });
}

export function pruneReceipts(artifact: Artifact): Artifact {
  const { attempt } = artifact;
  if (!attempt?.receipts.length) return artifact;
  const retained = new Set(items(artifact).map(({ item }) => itemKey(item)));
  const receipts = attempt.receipts.flatMap((receipt) => {
    const members = receipt.items.filter((member) =>
      retained.has(itemKey(member)),
    );
    if (!members.length) return [];
    return [
      members.length === receipt.items.length
        ? receipt
        : { ...receipt, items: members },
    ];
  });
  return receipts.length === attempt.receipts.length &&
    receipts.every((receipt, index) => receipt === attempt.receipts[index])
    ? artifact
    : { ...artifact, attempt: { ...attempt, receipts } };
}

function activeReceipts(artifact: Artifact) {
  const pending = new Map(
    items(artifact)
      .filter(({ lifecycle }) => !lifecycle.decision)
      .map((entry) => [itemKey(entry.item), entry] as const),
  );
  return (artifact.attempt?.receipts ?? [])
    .values()
    .map((receipt) => ({
      ...receipt,
      items: receipt.items.filter((member) => {
        const entry = pending.get(itemKey(member));
        return entry && sameRound(member, entry.lifecycle);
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
    .filter(
      (entry) => !entry.lifecycle.decision && !currentMembership(held, entry),
    )
    .take(LIMITS.feedbackPerReceipt)
    .toArray();
  if (!queued.length)
    return {
      artifact,
      attempt: attempt.id,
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
    attempt: attempt.id,
  };
}
