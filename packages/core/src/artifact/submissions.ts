import type { DraftReview, StoredReview } from '@humagent/contracts/stored';
import { instructionTool, LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import { sendIntent } from './operation-records';
import { NEW_REVIEW } from './review-lifecycle';
import type { Artifact, Submission, WriteOf } from './types';
import { requireBoundedText } from './validate';

export function acceptedReview(
  submission: string,
  { id, draftVersion, content, marker }: DraftReview,
): StoredReview {
  return {
    ...NEW_REVIEW,
    id,
    submission,
    draftVersion,
    content,
    ...(marker === undefined ? {} : { marker }),
  };
}

export function ensureUnusedReviewId(artifact: Artifact, id: string) {
  ensure(
    !artifact.drafts.some((draft) => draft.id === id) &&
      !artifact.reviews.some((review) => review.id === id),
    'Review ID already exists',
    'OPERATION_CONFLICT',
  );
}

export function accept(artifact: Artifact, write: WriteOf<'send'>) {
  const { operation, revision, page, instructionId } = write;
  const intent = sendIntent(write);
  const { checked, instructionVersion } = intent;
  requireBoundedText(revision, 'Revision', LIMITS.key);
  requireBoundedText(page, 'Page', LIMITS.text);
  const versions = new Map(checked.map(({ id, version }) => [id, version]));
  ensure(
    checked.length === versions.size && checked.length <= LIMITS.pending,
    'Select each draft once',
    'INVALID_SELECTION',
  );
  const drafts = artifact.drafts.filter(
    ({ id, draftVersion }) => versions.get(id) === draftVersion,
  );
  ensure(
    drafts.length === checked.length &&
      instructionVersion === artifact.instructionVersion,
    'Drafts or instruction changed before Send',
    'STALE_DRAFT',
  );
  const reviews: StoredReview[] = [];
  if (artifact.instruction.trim()) {
    ensure(
      instructionId && instructionId !== operation,
      'Expected a distinct instruction ID',
    );
    requireBoundedText(instructionId, 'Instruction ID', LIMITS.key);
    ensureUnusedReviewId(artifact, instructionId);
    reviews.push(
      acceptedReview(operation, {
        id: instructionId,
        draftVersion: 1,
        content: {
          tool: instructionTool.id,
          summary: {
            title: instructionTool.label,
            items: [],
            comment: artifact.instruction,
          },
          context: { page, revision, source: artifact.source },
          targets: [],
          changes: [],
        },
      }),
    );
  }
  ensure(
    drafts.length || reviews.length,
    'Select a draft or add an instruction',
    'EMPTY_SEND',
  );
  reviews.push(...drafts.map((draft) => acceptedReview(operation, draft)));
  return appendSubmission(
    {
      ...artifact,
      drafts: artifact.drafts.filter(({ id }) => !versions.has(id)),
      instruction: '',
      instructionVersion: artifact.instructionVersion + 1,
    },
    { id: operation, revision, page, intent, source: artifact.source },
    reviews,
  );
}

export function appendSubmission(
  artifact: Artifact,
  context: Omit<Submission, 'reviewIds'>,
  reviews: readonly StoredReview[],
): Artifact {
  ensure(
    artifact.submissions.length < LIMITS.feedback,
    'Submission limit reached',
    'LIMIT_REACHED',
  );
  const submission = { ...context, reviewIds: reviews.map(({ id }) => id) };
  return {
    ...artifact,
    reviews: [...artifact.reviews, ...reviews],
    submissions: [...artifact.submissions, submission],
  };
}
