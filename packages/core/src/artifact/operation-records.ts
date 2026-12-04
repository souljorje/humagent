import type { OwnerOutput } from '@humagent/contracts/capabilities';
import type { ReviewContent, ReviewInput } from '@humagent/contracts/review';
import type { OperationRecord } from '@humagent/contracts/stored';
import { changeInput, continueChanges, ownerContext } from '@humagent/shared';
import {
  ALREADY_PROCESSED,
  OPERATION_EXPIRED,
  OPERATION_FUTURE_MS,
  operationExpired,
  operationTime,
} from '@humagent/shared/operation-id';

import { ensure } from '#errors';

import { itemKey, retainedItems } from './items';
import { equalJson } from './reviews';
import type { Artifact, OperationWrite, OutcomeOf, WriteOf } from './types';

export function pruneOperations(artifact: Artifact, at: number): Artifact {
  const operations = artifact.operations.filter(
    ({ id }) => !operationExpired(id, at),
  );
  return operations.length === artifact.operations.length
    ? artifact
    : { ...artifact, operations };
}

export function recordOperation(
  artifact: Artifact,
  record: OperationRecord,
): Artifact {
  return { ...artifact, operations: [...artifact.operations, record] };
}

export function sendIntent({ checked, instructionVersion }: WriteOf<'send'>) {
  return { kind: 'send', checked, instructionVersion } as const;
}

function sameConfirmation(
  { changes, tool, targets, summary, context, data, relatedTo }: ReviewContent,
  input: ReviewInput,
  editing: boolean,
) {
  return equalJson(
    {
      tool,
      targets,
      summary,
      context: ownerContext(context),
      changes: changes.map(changeInput),
      ...(data === undefined ? {} : { data }),
      ...(relatedTo === undefined ? {} : { relatedTo }),
    },
    {
      ...input,
      changes: editing
        ? continueChanges(input.changes, changes)
        : input.changes,
    },
  );
}

export function priorOperation(
  artifact: Artifact,
  operation: string,
  at: number,
) {
  ensure(
    operationTime(operation) <= at + OPERATION_FUTURE_MS,
    'Operation ID is too far in the future',
  );
  if (operationExpired(operation, at)) return OPERATION_EXPIRED;
  return artifact.operations.find(({ id }) => id === operation);
}

export function lookupConfirmation(
  artifact: Artifact,
  operation: string,
  at: number,
): OwnerOutput<'lookupConfirmation'> {
  const record = priorOperation(artifact, operation, at);
  if (record === OPERATION_EXPIRED) return { status: record };
  if (record?.kind !== 'confirm' || record.intent !== 'publish')
    return { status: 'unknown' };
  return {
    status: 'accepted',
    submission: record.id,
    reviewId: record.review.id,
  };
}

const CONFLICT = 'Operation ID already names different content';

export function replayOperation(
  artifact: Artifact,
  record: OperationRecord,
  write: OperationWrite,
): OutcomeOf<OperationWrite['type']> {
  const processed = { artifact, status: ALREADY_PROCESSED } as const;
  const acknowledgment = { artifact, status: 'replayed' } as const;
  const retained = retainedItems(artifact, write.at);
  switch (record.kind) {
    case 'send': {
      const { submission } = record;
      const accepted = retained.find(
        (entry) => entry.submission.id === submission,
      )?.submission;
      if (!accepted) return processed;
      ensure(
        write.type === 'send' &&
          accepted.revision === write.revision &&
          accepted.page === write.page &&
          equalJson(accepted.intent, sendIntent(write)),
        CONFLICT,
        'OPERATION_CONFLICT',
      );
      return { ...acknowledgment, submission };
    }
    case 'confirm': {
      const { intent } = record;
      const { id, version } = record.review;
      const matches = (review: {
        readonly id: string;
        readonly draftVersion: number;
      }) => review.id === id && review.draftVersion === version;
      const draft =
        intent === 'save-draft' ? artifact.drafts.find(matches) : undefined;
      const accepted = retained.find(
        ({ review, submission }) =>
          (intent === 'save-draft' || submission.id === record.id) &&
          review &&
          matches(review),
      );
      const review = draft ?? accepted?.review;
      if (!review) return processed;
      ensure(
        write.type === 'confirm' &&
          write.intent === intent &&
          id === (write.previous?.id ?? record.id) &&
          version === (write.previous?.version ?? 0) + 1 &&
          sameConfirmation(review.content, write.review, !!write.previous),
        CONFLICT,
        'OPERATION_CONFLICT',
      );
      return intent === 'publish'
        ? { ...acknowledgment, intent, reviewId: id, submission: record.id }
        : { ...acknowledgment, intent, reviewId: id, draftVersion: version };
    }
    case 'reply': {
      const { item, block } = record;
      const accepted = retained.find(
        (entry) => itemKey(entry.item) === itemKey(item),
      );
      const detail = accepted?.lifecycle.conversation.find(
        (entry) => entry.kind === 'clarification' && entry.block === block,
      );
      if (!detail) return processed;
      ensure(
        write.type === 'reply' &&
          itemKey(write.item) === itemKey(item) &&
          write.block === block &&
          write.text === detail.text,
        CONFLICT,
        'OPERATION_CONFLICT',
      );
      return { ...acknowledgment, item, block };
    }
  }
}
