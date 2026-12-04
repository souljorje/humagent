import type { ItemLifecycle } from '@humagent/contracts/schemas';
import { LIMITS } from '@humagent/shared';

import { expired, itemKey, items } from './items';
import { clarifications } from './operations';
import type { Artifact } from './types';

function pruneReceipts(artifact: Artifact): Artifact {
  const { attempt } = artifact;
  if (!attempt?.receipts.length) return artifact;
  const retained = new Set(items(artifact).map(({ item }) => itemKey(item)));
  const receipts = attempt.receipts.flatMap((receipt) => {
    const members = receipt.items.filter((member) =>
      retained.has(itemKey(member)),
    );
    if (!members.length) return [];
    return [
      members.length === receipt.items.length
        ? receipt
        : {
            ...receipt,
            items: members,
          },
    ];
  });
  if (
    receipts.length === attempt.receipts.length &&
    receipts.every((receipt, index) => receipt === attempt.receipts[index])
  )
    return artifact;
  return { ...artifact, attempt: { ...attempt, receipts } };
}

function pruneItems(
  artifact: Artifact,
  remove: (lifecycle: ItemLifecycle) => boolean,
): Artifact {
  let removed = false;
  const operations: string[] = [];
  const submissions = artifact.submissions.flatMap((submission) => {
    const reviews = submission.reviews.filter(
      ({ lifecycle, confirmationId }) => {
        if (!remove(lifecycle)) return true;
        removed = true;
        if (confirmationId !== undefined) operations.push(confirmationId);
        for (const reply of clarifications(lifecycle))
          operations.push(reply.operation);
        return false;
      },
    );
    let instruction = submission.instruction;
    const lifecycle = instruction?.lifecycle;
    if (instruction && lifecycle && remove(lifecycle)) {
      removed = true;
      for (const reply of clarifications(lifecycle))
        operations.push(reply.operation);
      instruction =
        lifecycle.decision?.state === 'withdrawn'
          ? undefined
          : { text: instruction.text };
    }
    if (!reviews.length && !instruction?.lifecycle) {
      operations.push(submission.id);
      return [];
    }
    if (
      instruction === submission.instruction &&
      reviews.length === submission.reviews.length
    )
      return [submission];
    return [{ ...submission, reviews, instruction }];
  });
  if (!removed) return artifact;
  const removedOperations = [
    ...artifact.removedOperations,
    ...operations,
  ].slice(-LIMITS.removedOperations);
  return pruneReceipts({ ...artifact, submissions, removedOperations });
}

export function expire(artifact: Artifact, at: number) {
  return pruneItems(artifact, (item) => expired(item, at));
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
