import {
  type Artifact,
  ARTIFACT_FORMAT,
  artifactFile,
  type ItemLifecycle,
} from '@humagent/contracts/stored';
import { validReceiptReferences } from '@humagent/core/artifact';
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

function validItemReferences({ items, submissions }: Artifact) {
  const groups = Map.groupBy(items, ({ submission }) => submission);
  return (
    submissions.length === groups.size &&
    submissions.every(({ id, itemIds, instruction }) => {
      const group = groups.get(id);
      if (!group || itemIds.length !== group.length) return false;
      const instructionItems = group.filter(
        ({ kind }) => kind === 'instruction',
      );
      return (
        group.every((item, index) => item.id === itemIds[index]) &&
        instructionItems.length <= 1 &&
        (instructionItems.length === 0 ||
          (instruction === undefined && instructionItems[0]!.id !== id))
      );
    })
  );
}

function validateReferences(artifact: Artifact) {
  const { drafts, items, submissions, operations, attempt, attemptGeneration } =
    artifact;
  for (const item of items) validateConversation(item);
  ensure(
    unique([...drafts.map(({ id }) => id), ...items.map(({ id }) => id)]) &&
      unique(submissions.map(({ id }) => id)) &&
      validItemReferences(artifact) &&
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
  const [artifact, collection, index, content] = path;
  return (
    artifact === 'artifact' &&
    typeof index === 'number' &&
    ((collection === 'drafts' && path.length === 3) ||
      ((collection === 'drafts' || collection === 'items') &&
        path.length === 4 &&
        content === 'content'))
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
