import { ensure } from '#errors';

import {
  isReviewWithdrawable,
  requireReview,
  updateReviews,
} from './review-lifecycle';
import type { Artifact, WriteOf } from './types';

export function withdraw(
  artifact: Artifact,
  { review, at }: WriteOf<'withdraw'>,
) {
  const entry = requireReview(artifact, review, at);
  if (entry.state.kind === 'withdrawn') return artifact;
  ensure(
    isReviewWithdrawable(entry),
    'Only a review that was never acquired can be withdrawn',
    'NOT_WITHDRAWABLE',
  );
  return updateReviews(artifact, [entry.id], (lifecycle) => ({
    ...lifecycle,
    state: { kind: 'withdrawn', at },
  }));
}
