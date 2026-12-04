import type { DraftReview, StoredItem } from '@humagent/contracts/stored';
import { LIMITS } from '@humagent/shared';

import { ensure } from '#errors';

import { NEW_ITEM } from './items';
import { sendIntent } from './operation-records';
import type { Artifact, Submission, WriteOf } from './types';
import { text } from './validate';

export function acceptedReview(
  submission: string,
  { id, draftVersion, content, marker }: DraftReview,
): StoredItem {
  return {
    ...NEW_ITEM,
    id,
    kind: 'review',
    submission,
    draftVersion,
    content,
    ...(marker === undefined ? {} : { marker }),
  };
}

export function ensureNewItem(artifact: Artifact, id: string) {
  ensure(
    !artifact.drafts.some((draft) => draft.id === id) &&
      !artifact.items.some((item) => item.id === id),
    'Item ID already exists',
    'OPERATION_CONFLICT',
  );
}

export function accept(artifact: Artifact, write: WriteOf<'send'>) {
  const { operation, revision, page, instructionId } = write;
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
  const items: StoredItem[] = [];
  if (artifact.instruction.trim()) {
    ensure(
      instructionId && instructionId !== operation,
      'Expected a distinct instruction ID',
    );
    text(instructionId, 'Instruction ID', LIMITS.key);
    ensureNewItem(artifact, instructionId);
    items.push({
      ...NEW_ITEM,
      id: instructionId,
      kind: 'instruction',
      submission: operation,
      content: { text: artifact.instruction },
    });
  }
  ensure(
    reviews.length || items.length,
    'Select a draft or add an instruction',
    'EMPTY_SEND',
  );
  items.push(...reviews.map((review) => acceptedReview(operation, review)));
  return appendSubmission(
    {
      ...artifact,
      drafts: artifact.drafts.filter(({ id }) => !versions.has(id)),
      instruction: '',
      instructionVersion: artifact.instructionVersion + 1,
    },
    { id: operation, revision, page, intent, source: artifact.source },
    items,
  );
}

export function appendSubmission(
  artifact: Artifact,
  context: Omit<Submission, 'itemIds'>,
  items: readonly StoredItem[],
): Artifact {
  ensure(
    artifact.submissions.length < LIMITS.feedback,
    'Submission limit reached',
    'LIMIT_REACHED',
  );
  const submission = { ...context, itemIds: items.map(({ id }) => id) };
  return {
    ...artifact,
    items: [...artifact.items, ...items],
    submissions: [...artifact.submissions, submission],
  };
}
