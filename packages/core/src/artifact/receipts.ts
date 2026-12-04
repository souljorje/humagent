import type { Acquisition, ItemLifecycle } from '@humagent/contracts/stored';
import { LIMITS } from '@humagent/shared';

import { ensure, INACTIVE_ATTEMPT } from '#errors';

import { updateItems } from './items';
import type { Artifact, WriteOf } from './types';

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
  receiptCount = 0,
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
    attempt: { id, receiptCount },
  };
}

export function claim(artifact: Artifact, id: string) {
  if (!artifact.attempt) return assignAttempt(artifact, id);
  attemptOf(artifact, id);
  return artifact;
}

export function receiptId(artifact: string, attempt: string, number: number) {
  return `${artifact}:${attempt}:${number}`;
}

export function receiptOf(artifact: Artifact, id: string) {
  const { attempt } = artifact;
  const number = Number(id.slice(id.lastIndexOf(':') + 1));
  ensure(
    attempt &&
      issued(number, attempt.receiptCount) &&
      id === receiptId(artifact.id, attempt.id, number),
    'Receipt is unknown or superseded for this artifact',
    'STALE_RECEIPT',
  );
  return { attempt: attempt.id, receipt: number };
}

function issued(number: number, count: number) {
  return Number.isSafeInteger(number) && number > 0 && number <= count;
}

export function acquisitionOf({ state }: ItemLifecycle) {
  if (state.kind === 'processing' || state.kind === 'blocked')
    return state.acquisition;
}

export function sameAcquisition(
  current: Acquisition | undefined,
  { attempt, receipt }: Acquisition,
) {
  return current?.attempt === attempt && current.receipt === receipt;
}

export function validReceiptReferences(artifact: Artifact) {
  const { attempt } = artifact;
  const counts = new Map<number, number>();
  for (const item of artifact.items) {
    const acquisition = acquisitionOf(item);
    if (!acquisition) continue;
    const { state, acquiredBy } = item;
    const { receipt } = acquisition;
    const size = (counts.get(receipt) ?? 0) + 1;
    if (
      !attempt ||
      acquisition.attempt !== attempt.id ||
      acquiredBy !== attempt.id ||
      !issued(receipt, attempt.receiptCount) ||
      size > LIMITS.feedbackPerReceipt ||
      (state.kind === 'blocked' && state.humanRequired)
    )
      return false;
    counts.set(receipt, size);
  }
  return true;
}

export function processingItems(artifact: Artifact, acquisition?: Acquisition) {
  return artifact.items
    .values()
    .filter(
      ({ state }) =>
        state.kind === 'processing' &&
        (acquisition === undefined ||
          sameAcquisition(state.acquisition, acquisition)),
    );
}

export function hasUnfinishedReceipts(artifact: Artifact) {
  return !processingItems(artifact).next().done;
}

export function hasPendingItems(artifact: Artifact) {
  return artifact.items
    .values()
    .some(
      ({ state }) => state.kind === 'queued' || state.kind === 'processing',
    );
}

function acquired(
  lifecycle: ItemLifecycle,
  acquisition: Acquisition,
): ItemLifecycle {
  return {
    ...lifecycle,
    acquiredBy: acquisition.attempt,
    state: { kind: 'processing', acquisition },
  };
}

function processingReceipts(artifact: Artifact) {
  return [
    ...new Set(
      artifact.items
        .values()
        .flatMap(({ state }) =>
          state.kind === 'processing' ? [state.acquisition.receipt] : [],
        ),
    ),
  ].sort((a, b) => a - b);
}

function relinquish(
  lifecycle: ItemLifecycle,
  replacement: string | undefined,
  receipts: ReadonlyMap<number, number>,
): ItemLifecycle {
  const { state } = lifecycle;
  if (state.kind === 'blocked') {
    const { acquisition: _, ...block } = state;
    return { ...lifecycle, state: block };
  }
  if (state.kind !== 'processing') return lifecycle;
  if (replacement !== undefined) {
    const receipt = receipts.get(state.acquisition.receipt)!;
    return acquired(lifecycle, { attempt: replacement, receipt });
  }
  return { ...lifecycle, state: { kind: 'queued' } };
}

export function release(
  artifact: Artifact,
  { attempt, replacement }: WriteOf<'release'>,
) {
  attemptOf(artifact, attempt);
  const receipts = new Map(
    replacement === undefined
      ? []
      : processingReceipts(artifact).map((receipt, index) => [
          receipt,
          index + 1,
        ]),
  );
  const ids = artifact.items
    .values()
    .filter((item) => acquisitionOf(item) !== undefined)
    .map(({ id }) => id);
  const next = updateItems(artifact, ids, (lifecycle) =>
    relinquish(lifecycle, replacement, receipts),
  );
  return replacement === undefined
    ? { ...next, attempt: undefined }
    : assignAttempt(next, replacement, receipts.size);
}

export function take(artifact: Artifact, resume: boolean) {
  const attempt = artifact.attempt;
  ensure(attempt, 'No active processing attempt', 'STALE_ATTEMPT');
  const queued = artifact.items
    .values()
    .filter(({ state }) => state.kind === 'queued')
    .take(LIMITS.feedbackPerReceipt)
    .toArray();
  if (!queued.length)
    return {
      artifact,
      attempt: attempt.id,
      receipt: resume ? processingReceipts(artifact)[0] : undefined,
    };
  const receipt = attempt.receiptCount + 1;
  ensure(Number.isSafeInteger(receipt), 'Receipt limit reached');
  const acquiredItems = updateItems(
    artifact,
    queued.map(({ id }) => id),
    (lifecycle) => acquired(lifecycle, { attempt: attempt.id, receipt }),
  );
  return {
    artifact: {
      ...acquiredItems,
      attempt: { ...attempt, receiptCount: receipt },
    },
    receipt,
    attempt: attempt.id,
  };
}
