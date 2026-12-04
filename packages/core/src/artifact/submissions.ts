import type { AcceptedReview, DraftReview } from '@humagent/contracts/stored';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import { NEW_ITEM } from './items';
import { sendIntent } from './operation-records';
import type { Artifact, Submission, WriteOf } from './types';
import { text } from './validate';

export function acceptedReview({
  id,
  draftVersion,
  content,
  marker,
}: DraftReview): AcceptedReview {
  return {
    id,
    draftVersion,
    content,
    ...(marker === undefined ? {} : { marker }),
    lifecycle: NEW_ITEM,
  };
}

export function accept(artifact: Artifact, write: WriteOf<'send'>) {
  const { operation, revision, page } = write;
  const intent = sendIntent(write);
  const { checked, instructionVersion } = intent;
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
    reviews: reviews.map(acceptedReview),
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
