import type { StoredReview } from '@humagent/contracts/stored';

import { instructionText, isReviewExpired } from './review-lifecycle';
import type { Artifact } from './types';

function removeReviews(
  artifact: Artifact,
  remove: (review: StoredReview) => boolean,
) {
  const removed = artifact.reviews.filter(remove);
  if (!removed.length) return { artifact, removed: 0 };
  const ids = new Set(removed.map(({ id }) => id));
  const instructions = new Map<string, string>();
  for (const review of removed) {
    const text = instructionText(review);
    if (text !== undefined) instructions.set(review.submission, text);
  }

  const submissions = artifact.submissions.flatMap((submission) => {
    const reviewIds = submission.reviewIds.filter((id) => !ids.has(id));
    if (!reviewIds.length) return [];
    if (reviewIds.length === submission.reviewIds.length) return [submission];
    const instruction = instructions.get(submission.id);
    return [
      {
        ...submission,
        reviewIds,
        ...(instruction === undefined ? {} : { instruction }),
      },
    ];
  });
  return {
    removed: removed.length,
    artifact: {
      ...artifact,
      reviews: artifact.reviews.filter(({ id }) => !ids.has(id)),
      submissions,
    },
  };
}

export function expire(artifact: Artifact, at: number) {
  return removeReviews(artifact, (review) => isReviewExpired(review, at))
    .artifact;
}

export function clean(artifact: Artifact, completedOnly: boolean) {
  return removeReviews(
    artifact,
    ({ state }) =>
      state.kind === 'completed' ||
      (!completedOnly &&
        (state.kind === 'failed' || state.kind === 'withdrawn')),
  );
}
