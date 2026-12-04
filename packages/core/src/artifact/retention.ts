import type { ItemLifecycle } from '@humagent/contracts/schemas';

import { expired } from './items';
import { pruneReceipts } from './receipts';
import type { Artifact } from './types';

function pruneItems(
  artifact: Artifact,
  remove: (lifecycle: ItemLifecycle) => boolean,
) {
  let removed = 0;
  const submissions = artifact.submissions.flatMap((submission) => {
    const reviews = submission.reviews.filter(
      ({ lifecycle }) => !remove(lifecycle),
    );
    removed += submission.reviews.length - reviews.length;
    let instruction = submission.instruction;
    const lifecycle = instruction?.lifecycle;
    if (instruction && lifecycle && remove(lifecycle)) {
      removed++;
      instruction =
        lifecycle.decision?.state === 'withdrawn'
          ? undefined
          : { text: instruction.text };
    }
    if (!reviews.length && !instruction?.lifecycle) return [];
    if (
      instruction === submission.instruction &&
      reviews.length === submission.reviews.length
    )
      return [submission];
    return [{ ...submission, reviews, instruction }];
  });
  return {
    removed,
    artifact: removed ? pruneReceipts({ ...artifact, submissions }) : artifact,
  };
}

export function expire(artifact: Artifact, at: number) {
  return pruneItems(artifact, (item) => expired(item, at)).artifact;
}

export function clean(artifact: Artifact, completedOnly: boolean) {
  return pruneItems(
    artifact,
    ({ decision }) =>
      decision?.state === 'completed' ||
      (!completedOnly &&
        (decision?.state === 'failed' || decision?.state === 'withdrawn')),
  );
}
