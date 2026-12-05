import type {
  Acquisition,
  AgentClaim,
  ReviewLifecycle,
} from '@humagent/contracts/stored';
import { isFinalState, LIMITS } from '@humagent/shared';

import { ensure, INACTIVE_CLAIM } from '#errors';

import { updateReviews } from './review-lifecycle';
import type { Artifact, WriteOf } from './types';

export function requireAgentClaim(artifact: Artifact, id: string): AgentClaim {
  ensure(artifact.claim?.id === id, INACTIVE_CLAIM, 'STALE_CLAIM');
  return artifact.claim;
}

function nextGeneration(artifact: Artifact) {
  const generation = artifact.claimGeneration + 1;
  ensure(Number.isSafeInteger(generation), 'Agent claim limit reached');
  return generation;
}

export function nextAgentClaimId(artifact: Artifact, nonce: string) {
  return `${nextGeneration(artifact)}-${nonce}`;
}

export function isAgentClaimId(id: string, generation: number) {
  const prefix = `${generation}-`;
  return id.startsWith(prefix) && id.length > prefix.length;
}

function assignAgentClaim(
  artifact: Artifact,
  id: string,
  receiptCount = 0,
): Artifact {
  const generation = nextGeneration(artifact);
  ensure(
    isAgentClaimId(id, generation),
    `New claim ID ${JSON.stringify(id)} must start with ${generation}- and include a suffix`,
    'STALE_CLAIM',
  );
  return {
    ...artifact,
    claimGeneration: generation,
    claim: { id, receiptCount },
  };
}

export function claim(artifact: Artifact, id: string) {
  if (!artifact.claim) return assignAgentClaim(artifact, id);
  requireAgentClaim(artifact, id);
  return artifact;
}

export function receiptId(artifact: string, claim: string, number: number) {
  return `${artifact}:${claim}:${number}`;
}

export function requireReceipt(artifact: Artifact, id: string) {
  const { claim } = artifact;
  const number = Number(id.slice(id.lastIndexOf(':') + 1));
  ensure(
    claim &&
      isIssuedReceipt(number, claim.receiptCount) &&
      id === receiptId(artifact.id, claim.id, number),
    'Receipt is unknown or superseded for this artifact',
    'STALE_RECEIPT',
  );
  return { claim: claim.id, receipt: number };
}

function isIssuedReceipt(number: number, count: number) {
  return Number.isSafeInteger(number) && number > 0 && number <= count;
}

export function acquisitionOf({ state }: ReviewLifecycle) {
  if (state.kind === 'processing' || state.kind === 'blocked')
    return state.acquisition;
}

export function isSameAcquisition(
  current: Acquisition | undefined,
  { claim, receipt }: Acquisition,
) {
  return current?.claim === claim && current.receipt === receipt;
}

export function hasValidReceiptReferences(artifact: Artifact) {
  const { claim } = artifact;
  const counts = new Map<number, number>();
  for (const review of artifact.reviews) {
    const acquisition = acquisitionOf(review);
    if (!acquisition) continue;
    const { state, acquiredBy } = review;
    const { receipt } = acquisition;
    const size = (counts.get(receipt) ?? 0) + 1;
    if (
      !claim ||
      acquisition.claim !== claim.id ||
      acquiredBy !== claim.id ||
      !isIssuedReceipt(receipt, claim.receiptCount) ||
      size > LIMITS.feedbackPerReceipt ||
      (state.kind === 'blocked' && state.humanRequired)
    )
      return false;
    counts.set(receipt, size);
  }
  return true;
}

export function processingReviews(
  artifact: Artifact,
  acquisition?: Acquisition,
) {
  return artifact.reviews
    .values()
    .filter(
      ({ state }) =>
        state.kind === 'processing' &&
        (acquisition === undefined ||
          isSameAcquisition(state.acquisition, acquisition)),
    );
}

export function hasUnfinishedReceipts(artifact: Artifact) {
  return !processingReviews(artifact).next().done;
}

export function hasPendingReviews(artifact: Artifact) {
  return artifact.reviews
    .values()
    .some(({ state }) => state.kind !== 'blocked' && !isFinalState(state.kind));
}

function acquired(
  lifecycle: ReviewLifecycle,
  acquisition: Acquisition,
): ReviewLifecycle {
  return {
    ...lifecycle,
    acquiredBy: acquisition.claim,
    state: { kind: 'processing', acquisition },
  };
}

function processingReceipts(artifact: Artifact) {
  return [
    ...new Set(
      artifact.reviews
        .values()
        .flatMap(({ state }) =>
          state.kind === 'processing' ? [state.acquisition.receipt] : [],
        ),
    ),
  ].sort((a, b) => a - b);
}

function releaseAcquisition(
  lifecycle: ReviewLifecycle,
  replacement: string | undefined,
  receipts: ReadonlyMap<number, number>,
): ReviewLifecycle {
  const { state } = lifecycle;
  if (state.kind === 'blocked') {
    const { acquisition: _, ...block } = state;
    return { ...lifecycle, state: block };
  }
  if (state.kind !== 'processing') return lifecycle;
  if (replacement !== undefined) {
    const receipt = receipts.get(state.acquisition.receipt)!;
    return acquired(lifecycle, { claim: replacement, receipt });
  }
  return { ...lifecycle, state: { kind: 'queued' } };
}

export function release(
  artifact: Artifact,
  { claim, replacement }: WriteOf<'release'>,
) {
  requireAgentClaim(artifact, claim);
  const receipts = new Map(
    replacement === undefined
      ? []
      : processingReceipts(artifact).map((receipt, index) => [
          receipt,
          index + 1,
        ]),
  );
  const ids = artifact.reviews
    .values()
    .filter((review) => acquisitionOf(review) !== undefined)
    .map(({ id }) => id);
  const next = updateReviews(artifact, ids, (lifecycle) =>
    releaseAcquisition(lifecycle, replacement, receipts),
  );
  return replacement === undefined
    ? { ...next, claim: undefined }
    : assignAgentClaim(next, replacement, receipts.size);
}

export function acquire(artifact: Artifact, resume: boolean) {
  const claim = artifact.claim;
  ensure(claim, 'No active agent claim', 'STALE_CLAIM');
  const queued = artifact.reviews
    .values()
    .filter(({ state }) => state.kind === 'queued')
    .take(LIMITS.feedbackPerReceipt)
    .toArray();
  if (!queued.length)
    return {
      artifact,
      claim: claim.id,
      receipt: resume ? processingReceipts(artifact)[0] : undefined,
    };
  const receipt = claim.receiptCount + 1;
  ensure(Number.isSafeInteger(receipt), 'Receipt limit reached');
  const acquiredReviews = updateReviews(
    artifact,
    queued.map(({ id }) => id),
    (lifecycle) => acquired(lifecycle, { claim: claim.id, receipt }),
  );
  return {
    artifact: {
      ...acquiredReviews,
      claim: { ...claim, receiptCount: receipt },
    },
    receipt,
    claim: claim.id,
  };
}
