import type { Clarification, ItemLifecycle } from '@humagent/contracts/schemas';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import { isWithdrawable, liveItems, requireItem, updateItems } from './items';
import {
  attemptOf,
  currentMembership,
  receiptMembers,
  receiptOf,
} from './receipts';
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
  const members = receiptMembers(receiptOf(artifact, write.receipt));
  const current = liveItems(artifact, write.at)
    .filter(
      (entry) => !entry.lifecycle.decision && currentMembership(members, entry),
    )
    .toArray();
  return updateItems(artifact, current, (lifecycle) => ({
    ...lifecycle,
    decision: completion(write),
  }));
}

function responseEntry(
  { responseId, attempt, at }: WriteOf<'report' | 'respond'>,
  responseText: string,
) {
  return {
    kind: 'response' as const,
    id: responseId,
    attempt,
    at,
    text: text(responseText, 'Response text', LIMITS.comment),
  };
}

export function respond(artifact: Artifact, write: WriteOf<'respond'>) {
  attemptOf(artifact, write.attempt);
  const entry = requireItem(artifact, write.item, write.at);
  ensure(
    entry.lifecycle.acquiredBy === write.attempt ||
      externalBlock(entry.lifecycle),
    'Attempt has not acquired this item and it has no external block',
    'STALE_RECEIPT',
  );
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    conversation: [
      ...lifecycle.conversation,
      responseEntry(write, write.responseText),
    ],
  }));
}

function externalBlock({ decision }: ItemLifecycle) {
  return decision?.state === 'blocked' && !decision.humanRequired;
}

export function report(artifact: Artifact, write: WriteOf<'report'>) {
  attemptOf(artifact, write.attempt);
  const entry = requireItem(artifact, write.item, write.at);
  const { conversation, decision } = entry.lifecycle;
  const { state, action, at, responseText } = write;
  ensure(
    state === 'blocked'
      ? action !== undefined && responseText !== undefined
      : action === undefined,
    'Blocked requires response text and an action. Other decisions cannot request action.',
  );
  const response =
    responseText === undefined ? undefined : responseEntry(write, responseText);
  if (decision?.state === state) {
    if (decision.state !== 'blocked') return artifact;
    if (
      decision.humanRequired === (action === 'human') &&
      conversation.some(
        (entry) =>
          entry.kind === 'response' &&
          entry.id === decision.block &&
          entry.text === responseText,
      )
    )
      return artifact;
  }
  ensure(
    !decision || decision.state === 'blocked',
    'Item already has a different final decision',
    'FINAL_CONFLICT',
  );
  ensure(
    write.receipt === undefined
      ? externalBlock(entry.lifecycle)
      : currentMembership(
          receiptMembers(receiptOf(artifact, write.receipt)),
          entry,
        ),
    'Report requires a receipt for the current acquisition or an external block',
    'STALE_RECEIPT',
  );
  ensure(
    decision?.state !== 'blocked' || !decision.humanRequired,
    'The human must reply before this item can resume',
    'STALE_ACTION',
  );
  const next =
    state === 'blocked'
      ? {
          state,
          at,
          block: write.responseId,
          humanRequired: action === 'human',
        }
      : state === 'completed'
        ? completion(write)
        : { state, at };
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    conversation: response ? [...conversation, response] : conversation,
    decision: next,
  }));
}

export function withdraw(
  artifact: Artifact,
  { item, at }: WriteOf<'withdraw'>,
) {
  const entry = requireItem(artifact, item, at);
  if (entry.lifecycle.decision?.state === 'withdrawn') return artifact;
  ensure(
    isWithdrawable(entry.lifecycle),
    'Only an item that was never acquired can be withdrawn',
    'NOT_WITHDRAWABLE',
  );
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    decision: { state: 'withdrawn', at },
  }));
}

export function reply(artifact: Artifact, write: WriteOf<'reply'>) {
  const { item, block, at } = write;
  const entry = requireItem(artifact, item, at);
  const { decision } = entry.lifecycle;
  ensure(
    decision?.state === 'blocked' &&
      decision.humanRequired &&
      decision.block === block,
    'Reply must identify the outstanding human action',
    'STALE_ACTION',
  );
  const clarification: Clarification = {
    kind: 'clarification',
    block,
    at,
    text: text(write.text, 'Clarification', LIMITS.comment),
  };
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    decision: undefined,
    conversation: [...lifecycle.conversation, clarification],
  }));
}
