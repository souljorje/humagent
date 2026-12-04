import { LIMITS } from '@humagent/shared';

import { ARTIFACT_ENDED, ensure } from '#errors';

import { NEW_ITEM } from './items';
import type { RetainedOperation } from './operations';
import { equalJson } from './reviews';
import type { Artifact, Submission, WriteOf } from './types';
import { text } from './validate';

export function accept(
  artifact: Artifact,
  write: WriteOf<'send'>,
  prior: RetainedOperation,
) {
  const { type: _, at: _at, operation, revision, page, ...intent } = write;
  const { checked, instructionVersion } = intent;
  if (prior) {
    ensure(
      prior.kind === 'submission' &&
        prior.submission.revision === revision &&
        prior.submission.page === page &&
        equalJson(prior.submission.intent, intent),
      'Send ID already names different content',
      'OPERATION_CONFLICT',
    );
    return artifact;
  }
  text(operation, 'Send ID', LIMITS.key);
  text(revision, 'Revision', LIMITS.key);
  text(page, 'Page', LIMITS.text);
  const versions = new Map(checked.map(({ id, version }) => [id, version]));
  ensure(
    checked.length === versions.size && checked.length <= LIMITS.pending,
    'Select each draft once',
    'INVALID_SELECTION',
  );
  const reviews = artifact.drafts.filter(
    ({ id, draftVersion }) => versions.get(id) === draftVersion,
  );
  ensure(
    reviews.length === checked.length &&
      instructionVersion === artifact.instructionVersion,
    'Drafts or instruction changed before Send',
    'STALE_DRAFT',
  );
  ensure(!artifact.ended, ARTIFACT_ENDED, 'ENDED');
  const instruction = artifact.instruction.trim()
    ? { text: artifact.instruction, lifecycle: NEW_ITEM }
    : undefined;
  ensure(
    reviews.length || instruction,
    'Select a draft or add an instruction',
    'EMPTY_SEND',
  );
  const submission: Submission = {
    id: operation,
    revision,
    page,
    intent,
    source: artifact.source,
    reviews: reviews.map((review) => ({ ...review, lifecycle: NEW_ITEM })),
    ...(instruction ? { instruction } : {}),
  };
  return appendSubmission(
    {
      ...artifact,
      drafts: artifact.drafts.filter(({ id }) => !versions.has(id)),
      instruction: '',
      instructionVersion: artifact.instructionVersion + 1,
    },
    submission,
  );
}

export function appendSubmission(artifact: Artifact, submission: Submission) {
  ensure(
    artifact.submissions.length < LIMITS.feedback,
    'Submission limit reached',
    'LIMIT_REACHED',
  );
  return {
    ...artifact,
    submissions: [...artifact.submissions, submission],
  };
}
