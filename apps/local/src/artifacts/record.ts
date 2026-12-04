import {
  type Artifact,
  ARTIFACT_FORMAT,
  artifactFile,
  type ItemLifecycle,
} from '@humagent/contracts/schemas';
import { ensure } from '@humagent/core/errors';
import { validateJson } from '@humagent/shared';

import { object } from '#local/validation';

const INVALID_RECEIPT_MEMBERSHIP = 'Invalid stored receipt membership';

function unique(values: readonly string[]) {
  return new Set(values).size === values.length;
}

function validateConversation({ conversation, decision }: ItemLifecycle) {
  const responses = new Set<string>();
  for (const entry of conversation) {
    if (entry.kind === 'response') {
      ensure(!responses.has(entry.id), 'Duplicate stored response ID');
      responses.add(entry.id);
    } else ensure(responses.has(entry.block), 'Invalid stored clarification');
  }
  ensure(
    decision?.state !== 'blocked' || responses.has(decision.block),
    'Invalid stored requested action',
  );
}

function validateReferences({
  drafts,
  submissions,
  attempt,
  attemptGeneration,
  removedOperations,
}: Artifact) {
  const reviews = new Map(
    submissions.flatMap(({ reviews }) =>
      reviews.map(({ id, lifecycle }) => [id, lifecycle] as const),
    ),
  );
  const instructions = new Map(
    submissions.map(
      ({ id, instruction }) => [id, instruction?.lifecycle] as const,
    ),
  );
  const lifecycles = [...reviews.values(), ...instructions.values()].filter(
    (item) => item !== undefined,
  );
  const operations = [...removedOperations, ...submissions.map(({ id }) => id)];
  for (const lifecycle of lifecycles) {
    validateConversation(lifecycle);
    for (const entry of lifecycle.conversation)
      if (entry.kind === 'clarification') operations.push(entry.operation);
  }
  ensure(
    unique([
      ...drafts.map(({ id }) => id),
      ...submissions.flatMap(({ reviews }) => reviews.map(({ id }) => id)),
    ]) &&
      unique(operations) &&
      (!attempt ||
        (attemptGeneration > 0 &&
          attempt.id.startsWith(`${attemptGeneration}-`) &&
          attempt.id.length > String(attemptGeneration).length + 1 &&
          unique(attempt.receipts.map(({ id }) => id)))),
    'Invalid stored artifact references',
  );
  for (const receipt of attempt?.receipts ?? []) {
    ensure(
      unique(receipt.items.map(({ kind, id }) => kind + ':' + id)),
      INVALID_RECEIPT_MEMBERSHIP,
    );
    for (const { kind, id, round } of receipt.items) {
      const lifecycle = (kind === 'review' ? reviews : instructions).get(id);
      ensure(
        lifecycle &&
          lifecycle.acquiredBy === attempt?.id &&
          round <=
            lifecycle.conversation.filter(
              ({ kind }) => kind === 'clarification',
            ).length,
        INVALID_RECEIPT_MEMBERSHIP,
      );
    }
  }
}

// Stored reviews have the same depth budget at either position.
function reviewRoot(path: readonly (string | number)[]) {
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
