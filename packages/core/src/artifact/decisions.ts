import type { Clarification } from '@humagent/contracts/primitives';
import type { ItemLifecycle } from '@humagent/contracts/stored';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import { isWithdrawable, requireItem, updateItems } from './items';
import {
  acquisitionOf,
  attemptOf,
  processingItems,
  receiptOf,
  sameAcquisition,
} from './receipts';
import type { Artifact, WriteOf } from './types';
import { text } from './validate';

function completion({ at, retentionMs }: WriteOf<'complete' | 'report'>) {
  const expiresAt = at + retentionMs;
  ensure(
    Number.isSafeInteger(expiresAt),
    'Completion deadline is out of range',
  );
  return { kind: 'completed' as const, at, expiresAt };
}

export function complete(artifact: Artifact, write: WriteOf<'complete'>) {
  if (write.attempt !== undefined) attemptOf(artifact, write.attempt);
  const acquisition = receiptOf(artifact, write.receipt);
  return updateItems(
    artifact,
    processingItems(artifact, acquisition).toArray(),
    (lifecycle) => ({
      ...lifecycle,
      state: completion(write),
    }),
  );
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

function externalBlock({ state }: ItemLifecycle) {
  return state.kind === 'blocked' && !state.humanRequired;
}

export function report(artifact: Artifact, write: WriteOf<'report'>) {
  attemptOf(artifact, write.attempt);
  const entry = requireItem(artifact, write.item, write.at);
  const { conversation, state: current } = entry.lifecycle;
  const { state, action, at, responseText } = write;
  ensure(
    state === 'blocked'
      ? action !== undefined && responseText !== undefined
      : action === undefined,
    'Blocked requires response text and an action. Other decisions cannot request action.',
  );
  const response =
    responseText === undefined ? undefined : responseEntry(write, responseText);
  if (current.kind === state) {
    if (current.kind !== 'blocked') return artifact;
    if (
      current.humanRequired === (action === 'human') &&
      conversation.some(
        (entry) =>
          entry.kind === 'response' &&
          entry.id === current.block &&
          entry.text === responseText,
      )
    )
      return artifact;
  }
  ensure(
    current.kind === 'queued' ||
      current.kind === 'processing' ||
      current.kind === 'blocked',
    'Item already has a different final decision',
    'FINAL_CONFLICT',
  );
  const receipt =
    write.receipt === undefined
      ? undefined
      : receiptOf(artifact, write.receipt);
  const acquisition = acquisitionOf(entry.lifecycle);
  if (receipt)
    ensure(
      current.kind !== 'blocked' || !current.humanRequired,
      'The human must reply before this item can resume',
      'STALE_ACTION',
    );
  ensure(
    receipt
      ? sameAcquisition(acquisition, receipt)
      : externalBlock(entry.lifecycle),
    'Report requires a receipt for the current acquisition or an external block',
    'STALE_RECEIPT',
  );
  const next =
    state === 'blocked'
      ? {
          kind: state,
          at,
          block: write.responseId,
          humanRequired: action === 'human',
          ...(action === 'external' && acquisition ? { acquisition } : {}),
        }
      : state === 'completed'
        ? completion(write)
        : { kind: state, at };
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    conversation: response ? [...conversation, response] : conversation,
    state: next,
  }));
}

export function withdraw(
  artifact: Artifact,
  { item, at }: WriteOf<'withdraw'>,
) {
  const entry = requireItem(artifact, item, at);
  if (entry.lifecycle.state.kind === 'withdrawn') return artifact;
  ensure(
    isWithdrawable(entry.lifecycle),
    'Only an item that was never acquired can be withdrawn',
    'NOT_WITHDRAWABLE',
  );
  return updateItems(artifact, [entry], (lifecycle) => ({
    ...lifecycle,
    state: { kind: 'withdrawn', at },
  }));
}

export function reply(artifact: Artifact, write: WriteOf<'reply'>) {
  const { item, block, at } = write;
  const entry = requireItem(artifact, item, at);
  const { state: current } = entry.lifecycle;
  ensure(
    current.kind === 'blocked' &&
      current.humanRequired &&
      current.block === block,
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
    state: { kind: 'queued' },
    conversation: [...lifecycle.conversation, clarification],
  }));
}
