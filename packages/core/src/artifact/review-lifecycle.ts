import type { ReviewLifecycle, StoredReview } from '@humagent/contracts/stored';
import { instructionTool } from '@humagent/shared';

import { ensure } from '#errors';

import type { Artifact } from './types';

export const NEW_REVIEW: ReviewLifecycle = {
  conversation: [],
  state: { kind: 'queued' },
};

export function isReviewExpired({ state }: ReviewLifecycle, at: number) {
  return state.kind === 'completed' && state.expiresAt <= at;
}

export function retainedReviews(artifact: Artifact, at: number) {
  return artifact.reviews
    .values()
    .filter((review) => !isReviewExpired(review, at));
}

export function requireReview(artifact: Artifact, id: string, at: number) {
  const review = retainedReviews(artifact, at).find(
    (review) => review.id === id,
  );
  ensure(review, 'Review is missing or expired', 'REVIEW_NOT_FOUND');
  return review;
}

export function isReviewWithdrawable({ acquiredBy, state }: ReviewLifecycle) {
  return !acquiredBy && state.kind === 'queued';
}

export function instructionText({ content, state }: StoredReview) {
  if (content.tool === instructionTool.id && state.kind !== 'withdrawn')
    return content.summary.comment;
}

export function updateReviews(
  artifact: Artifact,
  ids: Iterable<string>,
  update: (review: ReviewLifecycle) => ReviewLifecycle,
): Artifact {
  const selected = new Set(ids);
  if (!selected.size) return artifact;
  return {
    ...artifact,
    reviews: artifact.reviews.map((review) =>
      selected.has(review.id) ? { ...review, ...update(review) } : review,
    ),
  };
}
