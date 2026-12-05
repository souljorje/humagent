import type { Clarification } from '@humagent/contracts/primitives';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import { requireReview, updateReviews } from './review-lifecycle';
import type { Artifact, WriteOf } from './types';
import { requireBoundedText } from './validate';

export function reply(artifact: Artifact, write: WriteOf<'reply'>) {
  const { review, block, at } = write;
  const entry = requireReview(artifact, review, at);
  const { state: current } = entry;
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
    text: requireBoundedText(write.text, 'Clarification', LIMITS.comment),
  };
  return updateReviews(artifact, [entry.id], (lifecycle) => ({
    ...lifecycle,
    state: { kind: 'queued' },
    conversation: [...lifecycle.conversation, clarification],
  }));
}
