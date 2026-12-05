import type { ReviewLifecycle } from '@humagent/contracts/stored';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import {
  acquisitionOf,
  isSameAcquisition,
  processingReviews,
  requireAgentClaim,
  requireReceipt,
} from './receipts';
import { requireReview, updateReviews } from './review-lifecycle';
import type { Artifact, WriteOf } from './types';
import { requireBoundedText } from './validate';

function createCompletedState({
  at,
  retentionMs,
}: WriteOf<'complete' | 'report'>) {
  const expiresAt = at + retentionMs;
  ensure(
    Number.isSafeInteger(expiresAt),
    'Completion deadline is out of range',
  );
  return { kind: 'completed' as const, at, expiresAt };
}

export function complete(artifact: Artifact, write: WriteOf<'complete'>) {
  if (write.claim !== undefined) requireAgentClaim(artifact, write.claim);
  const acquisition = requireReceipt(artifact, write.receipt);
  return updateReviews(
    artifact,
    processingReviews(artifact, acquisition).map(({ id }) => id),
    (lifecycle) => ({
      ...lifecycle,
      state: createCompletedState(write),
    }),
  );
}

function responseEntry(
  { responseId, claim, at }: WriteOf<'report' | 'respond'>,
  responseText: string,
) {
  return {
    kind: 'response' as const,
    id: responseId,
    claim,
    at,
    text: requireBoundedText(responseText, 'Response text', LIMITS.comment),
  };
}

export function respond(artifact: Artifact, write: WriteOf<'respond'>) {
  requireAgentClaim(artifact, write.claim);
  const entry = requireReview(artifact, write.review, write.at);
  ensure(
    entry.acquiredBy === write.claim || hasExternalBlock(entry),
    'Agent claim has not acquired this review and it has no external block',
    'STALE_RECEIPT',
  );
  return updateReviews(artifact, [entry.id], (lifecycle) => ({
    ...lifecycle,
    conversation: [
      ...lifecycle.conversation,
      responseEntry(write, write.responseText),
    ],
  }));
}

function hasExternalBlock({ state }: ReviewLifecycle) {
  return state.kind === 'blocked' && !state.humanRequired;
}

export function report(artifact: Artifact, write: WriteOf<'report'>) {
  requireAgentClaim(artifact, write.claim);
  const entry = requireReview(artifact, write.review, write.at);
  const { conversation, state: current } = entry;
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
    'Review already has a different final decision',
    'FINAL_CONFLICT',
  );
  const receipt =
    write.receipt === undefined
      ? undefined
      : requireReceipt(artifact, write.receipt);
  const acquisition = acquisitionOf(entry);
  if (receipt)
    ensure(
      current.kind !== 'blocked' || !current.humanRequired,
      'The human must reply before this review can resume',
      'STALE_ACTION',
    );
  ensure(
    receipt ? isSameAcquisition(acquisition, receipt) : hasExternalBlock(entry),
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
        ? createCompletedState(write)
        : { kind: state, at };
  return updateReviews(artifact, [entry.id], (lifecycle) => ({
    ...lifecycle,
    conversation: response ? [...conversation, response] : conversation,
    state: next,
  }));
}
