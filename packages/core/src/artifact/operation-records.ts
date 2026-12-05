import type { OwnerOutput } from '@humagent/contracts/capabilities';
import type { Clarification } from '@humagent/contracts/primitives';
import type { ReviewContent, ReviewInput } from '@humagent/contracts/review';
import type { OperationRecord, Submission } from '@humagent/contracts/stored';
import {
  changeInput,
  continueChanges,
  instructionTool,
  ownerContext,
} from '@humagent/shared';
import {
  ALREADY_PROCESSED,
  isOperationExpired,
  OPERATION_EXPIRED,
  OPERATION_FUTURE_MS,
  operationTime,
} from '@humagent/shared/operation-id';

import { ensure } from '#errors';

import { retainedReviews } from './review-lifecycle';
import { isEqualJson } from './reviews';
import type { Artifact, OperationWrite, OutcomeOf, WriteOf } from './types';

export function removeExpiredOperationRecords(
  artifact: Artifact,
  at: number,
): Artifact {
  const operations = artifact.operations.filter(
    ({ id }) => !isOperationExpired(id, at),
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

function isSameConfirmation(
  { changes, tool, targets, summary, context, data, relatedTo }: ReviewContent,
  input: ReviewInput,
  editing: boolean,
) {
  return isEqualJson(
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
  if (isOperationExpired(operation, at)) return OPERATION_EXPIRED;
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

type OperationKind = OperationWrite['type'];
type RecordFor<K extends OperationKind> = Extract<OperationRecord, { kind: K }>;
type Details = {
  send: Submission;
  confirm: ReviewContent;
  reply: Clarification;
};

const replays: {
  [K in OperationKind]: {
    findDetail(
      artifact: Artifact,
      record: RecordFor<K>,
      at: number,
    ): Details[K] | undefined;
    matches(
      record: RecordFor<K>,
      detail: Details[K],
      write: WriteOf<K>,
    ): boolean;
    acknowledge(artifact: Artifact, record: RecordFor<K>): OutcomeOf<K>;
  };
} = {
  send: {
    findDetail(artifact, { submission }, at) {
      if (
        retainedReviews(artifact, at).some(
          (review) => review.submission === submission,
        )
      )
        return artifact.submissions.find(({ id }) => id === submission);
    },
    matches(_, detail, write) {
      return (
        detail.revision === write.revision &&
        detail.page === write.page &&
        isEqualJson(detail.intent, sendIntent(write))
      );
    },
    acknowledge: (artifact, { submission }) => ({
      status: 'replayed',
      artifact,
      submission,
    }),
  },
  confirm: {
    findDetail(artifact, record, at) {
      const {
        intent,
        review: { id, version },
      } = record;
      const matches = (review: {
        readonly id: string;
        readonly draftVersion: number;
      }) => review.id === id && review.draftVersion === version;
      const draft =
        intent === 'save-draft' ? artifact.drafts.find(matches) : undefined;
      const review =
        draft ??
        retainedReviews(artifact, at).find(
          (review) =>
            review.content.tool !== instructionTool.id &&
            (intent === 'save-draft' || review.submission === record.id) &&
            matches(review),
        );
      return review?.content;
    },
    matches({ intent, id, review }, detail, write) {
      return (
        write.intent === intent &&
        review.id === (write.previous?.id ?? id) &&
        review.version === (write.previous?.version ?? 0) + 1 &&
        isSameConfirmation(detail, write.review, !!write.previous)
      );
    },
    acknowledge(artifact, { intent, id, review }) {
      return intent === 'publish'
        ? {
            artifact,
            status: 'replayed',
            intent,
            reviewId: review.id,
            submission: id,
          }
        : {
            artifact,
            status: 'replayed',
            intent,
            reviewId: review.id,
            draftVersion: review.version,
          };
    },
  },
  reply: {
    findDetail(artifact, { review, block }, at) {
      const accepted = retainedReviews(artifact, at).find(
        ({ id }) => id === review,
      );
      return accepted?.conversation.find(
        (entry): entry is Clarification =>
          entry.kind === 'clarification' && entry.block === block,
      );
    },
    matches({ review, block }, detail, write) {
      return (
        write.review === review &&
        write.block === block &&
        write.text === detail.text
      );
    },
    acknowledge: (artifact, { review, block }) => ({
      status: 'replayed',
      artifact,
      review,
      block,
    }),
  },
};

function isRecordFor<K extends OperationKind>(
  record: OperationRecord,
  kind: K,
): record is RecordFor<K> {
  return record.kind === kind;
}

function hasReplayDetail<K extends OperationKind>(
  artifact: Artifact,
  record: RecordFor<K> & { readonly kind: K },
  at: number,
) {
  return replays[record.kind].findDetail(artifact, record, at) !== undefined;
}

type ProcessedOperation = {
  readonly artifact: Artifact;
  readonly status: typeof ALREADY_PROCESSED | typeof OPERATION_EXPIRED;
};

export function repeatSafe<K extends OperationKind>(
  kind: K,
  run: (artifact: Artifact, write: WriteOf<K>) => OutcomeOf<K>,
): (
  artifact: Artifact,
  write: WriteOf<K>,
) => OutcomeOf<K> | ProcessedOperation {
  return (artifact, write) => {
    ensureOperationTime(write.operation, write.at);
    const prior = priorOperation(artifact, write.operation, write.at);
    if (prior === OPERATION_EXPIRED) return { artifact, status: prior };
    if (!prior) return run(artifact, write);
    if (!isRecordFor(prior, kind)) {
      // A different write conflicts only while its accepted detail is retained.
      ensure(
        !hasReplayDetail(artifact, prior, write.at),
        CONFLICT,
        'OPERATION_CONFLICT',
      );
      return { artifact, status: ALREADY_PROCESSED };
    }
    const replay = replays[kind];
    const detail = replay.findDetail(artifact, prior, write.at);
    if (!detail) return { artifact, status: ALREADY_PROCESSED };
    ensure(
      replay.matches(prior, detail, write),
      CONFLICT,
      'OPERATION_CONFLICT',
    );
    return replay.acknowledge(artifact, prior);
  };
}
