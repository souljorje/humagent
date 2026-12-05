import type { OwnerOutput } from '@humagent/contracts/capabilities';
import type { ReviewContent, ReviewInput } from '@humagent/contracts/review';
import type { OperationRecord } from '@humagent/contracts/stored';
import {
  changeInput,
  continueChanges,
  instructionTool,
  ownerContext,
} from '@humagent/shared';
import {
  OPERATION_EXPIRED,
  OPERATION_FUTURE_MS,
  operationExpired,
  operationTime,
} from '@humagent/shared/operation-id';

import { ensure } from '#errors';

import { retainedReviews } from './review-lifecycle';
import { equalJson } from './reviews';
import type { Artifact, OperationWrite, WriteOf } from './types';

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

export function ensureOperationTime(operation: string, at: number) {
  ensure(
    operationTime(operation) <= at + OPERATION_FUTURE_MS,
    'Operation ID is too far in the future',
  );
}

export function priorOperation(
  artifact: Artifact,
  operation: string,
  at: number,
) {
  if (operationExpired(operation, at)) return OPERATION_EXPIRED;
  return artifact.operations.find(({ id }) => id === operation);
}

export function findConfirmation(
  artifact: Artifact,
  operation: string,
  at: number,
): OwnerOutput<'findConfirmation'> {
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

export type RecordFor<W extends OperationWrite> = Extract<
  OperationRecord,
  { kind: W['type'] }
>;

export function matchesReplay<W extends OperationWrite>(
  artifact: Artifact,
  record: OperationRecord,
  write: W,
): record is RecordFor<W> {
  const retained = retainedReviews(artifact, write.at);
  switch (record.kind) {
    case 'send': {
      const { submission } = record;
      const accepted = artifact.submissions.find(({ id }) => id === submission);
      if (
        !accepted ||
        !retained.some((review) => review.submission === submission)
      )
        return false;
      ensure(
        write.type === 'send' &&
          accepted.revision === write.revision &&
          accepted.page === write.page &&
          equalJson(accepted.intent, sendIntent(write)),
        CONFLICT,
        'OPERATION_CONFLICT',
      );
      return true;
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
      const review =
        draft ??
        retained.find(
          (review) =>
            review.content.tool !== instructionTool.id &&
            (intent === 'save-draft' || review.submission === record.id) &&
            matches(review),
        );
      if (!review) return false;
      ensure(
        write.type === 'confirm' &&
          write.intent === intent &&
          id === (write.previous?.id ?? record.id) &&
          version === (write.previous?.version ?? 0) + 1 &&
          sameConfirmation(review.content, write.review, !!write.previous),
        CONFLICT,
        'OPERATION_CONFLICT',
      );
      return true;
    }
    case 'reply': {
      const { review, block } = record;
      const accepted = retained.find(({ id }) => id === review);
      const detail = accepted?.conversation.find(
        (entry) => entry.kind === 'clarification' && entry.block === block,
      );
      if (!detail) return false;
      ensure(
        write.type === 'reply' &&
          write.review === review &&
          write.block === block &&
          write.text === detail.text,
        CONFLICT,
        'OPERATION_CONFLICT',
      );
      return true;
    }
  }
}
