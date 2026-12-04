import type { ItemLifecycle } from '@humagent/contracts/schemas';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import {
  currentMember,
  expired,
  type ItemEntry,
  itemKey,
  items,
  requireItem,
  updateItems,
} from './items';
import { attemptOf, receiptOf } from './receipts';
import type { Artifact, WriteOf } from './types';
import { text } from './validate';

function completion({ at, retentionMs }: WriteOf<'complete' | 'report'>) {
  const expiresAt = at + retentionMs;
  ensure(
    Number.isSafeInteger(expiresAt),
    'Completion deadline is out of range',
  );
  return { state: 'completed' as const, at, expiresAt };
}

export function complete(artifact: Artifact, write: WriteOf<'complete'>) {
  if (write.attempt !== undefined) attemptOf(artifact, write.attempt);
  const receipt = receiptOf(artifact, write.receipt);
  const members = new Map(
    receipt.items.map((member) => [itemKey(member), member]),
  );
  const current = items(artifact)
    .filter(({ item, lifecycle }) => {
      const member = members.get(itemKey(item));
      return (
        member &&
        currentMember(member, lifecycle) &&
        !expired(lifecycle, write.at)
      );
    })
    .toArray();
  ensure(
    current.length,
    'Receipt has no retained items from its acquisition',
    'STALE_RECEIPT',
  );
  return updateItems(
    artifact,
    current.filter(({ lifecycle }) => !lifecycle.decision),
    (lifecycle) => ({ ...lifecycle, decision: completion(write) }),
  );
}

function appendResponse(
  lifecycle: ItemLifecycle,
  write: WriteOf<'report' | 'respond'>,
) {
  if (write.responseText === undefined) return lifecycle.conversation;
  return [
    ...lifecycle.conversation,
    {
      kind: 'response' as const,
      id: write.responseId,
      attempt: write.attempt,
      at: write.at,
      text: text(write.responseText, 'Response text', LIMITS.comment),
    },
  ];
}

export function respond(artifact: Artifact, write: WriteOf<'respond'>) {
  attemptOf(artifact, write.attempt);
  const entry = requireItem(artifact, write.item, write.at);
  ensure(
    entry.lifecycle.acquiredBy === write.attempt,
    'Attempt has not acquired this item',
    'STALE_RECEIPT',
  );
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    conversation: appendResponse(lifecycle, write),
  }));
}

function externalResume(entry: ItemEntry, write: WriteOf<'report'>) {
  const decision = entry.lifecycle.decision;
  return decision?.state === 'blocked'
    ? !decision.humanRequired
    : (decision?.state === 'completed' || decision?.state === 'failed') &&
        decision.resumedBy === write.attempt;
}

export function report(artifact: Artifact, write: WriteOf<'report'>) {
  attemptOf(artifact, write.attempt);
  const receipt =
    write.receipt === undefined
      ? undefined
      : receiptOf(artifact, write.receipt);
  const entry = requireItem(artifact, write.item, write.at);
  const key = itemKey(entry.item);
  const member = receipt?.items.find((member) => itemKey(member) === key);
  const { decision } = entry.lifecycle;
  ensure(
    receipt
      ? member && currentMember(member, entry.lifecycle)
      : externalResume(entry, write),
    'Report requires a receipt for the current acquisition or an external block',
    'STALE_RECEIPT',
  );
  const { state, action, at } = write;
  ensure(
    state === 'blocked'
      ? action !== undefined && !!write.responseText?.trim()
      : action === undefined,
    'Blocked requires response text and an action. Other decisions cannot request action.',
  );
  if (decision && decision.state !== 'blocked') {
    ensure(
      decision.state === state,
      'Item already has a different final decision',
      'FINAL_CONFLICT',
    );
    return artifact;
  }
  ensure(
    decision?.state !== 'blocked' || !decision.humanRequired,
    'The human must reply before this item can resume',
    'STALE_ACTION',
  );
  const conversation = appendResponse(entry.lifecycle, write);
  const resume = receipt ? {} : { resumedBy: write.attempt };
  const next =
    state === 'blocked'
      ? {
          state,
          at,
          block: write.responseId,
          humanRequired: action === 'human',
        }
      : state === 'completed'
        ? { ...completion(write), ...resume }
        : { state, at, ...resume };
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    conversation,
    decision: next,
  }));
}

export function withdraw(
  artifact: Artifact,
  { item, at }: WriteOf<'withdraw'>,
) {
  const entry = requireItem(artifact, item, at);
  const { decision, acquiredBy } = entry.lifecycle;
  if (decision?.state === 'withdrawn') return artifact;
  ensure(
    !acquiredBy && !decision,
    'Only an item that was never acquired can be withdrawn',
    'NOT_WITHDRAWABLE',
  );
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    decision: { state: 'withdrawn', at },
  }));
}
