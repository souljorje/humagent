import {
  type Artifact,
  ARTIFACT_FORMAT,
  artifactFile,
  type ItemLifecycle,
} from '@humagent/contracts/stored';
import { items, validReceiptReferences } from '@humagent/core/artifact';
import { ensure } from '@humagent/core/errors';
import { validateJson } from '@humagent/shared';

import { object } from '#runtime/http/validation';

function unique(values: readonly string[]) {
  return new Set(values).size === values.length;
}

function validateConversation({ conversation, state }: ItemLifecycle) {
  const responses = new Set<string>();
  for (const entry of conversation) {
    if (entry.kind === 'response') {
      ensure(!responses.has(entry.id), 'Duplicate stored response ID');
      responses.add(entry.id);
    } else ensure(responses.has(entry.block), 'Invalid stored clarification');
  }
  ensure(
    state.kind !== 'blocked' || responses.has(state.block),
    'Invalid stored requested action',
  );
}

function validateReferences(artifact: Artifact) {
  const { drafts, submissions, operations, attempt, attemptGeneration } =
    artifact;
  for (const { lifecycle } of items(artifact)) validateConversation(lifecycle);
  ensure(
    unique([
      ...drafts.map(({ id }) => id),
      ...submissions.flatMap(({ reviews }) => reviews.map(({ id }) => id)),
    ]) &&
      unique(submissions.map(({ id }) => id)) &&
      unique(operations.map(({ id }) => id)) &&
      (!attempt ||
        (attemptGeneration > 0 &&
          attempt.id.startsWith(`${attemptGeneration}-`) &&
          attempt.id.length > String(attemptGeneration).length + 1)),
    'Invalid stored artifact references',
  );
  ensure(validReceiptReferences(artifact), 'Invalid stored receipt reference');
}

// Review content and local input keep the same depth budget in either collection.
function reviewRoot(path: readonly (string | number)[]) {
  if (path.at(-1) === 'content') return storedReviewPath(path.slice(0, -1));
  return storedReviewPath(path);
}

function storedReviewPath(path: readonly (string | number)[]) {
  return (
    path[0] === 'artifact' &&
    ((path.length === 3 &&
      path[1] === 'drafts' &&
      typeof path[2] === 'number') ||
      (path.length === 5 &&
        path[1] === 'submissions' &&
        typeof path[2] === 'number' &&
        path[3] === 'reviews' &&
        typeof path[4] === 'number'))
  );
}

export function readArtifact(file: unknown, id: string): Artifact {
  object(file, 'Artifact file');
  ensure(
    Object.getOwnPropertyDescriptor(file, 'format')?.value === ARTIFACT_FORMAT,
    'Unsupported artifact format. Expected format ' + ARTIFACT_FORMAT,
  );
  validateJson(file, reviewRoot);
  object(file.artifact, 'Stored artifact');
  const parsed = artifactFile.safeParse(file);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid stored artifact at ${issue?.path.slice(1).join('.') || 'root'}. ${issue?.message ?? ''}`,
    );
  }
  const { artifact } = parsed.data;
  ensure(artifact.id === id, 'Artifact ID does not match the filename');
  validateReferences(artifact);
  return artifact;
}
