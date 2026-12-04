import type {
  OperationRecord,
  ReviewInput,
  SavedReview,
} from '@humagent/contracts/schemas';
import {
  ALREADY_PROCESSED,
  changeInput,
  continueChanges,
  OPERATION_EXPIRED,
  OPERATION_FUTURE_MS,
  operationExpired,
  operationTime,
  ownerContext,
} from '@humagent/shared';

import { ensure } from '#errors';

import { itemKey, liveItems } from './items';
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
  return { checked, instructionVersion };
}

export function confirmationIntent({ previous }: WriteOf<'confirm'>) {
  return { kind: 'live' as const, ...(previous ? { previous } : {}) };
}

function sameConfirmation(
  { changes, tool, targets, summary, context, data, relatedTo }: SavedReview,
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
  { operation, at }: OperationWrite,
) {
  ensure(
    operationTime(operation) <= at + OPERATION_FUTURE_MS,
    'Operation ID is too far in the future',
  );
  if (operationExpired(operation, at)) return OPERATION_EXPIRED;
  return artifact.operations.find(({ id }) => id === operation);
}

const CONFLICT = 'Operation ID already names different content';

export function replayOperation(
  artifact: Artifact,
  record: OperationRecord,
  write: OperationWrite,
): OutcomeOf<OperationWrite['type']> {
  const processed = { artifact, status: ALREADY_PROCESSED } as const;
  const acknowledgment = { artifact, status: 'replayed' } as const;
  const retained = liveItems(artifact, write.at);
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
      const matches = ({ id, draftVersion }: SavedReview) =>
        id === record.review.id && draftVersion === record.review.version;
      const draft = artifact.drafts.find(matches);
      const accepted = retained.find(({ review }) => review && matches(review));
      const review = draft ?? accepted?.review;
      if (!review) return processed;
      const submission = accepted?.submission;
      const live = submission?.id === record.id;
      ensure(
        write.type === 'confirm' &&
          write.mode === (live ? 'live' : 'collect') &&
          review.id === (write.previous?.id ?? record.id) &&
          review.draftVersion === (write.previous?.version ?? 0) + 1 &&
          (!live || equalJson(submission.intent, confirmationIntent(write))) &&
          sameConfirmation(review, write.review, !!write.previous),
        CONFLICT,
        'OPERATION_CONFLICT',
      );
      return live
        ? {
            ...acknowledgment,
            mode: 'live',
            reviewId: review.id,
            submission: submission.id,
          }
        : {
            ...acknowledgment,
            mode: 'collect',
            reviewId: review.id,
            draftVersion: review.draftVersion,
          };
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
