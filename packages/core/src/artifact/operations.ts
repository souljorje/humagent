import type { ItemLifecycle } from '@humagent/contracts/schemas';

import { submissionItems } from './items';
import type { Artifact } from './types';

export function* clarifications({ conversation }: ItemLifecycle) {
  for (const entry of conversation)
    if (entry.kind === 'clarification') yield entry;
}

export function* operations(artifact: Artifact) {
  for (const id of artifact.removedOperations)
    yield { kind: 'removed' as const, id };
  for (const review of artifact.drafts)
    if (review.confirmationId !== undefined)
      yield { kind: 'confirm' as const, id: review.confirmationId, review };
  for (const submission of artifact.submissions) {
    yield { kind: 'submission' as const, id: submission.id, submission };
    for (const { item, review, lifecycle } of submissionItems(submission)) {
      if (review?.confirmationId !== undefined)
        yield { kind: 'confirm' as const, id: review.confirmationId, review };
      for (const clarification of clarifications(lifecycle))
        yield {
          kind: 'reply' as const,
          id: clarification.operation,
          item,
          clarification,
        };
    }
  }
}

export function operationUsed(artifact: Artifact, id: string) {
  return operations(artifact).find((operation) => operation.id === id);
}

export type RetainedOperation = Exclude<
  ReturnType<typeof operationUsed>,
  { kind: 'removed' }
>;
