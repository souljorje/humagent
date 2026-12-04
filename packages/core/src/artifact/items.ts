import type { ItemSelector } from '@humagent/contracts/primitives';
import type { AcceptedReview, ItemLifecycle } from '@humagent/contracts/stored';

import { ensure } from '#errors';

import type { Artifact, Submission } from './types';

export const NEW_ITEM: ItemLifecycle = {
  conversation: [],
  state: { kind: 'queued' },
};

interface ItemEntry {
  readonly item: ItemSelector;
  readonly submission: Submission;
  readonly review?: AcceptedReview;
  readonly lifecycle: ItemLifecycle;
}

export function itemKey({ kind, id }: ItemSelector) {
  return kind + ':' + id;
}

export function* submissionItems(submission: Submission): Generator<ItemEntry> {
  const lifecycle = submission.instruction?.lifecycle;
  if (lifecycle)
    yield {
      item: { kind: 'instruction', id: submission.id },
      submission,
      lifecycle,
    };
  for (const review of submission.reviews)
    yield {
      item: { kind: 'review', id: review.id },
      submission,
      review,
      lifecycle: review.lifecycle,
    };
}

export function* items(artifact: Artifact) {
  for (const submission of artifact.submissions)
    yield* submissionItems(submission);
}

export function expired({ state }: ItemLifecycle, at: number) {
  return state.kind === 'completed' && state.expiresAt <= at;
}

export function retainedItems(artifact: Artifact, at: number) {
  return items(artifact).filter(({ lifecycle }) => !expired(lifecycle, at));
}

export function requireItem(
  artifact: Artifact,
  item: ItemSelector,
  at: number,
) {
  const key = itemKey(item);
  const entry = retainedItems(artifact, at).find(
    (entry) => itemKey(entry.item) === key,
  );
  ensure(entry, 'Item is missing or expired', 'ITEM_NOT_FOUND');
  return entry;
}

export function isWithdrawable({ acquiredBy, state }: ItemLifecycle) {
  return !acquiredBy && state.kind === 'queued';
}

function updateSubmission(
  submission: Submission,
  changes: ReadonlyMap<string, ItemLifecycle>,
) {
  const lifecycle = changes.get(
    itemKey({ kind: 'instruction', id: submission.id }),
  );
  return {
    ...submission,
    reviews: submission.reviews.map((review) => {
      const lifecycle = changes.get(itemKey({ kind: 'review', id: review.id }));
      return lifecycle ? { ...review, lifecycle } : review;
    }),
    ...(lifecycle && submission.instruction
      ? { instruction: { ...submission.instruction, lifecycle } }
      : {}),
  };
}

export function updateItems(
  artifact: Artifact,
  entries: readonly ItemEntry[],
  update: (lifecycle: ItemLifecycle) => ItemLifecycle,
): Artifact {
  const bySubmission = new Map<Submission, Map<string, ItemLifecycle>>();
  for (const { item, submission, lifecycle } of entries) {
    const changes =
      bySubmission.get(submission) ?? new Map<string, ItemLifecycle>();
    changes.set(itemKey(item), update(lifecycle));
    bySubmission.set(submission, changes);
  }
  if (!bySubmission.size) return artifact;
  return {
    ...artifact,
    submissions: artifact.submissions.map((submission) => {
      const changes = bySubmission.get(submission);
      return changes ? updateSubmission(submission, changes) : submission;
    }),
  };
}

export type { ItemEntry };
